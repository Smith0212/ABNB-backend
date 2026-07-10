const ApiError = require("../utils/apiError");
const { sendError } = require("../utils/response");
const { HTTP_STATUS } = require("../config/constants");
const logger = require("../utils/logger");
const env = require("../config/env");

/** 404 for unmatched routes — forwarded into the error handler below. */
const notFound = (req, _res, next) => {
  next(new ApiError(HTTP_STATUS.NOT_FOUND, `Route not found: ${req.method} ${req.originalUrl}`));
};

/** Central error handler: every error ends up here and leaves in the standard envelope. */
// eslint-disable-next-line no-unused-vars
const errorHandler = (err, _req, res, _next) => {
  if (err instanceof ApiError) {
    return sendError(res, {
      statusCode: err.statusCode,
      message: err.message,
      errors: err.errors,
    });
  }

  // Malformed JSON body from express.json()
  if (err.type === "entity.parse.failed") {
    return sendError(res, {
      statusCode: HTTP_STATUS.BAD_REQUEST,
      message: "Invalid JSON body",
    });
  }

  logger.error(err.stack || err.message);
  return sendError(res, {
    statusCode: HTTP_STATUS.INTERNAL,
    message: env.nodeEnv === "development" ? err.message : "Internal server error",
  });
};

module.exports = { notFound, errorHandler };
