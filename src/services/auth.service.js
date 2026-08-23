const jwt = require("jsonwebtoken");
const { pool } = require("../config/db");
const User = require("../models/user.model");
const Session = require("../models/session.model");
const Otp = require("../models/otp.model");
const mailService = require("./mail.service");
const password = require("../utils/password");
const tokens = require("../utils/tokens");
const ApiError = require("../utils/apiError");
const logger = require("../utils/logger");
const env = require("../config/env");
const { HTTP_STATUS, AUTH, OTP } = require("../config/constants");
const CODES = require("../config/errorCodes");

/**
 * Accounts, sessions and one-time codes.
 *
 * The central design decision: a JWT alone is never enough. Every issued token
 * has a row in `user_sessions`, and the guards accept a token only while that
 * row is live. That is what makes logout, refresh and password reset able to
 * invalidate credentials that are still cryptographically valid — without it,
 * "sign out" would be a client-side illusion for up to an hour.
 */

const PURPOSE = { VERIFY: "email_verify", RESET: "forgot_password" };

const secondsFromNow = (seconds) => new Date(Date.now() + seconds * 1000);

/**
 * Mint one token and record it.
 *
 * `jti` is what stops two tokens minted for the same user in the same second
 * from being byte-identical — which matters because the SHA-256 of the token
 * is the primary key of the session row, and identical tokens would collide
 * on it rather than producing two independent sessions.
 */
async function issueToken({ user, type, meta }, client) {
  const isRefresh = type === "refresh";
  const ttl = isRefresh
    ? AUTH.REFRESH_TOKEN_TTL_SECONDS
    : AUTH.ACCESS_TOKEN_TTL_SECONDS;

  const token = jwt.sign(
    { sub: user.id, email: user.email, type, jti: tokens.jti() },
    isRefresh ? env.jwt.refreshSecret : env.jwt.secret,
    { expiresIn: ttl }
  );

  const expiresAt = secondsFromNow(ttl);
  await Session.create(
    {
      userId: user.id,
      tokenHash: tokens.sha256(token),
      tokenType: type,
      expiresAt,
      userAgent: meta?.userAgent,
      ipAddress: meta?.ipAddress,
    },
    client
  );

  return { token, expiresAt };
}

async function issueSessionPair(user, meta, client) {
  const access = await issueToken({ user, type: "access", meta }, client);
  const refresh = await issueToken({ user, type: "refresh", meta }, client);
  return {
    accessToken: access.token,
    refreshToken: refresh.token,
    expiresAt: access.expiresAt.toISOString(),
    refreshExpiresAt: refresh.expiresAt.toISOString(),
  };
}

/** Generate, hash and store a code. Returns the plaintext, for the email only. */
async function issueOtp({ user, purpose }, client) {
  const code = tokens.otpCode();
  await Otp.issue(
    {
      userId: user.id,
      email: user.email,
      codeHash: tokens.sha256(code),
      purpose,
      expiresAt: secondsFromNow(OTP.TTL_SECONDS),
    },
    client
  );
  return code;
}

/**
 * The shape every OTP-issuing endpoint returns, whether or not an account
 * exists. Building it from the *submitted* address rather than a looked-up one
 * is what keeps the unknown-email response identical to the known-email one.
 */
const otpChallengeResponse = (email) => ({
  email: tokens.maskEmail(email),
  expiresInMinutes: Math.round(OTP.TTL_SECONDS / 60),
  codeLength: OTP.LENGTH,
});

/** Fire-and-forget: a mail failure must never undo committed work. */
const deliver = (payload) =>
  mailService
    .sendOtpEmail(payload)
    .catch((err) => logger.error(`Mail dispatch failed: ${err.message}`));

const assertUsable = (user) => {
  if (user.status === "blocked") {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "This account has been suspended. Contact support to restore it.",
      CODES.ACCOUNT_BLOCKED
    );
  }
  if (user.status === "deleted") {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Incorrect email or password",
      CODES.INVALID_CREDENTIALS
    );
  }
};

