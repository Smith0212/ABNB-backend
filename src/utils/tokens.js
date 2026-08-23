const crypto = require("crypto");
const { OTP } = require("../config/constants");

/**
 * Token and one-time-code primitives.
 *
 * The rule this file exists to enforce: nothing a caller can present is ever
 * stored. Sessions store a SHA-256 of the JWT, OTPs store a SHA-256 of the six
 * digits, reset tokens store a SHA-256 of the random bytes. A dump of the
 * database therefore yields nothing that can be replayed against the API.
 *
 * SHA-256 rather than bcrypt here, deliberately: these are high-entropy random
 * values, not passwords. There is no dictionary to attack, so the slowness
 * that protects a password buys nothing — and a session lookup happens on
 * every authenticated request, where bcrypt's cost would be paid constantly.
 */

const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");

/** Random id for a JWT, so two tokens minted in the same second still differ. */
const jti = () => crypto.randomBytes(16).toString("hex");

/**
 * A zero-padded numeric code. `randomInt` is rejection-sampled by Node, so
 * every value in the range is equally likely — `randomBytes % 1000000` is not,
 * and would make some codes measurably more common than others.
 */
const otpCode = () => {
  const max = 10 ** OTP.LENGTH;
  return String(crypto.randomInt(0, max)).padStart(OTP.LENGTH, "0");
};

const resetToken = () => crypto.randomBytes(OTP.RESET_TOKEN_BYTES).toString("hex");

/**
 * Constant-time comparison of two hex digests.
 *
 * `a === b` on strings returns as soon as it finds a differing character, so
 * the time it takes reveals how many leading characters matched — enough,
 * over many attempts, to reconstruct the value one character at a time.
 */
const safeEqualHex = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
};

/**
 * "a•••@example.com" — enough for the user to recognise which address a code
 * went to, not enough for a stranger to learn the address from the response.
 */
const maskEmail = (email) => {
  const [local = "", domain = ""] = String(email).split("@");
  if (!domain) return "•••";
  const head = local.slice(0, 1);
  return `${head}${"•".repeat(Math.max(local.length - 1, 1))}@${domain}`;
};

module.exports = { sha256, jti, otpCode, resetToken, safeEqualHex, maskEmail };
