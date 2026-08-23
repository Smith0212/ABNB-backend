const { pool } = require("../config/db");

/**
 * Issued tokens.
 *
 * A JWT is self-contained and therefore un-revocable on its own — once signed,
 * it is valid until it expires no matter what the user does. This table is
 * what makes revocation possible: a token is accepted only while its row is
 * live, so logging out, refreshing, or resetting a password can all invalidate
 * credentials that are otherwise perfectly well-formed.
 *
 * Only the SHA-256 of each token is stored. See utils/tokens.js.
 */

const toApi = (row) =>
  row && {
    id: row.id,
    userId: row.user_id,
    tokenType: row.token_type,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };

async function create(
  { userId, tokenHash, tokenType, expiresAt, userAgent, ipAddress },
  client = pool
) {
  const { rows } = await client.query(
    `INSERT INTO user_sessions
       (user_id, token_hash, token_type, expires_at, user_agent, ip_address)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING *`,
    [
      userId,
      tokenHash,
      tokenType,
      expiresAt,
      // Columns are TEXT, but a crafted header could be enormous; truncate
      // rather than storing whatever arrives.
      userAgent ? String(userAgent).slice(0, 255) : null,
      ipAddress ? String(ipAddress).slice(0, 64) : null,
    ]
  );
  return toApi(rows[0]);
}

/**
 * The live session behind a token, or null.
 *
 * "Live" means present, not revoked, and not past its own expiry. The expiry
 * is checked here as well as in the JWT because the two can disagree: a
 * session row outlives a token whose signature has expired, and a token can
 * outlive a row that was revoked a second after it was minted.
 */
async function findLive(tokenHash, client = pool) {
  const { rows } = await client.query(
    `SELECT * FROM user_sessions
      WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [tokenHash]
  );
  return toApi(rows[0]) ?? null;
}

/** Revoke one session. Returns false when it was already revoked or absent. */
async function revoke(tokenHash, client = pool) {
  const { rowCount } = await client.query(
    `UPDATE user_sessions SET revoked_at = now()
      WHERE token_hash = $1 AND revoked_at IS NULL`,
    [tokenHash]
  );
  return rowCount > 0;
}

/**
 * Revoke every live session for a user — "sign out everywhere".
 *
 * This is what makes a password reset meaningful: without it, whoever was
 * using the stolen password keeps a valid access token for up to an hour and
 * a refresh token for a month after the owner locks them out.
 */
async function revokeAllForUser(userId, client = pool) {
  const { rowCount } = await client.query(
    `UPDATE user_sessions SET revoked_at = now()
      WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId]
  );
  return rowCount;
}

/**
 * Drop rows that expired more than a day ago.
 *
 * Revoked and expired sessions are never read again, but they accumulate
 * forever — one row per sign-in per device. The day of slack keeps recently
 * expired rows around long enough to be diagnosable.
 */
async function pruneExpired(client = pool) {
  const { rowCount } = await client.query(
    "DELETE FROM user_sessions WHERE expires_at < now() - INTERVAL '1 day'"
  );
  return rowCount;
}

module.exports = { create, findLive, revoke, revokeAllForUser, pruneExpired };
