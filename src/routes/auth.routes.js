const { Router } = require("express");
const authController = require("../controllers/auth.controller");
const authValidation = require("../validations/auth.validation");
const validate = require("../middlewares/validate.middleware");
const { requireSession } = require("../middlewares/auth.middleware");
const rateLimit = require("../middlewares/rateLimit.middleware");
const { RATE_LIMIT } = require("../config/constants");

/**
 * Two rate-limit budgets here, not one. Credential endpoints get the `AUTH`
 * bucket; anything that sends or checks a one-time code gets the tighter `OTP`
 * bucket, because each of those can cost an email and the code itself is only
 * six digits.
 */
const router = Router();

const authLimit = rateLimit(RATE_LIMIT.AUTH);
const otpLimit = rateLimit(RATE_LIMIT.OTP);

router.post("/signup", authLimit, validate(authValidation.signup), authController.signup);
router.post("/signin", authLimit, validate(authValidation.signin), authController.signin);
router.post("/refresh", authLimit, validate(authValidation.refresh), authController.refresh);
router.post(
  "/reset-password",
  authLimit,
  validate(authValidation.resetPassword),
  authController.resetPassword
);

router.post(
  "/forgot-password",
  otpLimit,
  validate(authValidation.forgotPassword),
  authController.forgotPassword
);
router.post(
  "/verify-otp",
  otpLimit,
  validate(authValidation.verifyOtp),
  authController.verifyOtp
);
// Unauthenticated on purpose: the code is the proof, so verification can be
// finished on whichever device the email arrived on.
router.post(
  "/verify-email",
  otpLimit,
  validate(authValidation.verifyEmail),
  authController.verifyEmail
);
router.post(
  "/resend-verification",
  otpLimit,
  validate(authValidation.resendVerification),
  authController.resendVerification
);

/**
 * requireSession, not requireUser: an unverified account must be able to read
 * its own profile — that is how the UI knows to prompt for the code — and to
 * sign out.
 */
router.get("/me", requireSession, authController.me);
router.post("/logout", requireSession, authController.logout);

/**
 * The pre-session names, kept working. lib/api.js and any saved Postman
 * collection still call these; an alias costs two lines, a 404 costs a
 * debugging session.
 */
router.post("/register", authLimit, validate(authValidation.signup), authController.signup);
router.post("/login", authLimit, validate(authValidation.signin), authController.signin);

module.exports = router;
