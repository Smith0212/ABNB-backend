const Listing = require("../models/listing.model");
const Content = require("../models/listingContent.model");
const Host = require("../models/host.model");
const Review = require("../models/review.model");
const Availability = require("../models/availability.model");
const ApiError = require("../utils/apiError");
const logger = require("../utils/logger");
const { keywordsByLabel, mentionChips } = require("../utils/mentions");
const { HTTP_STATUS, MENTION_TOPICS, LISTINGS } = require("../config/constants");
const CODES = require("../config/errorCodes");

/**
 * Business logic for the listing resource: assembles the full listing document
 * from its relational parts, plus the flat photo index the frontend lightbox
 * uses ("N of 43"), plus browse, nearby and availability.
 *
 * The assembly is the interesting part. The document used to be one row — every
 * section was a JSONB column, so reading it was a single SELECT. Now it is
 * twelve tables, and the job of this service is to put them back together into
 * exactly the shape the frontend already consumes. Normalising the storage was
 * never meant to be visible from the browser.
 *
 * Review summarisation used to live here too; it now has enough of its own
 * concerns — three cache tiers, a lock, an external provider — to warrant
 * services/reviewSummary.service.js.
 */

const todayIso = () => new Date().toISOString().slice(0, 10);

/**
 * Flatten every room's photos into one array, server-side.
 *
 * The lightbox says "12 of 43", which needs a single ordered list. Deriving it
 * once here is cheaper than making every client re-derive it on every render —
 * and it guarantees the index the lightbox shows matches the order the tour
 * scrolls through.
 */
const flattenPhotos = (roomCategories) =>
  roomCategories.flatMap((room) =>
    room.images.map((src) => ({ src, roomTitle: room.name }))
  );

/**
 * The internal numeric ids are carried on the model's output so this service can
 * use them as foreign keys, and stripped here so they never reach a client.
 */
const strip = ({ _id, _hostId, ...listing }) => listing;

async function requireListing(identifier) {
  const listing = await Listing.findByIdentifier(identifier);
  if (!listing) {
    throw new ApiError(
      HTTP_STATUS.NOT_FOUND,
      `Listing not found: ${identifier}`,
      CODES.NOT_FOUND
    );
  }
  return listing;
}

/**
 * The whole listing page in one round trip: content, photos, amenities, the
 * host, the first few reviews, the calendar's blocked ranges, the nearby rail
 * and whether this visitor saved it.
 *
 * One request rather than a dozen because the page cannot render usefully
 * without any of them — splitting it would only move the waterfall into the
 * browser. The queries themselves are issued together, so the request waits for
 * the slowest rather than the sum.
 */
async function getListingDocument(identifier, { userId = null } = {}) {
  const listing = await requireListing(identifier);
  const id = listing._id;

  const [
    host,
    images,
    amenities,
    highlights,
    sleepingArrangements,
    thingsToKnow,
    ratingCategories,
    distribution,
    mentionCounts,
    reviews,
    unavailableRanges,
    isSaved,
    nearby,
  ] = await Promise.all([
    Host.findById(listing._hostId),
    Content.findImages(id),
    Content.findAmenities(id),
    Content.findHighlights(id),
    Content.findSleepingArrangements(id),
    Content.findPolicies(id),
    Content.findRatingCategories(id),
    Review.ratingDistribution(id),
    Review.countByKeywords(id, keywordsByLabel),
    Review.findByListingId(id, { limit: LISTINGS.DETAIL_REVIEW_COUNT, userId }),
    Availability.findUnavailableRanges(id, todayIso()),
    Listing.isSavedBy(id, userId),
    Listing.findNearby(listing, LISTINGS.NEARBY_LIMIT),
  ]);

  logger.info(
    `[DB] Read listing ${listing.slug} from PostgreSQL — ${reviews.length} review(s), ` +
      `${images.roomCategories.length} room categor(ies), ` +
      `${amenities.amenityCategories.length} amenity categor(ies), ${nearby.length} nearby`
  );

  const document = {
    ...strip(listing),
    ...host,
    ...images,
    ...amenities,
    highlights,
    sleepingArrangements,
    thingsToKnow,
    ratingBreakdown: { distribution, categories: ratingCategories },
    reviewMentions: mentionChips(mentionCounts),
    reviews,
    // Kept under the name the existing components already read, now sourced
    // from the catalogue instead of the retired nearby_stays table.
    nearbyStays: nearby,
    unavailableRanges,
    isSaved,
  };

  return { listing: document, photos: flattenPhotos(images.roomCategories) };
}

