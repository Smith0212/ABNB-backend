const Joi = require("joi");

/**
 * Joi schemas for availability, quotes and reservations.
 * Dates stay `YYYY-MM-DD` strings end to end — never Date objects, which
 * would re-introduce the timezone ambiguity booking.service avoids.
 */

// Joi.date() would coerce; this keeps the string but rejects "2026-02-31".
const isoDate = Joi.string()
  .pattern(/^\d{4}-\d{2}-\d{2}$/)
  .custom((value, helpers) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      return helpers.error("any.invalid");
    }
    return value;
  })
  .messages({
    "string.pattern.base": "must be a date in YYYY-MM-DD format",
    "any.invalid": "must be a real calendar date",
  });

const listingIdParams = Joi.object({
  id: Joi.string()
    .pattern(/^[a-z0-9-]+$/)
    .max(64)
    .required(),
});

const stay = {
  checkIn: isoDate.required(),
  checkOut: isoDate.required(),
  guests: Joi.number().integer().min(1).max(50).default(1),
};

const getAvailability = {
  params: listingIdParams,
};

const getQuote = {
  params: listingIdParams,
  query: Joi.object(stay),
};

const createReservation = {
  params: listingIdParams,
  // The client never sends a price: booking.service recomputes the total.
  body: Joi.object(stay),
};

const reservationIdParams = Joi.object({
  id: Joi.number().integer().positive().required(),
});

const getReservation = { params: reservationIdParams };
const cancelReservation = { params: reservationIdParams };

module.exports = {
  getAvailability,
  getQuote,
  createReservation,
  getReservation,
  cancelReservation,
};
