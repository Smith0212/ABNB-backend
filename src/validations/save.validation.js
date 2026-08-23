const Joi = require("joi");
const { PAGINATION } = require("../config/constants");
const { identifier, pagination } = require("./common");

/** Joi schemas for the wishlist. */

const setSaved = {
  body: Joi.object({
    listingId: identifier,
    /**
     * The desired state, not "flip it". Required rather than defaulted: a
     * client that forgot the field is expressing no intent, and guessing which
     * way to move the heart is how a double-tap desyncs it.
     */
    saved: Joi.boolean().required().messages({
      "any.required": "Say whether the listing should be saved",
    }),
  }),
};

const listSaved = {
  query: Joi.object(pagination(PAGINATION.DEFAULT_LIMIT, PAGINATION.MAX_LIMIT)),
};

module.exports = { setSaved, listSaved };