/** The home page's listing. Same payload as detail, so one component serves both. */
async function getFeaturedListing({ userId = null } = {}) {
  const featured = await Listing.findFeatured();
  if (!featured) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "No published listings yet", CODES.NOT_FOUND);
  }
  return getListingDocument(featured.slug, { userId });
}

/**
 * Browse.
 *
 * A half-open or backwards date range is dropped rather than rejected: someone
 * mid-way through picking dates has a check-in and no check-out, and turning
 * that into an error page would break the search as they use it. Browse
 * degrades to "no date filter" instead.
 */
async function browseListings(query, { userId = null } = {}) {
  const { page, limit, checkIn, checkOut, ...rest } = query;

  const hasCompleteStay = Boolean(checkIn && checkOut && checkOut > checkIn);

  const { total, listings } = await Listing.browse({
    ...rest,
    page,
    limit,
    checkIn: hasCompleteStay ? checkIn : undefined,
    checkOut: hasCompleteStay ? checkOut : undefined,
    userId,
  });

  return {
    data: { listings },
    meta: { page, limit, total },
    // Echoed back so the UI can show "dates ignored" rather than silently
    // returning results that don't respect what the user typed.
    appliedFilters: {
      ...rest,
      checkIn: hasCompleteStay ? checkIn : null,
      checkOut: hasCompleteStay ? checkOut : null,
      datesApplied: hasCompleteStay,
    },
  };
}

async function getNearbyListings(identifier) {
  const listing = await requireListing(identifier);
  const listings = await Listing.findNearby(listing, LISTINGS.NEARBY_LIMIT);
  return { listings, city: listing.city, region: listing.region };
}

/**
 * The calendar payload. Bookings and host blocks arrive already merged and
 * already converted to half-open ranges — see models/availability.model.
 */
async function getAvailability(identifier) {
  const listing = await requireListing(identifier);
  const from = todayIso();

  return {
    listingId: listing.id,
    slug: listing.slug,
    // Never bookable before today, whatever the listing says.
    bookableFrom:
      listing.bookableFrom && listing.bookableFrom > from ? listing.bookableFrom : from,
    bookableUntil: listing.bookableUntil,
    maxGuests: listing.maxGuests,
    minimumNights: listing.minimumNights,
    maximumNights: listing.maximumNights,
    checkInWindow: listing.checkInWindow,
    checkOutTime: listing.checkOutTime,
    unavailableRanges: await Availability.findUnavailableRanges(listing._id, from),
  };
}

/** The reviews modal: paginated, sortable, filterable by mention chip. */
async function getListingReviews(identifier, query, { userId = null } = {}) {
  const listing = await requireListing(identifier);

  const { page, limit, sort, mention } = query;
  const keywords = mention ? MENTION_TOPICS[mention]?.keywords ?? [] : [];
  const offset = (page - 1) * limit;

  const [{ total, reviews }, mentionCounts, distribution, categories] = await Promise.all([
    Review.search(listing._id, { keywords, sort, limit, offset, userId }),
    Review.countByKeywords(listing._id, keywordsByLabel),
    Review.ratingDistribution(listing._id),
    Content.findRatingCategories(listing._id),
  ]);

  logger.info(
    `[DB] Read reviews for ${listing.slug} — page ${page}, ${reviews.length} of ${total} match(es), ` +
      `sort=${sort} mention=${mention ?? "none"}`
  );

  return {
    data: {
      rating: listing.rating,
      count: listing.reviewsCount,
      breakdown: { distribution, categories },
      mentions: mentionChips(mentionCounts),
      mentionCounts,
      reviews,
      appliedFilters: { sort, mention: mention ?? null },
    },
    meta: { page, limit, total },
  };
}

module.exports = {
  requireListing,
  getListingDocument,
  getFeaturedListing,
  browseListings,
  getNearbyListings,
  getAvailability,
  getListingReviews,
};
