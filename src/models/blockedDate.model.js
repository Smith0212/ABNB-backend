const { pool } = require("../config/db");

/** Host-blocked ranges, inclusive on both ends (unlike reservations). */

const toApi = (row) => ({
  from: row.from_date,
  until: row.until_date,
  reason: row.reason,
});

async function findByListingId(listingId, from) {
  const { rows } = await pool.query(
    `SELECT * FROM listing_blocked_dates
      WHERE listing_id = $1 AND until_date >= $2
      ORDER BY from_date`,
    [listingId, from]
  );
  return rows.map(toApi);
}

/** Any blocked range touching a night in [checkIn, checkOut). */
async function findConflicting(listingId, checkIn, checkOut) {
  const { rows } = await pool.query(
    `SELECT * FROM listing_blocked_dates
      WHERE listing_id = $1 AND from_date < $3 AND until_date >= $2
      ORDER BY from_date`,
    [listingId, checkIn, checkOut]
  );
  return rows.map(toApi);
}

module.exports = { findByListingId, findConflicting };
