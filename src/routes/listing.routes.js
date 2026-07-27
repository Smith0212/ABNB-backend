const { Router } = require("express");
const listingController = require("../controllers/listing.controller");
const bookingController = require("../controllers/booking.controller");
const listingValidation = require("../validations/listing.validation");
const bookingValidation = require("../validations/booking.validation");
const validate = require("../middlewares/validate.middleware");
const authenticate = require("../middlewares/auth.middleware");

const router = Router();

// Public
router.get("/", listingController.getAll);
router.get("/:id", validate(listingValidation.getListing), listingController.getById);
router.get(
  "/:id/reviews",
  validate(listingValidation.getListingReviews),
  listingController.getReviews
);
// POST, not GET: this writes to the listing and calls a paid external service.
// The read path already exists — a stored summary rides along on GET /:id.
router.post(
  "/:id/review-summary",
  validate(listingValidation.generateReviewSummary),
  listingController.generateReviewSummary
);
router.get(
  "/:id/availability",
  validate(bookingValidation.getAvailability),
  bookingController.getAvailability
);
router.get("/:id/quote", validate(bookingValidation.getQuote), bookingController.getQuote);

// Protected (JWT bearer)
router.post(
  "/:id/reservations",
  authenticate,
  validate(bookingValidation.createReservation),
  bookingController.createReservation
);

module.exports = router;
