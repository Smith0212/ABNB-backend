const Joi = require("joi");
const { identifier } = require("./common");

/** Joi schemas for listing reports. */

const createReport = {
  body: Joi.object({
    listingId: identifier,
    // Validated against the catalogue in report.service, which returns a
    // field-level 422 — the set of codes lives in the database, not here.
    reasonCode: Joi.string().trim().max(60).required().messages({
      "any.required": "Choose a reason",
    }),
    details: Joi.string().trim().max(2000).allow("", null),
    contactEmail: Joi.string().email().max(254).allow("", null).messages({
      "string.email": "Enter a valid email address",
    }),
  }),
};

module.exports = { createReport };
