const Listing = require("../models/listing.model");
const Review = require("../models/review.model");
const llmService = require("./llm.service");
const summaryCache = require("../cache/reviewSummary.cache");
const lock = require("../cache/lock");
const keys = require("../cache/keys");
const embeddings = require("./embedding.service");
const { selectRepresentative, noveltyWeight, cosine } = require("../utils/representative");
const { pool } = require("../config/db");
const ApiError = require("../utils/apiError");
const logger = require("../utils/logger");
const { HTTP_STATUS, REVIEW_SUMMARY, CACHE } = require("../config/constants");

/**
 * Review summarisation, served from the cheapest source that still holds a good
 * answer.
 *
 *   L0  an in-process promise    a double-clicked button, deduped with no I/O
 *   L1  Redis                    shared across instances, expires by itself
 *   L2  listings.review_summary  durable; survives a Redis restart, and is what
 *                                GET /listings/:id server-renders
 *   L3  the model                slow, metered, last resort
 *
 * A miss walks down; a hit on the way back up refills the tier above it. So a
 * flushed Redis costs one PostgreSQL query per listing rather than a fresh model
 * call, and a cold instance warms itself on first use.
 *
 * Both cache tiers answer to one rule: **a summary is stale only when enough new
 * reviews have arrived.** Nothing else invalidates it, age included — the text
 * is a function of the reviews, so with no new reviews a regeneration spends a
 * model call to reproduce the paragraph it already has.
 *
 * They apply that rule from opposite directions, which is the interesting part.
 * L1 is *told*: reviewSummary.cache deletes the key once the threshold is
 * crossed, so a key that exists needs no checking and the read path does none.
 * L2 has nobody telling it anything, so it asks — one indexed COUNT of the
 * reviews written after its summary was. Correct, but it is a query, which is
 * exactly why L1 sits in front of it.
 *
 * Redis' 7-day TTL is a memory bound, not a freshness rule: when it fires, L2
 * re-validates by counting and usually just refills L1 with the same document.
 * The ways to force new text are a new review, `?refresh=true`, or clearing
 * listings.review_summary.
 */

/**
 * Generations in flight in *this* process, keyed by listing uuid.
 *
 * Kept alongside the Redis lock rather than replaced by it: this costs no round
 * trip and catches the overwhelmingly common case, two clicks on one server.
 * The Redis lock below catches the case this structurally cannot — two clicks
 * on two different servers.
 */
const inFlight = new Map();

/**
 * The cache is keyed on the listing's uuid, so the same listing has one entry
 * however the caller addressed it. A slug caller would otherwise write a second
 * copy of the same paragraph under a second key, and a rename would strand it.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The watermark a stored summary covers: the moment its input was read.
 *
 * @returns {number|null} epoch milliseconds, or null when there is nothing
 *   usable to date — no summary, or one whose timestamp won't parse.
 */
const coveredUpTo = (summary) => {
  if (!summary?.text) return null;

  const generatedAt = Date.parse(summary.generatedAt);
  return Number.isNaN(generatedAt) ? null : generatedAt;
};

/**
 * L2 freshness: has enough *new information* arrived since this summary?
 *
 * The question used to be "have two reviews arrived", which treats the 201st
 * "great location" review as equal evidence to the first report of a broken
 * lift. It is now a budget of novelty — each new review contributes between 0
 * and 1 according to how far it sits from the themes the summary covers, or
 * how far its rating diverges from the average it was built on.
 *
 * Age still plays no part, for the original reason: a summary is a function of
 * its input, so with no new reviews a regeneration spends a model call to
 * reproduce the paragraph it already has.
 *
 * Three ways to be stale, and the third is not optional:
 *
 *   drift    genuinely new things have been said.
 *   volume   a great many reviews have arrived even if each said little. A
 *            summary claiming guests "consistently" mention something makes a
 *            claim about proportion, and proportion moves with volume alone.
 *   noThemes there is no coverage map to measure against — a summary written
 *            before this mechanism existed, or one whose clustering failed.
 *            Without this branch, drift is always 0 and the summary is
 *            immortal: an absence of evidence read as evidence of absence.
 */
const hasDrifted = ({ arrived, drift, hasThemes }) => {
  if (!hasThemes) return arrived >= REVIEW_SUMMARY.INVALIDATE_AFTER_NEW_REVIEWS;
  return (
    drift >= REVIEW_SUMMARY.DRIFT_BUDGET ||
    arrived >= REVIEW_SUMMARY.MAX_NEW_REVIEWS_BEFORE_FORCE
  );
};

/**
 * Writes land in both tiers: PostgreSQL to keep it, Redis to serve it.
 *
 * Two ids, and they are not interchangeable. `_id` addresses the row;
 * `id` (the uuid) is the cache key.
 */
