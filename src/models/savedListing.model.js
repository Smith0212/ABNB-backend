const { pool } = require("../config/db");

/**
 * The wishlist.
 *
 * Both writes are idempotent by construction — `ON CONFLICT DO NOTHING` and a
 * DELETE that matches nothing. The client sends the state it wants rather than
 * "flip it", so a double-tap on the heart, or a request the browser retried,
 * cannot leave the UI and the database disagreeing about whether it is saved.
 */

async function save(userId, listingId) {
  await pool.query(
    `INSERT INTO saved_listings (user_id, listing_id)
     VALUES ($1, $2)
     ON CONFLICT (user_id, listing_id) DO NOTHING`,
    [userId, listingId]
  );
  return true;
}

async function unsave(userId, listingId) {
  await pool.query(
    "DELETE FROM saved_listings WHERE user_id = $1 AND listing_id = $2",
    [userId, listingId]
  );
  return false;
}

/** The user's saved listings as cards, newest save first. */
async function findByUserId(userId, { limit, offset }) {
  const { rows: countRows } = await pool.query(
    "SELECT count(*)::int AS total FROM saved_listings WHERE user_id = $1",
    [userId]
  );

  const { rows } = await pool.query(
    `SELECT l.uuid, l.slug, l.title, l.city, l.country, l.price_per_night, l.currency,
            l.rating, l.reviews_count, l.is_guest_favorite,
            cover.url AS image_url,
            s.created_at AS saved_at,
            TRUE AS is_saved
       FROM saved_listings s
       JOIN listings l ON l.id = s.listing_id
       -- LATERAL, not a join to listing_images: a plain join would return one
       -- row per photo and multiply every card by ~40.
       LEFT JOIN LATERAL (
         SELECT url FROM listing_images
          WHERE listing_id = l.id AND is_cover
          LIMIT 1
       ) cover ON TRUE
      WHERE s.user_id = $1 AND l.status = 'published'
      ORDER BY s.created_at DESC, l.id ASC
      LIMIT $2 OFFSET $3`,
    [userId, limit, offset]
  );

  return { total: countRows[0].total, rows };
}

module.exports = { save, unsave, findByUserId };
