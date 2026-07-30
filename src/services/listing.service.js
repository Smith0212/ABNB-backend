const Listing = require("../models/listing.model");
const Review = require("../models/review.model");
const RoomCategory = require("../models/roomCategory.model");
const NearbyStay = require("../models/nearbyStay.model");
const llmService = require("./llm.service");
const ApiError = require("../utils/apiError");
const {
  HTTP_STATUS,
  MENTION_KEYWORDS,
  REVIEW_SUMMARY,
} = require("../config/constants");

/**
 * Business logic for the listing resource: assembles the full listing
 * document from its relational parts, plus the flat photo index the
 * frontend lightbox uses ("N of 43").
 */

const flattenPhotos = (roomCategories) =>
  roomCategories.flatMap((room) =>
    room.images.map((src) => ({ src, roomTitle: room.name }))
  );

async function getListingDocument(id) {
  const listing = await Listing.findById(id);
  if (!listing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, `Listing not found: ${id}`);
  }

  const [reviews, roomCategories, nearbyStays] = await Promise.all([
    Review.findByListingId(id),
    RoomCategory.findByListingId(id),
    NearbyStay.findByListingId(id),
  ]);

  const document = { ...listing, reviews, roomCategories, nearbyStays };
  return { listing: document, photos: flattenPhotos(roomCategories) };
}

async function getListingReviews(id, query) {
  const listing = await Listing.findById(id);
  if (!listing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, `Listing not found: ${id}`);
  }

  const { page, limit, sort, mention } = query;
  const keywords = mention ? MENTION_KEYWORDS[mention] ?? [] : [];
  const offset = (page - 1) * limit;

  const [{ total, reviews }, mentionCounts] = await Promise.all([
    Review.search(id, { keywords, sort, limit, offset }),
    Review.countByKeywords(id, MENTION_KEYWORDS),
  ]);

  return {
    rating: listing.rating,
    // `count` is the listing's headline review count, as printed on the page.
    // `pagination.total` is how many rows this particular query matched.
    count: listing.reviewsCount,
    breakdown: listing.ratingBreakdown,
    // Seeded chip labels/counts, left untouched so the modal's chips read the
    // same as the page's. `mentionCounts` is what each chip would really match.
    mentions: listing.reviewMentions,
    mentionCounts,
    reviews,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      hasMore: offset + reviews.length < total,
    },
    appliedFilters: { sort, mention: mention ?? null },
  };
}

/**
 * Generations currently in flight, keyed by listing id.
 *
 * A double-clicked button would otherwise fire two identical LLM calls; both
 * callers await the same promise instead. In-process only — that's the right
 * scope for a rate-limited free tier behind a single API instance.
 */
const inFlight = new Map();

/**
 * Whether a stored summary can stand, given how many reviews have arrived
 * since it was generated.
 *
 * A handful of new reviews rarely changes what the summary would say, so it is
 * only rebuilt once `addedSince` crosses the threshold — or once the summary
 * is old enough to be worth refreshing regardless.
 */
const isReusable = (summary, addedSince) => {
  if (!summary?.text) return false;

  const generatedAt = Date.parse(summary.generatedAt);
  if (Number.isNaN(generatedAt)) return false;

  if (addedSince >= REVIEW_SUMMARY.REGENERATE_AFTER_NEW_REVIEWS) return false;

  return Date.now() - generatedAt < REVIEW_SUMMARY.STALE_AFTER_MS;
};

/** Fetches the latest review bodies and rebuilds the summary from them. */
async function buildReviewSummary(id) {
  const reviews = await Review.findLatestForSummary(id, REVIEW_SUMMARY.MAX_REVIEWS);
  const { text, model } = await llmService.summarizeReviews(reviews);

  const summary = {
    text,
    model,
    reviewCount: reviews.length,
    generatedAt: new Date().toISOString(),
  };

  // Report what the database actually stored, not what we sent it.
  const stored = await Listing.updateReviewSummary(id, summary);
  return { ...(stored ?? summary), newReviews: 0, cached: false };
}

/**
 * Summarise the listing's most recent reviews, storing the result so repeat
 * visitors get it without another model call.
 *
 * The stored summary stands until enough new reviews have arrived since it was
 * generated (or it ages out); `refresh` overrides that. Only once a rebuild is
 * decided are the review bodies fetched — a cache hit costs one count query.
 */
async function generateReviewSummary(id, { refresh = false } = {}) {
  const listing = await Listing.findById(id);
  if (!listing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, `Listing not found: ${id}`);
  }

  // The summary's own timestamp is the watermark new reviews are measured from.
  const summary = listing.reviewSummary;
  const { total, addedSince } = await Review.countForSummary(
    id,
    summary?.generatedAt ?? null
  );

  if (total === 0) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "This listing has no reviews to summarise yet."
    );
  }

  if (!refresh && isReusable(summary, addedSince)) {
    return { ...summary, newReviews: addedSince, cached: true };
  }

  const pending = inFlight.get(id);
  if (pending) return pending;

  const generation = buildReviewSummary(id).finally(() => inFlight.delete(id));
  inFlight.set(id, generation);

  return generation;
}

module.exports = { getListingDocument, getListingReviews, generateReviewSummary };
