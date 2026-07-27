const { pool } = require("../config/db");

const toApi = (row) => ({
  id: row.id,
  name: row.name,
  avatar: row.avatar,
  joinedYear: row.joined_year,
  rating: row.rating,
  date: row.date_label,
  review: row.body,
});

/**
 * `date_label` is display text ("2 weeks ago"), not a date, so it can't be
 * ordered on. Reviews are seeded newest-first, so `id` is the recency proxy.
 */
const ORDER_BY = {
  recent: "id ASC",
  oldest: "id DESC",
  highest: "rating DESC, id ASC",
  lowest: "rating ASC, id ASC",
};

/** All reviews for a listing — used when assembling the listing document. */
async function findByListingId(listingId) {
  const { rows } = await pool.query(
    "SELECT * FROM reviews WHERE listing_id = $1 ORDER BY id",
    [listingId]
  );
  return rows.map(toApi);
}

/**
 * Paginated / sorted / keyword-filtered reviews.
 *
 * `keywords` narrows to reviews whose body mentions any of them, which is how
 * the UI's mention chips ("Comfort 6", "Hot tub 5") filter the list. An empty
 * array means "no filter" rather than "match nothing".
 */
async function search(listingId, { keywords = [], sort = "recent", limit, offset }) {
  const filter = keywords.length > 0;
  const where = `listing_id = $1${
    filter ? " AND body ILIKE ANY (SELECT '%' || k || '%' FROM unnest($2::text[]) AS k)" : ""
  }`;
  const params = filter ? [listingId, keywords] : [listingId];

  const { rows: countRows } = await pool.query(
    `SELECT count(*)::int AS total FROM reviews WHERE ${where}`,
    params
  );

  const { rows } = await pool.query(
    `SELECT * FROM reviews WHERE ${where}
      ORDER BY ${ORDER_BY[sort] ?? ORDER_BY.recent}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  return { total: countRows[0].total, reviews: rows.map(toApi) };
}

/**
 * The N most recent reviews, trimmed to what a summary actually needs.
 *
 * Same recency proxy as ORDER_BY.recent above — reviews are seeded
 * newest-first, so ascending `id` is newest-first.
 */
async function findLatestForSummary(listingId, limit) {
  const { rows } = await pool.query(
    "SELECT rating, body FROM reviews WHERE listing_id = $1 ORDER BY id ASC LIMIT $2",
    [listingId, limit]
  );
  return rows.map((row) => ({ rating: row.rating, body: row.body }));
}

/** Match counts per mention chip, so the UI can show counts that track the data. */
async function countByKeywords(listingId, keywordsByLabel) {
  const entries = Object.entries(keywordsByLabel);
  const results = await Promise.all(
    entries.map(([, keywords]) =>
      pool.query(
        `SELECT count(*)::int AS total FROM reviews
          WHERE listing_id = $1
            AND body ILIKE ANY (SELECT '%' || k || '%' FROM unnest($2::text[]) AS k)`,
        [listingId, keywords]
      )
    )
  );
  return Object.fromEntries(
    entries.map(([label], i) => [label, results[i].rows[0].total])
  );
}

module.exports = {
  findByListingId,
  search,
  findLatestForSummary,
  countByKeywords,
  SORTS: Object.keys(ORDER_BY),
};
