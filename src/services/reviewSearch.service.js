const Listing = require("../models/listing.model");
const Review = require("../models/review.model");
const embeddings = require("./embedding.service");
const cacheStore = require("../cache/cacheStore");
const keys = require("../cache/keys");
const ApiError = require("../utils/apiError");
const logger = require("../utils/logger");
const { HTTP_STATUS, REVIEW_SEARCH, CACHE } = require("../config/constants");

/**
 * Semantic search over a listing's reviews.
 *
 * The difference from the keyword search in review.model is what "matching"
 * means. `comment ILIKE '%quiet%'` matches five letters; this matches meaning,
 * so a search for "quiet" also returns "we slept well", "no traffic noise" and
 * "silent after dark" — none of which contain the word.
 *
 * There is no LLM anywhere in this file. That is the point of doing retrieval
 * first: the results are a ranked list a human can read and judge, so when
 * they are wrong the retrieval is wrong and there is nothing else to blame.
 */

/**
 * Query text is normalised before it is hashed or embedded.
 *
 * "Is It Quiet?" and "is it quiet?" are the same question and should not
 * occupy two cache entries or produce two slightly different vectors.
 */
const normalise = (query) => query.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Embed a query, reusing Redis when the same question has been asked before.
 *
 * Worth caching for a reason that is easy to miss: unlike the summary, the
 * expensive part here is not a paid API call but ~15ms of synchronous CPU in
 * this process. That time is taken from the event loop, so it is not just this
 * request that pays — every concurrent request waits behind it. Search terms
 * repeat heavily ("clean", "quiet", "wifi"), so the hit rate is high.
 *
 * A vector cannot go stale: it is a pure function of the text and the model.
 * The only thing that could invalidate it is the model changing, and every key
 * already carries CACHE.VERSION.
 */
async function embedCached(normalised) {
  const key = keys.queryEmbedding(embeddings.hashContent(normalised));

  const hit = await cacheStore.getJson(key);
  if (hit) {
    logger.info(`[EMBED] Query vector served from Redis: "${normalised}"`);
    return hit;
  }

  const vector = await embeddings.embedQuery(normalised);
  await cacheStore.setJson(key, vector, CACHE.QUERY_EMBEDDING_TTL_SECONDS);
  return vector;
}

/**
 * @param {string} identifier a listing uuid or slug
 * @param {{ q: string, limit?: number, userId?: number|null }} options
 */
async function searchReviews(identifier, { q, limit = REVIEW_SEARCH.DEFAULT_LIMIT, userId = null }) {
  const listing = await Listing.findByIdentifier(identifier);
  if (!listing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, `Listing not found: ${identifier}`);
  }

  const normalised = normalise(q);
  const vector = await embedCached(normalised);

  const reviews = await Review.semanticSearch(listing._id, {
    vector: embeddings.toSql(vector),
    limit,
    floor: REVIEW_SEARCH.SIMILARITY_FLOOR,
    userId,
  });

  /*
   * The relative cutoff, applied after ranking rather than in SQL: it depends
   * on the best score, which is not known until the rows come back.
   *
   * Results arrive sorted, so the first is the best and one pass suffices.
   */
  const best = reviews.length > 0 ? reviews[0].similarity : 0;
  const relevant = reviews.filter(
    (review) => review.similarity >= best * REVIEW_SEARCH.RELATIVE_FLOOR
  );

  /*
   * `searchable` is reported alongside the results, and it is not decoration.
   *
   * An empty result set has two very different causes: nothing in this listing
   * is about what you asked, or nothing in this listing has been embedded yet
   * (a listing added since the last backfill). Without this count the caller
   * cannot tell "no matches" from "search is not ready for this listing", and
   * would show the wrong empty state for one of them.
   */
  const searchable = await Review.countEmbedded(listing._id);

  logger.info(
    `[SEARCH] "${normalised}" on ${listing.slug} → ${relevant.length} kept of ` +
      `${reviews.length} above ${REVIEW_SEARCH.SIMILARITY_FLOOR} ` +
      `(top ${best.toFixed(3)}, cutoff ${(best * REVIEW_SEARCH.RELATIVE_FLOOR).toFixed(3)})`
  );

  /*
   * `reviews` is nested under a key rather than returned as the bare array.
   *
   * The frontend client merges a response's `meta` onto its `data`
   * (`{ ...payload.data, meta }`), and spreading an array through an object
   * literal turns it into `{ 0: …, 1: … }` — the list silently stops being a
   * list. Every other list endpoint here nests for the same reason.
   */
  return {
    data: { reviews: relevant },
    meta: {
      query: q,
      matches: relevant.length,
      searchable,
      floor: REVIEW_SEARCH.SIMILARITY_FLOOR,
    },
  };
}

module.exports = { searchReviews };
