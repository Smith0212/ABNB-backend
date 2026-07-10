const { Router } = require("express");
const bookingController = require("../controllers/booking.controller");
const bookingValidation = require("../validations/booking.validation");
const validate = require("../middlewares/validate.middleware");
const authenticate = require("../middlewares/auth.middleware");

/**
 * Reservations the signed-in user owns. Creating one lives under the listing
 * it belongs to (see listing.routes); everything here is scoped to the token.
 */
const router = Router();

router.use(authenticate);

router.get("/", bookingController.listReservations);
router.get(
  "/:id",
  validate(bookingValidation.getReservation),
  bookingController.getReservation
);
router.delete(
  "/:id",
  validate(bookingValidation.cancelReservation),
  bookingController.cancelReservation
);

module.exports = router;
