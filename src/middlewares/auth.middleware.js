const jwt = require("jsonwebtoken");
const User = require("../models/user.model");
const Session = require("../models/session.model");
const tokens = require("../utils/tokens");
const ApiError = require("../utils/apiError");
const env = require("../config/env");
const { HTTP_STATUS } = require("../config/constants");
const CODES = require("../config/errorCodes");

/**
 * Three guards, differing only in what they do when the checks fail.
 *
 *   requireSession — a live session, verified or not
 *   requireUser    — a live session AND a verified email
 *   optionalUser   — never rejects; attaches the user or null
 *
 * The distinction that matters: **verification is enforced here, on the
 * server**. A token issued at signup is perfectly valid, so an unverified
 * account could otherwise book, review and report straight from curl no matter
 * what the UI chooses to show.
 */

const bearerFrom = (req) => {
  const [scheme, token] = (req.headers.authorization || "").split(" ");
  return scheme === "Bearer" && token ? token : null;
};

/**
 * Verify signature, then confirm the session row is still live.
 *
 * Both halves are needed. The signature alone says the token was minted by us
 * and hasn't expired; the row says it hasn't been revoked since.
 */
async function resolve(req) {
  const token = bearerFrom(req);
  if (!token) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Missing or malformed Authorization header",
      CODES.MISSING_TOKEN
    );
  }

  let payload;
  try {
    payload = jwt.verify(token, env.jwt.secret);
  } catch (err) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      err.name === "TokenExpiredError" ? "Your session has expired" : "Invalid token",
      err.name === "TokenExpiredError" ? CODES.TOKEN_EXPIRED : CODES.INVALID_TOKEN
    );
  }

  // A refresh token is signed with a different secret, so it cannot reach
  // here — but an access token must still say so, in case that ever changes.
  if (payload.type && payload.type !== "access") {
    throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Invalid token", CODES.INVALID_TOKEN);
  }

  const tokenHash = tokens.sha256(token);
  const session = await Session.findLive(tokenHash);
  if (!session) {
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
  if (user.status === "blocked") {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "This account has been suspended",
      CODES.ACCOUNT_BLOCKED
    );
  }
  if (user.status === "deleted") {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Account no longer exists",
      CODES.INVALID_TOKEN
    );
  }

  return { user, tokenHash };
}

/**
 * A live session, verified or not.
 *
 * Only for `GET /auth/me` and `POST /auth/logout`: an unverified account has
 * to be able to read its own profile — so the UI knows to prompt for the code
 * — and to sign out.
 */
const requireSession = async (req, _res, next) => {
  try {
    const { user, tokenHash } = await resolve(req);
    req.user = user;
    req.tokenHash = tokenHash;
    return next();
  } catch (err) {
    return next(err);
  }
};

/** A live session and a verified email. Guards everything that writes. */
const requireUser = async (req, _res, next) => {
  try {
    const { user, tokenHash } = await resolve(req);
    if (!user.isEmailVerified) {
      return next(
        new ApiError(
          HTTP_STATUS.FORBIDDEN,
          "Confirm your email address to continue",
          CODES.EMAIL_NOT_VERIFIED
        )
      );
    }
    req.user = user;
    req.tokenHash = tokenHash;
    return next();
  } catch (err) {
    return next(err);
  }
};

/**
 * Never rejects. Attaches the user when a valid token is present, else null.
 *
 * An unverified account resolves to **null** — treated exactly like a
 * signed-out visitor, matching what `requireUser` would have decided. If it
 * resolved to the user instead, a listing page would report `isSaved` for an
 * account the save endpoint refuses to serve.
 */
const optionalUser = async (req, _res, next) => {
  req.user = null;
  req.tokenHash = null;
  if (!bearerFrom(req)) return next();

  try {
    const { user, tokenHash } = await resolve(req);
    if (user.isEmailVerified) {
      req.user = user;
      req.tokenHash = tokenHash;
    }
  } catch {
    // An expired or revoked token is not an error on a public endpoint; the
    // caller is simply anonymous.
  }
  return next();
};

module.exports = { requireSession, requireUser, optionalUser };
