const jwt = require("jsonwebtoken");
const env = require("../config/env");
const ApiError = require("../utils/apiError");
const { HTTP_STATUS } = require("../config/constants");

/**
 * JWT bearer authentication.
 * Expects: Authorization: Bearer <token>
 * On success attaches the decoded payload as req.user.
 */
const authenticate = (req, _res, next) => {
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");

  if (scheme !== "Bearer" || !token) {
    return next(
      new ApiError(HTTP_STATUS.UNAUTHORIZED, "Missing or malformed Authorization header")
    );
  }

  try {
    req.user = jwt.verify(token, env.jwt.secret);
    return next();
  } catch {
    return next(new ApiError(HTTP_STATUS.UNAUTHORIZED, "Invalid or expired token"));
  }
};

module.exports = authenticate;
