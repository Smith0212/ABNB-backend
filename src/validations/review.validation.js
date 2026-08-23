const Joi = require("joi");
const { REVIEWS, MENTION_TOPICS, REVIEW_SEARCH, LISTING_QA } = require("../config/constants");
const { SORTS } = require("../models/review.model");
const { identifierParams, uuidParams } = require("./common");

/** Joi schemas for the review resource. */

const getListingReviews = {
  params: identifierParams,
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
    mention: Joi.string().valid(...Object.keys(MENTION_TOPICS)),
  }),
};

const searchListingReviews = {
  params: identifierParams,
  query: Joi.object({
    /*
     * A minimum length, because a one-character query embeds to a vector that
     * means nothing in particular and then confidently returns the ten reviews
     * nearest to nothing in particular. Short queries are the case where
     * semantic search looks most broken, and rejecting them is more honest
     * than ranking noise.
     */
    q: Joi.string().trim().min(2).max(300).required().messages({
      "string.min": "Search for at least two characters",
      "any.required": "What would you like to know about this stay?",
    }),
    limit: Joi.number()
      .integer()
      .min(1)
      .max(REVIEW_SEARCH.MAX_LIMIT)
      .default(REVIEW_SEARCH.DEFAULT_LIMIT),
  }),
};

const createReview = {
  params: identifierParams,
  body: Joi.object({
    rating: Joi.number().integer().min(1).max(5).required().messages({
      "any.required": "Choose a rating",
      "number.min": "Choose between 1 and 5 stars",
      "number.max": "Choose between 1 and 5 stars",
    }),
    /**
     * Long enough to be worth summarising, short enough that one review can't
     * dominate the prompt — llm.service truncates at MAX_BODY_CHARS anyway.
     */
    comment: Joi.string().trim().min(10).max(2000).required().messages({
      "string.min": "Tell us a little more — at least 10 characters",
      "any.required": "Write a few words about your stay",
    }),
    stayedIn: Joi.string().trim().max(60).allow("", null),
  }),
  // The author comes from the bearer token, never from the request body:
  // accepting a name or user id here would let anyone review as anyone.
};

const askListing = {
  params: identifierParams,
  body: Joi.object({
    /*
     * A longer minimum than search, because the two fail differently. A
     * two-word search shows a ranked list the reader judges for themselves; a
     * two-word question sends that same vague vector to a model and asks it to
     * write prose from the result. "Clean?" retrieves everything faintly about
     * cleanliness and invites an answer with no real question behind it.
     */
    question: Joi.string()
      .trim()
      .min(LISTING_QA.MIN_QUESTION_CHARS)
      .max(LISTING_QA.MAX_QUESTION_CHARS)
      .required()
      .messages({
        "string.min": "Ask a full question — a few words at least",
        "any.required": "What would you like to know about this stay?",
      }),
  }),
  query: Joi.object({
    // Skips the cached answer and asks the model again.
    refresh: Joi.boolean().default(false),
  }),
};

const deleteReview = { params: uuidParams };

const generateReviewSummary = {
  params: identifierParams,
  query: Joi.object({
    // Forces a regeneration even when a usable summary is already cached.
    refresh: Joi.boolean().default(false),
  }),
};

module.exports = {
  getListingReviews,
  searchListingReviews,
  askListing,
  createReview,
  deleteReview,
  generateReviewSummary,
};
