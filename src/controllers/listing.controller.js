const listingService = require("../services/listing.service");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess, buildMeta } = require("../utils/response");

/**
 * Listing controller — thin by design: validation happens in middleware, data
 * access in models/services.
 *
 * Everything under /listings/:identifier/reviews lives in review.controller.
 */

const browse = asyncHandler(async (req, res) => {
  const { data, meta, appliedFilters } = await listingService.browseListings(
    req.query,
    { userId: req.user?.id ?? null }
  );
  sendSuccess(res, {
    message: "Listings fetched",
    data: { ...data, appliedFilters },
    meta: buildMeta(meta),
  });
});

const getFeatured = asyncHandler(async (req, res) => {
  const data = await listingService.getFeaturedListing({
    userId: req.user?.id ?? null,
  });
  sendSuccess(res, { message: "Featured listing fetched", data });
});

const getByIdentifier = asyncHandler(async (req, res) => {
  const data = await listingService.getListingDocument(req.params.identifier, {
    userId: req.user?.id ?? null,
  });
  sendSuccess(res, { message: "Listing fetched", data });
});

const getNearby = asyncHandler(async (req, res) => {
  const data = await listingService.getNearbyListings(req.params.identifier);
  sendSuccess(res, { message: "Nearby listings fetched", data });
});

const getAvailability = asyncHandler(async (req, res) => {
  const data = await listingService.getAvailability(req.params.identifier);
  sendSuccess(res, { message: "Availability fetched", data });
});

module.exports = { browse, getFeatured, getByIdentifier, getNearby, getAvailability };
