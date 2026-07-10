/**
 * Single place that shapes every API response, so all endpoints return a
 * consistent envelope:
 *   { success: true,  message, data }
 *   { success: false, message, errors }
 */

const sendSuccess = (res, { statusCode = 200, message = "OK", data = null }) =>
  res.status(statusCode).json({ success: true, message, data });

const sendError = (res, { statusCode = 500, message = "Internal server error", errors = [] }) =>
  res.status(statusCode).json({ success: false, message, errors });

module.exports = { sendSuccess, sendError };
