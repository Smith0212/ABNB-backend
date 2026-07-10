const listingService = require("../services/listing.service");
const Listing = require("../models/listing.model");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess } = require("../utils/response");
const { HTTP_STATUS } = require("../config/constants");

/**
 * Listing controller — thin by design:
 * validation happens in middleware, data access in models/services.
 */

const getAll = asyncHandler(async (_req, res) => {
  const listings = await Listing.findAll();
  sendSuccess(res, { message: "Listings fetched", data: { listings } });
});

const getById = asyncHandler(async (req, res) => {
  const data = await listingService.getListingDocument(req.params.id);
  sendSuccess(res, { message: "Listing fetched", data });
});

const getReviews = asyncHandler(async (req, res) => {
  const data = await listingService.getListingReviews(req.params.id, req.query);
  sendSuccess(res, { message: "Reviews fetched", data });
});

// Protected example (JWT): demonstrates auth + validation + model create.
const create = asyncHandler(async (req, res) => {
  const listing = await Listing.create(req.body);
  sendSuccess(res, {
    statusCode: HTTP_STATUS.CREATED,
    message: "Listing created",
    data: { listing, createdBy: req.user?.sub ?? null },
  });
});

module.exports = { getAll, getById, getReviews, create };
