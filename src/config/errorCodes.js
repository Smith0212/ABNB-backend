/**
 * Machine-readable error codes.
 *
 * The `message` on an error envelope is for a human and may be reworded at any
 * time; `code` is the contract a client branches on. The frontend maps
 * EMAIL_NOT_VERIFIED to a "resend the code" prompt and OTP_COOLDOWN to a
 * countdown — neither can be driven by matching on prose.
 */
module.exports = {
  VALIDATION_FAILED: "VALIDATION_FAILED",

  // Auth transport
  MISSING_TOKEN: "MISSING_TOKEN",
  INVALID_TOKEN: "INVALID_TOKEN",
  TOKEN_EXPIRED: "TOKEN_EXPIRED",
  SESSION_REVOKED: "SESSION_REVOKED",

  // Accounts
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  EMAIL_TAKEN: "EMAIL_TAKEN",
  ACCOUNT_BLOCKED: "ACCOUNT_BLOCKED",
  EMAIL_NOT_VERIFIED: "EMAIL_NOT_VERIFIED",

  // One-time codes
  OTP_INVALID: "OTP_INVALID",
  OTP_EXPIRED: "OTP_EXPIRED",
  OTP_ATTEMPTS_EXCEEDED: "OTP_ATTEMPTS_EXCEEDED",
  OTP_COOLDOWN: "OTP_COOLDOWN",

  // Resources
  NOT_FOUND: "NOT_FOUND",
  DUPLICATE: "DUPLICATE",
  UNAVAILABLE_DATES: "UNAVAILABLE_DATES",

  RATE_LIMITED: "RATE_LIMITED",
  INTERNAL: "INTERNAL",
};
