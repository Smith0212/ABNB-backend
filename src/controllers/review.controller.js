const reviewService = require("../services/review.service");
const reviewSummaryService = require("../services/reviewSummary.service");
const reviewSearchService = require("../services/reviewSearch.service");
const listingQaService = require("../services/listingQa.service");
const listingService = require("../services/listing.service");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess, buildMeta } = require("../utils/response");
const { HTTP_STATUS } = require("../config/constants");

/**
 * Review controller — reads, writes, and the AI summary over them.
 * Thin by design: validation is middleware, data access is models/services.
 */

const getReviews = asyncHandler(async (req, res) => {
  const { data, meta } = await listingService.getListingReviews(
    req.params.identifier,
    req.query,
    // Optional auth, so a signed-in reader gets `isMine` on their own review
    // and the delete control that goes with it.
    { userId: req.user?.id ?? null }
  );
  sendSuccess(res, { message: "Reviews fetched", data, meta: buildMeta(meta) });
});

const createReview = asyncHandler(async (req, res) => {
  const data = await reviewService.createReview(
    req.params.identifier,
    req.user,
    req.body
  );
  sendSuccess(res, {
    statusCode: HTTP_STATUS.CREATED,
    message: "Review published",
    data,
  });
});

const deleteReview = asyncHandler(async (req, res) => {
  const data = await reviewService.deleteReview(req.params.uuid, req.user);
  sendSuccess(res, { message: "Review removed", data });
});

/**
 * Semantic search over one listing's reviews.
 *
 * Separate from getReviews rather than another filter on it, because the two
 * answer different questions. getReviews is a paginated, sorted browse of
 * everything; this is "the handful most relevant to a question", ordered by
 * relevance, with a floor under it. Sharing an endpoint would mean `sort` and
 * `page` silently meaning nothing whenever `q` was present.
 */
const searchReviews = asyncHandler(async (req, res) => {
  const { data, meta } = await reviewSearchService.searchReviews(
    req.params.identifier,
    { ...req.query, userId: req.user?.id ?? null }
  );
  sendSuccess(res, { message: "Reviews searched", data, meta });
});

/**
 * Ask a question about a listing, answered from its reviews.
 *
 * Responds 200 with `insufficient: true` rather than 404 when the reviews do
 * not cover the question. Nothing is missing and nothing went wrong — the
 * honest answer is "guests have not mentioned this", and that is a result the
 * page needs to render, not an error it needs to handle.
 */
const askListing = asyncHandler(async (req, res) => {
  const data = await listingQaService.ask(req.params.identifier, {
    question: req.body.question,
    refresh: req.query.refresh,
  });
  sendSuccess(res, {
    message: data.insufficient ? "Not enough reviews cover this" : "Answer ready",
    data,
  });
});

/**
 * The identifier is handed straight to the service, not resolved here first.
 *
 * Resolving it here would read the listing row on every request — including the
 * ones the Redis cache is about to answer — which is exactly the query the
 * cache exists to avoid. The service does the lookup itself, after its L1 check
 * and only when it needs one, and raises the same 404.
 */
const generateReviewSummary = asyncHandler(async (req, res) => {
  const data = await reviewSummaryService.generate(req.params.identifier, req.query);
  sendSuccess(res, { message: "Review summary ready", data });
});

module.exports = {
  getReviews,
  searchReviews,
  askListing,
  createReview,
  deleteReview,
  generateReviewSummary,
};
