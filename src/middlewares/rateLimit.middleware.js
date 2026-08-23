const { client, isReady } = require("../config/redis");
const keys = require("../cache/keys");
const ApiError = require("../utils/apiError");
const logger = require("../utils/logger");
const { HTTP_STATUS } = require("../config/constants");

/**
 * Fixed-window rate limiter, counted in Redis so the budget is shared across
 * every instance rather than being per-process.
 *
 * Mechanism: INCR a per-client counter and put an expiry on it the first time
 * it appears. The counter vanishes on its own when the window ends, so there
 * is nothing to clean up and no stored state to grow.
 *
 * The window resets on the clock instead of sliding, so a burst straddling a
 * boundary can land up to 2× the limit. For protecting a metered LLM quota
 * that is fine; swapping in a sorted-set sliding window is a change confined
 * to this file if it ever isn't.
 */
// Destructured in the SCREAMING_CASE constants.js uses, so a route can pass a
// RATE_LIMIT entry straight through: rateLimit(RATE_LIMIT.REVIEW_SUMMARY).
const rateLimit = ({ BUCKET: bucket, WINDOW_SECONDS: windowSeconds, MAX: max }) => {
  /**
   * Fail at startup rather than at runtime. A misspelled option would
   * otherwise leave `max` undefined, every `hits > undefined` comparison
   * false, and the limiter silently disabled — a hole nothing would surface
   * until the bill arrived.
   */
  if (!bucket || !Number.isFinite(windowSeconds) || !Number.isFinite(max)) {
    throw new Error(
      `rateLimit misconfigured: expected { BUCKET, WINDOW_SECONDS, MAX }, got ` +
        JSON.stringify({ bucket, windowSeconds, max })
    );
  }

  return async (req, _res, next) => {
    /**
     * No Redis, no limiting. Blocking every request when the cache is down
     * would take a working endpoint offline to protect a budget — the wrong
     * trade for this API. Flip this to a 503 if the LLM bill matters more
     * than availability.
     */
    if (!isReady()) return next();

    /**
     * Requires app.set("trust proxy", …) — see app.js. Behind a platform
     * proxy without it, req.ip is the proxy's address for everyone, and the
     * first visitor to hit the limit locks out every other visitor.
     */
    const key = keys.rateLimit(bucket, req.ip);

    let hits;
    try {
      hits = await client.incr(key);
      // Only on creation: re-expiring on every hit would let a steady stream
      // of requests push the window forward forever and never reset.
      if (hits === 1) await client.expire(key, windowSeconds);
    } catch (err) {
      logger.warn(`Rate limit check failed (${key}): ${err.message}`);
      return next();
    }

    if (hits > max) {
      return next(
        new ApiError(
          HTTP_STATUS.TOO_MANY_REQUESTS,
          "Too many requests. Please wait a little before trying again."
        )
      );
    }

    return next();
  };
};

module.exports = rateLimit;
