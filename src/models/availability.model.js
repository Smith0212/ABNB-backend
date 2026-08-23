const { pool } = require("../config/db");

/**
 * The single definition of "these dates are taken".
 *
 * Two sources block a stay and **they do not use the same interval
 * convention**:
 *
 *   - `bookings.check_out` is EXCLUSIVE. The checkout day is free for the next
 *     guest, so two stays overlap iff
 *     `a.check_in < b.check_out AND a.check_out > b.check_in`.
 *   - `listing_blocked_dates.until_date` is INCLUSIVE. A block of 12th–15th
 *     makes the 15th unavailable, so it has to be converted to an exclusive end
 *     before it can be compared the same way.
 *
 * Four call sites need this: the browse date filter, the quote, the booking
 * insert and the calendar payload. Getting it right in three and wrong in the
 * fourth is worse than getting it wrong consistently — the calendar would offer
 * a date the booking endpoint then refuses. So the predicate is written once,
 * here, and everything imports it.
 */

/**
 * The booking statuses that hold dates.
 *
 * Kept as one exported constant because the same list has to appear in the
 * predicate below *and* in the partial index in sql/schema/004_bookings.sql. If
 * they disagree, the query silently stops using the index — it does not fail,
 * it just gets slow, which is the hardest kind of regression to notice.
 */
const ACTIVE_STATUSES = "('pending', 'confirmed')";

/**
 * SQL that is true when `listingColumn` has nothing blocking [checkIn, checkOut).
 *
 * Takes parameter *positions* rather than values so it can be spliced into a
 * larger parameterised query — dates are never interpolated as text.
 *
 * @param {string} listingColumn e.g. "l.id"
 * @param {number} checkIn  1-based $n position of the check-in date
 * @param {number} checkOut 1-based $n position of the check-out date
 */
const isAvailableSql = (listingColumn, checkIn, checkOut) => `
  NOT EXISTS (
    SELECT 1 FROM bookings b
     WHERE b.listing_id = ${listingColumn}
       AND b.status IN ${ACTIVE_STATUSES}
       AND b.check_in < $${checkOut}
       AND b.check_out > $${checkIn}
  )
  AND NOT EXISTS (
    SELECT 1 FROM listing_blocked_dates d
     WHERE d.listing_id = ${listingColumn}
       AND d.from_date < $${checkOut}
       AND (d.until_date + 1) > $${checkIn}
  )`;

/**
 * Every range blocking this listing from `from` onward, as half-open
 * `[from, to)` intervals — the convention the calendar and the booking path
 * both use. Blocked ranges are converted here so no caller has to remember that
 * they were stored differently.
 *
 * Overlapping ranges are merged, so a host block that abuts a booking arrives as
 * one continuous unavailable stretch rather than two the UI has to reconcile.
 */
async function findUnavailableRanges(listingId, from, client = pool) {
  const { rows } = await client.query(
    `WITH ranges AS (
       SELECT check_in AS from_date, check_out AS to_date
         FROM bookings
        WHERE listing_id = $1 AND status IN ${ACTIVE_STATUSES} AND check_out > $2
       UNION ALL
       -- +1 converts the inclusive stored end to an exclusive one.
       SELECT from_date, (until_date + 1) AS to_date
         FROM listing_blocked_dates
        WHERE listing_id = $1 AND (until_date + 1) > $2
     ),
     ordered AS (
       SELECT from_date, to_date,
              -- A range starts a new group when it begins after the furthest
              -- end seen so far; otherwise it belongs to the current run.
              CASE WHEN from_date > MAX(to_date) OVER (
                     ORDER BY from_date
                     ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                   ) THEN 1 ELSE 0 END AS is_new_group
         FROM ranges
     ),
     grouped AS (
       SELECT from_date, to_date,
              SUM(is_new_group) OVER (ORDER BY from_date) AS grp
         FROM ordered
     )
     SELECT MIN(from_date) AS from_date, MAX(to_date) AS to_date
       FROM grouped
      GROUP BY grp
      ORDER BY 1`,
    [listingId, from]
  );

  return rows.map((r) => ({ from: r.from_date, to: r.to_date }));
}

/** Whether one specific stay is bookable. Used by the quote and the calendar. */
async function isRangeAvailable(listingId, checkIn, checkOut, client = pool) {
  const { rows } = await client.query(
    `SELECT ${isAvailableSql("$1", 2, 3)} AS available`,
    [listingId, checkIn, checkOut]
  );
  return rows[0].available === true;
}

module.exports = { isAvailableSql, findUnavailableRanges, isRangeAvailable, ACTIVE_STATUSES };
