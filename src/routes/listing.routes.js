const { Router } = require("express");
const listingController = require("../controllers/listing.controller");
const reviewController = require("../controllers/review.controller");
const bookingController = require("../controllers/booking.controller");
const listingValidation = require("../validations/listing.validation");
const reviewValidation = require("../validations/review.validation");
const bookingValidation = require("../validations/booking.validation");
const validate = require("../middlewares/validate.middleware");
const { requireUser, optionalUser } = require("../middlewares/auth.middleware");
const rateLimit = require("../middlewares/rateLimit.middleware");
const { RATE_LIMIT } = require("../config/constants");

const router = Router();

/**
 * `/featured` is declared before `/:identifier`, or Express matches it as a
 * listing whose slug is the literal string "featured".
 */
router.get("/featured", optionalUser, listingController.getFeatured);

// Browse. optionalUser so a signed-in visitor's saved hearts come back filled.
router.get(
  "/",
  optionalUser,
  validate(listingValidation.browse),
  listingController.browse
);

router.get(
  "/:identifier",
  optionalUser,
  validate(listingValidation.getListing),
  listingController.getByIdentifier
);
router.get(
  "/:identifier/nearby",
  validate(listingValidation.getNearby),
  listingController.getNearby
);
router.get(
  "/:identifier/availability",
  validate(listingValidation.getAvailability),
  listingController.getAvailability
);
/**
 * Public: the booking card prices a stay before the guest signs in. Requiring
 * a token to see a total is how you lose the guest.
 */
router.get(
  "/:identifier/quote",
  validate(bookingValidation.getQuote),
  bookingController.getQuote
);

router.get(
  "/:identifier/reviews",
  optionalUser,
  validate(reviewValidation.getListingReviews),
  reviewController.getReviews
);

/**
 * Declared before nothing in particular, but note it must stay above any route
 * that could match "search" as a review uuid, should one ever be added here.
 *
 * GET, unlike the summary below: this reads, writes nothing, and calls no paid
 * service — the embedding model runs in-process. Rate limited all the same,
 * because that model competes with request handling for the event loop.
 */
router.get(
  "/:identifier/reviews/search",
  optionalUser,
  rateLimit(RATE_LIMIT.REVIEW_SEARCH),
  validate(reviewValidation.searchListingReviews),
  reviewController.searchReviews
);

/**
 * POST for the same reason the summary below is: a cache miss calls the
 * metered model. The question also belongs in a body rather than a query
 * string — it is free text of up to 300 characters, and a question containing
 * "&" or "#" should not have to survive URL encoding to be asked.
 */
router.post(
  "/:identifier/ask",
  rateLimit(RATE_LIMIT.LISTING_QA),
  validate(reviewValidation.askListing),
  reviewController.askListing
);

/**
 * POST, not GET: this writes to the listing and calls a paid external service.
 * The read path already exists — a stored summary rides along on GET /:id.
 */
router.post(
  "/:identifier/review-summary",
  rateLimit(RATE_LIMIT.REVIEW_SUMMARY),
  validate(reviewValidation.generateReviewSummary),
  reviewController.generateReviewSummary
);

/**
 * Writes. requireUser, not requireSession: an unverified account holds a
 * perfectly valid token, and without the verified gate could book and review
 * straight from curl.
 */
router.post(
  "/:identifier/reviews",
  requireUser,
  rateLimit(RATE_LIMIT.CREATE_REVIEW),
  validate(reviewValidation.createReview),
  reviewController.createReview
);
router.post(
  "/:identifier/bookings",
  requireUser,
  validate(bookingValidation.createBooking),
  bookingController.createBooking
);
// The pre-rename path, still the one the deployed frontend posts to.
router.post(
  "/:identifier/reservations",
  requireUser,
  validate(bookingValidation.createBooking),
  bookingController.createBooking
);

module.exports = router;
