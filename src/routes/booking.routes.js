const { Router } = require("express");
const bookingController = require("../controllers/booking.controller");
const bookingValidation = require("../validations/booking.validation");
const validate = require("../middlewares/validate.middleware");
const { requireUser } = require("../middlewares/auth.middleware");

/**
 * Bookings the signed-in user owns. Creating one lives under the listing it
 * belongs to (see listing.routes); everything here is scoped to the token.
 *
 * Addressed by uuid throughout — the numeric id never leaves the database.
 */
const router = Router();

router.use(requireUser);

router.get("/", validate(bookingValidation.listBookings), bookingController.listBookings);
router.get("/:uuid", validate(bookingValidation.getBooking), bookingController.getBooking);
router.patch(
  "/:uuid/cancel",
  validate(bookingValidation.cancelBooking),
  bookingController.cancelBooking
);

/**
 * The pre-uuid name, kept so links already in the wild keep working. DELETE
 * read as "erase the booking"; it always did a status change, which
 * PATCH .../cancel says out loud.
 */
router.delete(
  "/:uuid",
  validate(bookingValidation.cancelBooking),
  bookingController.cancelBooking
);

module.exports = router;
