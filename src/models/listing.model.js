const { pool } = require("../config/db");
const { isAvailableSql } = require("./availability.model");
const { LISTINGS } = require("../config/constants");

/**
 * Listing entity — parameterised SQL against the shared pool, plus the row →
 * API mapping, so nothing else in the codebase deals with snake_case columns.
 *
 * This model owns only the `listings` row itself. The child tables that used to
 * be JSONB columns on it live in listingContent.model; the host lives in
 * host.model. `listing.service` is what assembles the three into the document
 * the frontend receives.
 */

/* ------------------------------------------------------------- presentation */

const plural = (n, word) => `${n} ${word}${Number(n) === 1 ? "" : "s"}`;

/**
 * The display strings the page prints verbatim.
 *
 * These used to be stored columns — `type`, `capacity`, `location`, `guests`.
 * They are derived now, because a stored "3 guests · 1 bedroom" that disagrees
 * with `max_guests = 4` is a bug with no source of truth to arbitrate it. Derive
 * them and the two cannot drift: there is only one copy, and it is the columns.
 */
function presentation(row) {
  const bathrooms = Number(row.bathrooms);
  return {
    // "Entire villa in Candolim, India" — authored, because the phrasing varies
    // ("Entire loft", "Private room in a flat") in ways a template gets wrong.
    type: row.headline ?? `${row.room_type} in ${row.city}, ${row.country}`,
    capacity: [
      plural(row.max_guests, "guest"),
      plural(row.bedrooms, "bedroom"),
      plural(row.beds, "bed"),
      // "1.5 bathrooms" — the half-bath is real, so it is not rounded away.
      `${bathrooms % 1 === 0 ? bathrooms.toFixed(0) : bathrooms} ${
        bathrooms === 1 ? "bathroom" : "bathrooms"
      }`,
    ].join(" · "),
    guests: plural(row.max_guests, "guest"),
    location: [row.city, row.region, row.country].filter(Boolean).join(", "),
    /**
     * The headline price, quoted for a representative stay.
     *
     * The page shows "₹28,499 for 5 nights", so the figure needs a night count
     * to be a total of. It is a presentation default, not a booking: the real
     * quote comes from `GET /listings/:id/quote` with the guest's own dates and
     * is computed from `price_per_night` alone.
     */
    nights: LISTINGS.DISPLAY_NIGHTS,
    price: Math.round(Number(row.price_per_night) * LISTINGS.DISPLAY_NIGHTS),
  };
}

/**
 * `uuid` is the identifier that leaves this module as `id`.
 *
 * The BIGSERIAL `id` stays internal — it is a foreign key and an ordering aid,
 * never something a client sends or sees. An enumerable id lets anyone walk the
 * catalogue (and, on other resources, other people's rows) by counting.
 */
const toApi = (row) =>
  row && {
    id: row.uuid,
    slug: row.slug,
    title: row.title,
    ...presentation(row),

    rating: Number(row.rating),
    reviewsCount: row.reviews_count,
    description: row.description,
    cancellationDate: row.cancellation_date,
    neighbourhood: { intro: row.neighbourhood, more: row.neighbourhood_more },

    // Pricing inputs. The quote is computed from exactly these four.
    nightlyPrice: Number(row.price_per_night),
    cleaningFee: Number(row.cleaning_fee),
    serviceFeeRate: Number(row.service_fee_rate),
    taxRate: Number(row.tax_rate),
    currency: row.currency,

    maxGuests: row.max_guests,
    bedrooms: row.bedrooms,
    beds: row.beds,
    bathrooms: Number(row.bathrooms),
    propertyType: row.property_type,
    roomType: row.room_type,

    bookableFrom: row.bookable_from,
    bookableUntil: row.bookable_until,
    minimumNights: row.minimum_nights,
    maximumNights: row.maximum_nights,
    checkInWindow: row.check_in_window,
    checkOutTime: row.check_out_time,

    city: row.city,
    region: row.region,
    country: row.country,
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude),

    status: row.status,
    isGuestFavorite: row.is_guest_favorite,
    // Null until someone generates one. Riding along on the listing document
    // means an existing summary is server-rendered on first paint.
    reviewSummary: row.review_summary ?? null,

    // Internal, stripped by listing.service before the document is returned.
    // Nothing outside the models should ever see a numeric listing id.
    _id: row.id,
    _hostId: row.host_id,
  };

