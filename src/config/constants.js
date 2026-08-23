module.exports = {
  API_PREFIX: "/api/v1",

  HTTP_STATUS: {
    OK: 200,
    CREATED: 201,
    BAD_REQUEST: 400,
    UNAUTHORIZED: 401,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    CONFLICT: 409,
    UNPROCESSABLE: 422,
    TOO_MANY_REQUESTS: 429,
    INTERNAL: 500,
    SERVICE_UNAVAILABLE: 503,
  },
// Pagination Limits
  REVIEWS: {
    DEFAULT_LIMIT: 10,
    MAX_LIMIT: 50,
  },

  REVIEW_SUMMARY: {
    // How many of the latest reviews get sent to the model.
    MAX_REVIEWS: 50,
    // Each body is truncated to this before being sent — one rambling review
    // shouldn't be able to crowd the other 49 out of the prompt.
    MAX_BODY_CHARS: 600,
    /**
     * How many new reviews it takes to invalidate a cached summary — and, since
     * age no longer invalidates anything, the *only* thing that does.
     *
     * The summary describes recurring themes across up to 50 reviews, so one
     * new voice almost never changes the text — regenerating on every single
     * review would pay the model repeatedly for the same paragraph. A couple is
     * enough to shift what guests "consistently" mention.
     *
     * Set to 1 for maximum freshness at proportionally more cost. Both cache
     * tiers read this same number so they agree on what "stale" means.
     */
    INVALIDATE_AFTER_NEW_REVIEWS: 2,

    /** How many themes a listing's reviews are clustered into. */
    THEME_COUNT: 8,

    /**
     * How much *new information* it takes to invalidate a cached summary.
     *
     * Replaces INVALIDATE_AFTER_NEW_REVIEWS as the primary rule. Each new
     * review contributes between 0 and 1 depending on how far it sits from the
     * themes the summary already covers, so this is a budget of novelty rather
     * than a count of arrivals.
     *
     * At 1.5: roughly fifteen near-duplicate reviews (~0.1 each) are needed to
     * trigger a regeneration, but two or three genuinely new ones (~0.6-0.7)
     * do it immediately. The old rule spent a model call every second review
     * regardless.
     *
     * A guess until measured. reviewSummary.service logs whenever a
     * regeneration produces text nearly identical to what it replaced — a
     * stream of those means this is too low.
     */
    DRIFT_BUDGET: 1.5,

    /**
     * A ceiling, regardless of novelty.
     *
     * Purely semantic invalidation has a hole: a summary says guests
     * "consistently" mention something, and that claim is about proportion. If
     * two hundred near-identical reviews arrive, each adding almost nothing,
     * the drift budget may never be crossed — yet the sample the summary rests
     * on is now a small fraction of the corpus. Old is not wrong, but a claim
     * about consistency does decay with volume.
     */
    MAX_NEW_REVIEWS_BEFORE_FORCE: 25,
  },

  CACHE: {
    /**
     * Bumped whenever the cached shape or the summariser's prompt changes.
     * Every key carries it, so a bump retires the entire cache at once —
     * cheaper and far safer than scanning for keys to delete, and the
     * abandoned ones expire on their own.
     */
    VERSION: "v2",
    /**
     * How long a summary sits in Redis. A memory bound, not a freshness rule:
     * when it fires the next request drops to PostgreSQL, which counts new
     * reviews and — if none arrived — hands back the very same document and
     * refills Redis with it. Shorten it to hold less in memory at the cost of
     * more COUNT queries; lengthen it for the reverse.
     */
    SUMMARY_TTL_SECONDS: 7 * 24 * 60 * 60,
    // Must outlive LLM_TIMEOUT_MS (20s by default) — a lock that expires while
    // its holder is still waiting on the model lets a second call through,
    // which is the one thing it exists to prevent.
    SUMMARY_LOCK_TTL_MS: 30_000,
    // How long a request that lost the race waits for the winner's summary to
    // appear before giving up. Under the lock TTL, so it can't outlast it.
    SUMMARY_WAIT_TIMEOUT_MS: 25_000,
    SUMMARY_WAIT_INTERVAL_MS: 250,

    /**
     * How long an embedded search query is kept.
     *
     * A query vector is a pure function of the query string and the model, so
     * it cannot go stale — only the model changing invalidates it, and VERSION
     * above already covers that. This TTL is a memory bound and nothing more,
     * which is why it is generous.
     */
    QUERY_EMBEDDING_TTL_SECONDS: 7 * 24 * 60 * 60,

    /**
     * How long an answer to a question about a listing is kept.
     *
     * Much shorter than the summary's week, because unlike a summary an answer
     * has no invalidation signal behind it — nothing tells it that a new review
     * arrived which would change it. The TTL *is* the freshness rule here, so
     * it is set to the longest a slightly stale answer stays acceptable rather
     * than to whatever happens to bound memory.
     */
    ANSWER_TTL_SECONDS: 12 * 60 * 60,
  },

  /**
   * Per-IP request budgets, counted in Redis so the limit is shared across
   * every server instance. Only the endpoints that cost real money are listed.
   */
  RATE_LIMIT: {
    // Generating a summary calls a metered external model, and the endpoint
    // needs no authentication — without this, a loop is free to run up a bill.
    REVIEW_SUMMARY: { BUCKET: "summary", WINDOW_SECONDS: 600, MAX: 10 },
    // Writing a review is authenticated and cheap, but a loop would still
    // churn the cache and the listing's review count.
    CREATE_REVIEW: { BUCKET: "review-write", WINDOW_SECONDS: 3600, MAX: 20 },

    /**
     * Semantic search embeds the query, which is ~15ms of CPU in this process
     * rather than a paid API call. Cheap per request, but it is synchronous
     * work on the event loop, so a loop would degrade every other route.
     */
    REVIEW_SEARCH: { BUCKET: "review-search", WINDOW_SECONDS: 60, MAX: 60 },
    // Question answering calls the metered model on a cache miss, and the
    // endpoint takes free text — every distinct question is a new cache key
    // and therefore a new call. Tighter than search for that reason.
    LISTING_QA: { BUCKET: "listing-qa", WINDOW_SECONDS: 600, MAX: 20 },

    // A ceiling on everything, so no single address can saturate the API.
    // Generous enough that a person clicking around never meets it.
    GLOBAL: { BUCKET: "global", WINDOW_SECONDS: 60, MAX: 300 },
    /**
     * Credential endpoints. Tight enough to make online password guessing
     * pointless, loose enough to survive someone genuinely mistyping.
     */
    AUTH: { BUCKET: "auth", WINDOW_SECONDS: 900, MAX: 30 },
    /**
     * Anything that sends or checks a one-time code. Tighter still: each of
     * these can cost an email, and the OTP itself is only six digits, so the
     * request budget is a second wall behind the per-code attempt cap.
     */
    OTP: { BUCKET: "otp", WINDOW_SECONDS: 900, MAX: 10 },
    // Reporting is open to signed-out visitors, so it is limited by address.
    REPORT: { BUCKET: "report", WINDOW_SECONDS: 3600, MAX: 20 },
  },

  /** Access and refresh token lifetimes, and the OTP policy both flows share. */
  AUTH: {
    ACCESS_TOKEN_TTL_SECONDS: 60 * 60,            // 1 hour
    REFRESH_TOKEN_TTL_SECONDS: 30 * 24 * 60 * 60, // 30 days
    PASSWORD_MIN: 8,
    PASSWORD_MAX: 64,
  },

  OTP: {
    LENGTH: 6,
    TTL_SECONDS: 10 * 60,
    MAX_ATTEMPTS: 5,
    // Issuing another code before this has elapsed is refused with the
    // remaining seconds, so the UI can run a countdown instead of guessing.
    RESEND_COOLDOWN_SECONDS: 60,
    // Single-use, exchanged for a password write. Shorter-lived than the code
    // that produced it would be pointless; longer would widen the window.
    RESET_TOKEN_TTL_SECONDS: 15 * 60,
    RESET_TOKEN_BYTES: 32,
  },

  /** Browse and other list endpoints. */
  PAGINATION: {
    DEFAULT_LIMIT: 12,
    MAX_LIMIT: 50,
  },

  LISTINGS: {
    // How many reviews ride along on the listing detail payload. The page
    // shows six before "show all"; fetching more would be bytes nobody reads.
    DETAIL_REVIEW_COUNT: 6,
    NEARBY_LIMIT: 10,
    /**
     * The night count the headline price is quoted for — "₹28,499 for 5 nights".
     *
     * Presentation only. It used to be a `nights` column beside a `price`
     * column holding the multiplied total, which meant a price change had to
     * remember to update two fields. Now `price_per_night` is the only stored
     * figure and the headline is derived from it; the real quote comes from
     * /listings/:id/quote with the guest's own dates.
     */
    DISPLAY_NIGHTS: 5,
  },

  /**
   * The six score bars under the overall rating.
   *
   * Keyed by the `listing_rating_breakdown.category` enum. The label and icon
   * are presentation, so they live here rather than as two more columns
   * repeated on every listing's six rows.
   */
  RATING_CATEGORIES: {
    cleanliness:   { label: "Cleanliness",   icon: "spray" },
    accuracy:      { label: "Accuracy",      icon: "check" },
    check_in:      { label: "Check-in",      icon: "keyline" },
    communication: { label: "Communication", icon: "chat" },
    location:      { label: "Location",      icon: "map" },
    value:         { label: "Value",         icon: "tag" },
  },

  /**
   * The review "mention" chips, and the words a review must contain to count as
   * mentioning each. Filtering is an ILIKE match on the comment — the reviews
   * table carries no per-topic tags.
   *
   * The chips used to be a seeded JSONB column carrying a hand-written count
   * alongside each label, which meant the number on the chip and the number of
   * reviews it actually matched were two independent facts that drifted apart
   * the moment anyone wrote a review. The icon and keywords are the only parts
   * that are genuinely static; the counts are always computed.
   */
  MENTION_TOPICS: {
    Comfort:      { icon: "🛏", keywords: ["comfort", "comfy", "cosy", "cozy", "relax"] },
    Accuracy:     { icon: "🟢", keywords: ["accurate", "as described", "exactly", "as advertised"] },
    "Hot tub":    { icon: "🛁", keywords: ["hot tub", "jacuzzi", "pool"] },
    Condition:    { icon: "🛋", keywords: ["condition", "well maintained", "maintained", "brand new", "modern"] },
    Hospitality:  { icon: "🎁", keywords: ["host", "hospitality", "welcoming", "helpful", "staff", "service"] },
    Cleanliness:  { icon: "🧼", keywords: ["clean", "spotless", "tidy", "hygien"] },
    Amenities:    { icon: "🏠", keywords: ["amenit", "kitchen", "wifi", "wi-fi", "gym", "tv"] },
  },

  /**
   * Vector embeddings.
   *
   * DIMENSIONS is not a tuning knob — it is fixed by the model in
   * services/embedding.service.js and mirrored in schema/007_embeddings.sql as
   * vector(384). The three have to agree; the service asserts it at runtime so
   * a mismatch names itself instead of surfacing as a type error on INSERT.
   */
  /**
   * "Ask this listing a question" — retrieval-augmented answering.
   *
   * RETRIEVE_K is deliberately far above SEND_K. Retrieval is optimised for
   * recall so the right review is somewhere in the set; the re-rank then
   * applies recency and rating, which similarity cannot see, before the
   * cheapest-to-read subset goes to the model.
   *
   * NOISE_FLOOR is *not* the relevance decision — the model makes that, for
   * reasons set out at the top of services/listingQa.service.js. It exists
   * only to stop obvious rubbish reaching the prompt, and is set low on
   * purpose: a floor high enough to act as a relevance test would also discard
   * genuinely relevant reviews, because cosine similarity is not comparable
   * between one question and another.
   */
  LISTING_QA: {
    RETRIEVE_K: 24,
    SEND_K: 8,
    NOISE_FLOOR: 0.15,
    MIN_QUESTION_CHARS: 8,
    MAX_QUESTION_CHARS: 300,
  },

  /**
   * Semantic search over a listing's reviews.
   *
   * SIMILARITY_FLOOR is deliberately permissive. Search shows the caller a
   * ranked list they can judge for themselves, so a weak match costs them a
   * glance; the question-answering path in contrast feeds what it retrieves to
   * a model that will happily build prose out of anything, and carries its own
   * much higher floor.
   *
   * Calibrated against the seeded corpus, where a clearly relevant review
   * scores 0.35-0.65 and an unrelated one lands near 0.15. Re-check it when
   * the embedding model changes — these numbers are a property of the model,
   * not of the data.
   */
  REVIEW_SEARCH: {
    DEFAULT_LIMIT: 10,
    MAX_LIMIT: 50,
    SIMILARITY_FLOOR: 0.2,

    /**
     * A second, *relative* cutoff: drop anything scoring below this fraction
     * of the best match for the same query.
     *
     * The absolute floor cannot do this job alone. Cosine similarity is not
     * comparable between queries — a question whose wording sits close to the
     * whole corpus scores high against everything — so a floor loose enough to
     * keep the good results for one query keeps rubbish for another. Within a
     * single query the comparison *is* meaningful, and a result at a third of
     * the top score is noise whatever its absolute value.
     *
     * Observed: "could we sleep undisturbed" tops out at 0.44 and its 20th
     * result is 0.29 — about air conditioning and hair in the shower. This
     * keeps the first handful and drops that tail.
     */
    RELATIVE_FLOOR: 0.75,
  },

  EMBEDDING: {
    DIMENSIONS: 384,
    // How many texts go to the model in one call during a backfill. Large
    // enough that per-call overhead disappears, small enough that a batch's
    // tensors stay comfortably in memory.
    BATCH_SIZE: 64,
  },

  UPLOAD: {
    MAX_FILE_SIZE_BYTES: 5 * 1024 * 1024,
    ALLOWED_MIME_TYPES: ["image/jpeg", "image/png", "image/webp"],
    DESTINATION: "uploads/",
  },
};
