const Joi = require("joi");

/** Joi schemas for the auth resource. */

const register = {
  body: Joi.object({
    email: Joi.string().email().max(254).required(),
    name: Joi.string().trim().min(2).max(80).required(),
    password: Joi.string().min(8).max(128).required(),
  }),
};

const login = {
  body: Joi.object({
    email: Joi.string().email().max(254).required(),
    password: Joi.string().max(128).required(),
  }),
};

module.exports = { register, login };