/**
 * The browse/nearby card. Scalars and one image — a page of 12 cards never
 * loads twelve full amenity lists.
 */
const toCard = (row) => ({
  id: row.uuid,
  slug: row.slug,
  title: row.title,
  imageUrl: row.image_url,
  location: { city: row.city, country: row.country },
  nightlyPrice: Number(row.price_per_night),
  currency: row.currency,
  rating: Number(row.rating),
  reviewsCount: row.reviews_count,
  isGuestFavorite: row.is_guest_favorite,
  isSaved: row.is_saved ?? false,
});

/**
 * The cover photo, as a LATERAL subquery rather than a join.
 *
 * A plain join to `listing_images` would multiply each listing by its photo
 * count and need a DISTINCT or a GROUP BY to undo — which would also break the
 * `count(*)` the pager relies on. LATERAL ... LIMIT 1 fetches exactly one row
 * per listing, and the partial unique index on `is_cover` guarantees which one.
 */
const COVER_JOIN = `
  LEFT JOIN LATERAL (
    SELECT url FROM listing_images
     WHERE listing_id = l.id AND is_cover
     LIMIT 1
  ) cover ON TRUE`;

const CARD_COLUMNS = `
  l.uuid, l.slug, l.title, l.city, l.country, l.price_per_night, l.currency,
  l.rating, l.reviews_count, l.is_guest_favorite, cover.url AS image_url`;

/**
 * Sort keys are *mapped* to ORDER BY clauses, never interpolated from the
 * request. Accepting a client-supplied ordering expression would be an
 * injection point straight into the query.
 *
 * Every clause ends in `l.id` so the ordering is total: without a tiebreaker,
 * two listings with the same rating can swap places between page 1 and page 2
 * and a row is silently shown twice or skipped.
 */
const ORDER_BY = {
  recommended: "l.is_guest_favorite DESC, l.rating DESC, l.id ASC",
  price_asc: "l.price_per_night ASC, l.id ASC",
  price_desc: "l.price_per_night DESC, l.id ASC",
  rating: "l.rating DESC, l.reviews_count DESC, l.id ASC",
};

/* ------------------------------------------------------------------ lookups */

/** PostgreSQL raises on a malformed uuid cast, so the shape is checked first. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve by slug, else by uuid.
 *
 * Both are unique and externally addressable. The frontend routes on the slug
 * (`/rooms/candolim-rooftop-penthouse`) because it is readable and good for
 * search engines; the uuid is what the API hands back as `id` and what write
 * endpoints take, because a slug can be changed and a uuid cannot.
 */
async function findByIdentifier(identifier, { publishedOnly = true } = {}) {
  const uuid = UUID_RE.test(identifier) ? identifier : null;
  const { rows } = await pool.query(
    `SELECT * FROM listings
      WHERE (slug = $1 OR ($2::uuid IS NOT NULL AND uuid = $2::uuid))
        ${publishedOnly ? "AND status = 'published'" : ""}
      LIMIT 1`,
    [identifier, uuid]
  );
  return toApi(rows[0]) ?? null;
}

/** Kept for internal callers that already hold a numeric id. */
async function findById(id) {
  const { rows } = await pool.query("SELECT * FROM listings WHERE id = $1", [id]);
  return toApi(rows[0]) ?? null;
}

/**
 * The default listing for the home page: the flagged guest favourite, else the
 * oldest published row. Deterministic either way — `created_at` alone would tie
 * on a seed that inserts several in the same transaction.
 */
async function findFeatured() {
  const { rows } = await pool.query(
    `SELECT * FROM listings
      WHERE status = 'published'
      ORDER BY is_guest_favorite DESC, created_at ASC, id ASC
      LIMIT 1`
  );
  return toApi(rows[0]) ?? null;
}

/* ------------------------------------------------------------------- browse */

/**
 * Browse with filters, sorting and pagination.
 *
 * The WHERE clause is assembled from conditions that each push their own value
 * onto `params`, so every user-supplied value arrives as a bound parameter and
 * the SQL text never varies with the input.
 */
