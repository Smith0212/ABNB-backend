const jwt = require("jsonwebtoken");
const User = require("../models/user.model");
const password = require("../utils/password");
const ApiError = require("../utils/apiError");
const env = require("../config/env");
const { HTTP_STATUS } = require("../config/constants");

/**
 * Registration / login. Tokens carry `sub` (user id) and `email`, which is
 * what auth.middleware puts on req.user.
 */

const signToken = (user) =>
  jwt.sign({ sub: user.id, email: user.email }, env.jwt.secret, {
    expiresIn: env.jwt.expiresIn,
  });

async function register({ email, name, password: plain }) {
  const existing = await User.findByEmailWithHash(email);
  if (existing) {
    throw new ApiError(HTTP_STATUS.CONFLICT, "An account with that email already exists");
  }

  const user = await User.create({
    email,
    name,
    passwordHash: await password.hash(plain),
  });
  return { user, token: signToken(user) };
}

async function login({ email, password: plain }) {
  const record = await User.findByEmailWithHash(email);

  // Same error and roughly the same work either way — don't reveal which
  // emails have accounts.
  const ok = record ? await password.verify(plain, record.passwordHash) : false;
  if (!record || !ok) {
    throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Incorrect email or password");
  }

  const { passwordHash: _ignored, ...user } = record;
  return { user, token: signToken(user) };
}

async function getCurrentUser(id) {
  const user = await User.findById(id);
  if (!user) throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Account no longer exists");
  return { user };
}

module.exports = { register, login, getCurrentUser };