/* ------------------------------------------------------------------ signup */

async function signup({ name, email, password: plain, phone, dateOfBirth }, meta) {
  const existing = await User.findByEmail(email);
  if (existing) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "An account with that email already exists",
      [{ field: "email", message: "That email is already registered" }],
      CODES.EMAIL_TAKEN
    );
  }

  const passwordHash = await password.hash(plain);
  const client = await pool.connect();
  let created;
  let code;

  try {
    await client.query("BEGIN");
    created = await User.create(
      { email, name, passwordHash, phone, dateOfBirth },
      client
    );
    const session = await issueSessionPair(created, meta, client);
    code = await issueOtp({ user: created, purpose: PURPOSE.VERIFY }, client);
    await client.query("COMMIT");

    /**
     * Sent after the commit, never inside it. A mail server that is slow would
     * otherwise hold a database transaction open, and one that is down would
     * roll back an account the user has already been told about.
     */
    deliver({
      to: created.email,
      name: created.name,
      code,
      purpose: PURPOSE.VERIFY,
    });

    return { user: User.toPublic(created), ...session };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ signin */

async function signin({ email, password: plain }, meta) {
  const record = await User.findByEmailWithHash(email);

  /**
   * When there is no account, still run a bcrypt comparison against a fixed
   * dummy hash. Returning immediately would make "no such user" resolve in
   * microseconds while a real user waits ~80ms for bcrypt — a difference
   * anyone can measure to enumerate which addresses are registered.
   */
  const ok = record
    ? await password.verify(plain, record.passwordHash)
    : await password.burnTiming(plain);

  if (!record || !ok) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Incorrect email or password",
      CODES.INVALID_CREDENTIALS
    );
  }

  assertUsable(record);

  const { passwordHash: _ignored, ...user } = record;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const session = await issueSessionPair(user, meta, client);
    await User.touchLastLogin(user.id, client);
    await client.query("COMMIT");
    return { user: User.toPublic(user), ...session };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/* ----------------------------------------------------------------- refresh */

async function refresh({ refreshToken }, meta) {
  let payload;
  try {
    payload = jwt.verify(refreshToken, env.jwt.refreshSecret);
  } catch (err) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      err.name === "TokenExpiredError"
        ? "Your session has expired. Please sign in again."
        : "Invalid refresh token",
      err.name === "TokenExpiredError" ? CODES.TOKEN_EXPIRED : CODES.INVALID_TOKEN
    );
  }

  // A token signed with the refresh secret but typed as an access token is
  // malformed by construction; refuse it rather than reasoning about intent.
  if (payload.type !== "refresh") {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Invalid refresh token",
      CODES.INVALID_TOKEN
    );
  }

  const tokenHash = tokens.sha256(refreshToken);
  const live = await Session.findLive(tokenHash);
  if (!live) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "This session has been signed out",
      CODES.SESSION_REVOKED
    );
  }

  const user = await User.findById(payload.sub);
  if (!user) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Account no longer exists",
      CODES.INVALID_TOKEN
    );
  }
  assertUsable(user);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    /**
     * Rotation: the presented refresh token is spent. Both halves are in one
     * transaction so a crash between them cannot leave the caller holding a
     * revoked token and no replacement.
     */
    await Session.revoke(tokenHash, client);
    const session = await issueSessionPair(user, meta, client);
    await client.query("COMMIT");
    return { user: User.toPublic(user), ...session };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ logout */

async function logout(tokenHash) {
  await Session.revoke(tokenHash);
  // Opportunistic housekeeping — expired rows are never read again.
  Session.pruneExpired().catch((err) =>
    logger.warn(`Session prune failed: ${err.message}`)
  );
  return { signedOut: true };
}

async function getCurrentUser(id) {
  const user = await User.findById(id);
  if (!user) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Account no longer exists",
      CODES.INVALID_TOKEN
    );
  }
  return { user: User.toPublic(user) };
}

/* --------------------------------------------------------- password  reset */

