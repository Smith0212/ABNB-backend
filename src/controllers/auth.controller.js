const authService = require("../services/auth.service");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess } = require("../utils/response");
const { HTTP_STATUS } = require("../config/constants");

/**
 * Auth controller — thin by design. Validation is middleware, the session and
 * OTP rules live in auth.service.
 */

/** Recorded on each session row so a user can recognise their own devices. */
const clientMeta = (req) => ({
  userAgent: req.headers["user-agent"],
  ipAddress: req.ip,
});

const signup = asyncHandler(async (req, res) => {
  const data = await authService.signup(req.body, clientMeta(req));
  sendSuccess(res, {
    statusCode: HTTP_STATUS.CREATED,
    message: "Account created. Check your email for a verification code.",
    data,
  });
});

const signin = asyncHandler(async (req, res) => {
  const data = await authService.signin(req.body, clientMeta(req));
  sendSuccess(res, { message: "Signed in", data });
});

const refresh = asyncHandler(async (req, res) => {
  const data = await authService.refresh(req.body, clientMeta(req));
  sendSuccess(res, { message: "Session refreshed", data });
});

const logout = asyncHandler(async (req, res) => {
  // The hash comes from the guard, which already verified the token — the
  // request body has no say in which session gets revoked.
  const data = await authService.logout(req.tokenHash);
  sendSuccess(res, { message: "Signed out", data });
});

const me = asyncHandler(async (req, res) => {
  const data = await authService.getCurrentUser(req.user.id);
  sendSuccess(res, { message: "Current user", data });
});

const forgotPassword = asyncHandler(async (req, res) => {
  const data = await authService.forgotPassword(req.body);
  sendSuccess(res, {
    message: "If that email has an account, we've sent it a code.",
    data,
  });
});

const verifyOtp = asyncHandler(async (req, res) => {
  const data = await authService.verifyOtp(req.body);
  sendSuccess(res, { message: "Code verified", data });
});

const resetPassword = asyncHandler(async (req, res) => {
  const data = await authService.resetPassword(req.body);
  sendSuccess(res, {
    message: "Password updated. Sign in with your new password.",
    data,
  });
});

const verifyEmail = asyncHandler(async (req, res) => {
  const data = await authService.verifyEmail(req.body);
  sendSuccess(res, { message: "Email verified", data });
});

const resendVerification = asyncHandler(async (req, res) => {
  const data = await authService.resendVerification(req.body);
  sendSuccess(res, {
    message: "If that email needs verifying, we've sent it a code.",
    data,
  });
});

module.exports = {
  signup,
  signin,
  refresh,
  logout,
  me,
  forgotPassword,
  verifyOtp,
  resetPassword,
  verifyEmail,
  resendVerification,
};
