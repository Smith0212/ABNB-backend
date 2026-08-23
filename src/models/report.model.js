const { pool } = require("../config/db");

/** Listing reports and the reason catalogue behind them. */

const toReason = (row) => ({
  code: row.code,
  label: row.label,
  description: row.description,
});

async function findActiveReasons() {
  const { rows } = await pool.query(
    `SELECT code, label, description FROM report_reasons
      WHERE is_active = TRUE
      ORDER BY position, id`
  );
  return rows.map(toReason);
}

async function findReasonByCode(code) {
  const { rows } = await pool.query(
    "SELECT * FROM report_reasons WHERE code = $1 AND is_active = TRUE",
    [code]
  );
  return rows[0] ?? null;
}

/** Whether this user already has an unresolved report on this listing. */
async function hasOpenReport(listingId, userId) {
  if (!userId) return false;
  const { rows } = await pool.query(
    `SELECT 1 FROM listing_reports
      WHERE listing_id = $1 AND user_id = $2 AND status = 'open'`,
    [listingId, userId]
  );
  return rows.length > 0;
}

async function create({ listingId, userId, reasonId, details, contactEmail }) {
  const { rows } = await pool.query(
    `INSERT INTO listing_reports
       (listing_id, user_id, reason_id, details, contact_email)
     VALUES ($1,$2,$3,$4,$5)
     RETURNING uuid, status, created_at`,
    [listingId, userId, reasonId, details, contactEmail]
  );
  const row = rows[0];
  return { id: row.uuid, status: row.status, createdAt: row.created_at };
}

module.exports = { findActiveReasons, findReasonByCode, hasOpenReport, create };
