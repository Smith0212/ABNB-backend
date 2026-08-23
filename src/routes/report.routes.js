const { Router } = require("express");
const reportController = require("../controllers/report.controller");
const reportValidation = require("../validations/report.validation");
const validate = require("../middlewares/validate.middleware");
const { optionalUser } = require("../middlewares/auth.middleware");
const rateLimit = require("../middlewares/rateLimit.middleware");
const { RATE_LIMIT } = require("../config/constants");

const router = Router();

// Read by the report dialog so the wording is never hard-coded in the UI.
router.get("/reasons", reportController.getReasons);

/**
 * optionalUser: reporting stays open to signed-out visitors — someone without
 * an account is exactly the person most likely to have just been scammed. The
 * token is read when present so the report can be attributed and duplicates
 * blocked.
 */
router.post(
  "/",
  optionalUser,
  rateLimit(RATE_LIMIT.REPORT),
  validate(reportValidation.createReport),
  reportController.createReport
);

module.exports = router;
