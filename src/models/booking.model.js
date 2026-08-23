const { pool } = require("../config/db");
const { isAvailableSql } = require("./availability.model");

/**
 * Booking entity. (Was `reservation.model` — the table is `bookings` now.)
 *
 * Date semantics: a stay occupies the half-open interval [check_in, check_out)
 * — the checkout day is free for the next guest. Blocked ranges are stored
 * inclusive instead; availability.model owns that conversion so nothing here
 * has to remember it.
 *
 * Bookings are addressed externally by `uuid`. The BIGSERIAL `id` is a foreign
 * key and an ordering aid, never something a client sends.
 */

const toApi = (row) =>
  row && {
    id: row.uuid,
    reference: row.reference,
    listingId: row.listing_uuid ?? null,
    checkIn: row.check_in,
    checkOut: row.check_out,
    guests: row.guests,
    adults: row.adults,
    children: row.children,
    infants: row.infants,
    pets: row.pets,
    nights: row.nights,
    status: row.status,
    messageToHost: row.message_to_host ?? null,
    cancelledAt: row.cancelled_at,
    /**
     * The breakdown frozen at booking time. Read from the booking row, never
     * recomputed from the listing — the listing's price may have changed since,
     * and a stay somebody already paid for must not silently reprice.
     */
    breakdown: {
      nightlyPrice: Number(row.nightly_rate),
      nights: row.nights,
      subtotal: Number(row.accommodation_total),
      cleaning: Number(row.cleaning_fee),
      serviceFee: Number(row.service_fee),
      taxes: Number(row.taxes),
      total: Number(row.total_amount),
      currency: row.currency,
    },
    // Flattened alongside the breakdown so callers reading `booking.total`
    // keep working.
    subtotal: Number(row.accommodation_total),
    cleaning: Number(row.cleaning_fee),
    serviceFee: Number(row.service_fee),
    taxes: Number(row.taxes),
    total: Number(row.total_amount),
    currency: row.currency,
    createdAt: row.created_at,
    // Present when the row was joined against its listing, for the trips list.
    listing: row.listing_title
      ? {
          id: row.listing_uuid,
          slug: row.listing_slug,
          title: row.listing_title,
          imageUrl: row.listing_image,
          city: row.listing_city,
          country: row.listing_country,
        }
      : undefined,
  };

/**
 * The listing a trip card needs. LATERAL for the cover image, for the same
 * reason browse uses it — a plain join would multiply the booking by its
 * listing's photo count.
 */
const LISTING_JOIN = `
  LEFT JOIN listings l ON l.id = b.listing_id
  LEFT JOIN LATERAL (
    SELECT url FROM listing_images
     WHERE listing_id = l.id AND is_cover
     LIMIT 1
  ) cover ON TRUE`;

const LISTING_COLUMNS = `
  l.uuid AS listing_uuid, l.slug AS listing_slug, l.title AS listing_title,
  l.city AS listing_city, l.country AS listing_country, cover.url AS listing_image`;

/**
 * Creates a booking, re-checking availability inside the transaction.
 *
 * The listing row is locked FOR UPDATE first so two concurrent requests for the
 * same dates serialise: the second one waits, then sees the first one's row and
 * is rejected. Without the lock both could pass the availability check before
 * either INSERT lands, and the property would be double-booked.
 *
 * The critical detail is that **the conflict check is re-run inside the
 * transaction, after the lock**. Checking before the lock proves nothing — that
 * is exactly the check both requests already passed.
 *
 * Beneath this sits `bookings_no_overlap`, an exclusion constraint that cannot
 * be bypassed by a future code path that forgets to take the lock. Its violation
 * is caught here and reported the same way, so the two guards produce one
 * behaviour.
 *
 * @returns the booking, or null when the dates were taken in the meantime.
 */
