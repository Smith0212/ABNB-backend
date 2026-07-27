const { pool } = require("../config/db");

/**
 * Listing entity — plain functions wrapping parameterized SQL against the
 * shared pool. Row → API field mapping happens here so nothing else in the
 * codebase deals with snake_case columns.
 */

const toApi = (row) =>
  row && {
    id: row.id,
    title: row.title,
    type: row.type,
    capacity: row.capacity,
    rating: Number(row.rating),
    reviewsCount: row.reviews_count,
    price: row.price,
    nights: row.nights,
    guests: row.guests,
    cancellationDate: row.cancellation_date,
    location: row.location,
    description: row.description,
    heroImages: row.hero_images,
    host: row.host,
    coHosts: row.co_hosts,
    highlights: row.highlights,
    sleepingArrangements: row.sleeping_arrangements,
    amenitiesPreview: row.amenities_preview,
    amenityCategories: row.amenity_categories,
    ratingBreakdown: row.rating_breakdown,
    reviewMentions: row.review_mentions,
    neighbourhood: row.neighbourhood,
    thingsToKnow: row.things_to_know,
    // Null until someone generates one. Riding along on the listing document
    // means an existing summary is server-rendered on first paint.
    reviewSummary: row.review_summary ?? null,
    nightlyPrice: Number(row.nightly_price),
    cleaningFee: Number(row.cleaning_fee),
    serviceFeeRate: Number(row.service_fee_rate),
    taxRate: Number(row.tax_rate),
    maxGuests: row.max_guests,
    bookableFrom: row.bookable_from,
    bookableUntil: row.bookable_until,
  };

async function findById(id) {
  const { rows } = await pool.query("SELECT * FROM listings WHERE id = $1", [id]);
  return toApi(rows[0]) ?? null;
}

async function findAll() {
  const { rows } = await pool.query(
    "SELECT id, title, type, location, price, rating, reviews_count FROM listings ORDER BY created_at"
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    type: r.type,
    location: r.location,
    price: r.price,
    rating: Number(r.rating),
    reviewsCount: r.reviews_count,
  }));
}

/**
 * Persist a generated summary. Returns the stored document so the caller
 * reports exactly what landed in the database rather than what it hoped would.
 */
async function updateReviewSummary(id, summary) {
  const { rows } = await pool.query(
    "UPDATE listings SET review_summary = $2 WHERE id = $1 RETURNING review_summary",
    [id, JSON.stringify(summary)]
  );
  return rows[0]?.review_summary ?? null;
}

module.exports = { findById, findAll, updateReviewSummary };
