const { randomUUID } = require("crypto");
const { client, isReady } = require("../config/redis");
const logger = require("../utils/logger");

/**
 * Cross-process single-flight.
 *
 * The in-process guard in reviewSummary.service.js stops one server from
 * calling the model twice for the same listing. It cannot stop two *servers*
 * from doing it, because it is a JavaScript variable and each copy of the
 * process has its own. This is the same guarantee at the level Redis can see.
 *
 * Mechanism: `SET key value NX` means "set this, but only if nothing is
 * already there". Redis runs one command at a time, so among any number of
 * simultaneous callers exactly one succeeds. No ties, no coordination.
 */

/**
 * Returned when Redis is unavailable. The caller proceeds unguarded, which is
 * precisely how the code behaved before this file existed — degrading to a
 * possible duplicate model call is far better than degrading to no summary.
 */
const DEGRADED = Symbol("lock:degraded");

/**
 * Release by compare-and-delete, as one uninterruptible step.
 *
 * A plain DEL is wrong: if the holder overruns its TTL the lock expires, the
 * next caller takes it, and then the first caller's DEL removes *that*
 * caller's lock — letting a third in and reintroducing the duplicate call this
 * whole file exists to prevent. Checking the token first means a lock can only
 * ever be released by whoever currently owns it.
 */
const RELEASE = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
  end
  return 0
`;

/**
 * @param {number} ttlMs must exceed the work it guards, or the lock expires
 *   mid-flight and a second caller starts anyway.
 * @returns {Promise<string|Symbol|null>} an ownership token, DEGRADED when
 *   Redis is unavailable, or null when someone else holds the lock.
 */
async function acquire(key, ttlMs) {
  if (!isReady()) return DEGRADED;
  try {
    // Random per acquisition, so RELEASE can tell this holder from the next.
    const token = randomUUID();
    const ok = await client.set(key, token, "PX", ttlMs, "NX");
    return ok ? token : null;
  } catch (err) {
    logger.warn(`Lock acquire failed (${key}): ${err.message}`);
    return DEGRADED;
  }
}

async function release(key, token) {
  if (!isReady() || !token || token === DEGRADED) return;
  try {
    await client.eval(RELEASE, 1, key, token);
  } catch (err) {
    // The TTL is the backstop — a leaked lock releases itself on expiry.
    logger.warn(`Lock release failed (${key}): ${err.message}`);
  }
}

module.exports = { acquire, release, DEGRADED };
