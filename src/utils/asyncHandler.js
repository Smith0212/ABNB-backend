/**
 * Wraps an async controller so rejected promises are forwarded to the
 * central error middleware — no per-controller try/catch needed.
 */
const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

module.exports = asyncHandler;
