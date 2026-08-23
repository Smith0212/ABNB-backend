const { pool } = require("../config/db");
const Listing = require("./listing.model");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * "2 weeks ago" for a row that has no hand-written label.
 *
 * Seeded rows carry their label as text; rows inserted through the API carry
 * NULL and get one derived here, at read time. Storing the phrase would freeze
 * it — a review written today would still read "just now" next month.
 */
const relativeLabel = (createdAt) => {
  const elapsed = Date.now() - new Date(createdAt).getTime();
  if (elapsed < HOUR) return "Just now";
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} hours ago`;

  const days = Math.floor(elapsed / DAY);
  if (days < 7) return days === 1 ? "1 day ago" : `${days} days ago`;
  if (days < 30) {
    const weeks = Math.floor(days / 7);
    return weeks === 1 ? "1 week ago" : `${weeks} weeks ago`;
  }
  if (days < 365) {
    const months = Math.floor(days / 30);
    return months === 1 ? "1 month ago" : `${months} months ago`;
  }
  const years = Math.floor(days / 365);
  return years === 1 ? "1 year ago" : `${years} years ago`;
};

/**
 * `uuid` is the only identifier that leaves this module. The BIGSERIAL `id`
 * stays internal: it is sequential across every listing, so exposing it would
 * let anyone address another guest's review by counting.
 */
const toApi = (row) => ({
  id: row.uuid,
  name: row.author_name,
  avatar: row.author_avatar_url,
  joinedYear: row.author_joined_label,
  rating: row.rating,
  date: row.date_label ?? relativeLabel(row.created_at),
  createdAt: row.created_at,
  stayedIn: row.author_location ?? null,
  review: row.comment,
  // Present only when the caller was resolved; lets a signed-in reader see a
  // delete control on their own review and nobody else's.
  isMine: row.is_mine ?? false,
});

/**
 * Recency lives in `created_at`. `id` only breaks ties among the seeded rows,
 * whose backdated timestamps are a day apart anyway.
 */
const ORDER_BY = {
  recent: "created_at DESC, id ASC",
  oldest: "created_at ASC, id DESC",
  highest: "rating DESC, created_at DESC",
  lowest: "rating ASC, created_at DESC",
};

/** Reviews for a listing — used when assembling the listing document. */
async function findByListingId(listingId, { limit = null, userId = null } = {}) {
  const { rows } = await pool.query(
    `SELECT *, (user_id IS NOT NULL AND user_id = $2) AS is_mine
       FROM reviews
      WHERE listing_id = $1 AND status = 'published'
      ORDER BY ${ORDER_BY.recent}
      ${limit ? "LIMIT $3" : ""}`,
    limit ? [listingId, userId, limit] : [listingId, userId]
  );
  return rows.map(toApi);
}

/**
 * Paginated / sorted / keyword-filtered reviews.
 *
 * `keywords` narrows to reviews whose text mentions any of them, which is how
 * the UI's mention chips ("Comfort 6", "Hot tub 5") filter the list. An empty
 * array means "no filter" rather than "match nothing".
 */
async function search(listingId, { keywords = [], sort = "recent", limit, offset, userId = null }) {
  const filter = keywords.length > 0;
  const where = `listing_id = $1 AND status = 'published'${
    filter ? " AND comment ILIKE ANY (SELECT '%' || k || '%' FROM unnest($2::text[]) AS k)" : ""
  }`;
  const params = filter ? [listingId, keywords] : [listingId];

  const { rows: countRows } = await pool.query(
    `SELECT count(*)::int AS total FROM reviews WHERE ${where}`,
    params
  );

  const userPos = params.push(userId);
  const { rows } = await pool.query(
    `SELECT *, (user_id IS NOT NULL AND user_id = $${userPos}) AS is_mine
       FROM reviews WHERE ${where}
      ORDER BY ${ORDER_BY[sort] ?? ORDER_BY.recent}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  return { total: countRows[0].total, reviews: rows.map(toApi) };
}

/**
 * The five-bar star distribution beside the category scores.
 *
 * Derived, unlike the category scores in `listing_rating_breakdown`: reviews
 * carry an overall rating, so this one *can* be counted from the rows, and a
 * stored copy would be one more cache to keep honest for no gain.
 *
 * Every star level is emitted even at zero, because the chart draws five bars
 * and a missing level would shift the others up a row.
 *
 * `count` rides alongside `fill` deliberately. The bar width alone is lossy —
 * 100% means "every review", whether that is one review or four hundred — so a
 * client that only has `fill` can neither label the row nor apply the ±1 delta
 * of a review being written or removed. With the raw count it can do both.
 */
