const bookingService = require("../services/booking.service");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess } = require("../utils/response");
const { HTTP_STATUS } = require("../config/constants");

/** Availability + quotes are public; reservations require a bearer token. */

const getAvailability = asyncHandler(async (req, res) => {
  const data = await bookingService.getAvailability(req.params.id);
  sendSuccess(res, { message: "Availability fetched", data });
});

const getQuote = asyncHandler(async (req, res) => {
  const data = await bookingService.getQuote(req.params.id, req.query);
  sendSuccess(res, { message: "Quote calculated", data });
});

const createReservation = asyncHandler(async (req, res) => {
  const data = await bookingService.createReservation(
    req.params.id,
    req.user.sub,
    req.body
  );
  sendSuccess(res, {
    statusCode: HTTP_STATUS.CREATED,
    message: "Reservation confirmed",
    data,
  });
});

const listReservations = asyncHandler(async (req, res) => {
  const data = await bookingService.listReservations(req.user.sub);
  sendSuccess(res, { message: "Reservations fetched", data });
});

const getReservation = asyncHandler(async (req, res) => {
  const data = await bookingService.getReservation(req.params.id, req.user.sub);
  sendSuccess(res, { message: "Reservation fetched", data });
});

const cancelReservation = asyncHandler(async (req, res) => {
  const data = await bookingService.cancelReservation(req.params.id, req.user.sub);
  sendSuccess(res, { message: "Reservation cancelled", data });
});

module.exports = {
  getAvailability,
  getQuote,
  createReservation,
  listReservations,
  getReservation,
  cancelReservation,
};
