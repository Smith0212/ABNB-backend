const { pool } = require("../config/db");

/**
 * User entity. `toApi` deliberately omits password_hash — callers that need
 * it for verification use findByEmailWithHash and never pass the row onward.
 */

const toApi = (row) =>
  row && {
    id: row.id,
    email: row.email,
    name: row.name,
    createdAt: row.created_at,
  };

async function findById(id) {
  const { rows } = await pool.query("SELECT * FROM users WHERE id = $1", [id]);
  return toApi(rows[0]) ?? null;
}

async function findByEmailWithHash(email) {
  const { rows } = await pool.query(
    "SELECT * FROM users WHERE lower(email) = lower($1)",
    [email]
  );
  const row = rows[0];
  return row ? { ...toApi(row), passwordHash: row.password_hash } : null;
}

async function create({ email, name, passwordHash }) {
  const { rows } = await pool.query(
    `INSERT INTO users (email, name, password_hash)
     VALUES (lower($1), $2, $3)
     RETURNING *`,
    [email, name, passwordHash]
  );
  return toApi(rows[0]);
}

module.exports = { findById, findByEmailWithHash, create };
