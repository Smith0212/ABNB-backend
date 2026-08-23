const Joi = require("joi");
const { PAGINATION } = require("../config/constants");
const { SORTS } = require("../models/listing.model");
const { isoDate, identifierParams } = require("./common");

/**
 * Joi schemas for the listing resource.
 * The /listings/:identifier/reviews schemas live in review.validation.js.
 */

const getListing = { params: identifierParams };

/**
 * Browse.
 *
 * Dates are **optional and independently so**. A half-open range is not a
 * validation error — someone mid-way through picking dates has a check-in and
 * no check-out yet, and the service drops an incomplete range rather than
 * returning an error page. Requiring them together here would make that
 * impossible.
 */
const browse = {
  query: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number()
      .integer()
      .min(1)
      .max(PAGINATION.MAX_LIMIT)
      .default(PAGINATION.DEFAULT_LIMIT),
    q: Joi.string().trim().max(120).allow(""),
    guests: Joi.number().integer().min(1).max(50),
    minPrice: Joi.number().min(0),
    maxPrice: Joi.number().min(0),
    checkIn: isoDate,
    checkOut: isoDate,
    /**
     * Amenity codes to require, all of them.
     *
     * `single: true` is what makes both `?amenities=pool&amenities=wifi` and a
     * lone `?amenities=pool` arrive as an array — without it the single-value
     * case is a bare string and `.length` on it counts characters, so one
     * ticked box would demand that many matching amenities and return nothing.
     */
    amenities: Joi.array()
      .items(Joi.string().trim().lowercase().max(80))
      .single()
      .max(20)
      .default([]),
    // Mapped to an ORDER BY server-side — never used as SQL text.
    sort: Joi.string()
      .valid(...SORTS)
      .default("recommended"),
  }),
};

const getNearby = { params: identifierParams };
const getAvailability = { params: identifierParams };

module.exports = { getListing, browse, getNearby, getAvailability };
