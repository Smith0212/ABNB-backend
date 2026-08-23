const Joi = require("joi");
const { PAGINATION } = require("../config/constants");
const { isoDate, identifierParams, uuidParams, pagination } = require("./common");

/**
 * Joi schemas for availability, quotes and bookings.
 * Dates stay `YYYY-MM-DD` strings end to end.
 */

/**
 * The guest split. Infants and pets are recorded but excluded from occupancy —
 * booking.service checks `adults + children` against the listing's cap, and the
 * bookings_guest_split_valid CHECK constraint keeps the stored `guests` column
 * in step.
 */
const guestSplit = {
  adults: Joi.number().integer().min(1).max(16).default(1).messages({
    "number.min": "At least one adult",
    "number.max": "Up to 16 adults",
  }),
  children: Joi.number().integer().min(0).max(15).default(0),
  infants: Joi.number().integer().min(0).max(5).default(0),
  pets: Joi.number().integer().min(0).max(5).default(0),
};

const stay = {
  checkIn: isoDate.required(),
  checkOut: isoDate.required(),
  ...guestSplit,
};

const getQuote = {
  params: identifierParams,
  query: Joi.object(stay),
};

const createBooking = {
  params: identifierParams,
  // The client never sends a price: booking.service recomputes the total.
  body: Joi.object({
    ...stay,
    messageToHost: Joi.string().trim().max(1000).allow("", null),
  }),
};

const listBookings = {
  query: Joi.object(pagination(PAGINATION.DEFAULT_LIMIT, PAGINATION.MAX_LIMIT)),
};

const getBooking = { params: uuidParams };
const cancelBooking = { params: uuidParams };

module.exports = {
  getQuote,
  createBooking,
  listBookings,
  getBooking,
  cancelBooking,
};
