const { Router } = require("express");
const reviewController = require("../controllers/review.controller");
const reviewValidation = require("../validations/review.validation");
const validate = require("../middlewares/validate.middleware");
const { requireUser } = require("../middlewares/auth.middleware");

/**
 * Reviews addressed on their own, by uuid.
 *
 * Reading and writing them stays under the listing they belong to, because
 * that is the only context they make sense in. Deletion does not: the caller
 * holds a review reference and nothing else.
 */
const router = Router();

router.delete(
  "/:uuid",
  requireUser,
  validate(reviewValidation.deleteReview),
  reviewController.deleteReview
);

module.exports = router;