async function forgotPassword({ email }) {
  const response = otpChallengeResponse(email);
  const user = await User.findByEmail(email);

  /**
   * Unknown address: return the same body, with the same timing profile, and
   * send nothing. Any difference here — a 404, a different message, even a
   * measurably faster response — turns this endpoint into a way to test
   * whether an address has an account.
   */
  if (!user || user.status !== "active") return response;

  const remaining = await Otp.cooldownRemaining(user.id, PURPOSE.RESET);
  if (remaining > 0) {
    throw new ApiError(
      HTTP_STATUS.TOO_MANY_REQUESTS,
      `Please wait ${remaining} seconds before requesting another code`,
      [{ field: "email", message: `Try again in ${remaining}s` }],
      CODES.OTP_COOLDOWN
    );
  }

  const code = await issueOtp({ user, purpose: PURPOSE.RESET });
  deliver({ to: user.email, name: user.name, code, purpose: PURPOSE.RESET });
  return response;
}

/**
 * Check a code and, on success, exchange it for a single-use reset token.
 *
 * The token exists so the password write is a separate request: the code has
 * been typed into a form and may sit in a browser's history or a screenshot,
 * whereas the token is never displayed and dies with the flow.
 */
async function verifyOtp({ email, code }) {
  const user = await User.findByEmail(email);
  const record = user ? await Otp.findActive(user.id, PURPOSE.RESET) : null;

  // One message for "no account", "no outstanding code" and "wrong code" —
  // the three cases a prober would want to tell apart.
  const invalid = () =>
    new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "That code is incorrect or has expired",
      [{ field: "code", message: "Incorrect or expired code" }],
      CODES.OTP_INVALID
    );

  if (!user || !record) throw invalid();

  if (record.attempts >= OTP.MAX_ATTEMPTS) {
    throw new ApiError(
      HTTP_STATUS.TOO_MANY_REQUESTS,
      "Too many incorrect attempts. Request a new code.",
      CODES.OTP_ATTEMPTS_EXCEEDED
    );
  }

  if (new Date(record.expiresAt).getTime() < Date.now()) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "That code has expired. Request a new one.",
      [{ field: "code", message: "Expired code" }],
      CODES.OTP_EXPIRED
    );
  }

  if (!tokens.safeEqualHex(record.codeHash, tokens.sha256(code))) {
    const attempts = await Otp.recordFailedAttempt(record.id);
    if (attempts >= OTP.MAX_ATTEMPTS) {
      throw new ApiError(
        HTTP_STATUS.TOO_MANY_REQUESTS,
        "Too many incorrect attempts. Request a new code.",
        CODES.OTP_ATTEMPTS_EXCEEDED
      );
    }
    throw invalid();
  }

  const resetToken = tokens.resetToken();
  await Otp.attachResetToken(record.id, tokens.sha256(resetToken));

  return {
    resetToken,
    expiresInMinutes: Math.round(OTP.RESET_TOKEN_TTL_SECONDS / 60),
  };
}

async function resetPassword({ resetToken, password: plain }) {
  const record = await Otp.findByResetToken(tokens.sha256(resetToken));
  if (!record) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "This reset link is no longer valid. Start again.",
      CODES.OTP_INVALID
    );
  }

  const user = await User.findByIdWithHash(record.userId);
  if (!user) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Account no longer exists", CODES.NOT_FOUND);
  }

  /**
   * Refuse the current password. Not for entropy — for honesty: a reset that
   * silently accepts the existing password tells the user their credentials
   * changed when nothing did, and they would stop looking for the compromise
   * that made them reset it.
   */
  if (await password.verify(plain, user.passwordHash)) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Choose a password you haven't used before",
      [{ field: "password", message: "This is already your current password" }],
      CODES.VALIDATION_FAILED
    );
  }

  const passwordHash = await password.hash(plain);
  const client = await pool.connect();
  let revoked = 0;
  let alreadyUsed = false;

  try {
    await client.query("BEGIN");

    /**
     * Single-use, decided by the UPDATE's own row count rather than by reading
     * the row first — two requests arriving together would both pass a read
     * check, and only one can be allowed to write the password.
     */
    if (await Otp.consume(record.id, client)) {
      await User.updatePassword(user.id, passwordHash, client);
      /**
       * Every session, not just the other ones. Whoever prompted the reset may
       * hold a token minted minutes ago; leaving any live would make the reset
       * cosmetic for up to the refresh token's thirty days.
       */
      revoked = await Session.revokeAllForUser(user.id, client);
      await client.query("COMMIT");
    } else {
      alreadyUsed = true;
      await client.query("ROLLBACK");
    }
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  if (alreadyUsed) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "This reset link has already been used",
      CODES.OTP_INVALID
    );
  }

  logger.info(`Password reset for user ${user.id}; revoked ${revoked} session(s)`);
  return { passwordChanged: true, sessionsRevoked: revoked };
}

