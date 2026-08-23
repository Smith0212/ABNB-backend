const Joi = require("joi");
const { AUTH, OTP } = require("../config/constants");

/**
 * Joi schemas for the auth resource.
 *
 * Messages are written for the person filling in the form, not for a
 * developer: validate.middleware returns them field by field and the frontend
 * prints them directly under the input.
 */

const email = Joi.string().email().max(254).lowercase().trim().required().messages({
  "string.email": "Enter a valid email address",
  "any.required": "Email is required",
});

/**
 * At least one letter and one digit. Deliberately not a wall of character
 * classes: length does far more for strength than forced punctuation, and the
 * rules people can't satisfy are the rules that produce Password1!.
 */
const password = Joi.string()
  .min(AUTH.PASSWORD_MIN)
  .max(AUTH.PASSWORD_MAX)
  .pattern(/[A-Za-z]/, "letter")
  .pattern(/\d/, "digit")
  .required()
  .messages({
    "string.min": `Use at least ${AUTH.PASSWORD_MIN} characters`,
    "string.max": `Use at most ${AUTH.PASSWORD_MAX} characters`,
    "string.pattern.name": "Include at least one letter and one number",
    "any.required": "Password is required",
  });

const code = Joi.string()
  .length(OTP.LENGTH)
  .pattern(/^\d+$/)
  .required()
  .messages({
    "string.length": `Enter the ${OTP.LENGTH}-digit code`,
    "string.pattern.base": "The code is digits only",
    "any.required": "Enter the code we sent you",
  });

const signup = {
  body: Joi.object({
    name: Joi.string().trim().min(2).max(80).required().messages({
      "string.min": "Enter your name",
      "any.required": "Name is required",
    }),
    email,
    password,
    // Loose on purpose: phone formats vary by country and a strict pattern
    // rejects more real numbers than it catches fake ones.
    phone: Joi.string().trim().max(20).allow("", null),
    dateOfBirth: Joi.date().iso().less("now").allow(null).messages({
      "date.less": "Enter a date in the past",
    }),
  }),
};

const signin = {
  body: Joi.object({
    email,
    // Not the signup rules: an existing password predates them, and applying
    // them here would lock out accounts instead of letting them sign in.
    password: Joi.string().max(AUTH.PASSWORD_MAX).required().messages({
      "any.required": "Password is required",
    }),
  }),
};

const refresh = {
  body: Joi.object({
    refreshToken: Joi.string().required().messages({
      "any.required": "Refresh token is required",
    }),
  }),
};

const forgotPassword = { body: Joi.object({ email }) };

const verifyOtp = { body: Joi.object({ email, code }) };

const resetPassword = {
  body: Joi.object({
    resetToken: Joi.string().hex().required().messages({
      "any.required": "Reset token is required",
      "string.hex": "That reset link is malformed",
    }),
    password,
  }),
};

const verifyEmail = { body: Joi.object({ email, code }) };

const resendVerification = { body: Joi.object({ email }) };

module.exports = {
  signup,
  signin,
  refresh,
  forgotPassword,
  verifyOtp,
  resetPassword,
  verifyEmail,
  resendVerification,
};
