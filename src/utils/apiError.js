/**
 * Operational error with an HTTP status code and optional detail list.
 * Throw from any layer; the central error middleware turns it into the
 * standard error envelope.
 */
class ApiError extends Error {
  constructor(statusCode, message, errors = []) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.errors = errors;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

module.exports = ApiError;
