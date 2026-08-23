const Joi = require("joi");

/**
 * Field types shared across resources, so a listing identifier means the same
 * thing on every route that takes one.
 */

/**
 * Joi.date() would coerce to a Date object and re-introduce the timezone
 * ambiguity booking.service exists to avoid. This keeps the string, while
 * still rejecting "2026-02-31".
 */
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

/** A listing slug or id — both are lowercase kebab strings. */
const identifier = Joi.string()
  .pattern(/^[a-z0-9-]+$/)
  .max(64)
  .required()
  .messages({ "string.pattern.base": "is not a valid listing reference" });

const identifierParams = Joi.object({ identifier });

/** Every externally-addressable row is addressed by uuid. */
const uuid = Joi.string().guid({ version: "uuidv4" }).required().messages({
  "string.guid": "is not a valid reference",
});

const uuidParams = Joi.object({ uuid });

const pagination = (defaultLimit, maxLimit) => ({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(maxLimit).default(defaultLimit),
});

module.exports = { isoDate, identifier, identifierParams, uuid, uuidParams, pagination };