async function persist(listing, summary, themes) {
  /*
   * The summary and its coverage map go in together or not at all.
   *
   * They describe the same thing: the map says which themes the text covers,
   * and every later novelty score is measured against it. A summary saved with
   * the previous generation's map would score new reviews against themes its
   * own text never mentioned — and nothing would report a problem, because
   * both rows would look perfectly valid on their own.
   */
  const client = await pool.connect();
  let stored;
  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      "UPDATE listings SET review_summary = $2 WHERE id = $1 RETURNING review_summary",
      [listing._id, JSON.stringify(summary)]
    );
    stored = rows[0]?.review_summary ?? summary;

    await Listing.replaceSummaryThemes(client, listing._id, themes);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  logger.info(
    `[DB] Wrote summary for ${listing.slug} and ${themes.length} theme(s) to PostgreSQL`
  );

  const cached = await summaryCache.write(listing.id, stored);
  logger.info(
    cached
      ? `[REDIS] Wrote summary for ${listing.slug} to Redis — next read is served from cache`
      : `[REDIS] Could not write summary for ${listing.slug} (Redis off or unreachable) — next read falls back to PostgreSQL`
  );

  return stored;
}

/**
 * @param {Date} sampledAt when `reviews` was read out of PostgreSQL — *not* when
 *   the model answered.
 *
 *   The distinction matters because L2 counts reviews newer than this timestamp.
 *   Stamping it after the model call, which takes a second or two, would cover
 *   that window: a review inserted while the model was thinking would end up
 *   older than the summary that never saw it, and L2 would treat it as already
 *   accounted for. Stamping the moment the input was sampled makes the field
 *   mean exactly what the freshness check reads it as — "this summary covers
 *   every review that existed as of here".
 */
async function callModelAndStore(listing, corpus, sampledAt) {
  /*
   * Which reviews go to the model, and why not simply the most recent.
   *
   * The prompt affords about fifty reviews. Taking the fifty newest is cheap
   * and wrong on any listing with history: a theme that stopped being recent
   * becomes invisible however many guests raised it. On the seeded corpus one
   * listing carries twenty-six reviews about a broken lift, and none of them
   * are in its latest fifty — a summary built that way cannot mention the one
   * thing a guest most needs to know.
   *
   * Clustering the whole corpus and drawing from every theme in proportion
   * fixes it within the same budget and the same single model call. The same
   * pass produces the coverage map that later decides whether a new review is
   * worth regenerating for, which is why it is computed here rather than
   * separately.
   */
  const { sample, themes } = selectRepresentative(corpus, {
    sampleSize: REVIEW_SUMMARY.MAX_REVIEWS,
    themeCount: REVIEW_SUMMARY.THEME_COUNT,
  });

  logger.info(
    `[SUMMARY] ${listing.slug}: ${corpus.length} reviews → ${themes.length} themes → ` +
      `${sample.length} representative reviews ` +
      `(theme sizes: ${themes.map((t) => t.memberCount).join(", ")})`
  );

  const { text, model } = await llmService.summarizeReviews(
    sample.map((review) => ({ rating: review.rating, body: review.comment }))
  );

  /*
   * The average rating the summary was written against.
   *
   * Stored because the novelty score needs it: embeddings cannot tell praise
   * from complaint — measured on this corpus, "the wifi was excellent" and
   * "the wifi was unusable" sit at 0.70 cosine similarity — so a review's
   * distance from the average rating is the only signal that a covered topic
   * has acquired an opposite verdict.
   */
  const averageRating =
    corpus.reduce((sum, review) => sum + review.rating, 0) / corpus.length;

  const summary = {
    text,
    model,
    reviewCount: sample.length,
    corpusSize: corpus.length,
    averageRating: Number(averageRating.toFixed(2)),
    themeCount: themes.length,
    generatedAt: sampledAt.toISOString(),
  };

  await reportRegeneration(listing, summary);

  return persist(
    listing,
    summary,
    themes.map((theme) => ({
      ordinal: theme.ordinal,
      centroidSql: embeddings.toSql(theme.centroid),
      radius: theme.radius,
      memberCount: theme.memberCount,
      exemplarId: theme.exemplarId,
    }))
  );
}

