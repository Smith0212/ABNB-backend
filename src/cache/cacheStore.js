const { client, isReady } = require("../config/redis");
const logger = require("../utils/logger");

/**
 * Fail-open JSON wrapper over the Redis client.
 *
 * Nothing in this file throws, ever. A cache is an optimisation, so every
 * failure — Redis unconfigured, unreachable, mid-reconnect, out of memory —
 * has to read as "not in the cache" and let the caller fall through to
 * PostgreSQL. The alternative is a 500 on a request the database could have
 * served perfectly well.
 *
 * The upshot: a caller can never distinguish "no Redis" from "genuine miss",
 * which is exactly the property that makes REDIS_URL optional.
 */

async function getJson(key) {
  if (!isReady()) return null;
  try {
    const raw = await client.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    logger.warn(`Cache read failed (${key}): ${err.message}`);
    return null;
  }
}

/** @param {number} ttlSeconds after which Redis deletes the key by itself. */
async function setJson(key, value, ttlSeconds) {
  if (!isReady()) return false;
  try {
    await client.set(key, JSON.stringify(value), "EX", ttlSeconds);
    return true;
  } catch (err) {
    logger.warn(`Cache write failed (${key}): ${err.message}`);
    return false;
  }
}

async function del(...keys) {
  if (!isReady() || keys.length === 0) return 0;
  try {
    return await client.del(...keys);
  } catch (err) {
    logger.warn(`Cache delete failed (${keys.join(", ")}): ${err.message}`);
    return 0;
  }
}

/** Add one to a counter, creating it at 1. Returns null when unavailable. */
async function incr(key) {
  if (!isReady()) return null;
  try {
    return await client.incr(key);
  } catch (err) {
    logger.warn(`Cache incr failed (${key}): ${err.message}`);
    return null;
  }
}

/**
 * Add a fractional amount to a counter, creating it at that amount.
 *
 * The summary's drift counter stopped being a count of reviews and became a
 * sum of how much each review added, which is rarely a whole number.
 *
 * INCRBYFLOAT replies with a bulk string rather than an integer, so the result
 * is coerced here — a caller comparing the raw reply against a numeric budget
 * would be comparing a string, and "10" < 1.5 is true in JavaScript.
 *
 * @returns {Promise<number|null>} null when Redis is unavailable, same
 *   fail-open contract as incr().
 */
async function incrByFloat(key, amount) {
  if (!isReady()) return null;
  try {
    return Number(await client.incrbyfloat(key, amount));
  } catch (err) {
    logger.warn(`Cache incrByFloat failed (${key}): ${err.message}`);
    return null;
  }
}

module.exports = { getJson, setJson, del, incr, incrByFloat };
