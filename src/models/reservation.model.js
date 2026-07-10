const { pool } = require("../config/db");

/**
 * Reservation entity.
 *
 * Date semantics throughout: a stay occupies the half-open interval
 * [check_in, check_out) — the checkout day is free for the next guest, so
 * two stays overlap iff `a.check_in < b.check_out AND b.check_in < a.check_out`.
 * Blocked ranges, by contrast, are stored inclusive on both ends.
 */

const toApi = (row) =>
  row && {
    id: row.id,
    listingId: row.listing_id,
    userId: row.user_id,
    checkIn: row.check_in,
    checkOut: row.check_out,
    guests: row.guests,
    nights: row.nights,
    status: row.status,
    subtotal: Number(row.subtotal),
    cleaning: Number(row.cleaning),
    serviceFee: Number(row.service_fee),
    taxes: Number(row.taxes),
    total: Number(row.total),
    createdAt: row.created_at,
  };

/** Confirmed stays overlapping [checkIn, checkOut), for availability + conflict checks. */
async function findOverlapping(listingId, checkIn, checkOut, client = pool) {
  const { rows } = await client.query(
    `SELECT * FROM reservations
      WHERE listing_id = $1
        AND status = 'confirmed'
        AND check_in < $3
        AND check_out > $2
      ORDER BY check_in`,
    [listingId, checkIn, checkOut]
  );
  return rows.map(toApi);
}

/** Every confirmed stay ending on/after `from` — feeds the calendar's booked ranges. */
async function findBookedRanges(listingId, from) {
  const { rows } = await pool.query(
    `SELECT check_in, check_out FROM reservations
      WHERE listing_id = $1 AND status = 'confirmed' AND check_out > $2
      ORDER BY check_in`,
    [listingId, from]
  );
  return rows.map((r) => ({ from: r.check_in, until: r.check_out }));
}

async function findById(id) {
  const { rows } = await pool.query("SELECT * FROM reservations WHERE id = $1", [id]);
  return toApi(rows[0]) ?? null;
}

async function findByUserId(userId) {
  const { rows } = await pool.query(
    "SELECT * FROM reservations WHERE user_id = $1 ORDER BY created_at DESC",
    [userId]
  );
  return rows.map(toApi);
}

/**
 * Creates a reservation, re-checking for conflicts inside the transaction.
 *
 * The listing row is locked FOR UPDATE first so two concurrent requests for
 * the same dates serialize: the second one sees the first one's row and the
 * `onConflict` callback rejects it. Without the lock both could pass the
 * overlap check before either INSERT lands.
 */
async function createChecked({ listingId, userId, quote, guests }, onConflict) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT 1 FROM listings WHERE id = $1 FOR UPDATE", [listingId]);

    const clashes = await findOverlapping(listingId, quote.checkIn, quote.checkOut, client);
    if (clashes.length > 0) {
      await client.query("ROLLBACK");
      return onConflict(clashes);
    }

    const { rows } = await client.query(
      `INSERT INTO reservations
         (listing_id, user_id, check_in, check_out, guests, nights,
          subtotal, cleaning, service_fee, taxes, total)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [
        listingId,
        userId,
        quote.checkIn,
        quote.checkOut,
        guests,
        quote.nights,
        quote.subtotal,
        quote.cleaning,
        quote.serviceFee,
        quote.taxes,
        quote.total,
      ]
    );
    await client.query("COMMIT");
    return toApi(rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function cancel(id, userId) {
  const { rows } = await pool.query(
    `UPDATE reservations SET status = 'cancelled'
      WHERE id = $1 AND user_id = $2 AND status = 'confirmed'
      RETURNING *`,
    [id, userId]
  );
  return toApi(rows[0]) ?? null;
}

module.exports = {
  findById,
  findByUserId,
  findOverlapping,
  findBookedRanges,
  createChecked,
  cancel,
};
