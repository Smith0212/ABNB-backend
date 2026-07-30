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
    INTERNAL: 500,
    SERVICE_UNAVAILABLE: 503,
  },

  REVIEWS: {
    DEFAULT_LIMIT: 10,
    MAX_LIMIT: 50,
  },

  REVIEW_SUMMARY: {
    // How many of the latest reviews get sent to the model.
    MAX_REVIEWS: 50,
    // A stored summary is only rebuilt once this many reviews have been
    // created since it was generated. One new review rarely changes what the
    // summary would say, so rebuilding on every arrival just burns model calls.
    REGENERATE_AFTER_NEW_REVIEWS: 5,
    // Each body is truncated to this before being sent — one rambling review
    // shouldn't be able to crowd the other 49 out of the prompt.
    MAX_BODY_CHARS: 600,
    // A stored summary older than this is regenerated on the next request even
    // if the review count hasn't moved.
    STALE_AFTER_MS: 7 * 24 * 60 * 60 * 1000,
  },

  /**
   * Maps each review "mention" chip in the UI to the words a review body must
   * contain to count as mentioning it. Filtering is a body ILIKE match — the
   * reviews table carries no per-topic tags.
   */
  MENTION_KEYWORDS: {
    Comfort: ["comfort", "comfy", "cosy", "cozy", "relax"],
    Accuracy: ["accurate", "as described", "exactly", "as advertised"],
    "Hot tub": ["hot tub", "jacuzzi", "pool"],
    Condition: ["condition", "well maintained", "maintained", "brand new", "modern"],
    Hospitality: ["host", "hospitality", "welcoming", "helpful", "staff", "service"],
    Cleanliness: ["clean", "spotless", "tidy", "hygien"],
    Amenities: ["amenit", "kitchen", "wifi", "wi-fi", "gym", "tv"],
  },

  UPLOAD: {
    MAX_FILE_SIZE_BYTES: 5 * 1024 * 1024,
    ALLOWED_MIME_TYPES: ["image/jpeg", "image/png", "image/webp"],
    DESTINATION: "uploads/",
  },
};