async function createChecked({
  listingId,
  userId,
  checkIn,
  checkOut,
  adults,
  children,
  infants,
  pets,
  messageToHost,
  breakdown,
}) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT 1 FROM listings WHERE id = $1 FOR UPDATE", [listingId]);

    // The same predicate the browse filter and the quote used — one definition,
    // so the calendar can never offer a night this refuses.
    const { rows: check } = await client.query(
      `SELECT ${isAvailableSql("$1", 2, 3)} AS available`,
      [listingId, checkIn, checkOut]
    );
    if (check[0].available !== true) {
      await client.query("ROLLBACK");
      return null;
    }

    const { rows } = await client.query(
      `INSERT INTO bookings
         (listing_id, user_id, check_in, check_out, nights, guests, adults, children,
          infants, pets, nightly_rate, accommodation_total, cleaning_fee, service_fee,
          taxes, total_amount, currency, message_to_host)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING *`,
      [
        listingId,
        userId,
        checkIn,
        checkOut,
        breakdown.nights,
        // Written by the server, never taken from the client. The CHECK
        // constraint holds it equal to adults + children.
        adults + children,
        adults,
        children,
        infants,
        pets,
        breakdown.nightlyPrice,
        breakdown.subtotal,
        breakdown.cleaning,
        breakdown.serviceFee,
        breakdown.taxes,
        breakdown.total,
        breakdown.currency,
        messageToHost,
      ]
    );
    await client.query("COMMIT");
    return toApi(rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    /**
     * 23P01 is exclusion_violation: the constraint caught an overlap the lock
     * should have prevented. Reported as "lost the race" rather than raised,
     * because that is what it means to the guest either way.
     */
    if (err.code === "23P01") return null;
    throw err;
  } finally {
    client.release();
  }
}

async function findByUuid(uuid, userId) {
  const { rows } = await pool.query(
    `SELECT b.*, ${LISTING_COLUMNS}
       FROM bookings b ${LISTING_JOIN}
      WHERE b.uuid = $1 AND b.user_id = $2`,
    [uuid, userId]
  );
  return toApi(rows[0]) ?? null;
}

async function findByUserId(userId, { limit, offset }) {
  const { rows: countRows } = await pool.query(
    "SELECT count(*)::int AS total FROM bookings WHERE user_id = $1",
    [userId]
  );

  const { rows } = await pool.query(
    `SELECT b.*, ${LISTING_COLUMNS}
       FROM bookings b ${LISTING_JOIN}
      WHERE b.user_id = $1
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT $2 OFFSET $3`,
    [userId, limit, offset]
  );

  return { total: countRows[0].total, bookings: rows.map(toApi) };
}

/**
 * Cancel. Scoped to the cancellable statuses in the UPDATE itself, so a second
 * request changes nothing and reports it — rather than re-stamping
 * `cancelled_at` and quietly reporting success twice.
 */
async function cancel(uuid, userId) {
  const { rows } = await pool.query(
    `UPDATE bookings
        SET status = 'cancelled', cancelled_at = now(), updated_at = now()
      WHERE uuid = $1 AND user_id = $2 AND status IN ('pending', 'confirmed')
      RETURNING *`,
    [uuid, userId]
  );
  return toApi(rows[0]) ?? null;
}

/** Active stays overlapping [checkIn, checkOut) — used by diagnostics. */
async function findOverlapping(listingId, checkIn, checkOut, client = pool) {
  const { rows } = await client.query(
    `SELECT * FROM bookings
      WHERE listing_id = $1 AND status IN ('pending', 'confirmed')
        AND check_in < $3 AND check_out > $2
      ORDER BY check_in`,
    [listingId, checkIn, checkOut]
  );
  return rows.map(toApi);
}

/**
 * Whether this guest has actually stayed here — the gate on writing a review.
 *
 * A completed stay, or a confirmed one whose checkout has passed. Wall-clock
 * rather than a `completed` status, because nothing sweeps bookings into that
 * status yet and a review gate that waits for a cron job that does not exist
 * would refuse every legitimate reviewer.
 */
async function hasCompletedStay(listingId, userId) {
  const { rows } = await pool.query(
    `SELECT id FROM bookings
      WHERE listing_id = $1 AND user_id = $2
        AND (status = 'completed' OR (status = 'confirmed' AND check_out <= CURRENT_DATE))
      ORDER BY check_out DESC
      LIMIT 1`,
    [listingId, userId]
  );
  return rows[0]?.id ?? null;
}

module.exports = {
  createChecked,
  findByUuid,
  findByUserId,
  cancel,
  findOverlapping,
  hasCompletedStay,
};
