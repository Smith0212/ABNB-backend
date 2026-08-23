const ApiError = require("../utils/apiError");
const { sendError } = require("../utils/response");
const { HTTP_STATUS } = require("../config/constants");
const ERROR_CODES = require("../config/errorCodes");
const logger = require("../utils/logger");
const env = require("../config/env");

/** 404 for unmatched routes — forwarded into the error handler below. */
const notFound = (req, _res, next) => {
  next(
    new ApiError(
      HTTP_STATUS.NOT_FOUND,
      `Route not found: ${req.method} ${req.originalUrl}`,
      ERROR_CODES.NOT_FOUND
    )
  );
};

/**
 * Central error handler: every error ends up here and leaves in the standard
 * envelope. No route builds a failure body by hand — failures are thrown.
 */
// eslint-disable-next-line no-unused-vars
const errorHandler = (err, _req, res, _next) => {
  if (err instanceof ApiError) {
    return sendError(res, {
      statusCode: err.statusCode,
      message: err.message,
      code: err.code,
      errors: err.errors,
    });
  }

  // Malformed JSON body from express.json()
  if (err.type === "entity.parse.failed") {
    return sendError(res, {
      statusCode: HTTP_STATUS.BAD_REQUEST,
      message: "Invalid JSON body",
      code: ERROR_CODES.VALIDATION_FAILED,
    });
  }

  /**
   * A unique-violation that reached here is a constraint the calling code
   * failed to anticipate. Report it as a conflict rather than a 500 — it is
   * the client's request that collided, not the server that broke.
   */
  if (err.code === "23505") {
    return sendError(res, {
      statusCode: HTTP_STATUS.CONFLICT,
      message: "That already exists",
      code: ERROR_CODES.DUPLICATE,
    });
  }

  logger.error(err.stack || err.message);
  return sendError(res, {
    statusCode: HTTP_STATUS.INTERNAL,
    // The message can name internals (a column, a constraint, a host), so it
    // only travels in development.
    message: env.nodeEnv === "development" ? err.message : "Internal server error",
    code: ERROR_CODES.INTERNAL,
  });
};

module.exports = { notFound, errorHandler };