async function ratingDistribution(listingId) {
  const { rows } = await pool.query(
    `SELECT rating, count(*)::int AS total FROM reviews
      WHERE listing_id = $1 AND status = 'published'
      GROUP BY rating`,
    [listingId]
  );

  const counts = new Map(rows.map((r) => [r.rating, r.total]));
  const total = rows.reduce((sum, r) => sum + r.total, 0);

  return [5, 4, 3, 2, 1].map((stars) => {
    const count = counts.get(stars) ?? 0;
    return {
      stars,
      count,
      // `fill` is a percentage width, so with no reviews at all every bar is 0
      // rather than NaN.
      fill: total === 0 ? 0 : Math.round((count * 100) / total),
    };
  });
}

/**
 * The N most recent reviews, trimmed to what a summary actually needs.
 * Two columns only — the summariser never sees who wrote them.
 */
async function findLatestForSummary(listingId, limit) {
  const { rows } = await pool.query(
    `SELECT rating, comment FROM reviews
      WHERE listing_id = $1 AND status = 'published'
      ORDER BY ${ORDER_BY.recent} LIMIT $2`,
    [listingId, limit]
  );
  return rows.map((row) => ({ rating: row.rating, body: row.comment }));
}

/**
 * How many reviews arrived after a given moment.
 *
 * This is how the PostgreSQL tier decides whether a stored summary still
 * stands. Comparing review *totals* cannot do the job: the stored count and a
 * fresh one are both clamped at REVIEW_SUMMARY.MAX_REVIEWS, so once a listing
 * passes that many they are permanently equal and the summary would never be
 * regenerated. Counting rows newer than the summary has no such ceiling.
 *
 * Answered from reviews_listing_published_idx without reading a single review
 * body — the point is to decide whether the bodies are worth fetching at all.
 *
 * @param {Date} since exclusive lower bound; a review written in the same
 *   millisecond the summary was generated counts as already covered by it.
 */
async function countCreatedAfter(listingId, since) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS total FROM reviews
      WHERE listing_id = $1 AND status = 'published' AND created_at > $2`,
    [listingId, since]
  );
  return rows[0].total;
}

/** How many reviews this listing actually has rows for. */
async function countByListingId(listingId) {
  const { rows } = await pool.query(
    "SELECT count(*)::int AS total FROM reviews WHERE listing_id = $1 AND status = 'published'",
    [listingId]
  );
  return rows[0].total;
}

/**
 * Insert a review and apply its contribution to the listing's aggregate, in one
 * transaction.
 *
 * The transaction is what matters here: `rating_sum` / `reviews_count` are
 * maintained incrementally, so the insert and the delta must both land or
 * neither. A crash between them would leave a review the average does not count.
 *
 * (An earlier version also took a per-listing advisory lock. That existed only
 * because the primary key was `(listing_id, id)` with no sequence behind it, so
 * inserting meant reading MAX(id)+1 — a race two concurrent reviewers both lost.
 * The BIGSERIAL key removed the race, and the lock with it.)
 */
async function create(
  listingId,
  { userId, bookingId = null, name, joinedYear, rating, body, stayedIn = null, avatar = null }
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      `INSERT INTO reviews
         (listing_id, user_id, booking_id, author_name, author_avatar_url,
          author_location, author_joined_label, rating, comment)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [listingId, userId, bookingId, name, avatar, stayedIn, joinedYear, rating, body]
    );

    const totals = await Listing.applyReviewDelta(
      listingId,
      { ratingDelta: rating, countDelta: 1 },
      client
    );

    await client.query("COMMIT");
    return { review: toApi(rows[0]), totals };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Soft-delete a review the caller owns, reversing its contribution.
 *
 * Scoped to `status = 'published'` in the UPDATE itself rather than checked
 * first: that is what guarantees a review leaves the aggregate **exactly once**.
 * Two concurrent deletes both pass a read check, but only one changes a row, and
 * only that one applies the negative delta. Subtracting twice from an
 * incrementally-maintained total is unrecoverable without a full re-derive.
 *
 * @returns {Promise<null|{review, totals, listingId, listingRowId}>} null when
 *   nothing was deleted — wrong owner, already removed, or no such review. The
 *   caller reports all three as a 404 so a non-owner learns nothing about
 *   whether it exists.
 *
 *   Both listing ids come back because the caller needs both: the uuid keys the
 *   summary cache, the row id is the foreign key the re-derived distribution
 *   and mention counts are queried on.
 */
