const Listing = require("../models/listing.model");
const Review = require("../models/review.model");
const reviewSummaryCache = require("../cache/reviewSummary.cache");
const reviewSummaryService = require("./reviewSummary.service");
const embeddings = require("./embedding.service");
const { keywordsByLabel, mentionChips } = require("../utils/mentions");
const ApiError = require("../utils/apiError");
const logger = require("../utils/logger");
const { HTTP_STATUS } = require("../config/constants");
const CODES = require("../config/errorCodes");

/**
 * Writing and removing reviews.
 *
 * The reviews table denormalises its author's display fields (name, avatar,
 * the "3 years hosting" line) rather than joining users on every read — the
 * seeded rows have no account behind them at all, so there is nothing to join
 * to. They are copied from the user's account at insert time.
 */

/** "2 years hosting", from the account's age. */
const membershipLabel = (createdAt) => {
  const elapsed = Date.now() - new Date(createdAt).getTime();
  const years = Math.floor(elapsed / (365 * 864e5));
  if (years >= 2) return `${years} years hosting`;
  if (years === 1) return "1 year hosting";

  const months = Math.floor(elapsed / (30 * 864e5));
  if (months >= 2) return `${months} months hosting`;
  return "New to Aurevia";
};

/** Postgres unique-violation — here, the partial index on (listing_id, user_id). */
const isDuplicate = (err) => err.code === "23505";

/**
 * The parts of the reviews section that a single write moves.
 *
 * The headline average and count are maintained incrementally and come back
 * from the UPDATE itself, but the star distribution and the mention chips are
 * *derived* — nothing about them is stored, so the only honest way to report
 * them after a write is to count again.
 *
 * Returned with every write for one reason: without it the page has no way to
 * know its bars and chip counts just went stale. It would keep drawing the
 * distribution it was server-rendered with — a five-star bar at 100% on a
 * listing that had just been given one star — until someone reloaded. Two
 * indexed counts is a cheap price for a section that agrees with itself.
 */
async function reviewAggregates(listingRowId) {
  const [distribution, mentionCounts] = await Promise.all([
    Review.ratingDistribution(listingRowId),
    Review.countByKeywords(listingRowId, keywordsByLabel),
  ]);
  return { distribution, mentions: mentionChips(mentionCounts) };
}

/**
 * Embed a freshly written review and score its novelty against the listing's
 * current summary.
 *
 * Runs detached from the request. Failures are logged and swallowed by the
 * caller, so every step has to leave the system in a state something else can
 * repair: an un-embedded review is found by the backfill, and an unscored one
 * is caught by the durable freshness check, which recomputes drift from the
 * rows without being told anything.
 */
async function embedNewReview(listing, apiReview, { rating, comment }) {
  const document = comment.replace(/\s+/g, " ").trim();
  const vector = await embeddings.embedDocument(document);

  const row = await Review.findByUuid(apiReview.id);
  if (row) {
    await Review.setEmbedding(row._id, {
      vector: embeddings.toSql(vector),
      model: embeddings.MODEL,
      hash: embeddings.hashContent(document),
    });
    logger.info(`[EMBED] Stored vector for new review on ${listing.slug}`);
  }

  await reviewSummaryService.noteNewReview(listing, { embedding: vector, rating });
}

async function createReview(listingId, user, { rating, comment, stayedIn }) {
  const listing = await Listing.findByIdentifier(listingId);
  if (!listing) {
    throw new ApiError(
      HTTP_STATUS.NOT_FOUND,
      `Listing not found: ${listingId}`,
      CODES.NOT_FOUND
    );
  }

  let result;
  try {
    result = await Review.create(listing._id, {
      userId: user.id,
      name: user.name,
      avatar: user.avatarUrl,
      joinedYear: membershipLabel(user.createdAt),
      rating,
      body: comment,
      stayedIn,
    });
  } catch (err) {
    if (isDuplicate(err)) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "You have already reviewed this listing",
        [{ field: "comment", message: "You've already reviewed this stay" }],
        CODES.DUPLICATE
      );
    }
    throw err;
  }

  logger.info(`[DB] Inserted review for listing ${listing.slug} into PostgreSQL`);

  /**
   * Embed the new review, then tell the summary cache how much it added.
   *
   * Two things happen here and both are deliberately off the response path.
   *
   * The embedding makes the review searchable and answerable. It is ~30ms of
   * local CPU, but it must not be able to fail the write: the review is
   * already committed, and a guest whose review saved perfectly well should
   * not see an error because a model file was missing. An unembedded review is
   * a recoverable state — `npm run db:embed` picks it up — whereas a lost
   * review is not.
   *
   * The invalidation then scores the review against the themes the current
   * summary covers. Weighted rather than counted: the summary describes themes
   * across the whole corpus, and the 201st guest to praise the location adds
   * nothing a regeneration would surface. One report of something nobody has
   * mentioned adds a great deal. Under the old count-of-two rule both cost a
   * model call. A *deletion* is different — see deleteReview.
   */
  embedNewReview(listing, result.review, { rating, comment }).catch((err) =>
    logger.warn(`Post-write processing failed for ${listing.slug}: ${err.message}`)
  );

  return {
    review: result.review,
    // Returned so the page can correct its headline score in the same round
    // trip instead of showing a stale average until the next full load.
    listing: { id: listing.id, slug: listing.slug, ...result.totals },
    ...(await reviewAggregates(listing._id)),
  };
}

async function deleteReview(uuid, user) {
  const result = await Review.softDelete(uuid, user.id);

  /**
   * A non-owner gets a not-found, not a 403.
   *
   * 403 would confirm the review exists and belongs to somebody else, which is
   * exactly what an enumeration attempt is looking for. An already-removed
   * review lands here too, and must: a review has to leave the aggregate
   * exactly once, so the second delete has to be refused rather than applied.
   */
  if (!result) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Review not found", CODES.NOT_FOUND);
  }

  /**
   * Unconditional eviction, unlike the counted invalidation on insert.
   *
   * A cached summary is derived from the review bodies. Once one is removed,
   * the cached paragraph describes text that is no longer on the page — it can
   * quote a complaint the guest retracted. That is a correctness problem, not
   * a freshness one, so it cannot wait for a counter to fill.
   */
  await reviewSummaryCache
    .invalidate(result.listingId)
    .catch((err) =>
      logger.warn(`Summary eviction failed for ${result.listingId}: ${err.message}`)
    );

  logger.info(
    `[DB] Soft-deleted review ${uuid} on ${result.listingId}; summary cache evicted`
  );

  return {
    deleted: true,
    listing: { id: result.listingId, ...result.totals },
    ...(await reviewAggregates(result.listingRowId)),
  };
}

module.exports = { createReview, deleteReview };