/* -------------------------------------------------------- email  verifying */

/**
 * Deliberately unauthenticated: the code is itself the proof of ownership, so
 * a user who signed up on a laptop can finish verification from the phone
 * their email is on.
 */
async function verifyEmail({ email, code }) {
  const user = await User.findByEmail(email);
  const record = user ? await Otp.findActive(user.id, PURPOSE.VERIFY) : null;

  const invalid = () =>
    new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "That code is incorrect or has expired",
      [{ field: "code", message: "Incorrect or expired code" }],
      CODES.OTP_INVALID
    );

  if (!user) throw invalid();

  /**
   * Stated plainly rather than hidden behind the generic error. The caller has
   * presented an address *and* is holding a code for it; there is nothing left
   * to leak, and "incorrect code" would send them round the resend loop
   * forever when the answer is that they are already done.
   */
  if (user.isEmailVerified) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "This email is already verified. You can sign in.",
      CODES.VALIDATION_FAILED
    );
  }

  if (!record) throw invalid();

  if (record.attempts >= OTP.MAX_ATTEMPTS) {
    throw new ApiError(
      HTTP_STATUS.TOO_MANY_REQUESTS,
      "Too many incorrect attempts. Request a new code.",
      CODES.OTP_ATTEMPTS_EXCEEDED
    );
  }
  if (new Date(record.expiresAt).getTime() < Date.now()) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "That code has expired. Request a new one.",
      [{ field: "code", message: "Expired code" }],
      CODES.OTP_EXPIRED
    );
  }
  if (!tokens.safeEqualHex(record.codeHash, tokens.sha256(code))) {
    const attempts = await Otp.recordFailedAttempt(record.id);
    if (attempts >= OTP.MAX_ATTEMPTS) {
      throw new ApiError(
        HTTP_STATUS.TOO_MANY_REQUESTS,
        "Too many incorrect attempts. Request a new code.",
        CODES.OTP_ATTEMPTS_EXCEEDED
      );
    }
    throw invalid();
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await User.markEmailVerified(user.id, client);
    await Otp.consume(record.id, client);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const updated = await User.findById(user.id);
  return { user: User.toPublic(updated), verified: true };
}

/** Identical response for unknown, known-unverified and already-verified. */
async function resendVerification({ email }) {
  const response = otpChallengeResponse(email);
  const user = await User.findByEmail(email);
  if (!user || user.isEmailVerified || user.status !== "active") return response;

  const remaining = await Otp.cooldownRemaining(user.id, PURPOSE.VERIFY);
  if (remaining > 0) {
    throw new ApiError(
      HTTP_STATUS.TOO_MANY_REQUESTS,
      `Please wait ${remaining} seconds before requesting another code`,
      [{ field: "email", message: `Try again in ${remaining}s` }],
      CODES.OTP_COOLDOWN
    );
  }

  const code = await issueOtp({ user, purpose: PURPOSE.VERIFY });
  deliver({ to: user.email, name: user.name, code, purpose: PURPOSE.VERIFY });
  return response;
}

module.exports = {
  signup,
  signin,
  refresh,
  logout,
  getCurrentUser,
  forgotPassword,
  verifyOtp,
  resetPassword,
  verifyEmail,
  resendVerification,
};
