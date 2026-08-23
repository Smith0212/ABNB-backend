const bookingService = require("../services/booking.service");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess, buildMeta } = require("../utils/response");
const { HTTP_STATUS } = require("../config/constants");

/** Availability and quotes are public; bookings require a verified account. */

const getQuote = asyncHandler(async (req, res) => {
  const quote = await bookingService.getQuote(req.params.identifier, req.query);
  sendSuccess(res, { message: "Quote calculated", data: { quote } });
});

const createBooking = asyncHandler(async (req, res) => {
  const data = await bookingService.createBooking(
    req.params.identifier,
    req.user.id,
    req.body
  );
  sendSuccess(res, {
    statusCode: HTTP_STATUS.CREATED,
    message: "Booking confirmed",
    data,
  });
});

const listBookings = asyncHandler(async (req, res) => {
  const { data, meta } = await bookingService.listBookings(req.user.id, req.query);
  sendSuccess(res, { message: "Bookings fetched", data, meta: buildMeta(meta) });
});

const getBooking = asyncHandler(async (req, res) => {
  const data = await bookingService.getBooking(req.params.uuid, req.user.id);
  sendSuccess(res, { message: "Booking fetched", data });
});

const cancelBooking = asyncHandler(async (req, res) => {
  const data = await bookingService.cancelBooking(req.params.uuid, req.user.id);
  sendSuccess(res, { message: "Booking cancelled", data });
});

module.exports = { getQuote, createBooking, listBookings, getBooking, cancelBooking };