async function softDelete(uuid, userId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    /*
     * The listing's uuid comes back with the deleted row, in one statement.
     *
     * The caller needs it to evict the summary cache, which is keyed on the
     * external id — and fetching it in a second query would mean a review whose
     * listing was deleted in between silently skipped its eviction.
     */
    const { rows } = await client.query(
      `WITH removed AS (
         UPDATE reviews SET status = 'removed'
          WHERE uuid = $1 AND user_id = $2 AND status = 'published'
          RETURNING *
       )
       SELECT r.*, l.uuid AS listing_uuid
         FROM removed r JOIN listings l ON l.id = r.listing_id`,
      [uuid, userId]
    );

    const row = rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return null;
    }

    const totals = await Listing.applyReviewDelta(
      row.listing_id,
      { ratingDelta: -row.rating, countDelta: -1 },
      client
    );

    await client.query("COMMIT");
    return {
      review: toApi(row),
      totals,
      listingId: row.listing_uuid,
      listingRowId: row.listing_id,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * The listing a review belongs to, for cache invalidation on delete — and its
 * row id, for the write path that stores its embedding.
 *
 * `_id` follows the convention listing.model uses: the API-facing `id` is the
 * uuid, and the BIGSERIAL stays internal under an underscore. Without it a
 * caller reaching for `id` to address the row gets the uuid instead, and the
 * query fails on a type mismatch at best.
 */
async function findByUuid(uuid) {
  const { rows } = await pool.query("SELECT * FROM reviews WHERE uuid = $1", [uuid]);
  return rows[0]
    ? { ...toApi(rows[0]), _id: rows[0].id, listingId: rows[0].listing_id }
    : null;
}

/** Match counts per mention chip, so the UI can show counts that track the data. */
async function countByKeywords(listingId, keywordsByLabel) {
  const entries = Object.entries(keywordsByLabel);
  const results = await Promise.all(
    entries.map(([, keywords]) =>
      pool.query(
        `SELECT count(*)::int AS total FROM reviews
          WHERE listing_id = $1 AND status = 'published'
            AND comment ILIKE ANY (SELECT '%' || k || '%' FROM unnest($2::text[]) AS k)`,
        [listingId, keywords]
      )
    )
  );
  return Object.fromEntries(
    entries.map(([label], i) => [label, results[i].rows[0].total])
  );
}

/**
 * Reviews for one listing, ranked by closeness to a query vector.
 *
 * Two things in the SQL are deliberate and easy to get wrong.
 *
 * The ORDER BY uses the bare `<=>` operator rather than the more readable
 * `1 - (embedding <=> $2) DESC`. Both produce the same ranking, but only the
 * bare form can ever use a vector index — wrapping the operator in an
 * expression hides it from the planner. There is no index here yet (see
 * schema/007 for why), so today it changes nothing; writing it the other way
 * would silently disable the index on the day one is added.
 *
 * `<=>` is a *distance*, so plain ASC is relevant-first. The similarity the
 * caller wants to threshold on is selected as its own column, where it cannot
 * influence the sort.
 *
 * @param {string} vector the embedded query as a pgvector literal
 * @param {number} floor  similarity below which a row is not worth returning.
 *   Applied in SQL rather than in JS so that LIMIT counts survivors rather
 *   than candidates — filtering afterwards turns "give me 10" into "give me
 *   however many of these 10 happened to be good enough".
 */
async function semanticSearch(listingId, { vector, limit, floor, userId = null }) {
  const { rows } = await pool.query(
    `SELECT *,
            1 - (embedding <=> $2::vector) AS similarity,
            (user_id IS NOT NULL AND user_id = $3) AS is_mine
       FROM reviews
      WHERE listing_id = $1
        AND status = 'published'
        AND embedding IS NOT NULL
        AND 1 - (embedding <=> $2::vector) >= $4
      ORDER BY embedding <=> $2::vector
      LIMIT $5`,
    [listingId, vector, userId, floor, limit]
  );

  return rows.map((row) => ({
    ...toApi(row),
    similarity: Number(Number(row.similarity).toFixed(4)),
  }));
}

/**
 * Every published, embedded review for a listing, with its vector.
 *
 * Deliberately unbounded, unlike findLatestForSummary. The clustering that
 * consumes this has to see the whole corpus or it cannot know a theme exists —
 * a window over it would reintroduce exactly the blindness this replaces.
 *
 * The vector comes back as text and is parsed in JS: node-postgres has no type
 * parser for pgvector, so an unparsed `embedding` arrives as the string
 * "[0.1,0.2,...]" and every arithmetic on it silently produces nonsense.
 * Casting explicitly makes the conversion visible rather than accidental.
 */
async function findAllWithEmbeddings(listingId) {
  const { rows } = await pool.query(
    `SELECT id, rating, comment, created_at, embedding::text AS embedding_text
       FROM reviews
      WHERE listing_id = $1 AND status = 'published' AND embedding IS NOT NULL
      ORDER BY id`,
    [listingId]
  );

  return rows.map((row) => ({
    id: row.id,
    rating: row.rating,
    comment: row.comment,
    createdAt: row.created_at,
    embedding: JSON.parse(row.embedding_text),
  }));
}

/**
 * How much has been said since a summary was written, by both measures.
 *
 * The durable (L2) counterpart to the Redis drift counter, and it has to agree
 * with it: if the two tiers disagreed about what stale means, a summary could
 * be served from Redis and rejected from PostgreSQL moments later, and the
 * text would flicker between visitors depending on which tier answered.
 *
 * `novelty` per review mirrors utils/representative.noveltyWeight exactly —
 * GREATEST of the distance to the nearest covered theme and the rating's
 * divergence from the average the summary was built on.
 *
 * Returns `hasThemes` so the caller can tell "no new reviews said anything"
 * from "there is no coverage map to compare against". Both produce a drift of
 * zero, and treating the second as the first would make a summary immortal.
 */
async function driftSince(listingId, since, averageRating) {
  const { rows } = await pool.query(
    `WITH covered AS (
       SELECT centroid, radius FROM listing_summary_themes WHERE listing_id = $1
     ),
     arrived AS (
       SELECT r.id, r.rating, r.embedding
         FROM reviews r
        WHERE r.listing_id = $1
          AND r.status = 'published'
          AND r.created_at > $2
     )
     SELECT
       (SELECT count(*)::int FROM arrived)                       AS arrived,
       (SELECT count(*)::int FROM covered) > 0                   AS has_themes,
       COALESCE((
         SELECT SUM(per_review.novelty)
           FROM (
             SELECT GREATEST(
                      -- Mirrors utils/representative.noveltyWeight exactly:
                      -- distance measured against each theme's own spread,
                      -- then the nearest such value.
                      MIN(LEAST(1, GREATEST(0,
                        ((a.embedding <=> c.centroid) - c.radius)
                          / GREATEST(0.000001, 1 - c.radius)
                      ))),
                      -- $3 is cast explicitly: PostgreSQL otherwise infers
                      -- its type from the rating column (smallint) and
                      -- rejects the fractional average outright.
                      ABS(a.rating - $3::numeric) / 4.0
                    ) AS novelty
               FROM arrived a CROSS JOIN covered c
              WHERE a.embedding IS NOT NULL
              GROUP BY a.id, a.rating
           ) per_review
       ), 0)::float                                              AS drift`,
    [listingId, since, averageRating]
  );

  return {
    arrived: rows[0].arrived,
    hasThemes: rows[0].has_themes,
    drift: Number(rows[0].drift),
  };
}

/** Store a freshly computed vector for one review. */
async function setEmbedding(id, { vector, model, hash }) {
  await pool.query(
    `UPDATE reviews
        SET embedding = $2::vector, embedding_model = $3, content_hash = $4, embedded_at = now()
      WHERE id = $1`,
    [id, vector, model, hash]
  );
}

/** How many of a listing's reviews are searchable — i.e. actually embedded. */
async function countEmbedded(listingId) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS total FROM reviews
      WHERE listing_id = $1 AND status = 'published' AND embedding IS NOT NULL`,
    [listingId]
  );
  return rows[0].total;
}

module.exports = {
  findByListingId,
  search,
  semanticSearch,
  countEmbedded,
  findAllWithEmbeddings,
  driftSince,
  setEmbedding,
  ratingDistribution,
  findLatestForSummary,
  countCreatedAfter,
  countByListingId,
  countByKeywords,
  create,
  softDelete,
  findByUuid,
  SORTS: Object.keys(ORDER_BY),
};
