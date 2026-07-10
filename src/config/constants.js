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
