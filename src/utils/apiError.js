const ERROR_CODES = require("../config/errorCodes");

/**
 * Operational error with an HTTP status, a machine-readable code and an
 * optional field-level detail list. Throw from any layer; the central error
 * middleware is the only thing that turns one into a response.
 *
 * `code` is what clients branch on. It defaults from the status so existing
 * throw sites keep working without naming one, but any error a client has to
 * *react* to differently — rather than just display — should pass its own.
 */
const DEFAULT_CODE_BY_STATUS = {
  400: ERROR_CODES.VALIDATION_FAILED,
  401: ERROR_CODES.INVALID_TOKEN,
  403: ERROR_CODES.EMAIL_NOT_VERIFIED,
  404: ERROR_CODES.NOT_FOUND,
  409: ERROR_CODES.DUPLICATE,
  422: ERROR_CODES.VALIDATION_FAILED,
  429: ERROR_CODES.RATE_LIMITED,
};

class ApiError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} message
   * @param {Array<{field: string, message: string}>|string} [errorsOrCode]
   *   field-level details, or the error code when there are none
   * @param {string} [code]
   */
  constructor(statusCode, message, errorsOrCode = [], code) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;

    // Callers reach for one or the other far more often than both, so the
    // third argument accepts either rather than forcing an empty array in.
    const errors = Array.isArray(errorsOrCode) ? errorsOrCode : [];
    const explicitCode = Array.isArray(errorsOrCode) ? code : errorsOrCode;

    this.errors = errors;
    this.code =
      explicitCode ?? DEFAULT_CODE_BY_STATUS[statusCode] ?? ERROR_CODES.INTERNAL;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

module.exports = ApiError;
