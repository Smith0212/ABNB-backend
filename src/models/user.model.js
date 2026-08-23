const { pool } = require("../config/db");

/**
 * User entity.
 *
 * `toApi` is the only shape that ever leaves this module, and it omits
 * `password_hash` by construction rather than by remembering to delete it.
 * The one caller that needs the hash asks for it explicitly and never passes
 * the row onward.
 *
 * The internal serial `id` also stays in: it is the foreign key every other
 * table uses. `uuid` is what the API exposes.
 */

/**
 * The stored name is split into `first_name` / `last_name`; the API exposes one
 * `name`, because that is what every surface renders — the header avatar, the
 * greeting, a review byline.
 *
 * The split is still worth having. "Dear Priya" in a password-reset email needs
 * the given name on its own, and reassembling one from a single column means
 * splitting on a space and being wrong about every name that has two.
 */
const fullName = (row) => [row.first_name, row.last_name].filter(Boolean).join(" ");

const toApi = (row) =>
  row && {
    id: row.id,
    uuid: row.uuid,
    email: row.email,
    name: fullName(row),
    firstName: row.first_name,
    lastName: row.last_name ?? null,
    phone: row.phone ?? null,
    avatarUrl: row.avatar_url ?? null,
    dateOfBirth: row.date_of_birth ?? null,
    isEmailVerified: row.is_email_verified,
    status: row.status,
    lastLoginAt: row.last_login_at ?? null,
    createdAt: row.created_at,
  };

/** What a client is allowed to see about itself. Never the internal id. */
const toPublic = (user) =>
  user && {
    id: user.uuid,
    email: user.email,
    name: user.name,
    firstName: user.firstName,
    lastName: user.lastName,
    phone: user.phone,
    avatarUrl: user.avatarUrl,
    dateOfBirth: user.dateOfBirth,
    isEmailVerified: user.isEmailVerified,
    createdAt: user.createdAt,
  };

async function findById(id, client = pool) {
  const { rows } = await client.query("SELECT * FROM users WHERE id = $1", [id]);
  return toApi(rows[0]) ?? null;
}

async function findByEmail(email, client = pool) {
  const { rows } = await client.query(
    "SELECT * FROM users WHERE lower(email) = lower($1)",
    [email]
  );
  return toApi(rows[0]) ?? null;
}

/** The only path that surfaces the hash — for bcrypt comparison, nothing else. */
async function findByEmailWithHash(email, client = pool) {
  const { rows } = await client.query(
    "SELECT * FROM users WHERE lower(email) = lower($1)",
    [email]
  );
  const row = rows[0];
  return row ? { ...toApi(row), passwordHash: row.password_hash } : null;
}

async function findByIdWithHash(id, client = pool) {
  const { rows } = await client.query("SELECT * FROM users WHERE id = $1", [id]);
  const row = rows[0];
  return row ? { ...toApi(row), passwordHash: row.password_hash } : null;
}

/**
 * Signup collects one "name" field, so it is split here rather than asking for
 * two. First token is the given name, everything after it the family name —
 * which handles "Aman Dev Pahwa" the way the person would write it themselves,
 * and degrades to first-name-only for a single token rather than inventing a
 * blank surname.
 */
function splitName(name) {
  const parts = String(name).trim().split(/\s+/);
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") || null };
}

async function create(
  { email, name, firstName, lastName, passwordHash, phone = null, dateOfBirth = null },
  client = pool
) {
  const split = firstName ? { firstName, lastName: lastName ?? null } : splitName(name);

  const { rows } = await client.query(
    `INSERT INTO users (email, first_name, last_name, password_hash, phone, date_of_birth)
     VALUES (lower($1), $2, $3, $4, $5, $6)
     RETURNING *`,
    [email, split.firstName, split.lastName, passwordHash, phone, dateOfBirth]
  );
  return toApi(rows[0]);
}

async function markEmailVerified(id, client = pool) {
  const { rows } = await client.query(
    `UPDATE users SET is_email_verified = TRUE, updated_at = now()
      WHERE id = $1 AND is_email_verified = FALSE
      RETURNING *`,
    [id]
  );
  return toApi(rows[0]) ?? null;
}

async function updatePassword(id, passwordHash, client = pool) {
  const { rows } = await client.query(
    "UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1 RETURNING *",
    [id, passwordHash]
  );
  return toApi(rows[0]) ?? null;
}

/** Profile edits from the account page. Only the fields the form owns. */
async function updateProfile(id, { name, phone, avatarUrl, dateOfBirth }, client = pool) {
  const split = name === undefined ? null : splitName(name);
  const { rows } = await client.query(
    `UPDATE users SET
       first_name    = COALESCE($2, first_name),
       last_name     = CASE WHEN $2::text IS NULL THEN last_name ELSE $3 END,
       phone         = COALESCE($4, phone),
       avatar_url    = COALESCE($5, avatar_url),
       date_of_birth = COALESCE($6, date_of_birth),
       updated_at    = now()
     WHERE id = $1
     RETURNING *`,
    [id, split?.firstName ?? null, split?.lastName ?? null,
     phone ?? null, avatarUrl ?? null, dateOfBirth ?? null]
  );
  return toApi(rows[0]) ?? null;
}

async function touchLastLogin(id, client = pool) {
  await client.query("UPDATE users SET last_login_at = now() WHERE id = $1", [id]);
}

module.exports = {
  toPublic,
  findById,
  findByEmail,
  findByEmailWithHash,
  findByIdWithHash,
  create,
  markEmailVerified,
  updatePassword,
  updateProfile,
  splitName,
  touchLastLogin,
};
