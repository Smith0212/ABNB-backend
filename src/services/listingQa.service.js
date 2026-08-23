const Listing = require("../models/listing.model");
const Review = require("../models/review.model");
const embeddings = require("./embedding.service");
const llmService = require("./llm.service");
const cacheStore = require("../cache/cacheStore");
const keys = require("../cache/keys");
const ApiError = require("../utils/apiError");
const logger = require("../utils/logger");
const { HTTP_STATUS, LISTING_QA, CACHE } = require("../config/constants");

/**
 * "Ask this listing a question" — retrieval-augmented answering over reviews.
 *
 * The pipeline, and where the responsibility for correctness actually sits:
 *
 *   retrieve   vector search over this listing's reviews. Tuned for recall,
 *              not precision — see the floor note below.
 *   judge      the model decides whether those reviews address the question
 *              at all, and abstains if they do not.
 *   ground     the answer is kept only if it cites reviews that were supplied.
 *   cache      answers are keyed on the question, because guests ask the same
 *              handful of things.
 *
 * The counter-intuitive part is the second step. The obvious design puts a
 * similarity threshold in the first step and only calls the model when it
 * passes — but measurement on the seeded corpus killed that idea outright:
 *
 *   "is the building accessible with heavy bags"  best match  0.380  (relevant)
 *   "problem with the swimming pool heater"       worst match 0.393  (nothing
 *                                                                     relevant
 *                                                                     exists)
 *
 * The worst result of an unanswerable question outscores the best result of an
 * answerable one, so no threshold separates them. Cosine similarity is not
 * comparable across queries — a question whose vocabulary sits close to the
 * whole corpus scores high against everything. A cross-encoder reranker was
 * tried as the usual fix and was worse still: it ranked "spotless" below "pool
 * was pristine" for a question about cleanliness.
 *
 * So relevance is judged where it can be judged well. The retrieval floor
 * survives only as a cheap noise filter.
 */

/** Same normalisation as review search, so the two agree on what one question is. */
const normalise = (question) => question.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The cached answer for one question about one listing.
 *
 * Keyed on the listing uuid and a hash of the normalised question, so
 * "Is it quiet?" and "is it   quiet?" share an entry. Not keyed on the
 * retrieved reviews: a new review arriving should eventually change the
 * answer, and the TTL is what allows that without a second invalidation
 * mechanism to keep honest.
 */
const cacheKey = (listingUuid, normalised) =>
  keys.listingAnswer(listingUuid, embeddings.hashContent(normalised));

/**
 * Blend similarity with signals the vector cannot carry, then cut to the
 * prompt budget.
 *
 * Retrieval over-fetches deliberately (RETRIEVE_K well above SEND_K), because
 * similarity alone is a poor guide to usefulness:
 *
 *   recency  a complaint about wifi from two years ago and one from last month
 *            are equally similar to "how is the wifi", and not equally useful.
 *   rating   a review is more informative about a problem when the guest was
 *            unhappy enough to mark it down.
 *
 * Deliberately gentle: similarity still dominates, and these only reorder
 * within a band. Weighting recency hard would bury the old lift complaints
 * that this feature exists to surface.
 */
const rerank = (reviews) => {
  const now = Date.now();
  const YEAR = 365 * 24 * 60 * 60 * 1000;

  return [...reviews]
    .map((review) => {
      const ageYears = (now - new Date(review.createdAt).getTime()) / YEAR;
      const recency = Math.max(0, 1 - ageYears / 4);        // 0 at four years old
      const strength = Math.abs(review.rating - 3) / 2;      // 1 for 1★ and 5★
      return {
        review,
        score: review.similarity + 0.05 * recency + 0.03 * strength,
      };
    })
    .sort((a, b) => b.score - a.score)
    .map((scored) => scored.review);
};

const insufficient = (searchable, retrieved) => ({
  answer: null,
  sources: [],
  insufficient: true,
  searchable,
  retrieved,
});

/**
 * @param {string} identifier a listing uuid or slug
 * @param {{ question: string, refresh?: boolean }} options
 */
async function ask(identifier, { question, refresh = false }) {
  const listing = await Listing.findByIdentifier(identifier);
  if (!listing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, `Listing not found: ${identifier}`);
  }

  const normalised = normalise(question);
  const key = cacheKey(listing.id, normalised);

  if (!refresh) {
    const hit = await cacheStore.getJson(key);
    if (hit) {
      logger.info(`[QA] CACHE HIT — "${normalised}" on ${listing.slug}, no LLM call`);
      return { ...hit, cached: true };
    }
  }

  const vector = await embeddings.embedQuery(normalised);
  const candidates = await Review.semanticSearch(listing._id, {
    vector: embeddings.toSql(vector),
    limit: LISTING_QA.RETRIEVE_K,
    floor: LISTING_QA.NOISE_FLOOR,
    userId: null,
  });

  const searchable = await Review.countEmbedded(listing._id);

  /*
   * The only case decided without the model: retrieval returned nothing at all.
   *
   * That means either the listing has no embedded reviews, or every review is
   * below even the noise floor — both are "there is nothing to reason over",
   * and paying for a model call to be told so would be wasteful. Every other
   * case, including the one where all 24 results are confidently irrelevant,
   * goes to the model, because that is the judgement it makes better than a
   * number does.
   */
  if (candidates.length === 0) {
    logger.info(`[QA] Nothing retrieved for "${normalised}" on ${listing.slug} — abstaining without an LLM call`);
    return { ...insufficient(searchable, 0), cached: false };
  }

  const selected = rerank(candidates).slice(0, LISTING_QA.SEND_K);

  const { answer, sourceIndices, model } = await llmService.answerQuestion(
    normalised,
    selected.map((review) => ({ rating: review.rating, body: review.review }))
  );

  if (answer === null) {
    const result = { ...insufficient(searchable, candidates.length), model };
    // Cached like any other answer. "The reviews do not cover this" is a real,
    // stable result — re-asking will retrieve the same reviews and reach the
    // same conclusion, so paying for it twice buys nothing.
    await cacheStore.setJson(key, result, CACHE.ANSWER_TTL_SECONDS);
    return { ...result, cached: false };
  }

  const result = {
    answer,
    // Only the reviews the model actually cited, in the order it cited them.
    // The rest were context it read and chose not to rely on, and showing them
    // as sources would misrepresent what the answer rests on.
    sources: sourceIndices.map((i) => selected[i]),
    insufficient: false,
    searchable,
    retrieved: candidates.length,
    model,
    generatedAt: new Date().toISOString(),
  };

  await cacheStore.setJson(key, result, CACHE.ANSWER_TTL_SECONDS);
  logger.info(
    `[QA] Answered "${normalised}" on ${listing.slug} from ${result.sources.length} ` +
      `of ${selected.length} reviews`
  );

  return { ...result, cached: false };
}

module.exports = { ask };
