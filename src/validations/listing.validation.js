const Joi = require("joi");
const { REVIEWS, MENTION_KEYWORDS } = require("../config/constants");
const { SORTS } = require("../models/review.model");

/**
 * Joi schemas for the listing resource — one export per controller action.
 * Each export can define { params, query, body }; validate.middleware runs
 * whichever are present.
 */

const listingIdParams = Joi.object({
  id: Joi.string()
    .pattern(/^[a-z0-9-]+$/)
    .max(64)
    .required(),
});

const getListing = {
  params: listingIdParams,
};

const getListingReviews = {
  params: listingIdParams,
  query: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number()
      .integer()
      .min(1)
      .max(REVIEWS.MAX_LIMIT)
      .default(REVIEWS.DEFAULT_LIMIT),
    sort: Joi.string()
      .valid(...SORTS)
      .default("recent"),
    mention: Joi.string().valid(...Object.keys(MENTION_KEYWORDS)),
  }),
};

const generateReviewSummary = {
  params: listingIdParams,
  query: Joi.object({
    // Forces a regeneration even when a usable summary is already stored.
    refresh: Joi.boolean().default(false),
  }),
};

const createListing = {
  body: Joi.object({
    id: Joi.string().pattern(/^[a-z0-9-]+$/).max(64).required(),
    title: Joi.string().min(3).max(200).required(),
    type: Joi.string().min(3).max(200).required(),
    capacity: Joi.string().min(3).max(200).required(),
    price: Joi.number().integer().min(0).required(),
    nights: Joi.number().integer().min(1).default(1),
    guests: Joi.string().max(50).default("1 guest"),
    location: Joi.string().min(2).max(200).required(),
    description: Joi.string().allow("").max(5000).default(""),
  }),
};

module.exports = {
  getListing,
  getListingReviews,
  generateReviewSummary,
  createListing,
};