/**
 * Compare a fresh summary against the one it replaces, and say so when they
 * are near-identical.
 *
 * Not a safety check — the new text is stored either way. It is the feedback
 * loop that makes DRIFT_BUDGET tunable rather than guessed: a regeneration
 * that produces the same paragraph is a model call the budget let through for
 * nothing. A stream of these means the budget is too low; never seeing one may
 * mean it is too high and summaries are staler than they need to be.
 *
 * Deliberately not the previous summary being fed *into* the prompt. Doing
 * that turns each summary into a re-encoding of a re-encoding: claims outlive
 * the reviews that justified them, the model anchors on text it is asked to
 * revise rather than replace, and the summary stops being a function of the
 * reviews — which is the property the whole cache is built on.
 */
async function reportRegeneration(listing, fresh) {
  const previous = listing.reviewSummary;
  if (!previous?.text) return;

  try {
    const [before, after] = await embeddings.embedDocuments([previous.text, fresh.text]);
    const similarity = cosine(before, after);

    if (similarity > 0.95) {
      logger.info(
        `[SUMMARY] ${listing.slug}: regenerated text is ${similarity.toFixed(3)} similar to the ` +
          `previous one — DRIFT_BUDGET (${REVIEW_SUMMARY.DRIFT_BUDGET}) may be too sensitive`
      );
    } else {
      logger.info(
        `[SUMMARY] ${listing.slug}: regenerated text differs from the previous one ` +
          `(similarity ${similarity.toFixed(3)}) — the regeneration was warranted`
      );
    }
  } catch (err) {
    // Diagnostics must never fail a summary that was generated successfully.
    logger.warn(`[SUMMARY] Could not compare against the previous summary: ${err.message}`);
  }
}

/**
 * L3, wrapped so that only one process in the cluster reaches the model for a
 * given listing at a time.
 */
async function generateGuarded(listing, reviews, sampledAt) {
  const lockKey = keys.reviewSummaryLock(listing.id);
  const token = await lock.acquire(lockKey, CACHE.SUMMARY_LOCK_TTL_MS);

  if (token === null) {
    // Another instance is already generating this one. Wait for its result
    // rather than paying for a second copy of the same paragraph.
    logger.info(
      `[REDIS] LOCK HELD ELSEWHERE — another server is already generating ${listing.slug}; waiting for its result instead of calling the LLM`
    );

    const filled = await summaryCache.waitForFill(listing.id);
    if (filled) {
      logger.info(
        `[REDIS] Picked up the other server's summary for ${listing.slug} from Redis — no LLM call made here`
      );
      return { ...filled, cached: true, source: "redis-wait" };
    }

    // The holder timed out or died. Its lock expires within seconds, so the
    // client's retry will win it. Same 503 the LLM service itself returns.
    throw new ApiError(
      HTTP_STATUS.SERVICE_UNAVAILABLE,
      "The summary service is unavailable right now. Please try again shortly."
    );
  }

  try {
    const stored = await callModelAndStore(listing, reviews, sampledAt);
    return { ...stored, cached: false, source: "llm" };
  } finally {
    await lock.release(lockKey, token);
  }
}

/**
 * Summarise a listing's most recent reviews.
 *
 * @param {string} identifier a listing uuid or slug
 * @param {{ refresh?: boolean }} options `refresh` skips both cache tiers and
 *   regenerates, but still takes the lock — a double-clicked "Regenerate" is
 *   still one model call.
 */
