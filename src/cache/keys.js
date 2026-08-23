const env = require("../config/env");
const { CACHE } = require("../config/constants");

/**
 * Every Redis key name in the application is built here.
 *
 * Keys are a schema, and Redis will not stop two features from picking the
 * same one and silently overwriting each other. Keeping the builders in one
 * file makes collisions visible and renames a single edit.
 *
 * Shape:  abnb:v1:listing:mirashya-ug10:review-summary
 *         └─┬─┘ └┬┘ └──────────┬──────────┘ └────┬────┘
 *        prefix  ver         subject           field
 */
const ns = (...parts) => [env.redis.keyPrefix, CACHE.VERSION, ...parts].join(":");

module.exports = {
  /** The cached summary document itself. */
  reviewSummary: (listingId) => ns("listing", listingId, "review-summary"),

  /**
   * How many reviews have arrived since the cached summary was generated.
   * Lives beside the summary rather than inside it so a new review is one
   * INCR, with no read-modify-write of the summary document.
   */
  reviewsSince: (listingId) => ns("listing", listingId, "reviews-since"),

  /**
   * How many reviews have arrived since the summary was generated, regardless
   * of what they said. The volume backstop behind the novelty budget above.
   */
  reviewsArrived: (listingId) => ns("listing", listingId, "reviews-arrived"),

  /**
   * An embedded search query, keyed by a hash of the query text.
   *
   * Not scoped to a listing: the vector depends only on the words and the
   * model, so "quiet at night" asked of two different listings is one entry.
   */
  queryEmbedding: (hash) => ns("embed", "query", hash),

  /**
   * One answered question about one listing.
   *
   * Scoped to the listing, unlike queryEmbedding above: the same question
   * asked of two listings has two different answers. Only the *vector* is
   * listing-independent, which is why the two are cached separately.
   */
  listingAnswer: (listingId, questionHash) =>
    ns("listing", listingId, "answer", questionHash),

  /** Held by whichever process is currently calling the model for this listing. */
  reviewSummaryLock: (listingId) => ns("lock", "review-summary", listingId),

  /** Request counter for one client, within one rate-limit window. */
  rateLimit: (bucket, identifier) => ns("rl", bucket, identifier),
};