async function browse({
  page,
  limit,
  q,
  guests,
  minPrice,
  maxPrice,
  checkIn,
  checkOut,
  amenities = [],
  sort = "recommended",
  userId = null,
}) {
  const params = [];
  const where = ["l.status = 'published'"];
  const push = (value) => params.push(value) && `$${params.length}`;

  if (q) {
    // One bound pattern reused across four columns — never interpolated.
    const p = push(`%${q}%`);
    where.push(
      `(l.title ILIKE ${p} OR l.city ILIKE ${p} OR l.country ILIKE ${p} OR l.region ILIKE ${p})`
    );
  }
  if (guests) where.push(`l.max_guests >= ${push(guests)}`);
  if (minPrice !== undefined) where.push(`l.price_per_night >= ${push(minPrice)}`);
  if (maxPrice !== undefined) where.push(`l.price_per_night <= ${push(maxPrice)}`);

  /**
   * Amenity filtering, now that amenities are rows.
   *
   * "Has ALL of these" rather than "has any": a guest who ticks Pool and Wifi
   * means both. Expressed as a grouped count so the number of ticks does not
   * change the shape of the query.
   */
  if (amenities.length > 0) {
    const codes = push(amenities);
    const count = push(amenities.length);
    where.push(`(
      SELECT count(*) FROM listing_amenities la
        JOIN amenities a ON a.id = la.amenity_id
       WHERE la.listing_id = l.id AND la.is_available AND a.code = ANY(${codes}::text[])
    ) = ${count}`);
  }

  /**
   * Availability is applied only for a complete, forward-running stay. A lone
   * date or a backwards range is dropped by the caller rather than rejected —
   * browse degrades to "no date filter", never to an error page.
   */
  if (checkIn && checkOut) {
    const inPos = params.push(checkIn);
    const outPos = params.push(checkOut);
    where.push(isAvailableSql("l.id", inPos, outPos));
    where.push(`l.minimum_nights <= ($${outPos}::date - $${inPos}::date)`);
    where.push(`l.maximum_nights >= ($${outPos}::date - $${inPos}::date)`);
  }

  const whereSql = where.join(" AND ");
  const countParams = [...params];

  // `is_saved` needs the user id only in the page query, so it is pushed after
  // the shared filters have been copied for the count.
  const savedJoin = userId
    ? `LEFT JOIN saved_listings s ON s.listing_id = l.id AND s.user_id = ${push(userId)}`
    : "";
  const savedColumn = userId ? ", (s.id IS NOT NULL) AS is_saved" : "";

  const { rows: countRows } = await pool.query(
    `SELECT count(*)::int AS total FROM listings l WHERE ${whereSql}`,
    countParams
  );

  const offset = (page - 1) * limit;
  const { rows } = await pool.query(
    `SELECT ${CARD_COLUMNS}${savedColumn}
       FROM listings l
       ${COVER_JOIN}
       ${savedJoin}
      WHERE ${whereSql}
      ORDER BY ${ORDER_BY[sort] ?? ORDER_BY.recommended}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  return { total: countRows[0].total, listings: rows.map(toCard) };
}

/**
 * Other published listings near this one.
 *
 * City first, and if the city has too few siblings, widen to the region. A
 * strict city match on a catalogue where most cities hold one listing would
 * leave the rail empty on almost every page.
 */
async function findNearby(listing, limit) {
  const { rows } = await pool.query(
    `SELECT ${CARD_COLUMNS},
            -- Same city ranks above same region, so the rail leads with the
            -- closest matches and only then widens.
            CASE WHEN lower(l.city) = lower($2) THEN 0 ELSE 1 END AS proximity
       FROM listings l
       ${COVER_JOIN}
      WHERE l.status = 'published'
        AND l.id <> $1
        AND (lower(l.city) = lower($2) OR ($3 <> '' AND lower(l.region) = lower($3)))
      ORDER BY proximity, l.rating DESC, l.reviews_count DESC, l.id ASC
      LIMIT $4`,
    [listing._id, listing.city ?? "", listing.region ?? "", limit]
  );
  return rows.map(toCard);
}

/** Whether one user has saved one listing — for the detail page's heart. */
async function isSavedBy(listingId, userId) {
  if (!userId) return false;
  const { rows } = await pool.query(
    "SELECT 1 FROM saved_listings WHERE listing_id = $1 AND user_id = $2",
    [listingId, userId]
  );
  return rows.length > 0;
}

/* --------------------------------------------------------------- aggregates */

/**
 * Apply a review's contribution to the cached aggregate, in one statement.
 *
 * `delta` is +1/+rating on publish and -1/-rating on removal. Computing the
 * average from the two updated columns in the same UPDATE is what keeps
 * `rating` consistent with `rating_sum` and `reviews_count` — recomputing it in
 * a second statement would leave a window where the three disagree.
 *
 * GREATEST(...,0) guards the count: an aggregate that goes negative is
 * unrecoverable, and clamping turns a bug into a visible zero rather than a
 * division by a negative number.
 */
async function applyReviewDelta(listingId, { ratingDelta, countDelta }, client = pool) {
  const { rows } = await client.query(
    `UPDATE listings SET
       rating_sum    = GREATEST(rating_sum + $2, 0),
       reviews_count = GREATEST(reviews_count + $3, 0),
       rating = CASE
                  WHEN GREATEST(reviews_count + $3, 0) = 0 THEN 0
                  ELSE ROUND(
                    GREATEST(rating_sum + $2, 0)::numeric
                      / GREATEST(reviews_count + $3, 0), 2)
                END,
       updated_at = now()
      WHERE id = $1
      RETURNING rating, reviews_count`,
    [listingId, ratingDelta, countDelta]
  );
  const row = rows[0];
  return row ? { rating: Number(row.rating), reviewsCount: row.reviews_count } : null;
}

/**
 * Persist a generated summary. Returns the stored document so the caller
 * reports exactly what landed in the database rather than what it hoped would.
 */
async function updateReviewSummary(listingId, summary) {
  const { rows } = await pool.query(
    "UPDATE listings SET review_summary = $2 WHERE id = $1 RETURNING review_summary",
    [listingId, JSON.stringify(summary)]
  );
  return rows[0]?.review_summary ?? null;
}

/**
 * Replace a listing's coverage map with the themes a fresh summary was built
 * from.
 *
 * Delete-then-insert rather than upsert, because the clustering is recomputed
 * whole: a regeneration can find seven themes where there were eight, and an
 * upsert would leave the ninth behind as a theme nothing in the summary
 * covers. That stale row would then absorb genuinely novel reviews — the new
 * review would sit close to an abandoned centroid, score as already-covered,
 * and never trigger the regeneration it should.
 *
 * Takes a client rather than using the pool, so it runs inside the same
 * transaction as the summary write. A summary and its coverage map that
 * disagree are worse than either being missing.
 */
async function replaceSummaryThemes(client, listingId, themes) {
  await client.query("DELETE FROM listing_summary_themes WHERE listing_id = $1", [listingId]);
  if (themes.length === 0) return;

  const values = [];
  const params = [];
  themes.forEach((theme, i) => {
    const b = i * 6;
    values.push(
      `($${b + 1}::bigint, $${b + 2}::smallint, $${b + 3}::vector, $${b + 4}::real, $${b + 5}::int, $${b + 6}::bigint)`
    );
    params.push(listingId, theme.ordinal, theme.centroidSql, theme.radius, theme.memberCount, theme.exemplarId);
  });

  await client.query(
    `INSERT INTO listing_summary_themes (listing_id, ordinal, centroid, radius, member_count, exemplar_id)
     VALUES ${values.join(", ")}`,
    params
  );
}

/** The coverage map, for scoring how much a new review adds. */
async function findSummaryThemes(listingId) {
  const { rows } = await pool.query(
    `SELECT ordinal, centroid::text AS centroid_text, radius, member_count, exemplar_id
       FROM listing_summary_themes WHERE listing_id = $1 ORDER BY ordinal`,
    [listingId]
  );

  return rows.map((row) => ({
    ordinal: row.ordinal,
    centroid: JSON.parse(row.centroid_text),
    radius: Number(row.radius),
    memberCount: row.member_count,
    exemplarId: row.exemplar_id,
  }));
}

module.exports = {
  toCard,
  replaceSummaryThemes,
  findSummaryThemes,
  findById,
  findByIdentifier,
  findFeatured,
  browse,
  findNearby,
  isSavedBy,
  applyReviewDelta,
  updateReviewSummary,
  SORTS: Object.keys(ORDER_BY),
};
