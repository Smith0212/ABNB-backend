const cacheStore = require("./cacheStore");
const keys = require("./keys");
const logger = require("../utils/logger");
const { CACHE, REVIEW_SUMMARY } = require("../config/constants");

/**
 * The review summary's view of Redis. Owns its two keys and its expiry, so no
 * other module has to know either.
 *
 * The central idea: the read path never checks whether a cached summary is
 * still accurate. It can't — checking means counting reviews in PostgreSQL,
 * which is the query this cache exists to eliminate. Instead the *write* path
 * announces itself through noteNewReview(), and a summary that is still
 * present is a summary that is still good.
 *
 * That leaves exactly two ways for a cached summary to disappear:
 *   1. enough new reviews arrived   → noteNewReview() deletes it
 *   2. it simply got old            → the TTL deletes it
 */

const read = (listingId) => cacheStore.getJson(keys.reviewSummary(listingId));

/**
 * Cache a freshly generated summary and reset the drift counter — this
 * summary covers every review that exists as of now, so the count of reviews
 * it doesn't cover is zero.
 */
async function write(listingId, summary) {
  const ok = await cacheStore.setJson(
    keys.reviewSummary(listingId),
    summary,
    CACHE.SUMMARY_TTL_SECONDS
  );
  await cacheStore.del(keys.reviewsSince(listingId), keys.reviewsArrived(listingId));
  return ok;
}

/**
 * Called once per newly inserted review, with how much that review added.
 *
 * Was an INCR of a review count; is now an INCRBYFLOAT of a novelty budget.
 * The reason is that counting treats every review as equal evidence, and they
 * are not: the 201st guest to call the location great changes nothing about a
 * summary that already says guests praise the location, while one report of a
 * problem nobody has raised changes it entirely. Under the old rule both cost
 * a model call, and on a mature listing almost every call regenerated the same
 * paragraph.
 *
 * `weight` is in [0, 1] and comes from utils/representative.noveltyWeight —
 * how far the review sits from the themes the current summary covers, or how
 * far its rating diverges from the average that summary was built on,
 * whichever is larger.
 *
 * @returns {Promise<{ drift: number, arrived: number, invalidated: boolean } | null>}
 *   null when Redis is unavailable — see the note in the branch below.
 */
async function noteNewReview(listingId, weight) {
  const drift = await cacheStore.incrByFloat(keys.reviewsSince(listingId), weight);

  // Redis is off or unreachable. Nothing to invalidate, and nothing is lost:
  // with no Redis the read path goes to PostgreSQL, whose own staleness check
  // recomputes the same drift directly from the rows and so notices without
  // being told.
  if (drift === null) {
    logger.info(`[REDIS] Unavailable — nothing to invalidate for ${listingId}; PostgreSQL will notice on its own`);
    return null;
  }

  /*
   * A raw count rides alongside the drift, in its own key.
   *
   * It backstops the case semantic invalidation cannot see: a flood of
   * near-identical reviews, each adding ~nothing, that never crosses the
   * budget however many arrive. The summary's claim that guests
   * "consistently" say something is about proportion, and proportion moves
   * even when meaning does not.
   */
  const arrived = (await cacheStore.incr(keys.reviewsArrived(listingId))) ?? 0;

  const overBudget = drift >= REVIEW_SUMMARY.DRIFT_BUDGET;
  const tooMany = arrived >= REVIEW_SUMMARY.MAX_NEW_REVIEWS_BEFORE_FORCE;

  if (!overBudget && !tooMany) {
    logger.info(
      `[REDIS] Drift for ${listingId} now ${drift.toFixed(2)}/${REVIEW_SUMMARY.DRIFT_BUDGET} ` +
        `after a review worth ${weight.toFixed(2)} (${arrived} since) — cached summary kept`
    );
    return { drift, arrived, invalidated: false };
  }

  await cacheStore.del(
    keys.reviewSummary(listingId),
    keys.reviewsSince(listingId),
    keys.reviewsArrived(listingId)
  );
  logger.info(
    `[REDIS] CACHE CLEARED for ${listingId} — ` +
      (overBudget
        ? `drift ${drift.toFixed(2)} reached the budget`
        : `${arrived} reviews arrived since it was generated`) +
      "; next request will regenerate"
  );
  return { drift, arrived, invalidated: true };
}

/** Unconditional drop, for an explicit regeneration. */
const invalidate = (listingId) =>
  cacheStore.del(
    keys.reviewSummary(listingId),
    keys.reviewsSince(listingId),
    keys.reviewsArrived(listingId)
  );

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait for another process's in-flight generation to land in the cache.
 *
 * Used by whoever lost the lock: rather than issuing a second identical model
 * call, or failing the request outright, watch for the winner's result and
 * return that. Both clients get a real summary and only one was paid for.
 *
 * Polling rather than pub/sub deliberately — the wait is a few seconds, and
 * subscribing would mean a second dedicated Redis connection open permanently
 * to deliver one message.
 *
 * @returns the summary, or null if the holder never produced one in time.
 */
async function waitForFill(listingId) {
  const deadline = Date.now() + CACHE.SUMMARY_WAIT_TIMEOUT_MS;

  while (Date.now() < deadline) {
    await sleep(CACHE.SUMMARY_WAIT_INTERVAL_MS);
    const filled = await read(listingId);
    if (filled) return filled;
  }
  return null;
}

module.exports = { read, write, noteNewReview, invalidate, waitForFill };
