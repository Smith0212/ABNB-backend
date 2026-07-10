const Listing = require("../models/listing.model");
const Review = require("../models/review.model");
const RoomCategory = require("../models/roomCategory.model");
const NearbyStay = require("../models/nearbyStay.model");
const ApiError = require("../utils/apiError");
const { HTTP_STATUS, MENTION_KEYWORDS } = require("../config/constants");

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

module.exports = { getListingDocument, getListingReviews };