async function generate(identifier, { refresh = false } = {}) {
  /**
   * ── L1: Redis ─────────────────────────────────────────────────────────────
   *
   * Checked before the listing lookup, so a hit touches PostgreSQL zero times.
   * That is only possible when the caller already gave the uuid the cache is
   * keyed on — which the frontend does, because `listing.id` *is* the uuid. A
   * slug caller is resolved first and checks the same key one row-read later.
   *
   * The 404 below loses nothing by coming second: a cached summary can only
   * exist for a listing that existed when it was generated.
   */
  const directKey = UUID_RE.test(identifier) ? identifier : null;

  if (refresh) {
    logger.info(`[SUMMARY] ${identifier}: refresh=true — skipping Redis and PostgreSQL, regenerating`);
  } else if (directKey) {
    const hit = await summaryCache.read(directKey);
    if (hit) {
      logger.info(`[REDIS] CACHE HIT — summary for ${identifier} served from Redis, no DB or LLM call`);
      return { ...hit, cached: true, source: "redis" };
    }
    logger.info(`[REDIS] CACHE MISS — no summary in Redis for ${identifier}, falling through to PostgreSQL`);
  }

  const listing = await Listing.findByIdentifier(identifier);
  if (!listing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, `Listing not found: ${identifier}`);
  }
  const key = listing.id;

  // The slug caller's turn at L1, now that the uuid is known.
  if (!refresh && !directKey) {
    const hit = await summaryCache.read(key);
    if (hit) {
      logger.info(`[REDIS] CACHE HIT — summary for ${listing.slug} served from Redis`);
      return { ...hit, cached: true, source: "redis" };
    }
    logger.info(`[REDIS] CACHE MISS — no summary in Redis for ${listing.slug}`);
  }

  /**
   * ── L2: PostgreSQL ────────────────────────────────────────────────────────
   *
   * Redis missed but the durable copy may still be good — a restarted or evicted
   * cache, an expired TTL, or an instance that has never served this listing.
   * None of those say anything about whether the summary is *wrong*.
   *
   * One question decides it: how many reviews were written after this summary
   * was? An indexed COUNT that reads no review text. The bodies are not fetched
   * until that count says regenerate, so reuse — the common case — never pays
   * for 50 rows it won't use.
   */
  const stored = listing.reviewSummary;
  const generatedAt = refresh ? null : coveredUpTo(stored);

  if (generatedAt !== null) {
    /*
     * One query answers both halves of the rule: how many reviews arrived, and
     * how much they actually added. It reads no review text — only ratings and
     * vectors against eight centroids — so reuse, the common case, still never
     * pays for the bodies it will not use.
     */
    const since = await Review.driftSince(
      listing._id,
      new Date(generatedAt),
      stored.averageRating ?? listing.rating ?? 4
    );

    if (!hasDrifted(since)) {
      logger.info(
        `[DB] SUMMARY FROM POSTGRES — stored summary for ${listing.slug} still stands ` +
          `(${since.arrived} new review(s) worth ${since.drift.toFixed(2)}/${REVIEW_SUMMARY.DRIFT_BUDGET} ` +
          `of novelty), no LLM call; refilling Redis`
      );
      await summaryCache.write(key, stored);
      return { ...stored, cached: true, source: "postgres" };
    }

    logger.info(
      `[DB] Stored summary for ${listing.slug} has fallen behind — ${since.arrived} review(s) ` +
        `worth ${since.drift.toFixed(2)} novelty since it was generated` +
        (since.hasThemes ? "" : " (no coverage map — falling back to the count rule)") +
        "; regenerating"
    );
  }

  // Past this point we are definitely calling the model, so the bodies are
  // finally worth loading. The read is watermarked: `sampledAt` is what the next
  // L2 check will count reviews against — see callModelAndStore.
  const sampledAt = new Date();
  /*
   * The whole corpus, not a window over it. The clustering downstream cannot
   * know a theme exists if the rows carrying it were never read, so limiting
   * here would reintroduce exactly the blindness representative sampling
   * removes. Vectors are already stored, so this is one indexed read.
   */
  const reviews = await Review.findAllWithEmbeddings(listing._id);
  logger.info(`[DB] Read ${reviews.length} embedded review(s) from PostgreSQL for summarising ${listing.slug}`);
  if (reviews.length === 0) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "This listing has no reviews to summarise yet."
    );
  }

  // ── L0: this process ──────────────────────────────────────────────────────
  const pending = inFlight.get(key);
  if (pending) {
    logger.info(`[SUMMARY] ${listing.slug}: generation already running in this process — reusing it, no second LLM call`);
    return pending;
  }

  logger.info(
    `[SUMMARY] ${listing.slug}: no usable summary in Redis or PostgreSQL — needs generating`
  );

  const generation = generateGuarded(listing, reviews, sampledAt).finally(() =>
    inFlight.delete(key)
  );
  inFlight.set(key, generation);

  return generation;
}

/**
 * Tell the cache a review was added, and how much it added.
 *
 * Called from review.service after every successful insert. This is the
 * announcement the read path relies on instead of checking for itself — the
 * read path cannot check, because checking means querying PostgreSQL, which is
 * the query the cache exists to eliminate.
 *
 * The weight is computed here rather than in the cache layer because it needs
 * the listing's coverage map, and the cache has no database access by design.
 * A review that arrived before its vector was stored, or a listing with no map
 * yet, scores 1 — the most conservative reading, which degrades to the old
 * "every review counts" behaviour rather than silently ignoring the review.
 *
 * @param {{ _id: number, id: string }} listing
 * @param {{ embedding: number[]|null, rating: number }} review
 */
async function noteNewReview(listing, review) {
  let weight = 1;

  if (review.embedding) {
    const themes = await Listing.findSummaryThemes(listing._id);
    const averageRating = listing.reviewSummary?.averageRating ?? listing.rating ?? 4;
    weight = noveltyWeight(review, themes, averageRating);

    logger.info(
      `[SUMMARY] New review on ${listing.slug} scored ${weight.toFixed(2)} novelty ` +
        `against ${themes.length} covered theme(s)`
    );
  }

  return summaryCache.noteNewReview(listing.id, weight);
}

module.exports = { generate, noteNewReview };
