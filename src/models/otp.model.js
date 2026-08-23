const { pool } = require("../config/db");
const { OTP } = require("../config/constants");

/**
 * One-time codes for password reset and email verification.
 *
 * Both purposes share this table and every query in it; they differ only by
 * the `purpose` column. Two near-identical implementations would inevitably
 * drift — one gaining an attempt cap the other lacked.
 *
 * Only hashes are stored: `code_hash` for the six digits, `reset_token_hash`
 * for the token minted once the code has been verified.
 */

const toApi = (row) =>
  row && {
    id: row.id,
    userId: row.user_id,
    email: row.email,
    codeHash: row.code_hash,
    purpose: row.purpose,
    attempts: row.attempts,
    expiresAt: row.expires_at,
    verifiedAt: row.verified_at,
    consumedAt: row.consumed_at,
    createdAt: row.created_at,
  };

/**
 * Retire any outstanding code for this user and purpose, then issue one.
 *
 * Retiring first is what makes "the code in the newest email" unambiguous. If
 * old codes stayed live, a user who pressed resend three times would hold
 * three working codes, and the attempt cap — which is per row — would be
 * three times weaker than it reads.
 */
async function issue({ userId, email, codeHash, purpose, expiresAt }, client = pool) {
  await client.query(
    `UPDATE otp_codes SET consumed_at = now()
      WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`,
    [userId, purpose]
  );

  const { rows } = await client.query(
    `INSERT INTO otp_codes (user_id, email, code_hash, purpose, expires_at)
     VALUES ($1,$2,$3,$4,$5)
     RETURNING *`,
    [userId, email, codeHash, purpose, expiresAt]
  );
  return toApi(rows[0]);
}

/** The outstanding code for a user and purpose, expired or not. */
async function findActive(userId, purpose, client = pool) {
  const { rows } = await client.query(
    `SELECT * FROM otp_codes
      WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL
      ORDER BY created_at DESC
      LIMIT 1`,
    [userId, purpose]
  );
  return toApi(rows[0]) ?? null;
}

/**
 * How long until another code may be issued, in seconds. Zero means now.
 *
 * Read from the most recent row for the purpose regardless of whether it was
 * consumed — otherwise consuming a code would reset the cooldown and the
 * limit could be sidestepped by verifying and re-requesting in a loop.
 */
async function cooldownRemaining(userId, purpose, client = pool) {
  const { rows } = await client.query(
    `SELECT GREATEST(0, $3 - EXTRACT(EPOCH FROM (now() - created_at)))::int AS remaining
       FROM otp_codes
      WHERE user_id = $1 AND purpose = $2
      ORDER BY created_at DESC
      LIMIT 1`,
    [userId, purpose, OTP.RESEND_COOLDOWN_SECONDS]
  );
  return rows[0]?.remaining ?? 0;
}

/** A wrong guess. Counted on the row, so the cap survives a restart. */
async function recordFailedAttempt(id, client = pool) {
  const { rows } = await client.query(
    "UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts",
    [id]
  );
  return rows[0]?.attempts ?? 0;
}

/**
 * Mark a code verified and attach the reset token that now stands in for it.
 * The code itself stays unconsumed until the password is actually written.
 */
async function attachResetToken(id, resetTokenHash, client = pool) {
  const { rows } = await client.query(
    `UPDATE otp_codes SET verified_at = now(), reset_token_hash = $2
      WHERE id = $1
      RETURNING *`,
    [id, resetTokenHash]
  );
  return toApi(rows[0]);
}

/**
 * The row behind a reset token, if it is still usable.
 *
 * Every condition is in the WHERE clause rather than checked afterwards, so
 * there is no window between reading the row and deciding it was valid.
 */
async function findByResetToken(resetTokenHash, client = pool) {
  const { rows } = await client.query(
    `SELECT * FROM otp_codes
      WHERE reset_token_hash = $1
        AND consumed_at IS NULL
        AND verified_at IS NOT NULL
        AND verified_at > now() - ($2 * INTERVAL '1 second')`,
    [resetTokenHash, OTP.RESET_TOKEN_TTL_SECONDS]
  );
  return toApi(rows[0]) ?? null;
}

/**
 * Burn the code. Returns false if something else already did — which is what
 * makes a reset token single-use even if two requests arrive together.
 */
async function consume(id, client = pool) {
  const { rowCount } = await client.query(
    "UPDATE otp_codes SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL",
    [id]
  );
  return rowCount > 0;
}

module.exports = {
  issue,
  findActive,
  cooldownRemaining,
  recordFailedAttempt,
  attachResetToken,
  findByResetToken,
  consume,
};
