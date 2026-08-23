const { checkConnection } = require("../config/db");
const redis = require("../config/redis");
const env = require("../config/env");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess } = require("../utils/response");

/**
 * `cache` reports three states, not two: an API deliberately run without Redis
 * ("disabled") and one whose Redis has fallen over ("unavailable") behave
 * identically but mean very different things on a dashboard.
 */
const cacheStatus = async () => {
  if (!env.redis.enabled) return "disabled";
  try {
    return (await redis.checkConnection()) ? "connected" : "unavailable";
  } catch {
    return "unavailable";
  }
};

const getHealth = asyncHandler(async (_req, res) => {
  let database = "connected";
  try {
    await checkConnection();
  } catch {
    database = "unavailable";
  }

  sendSuccess(res, {
    message: "Service healthy",
    data: {
      server: "up",
      database,
      cache: await cacheStatus(),
      uptimeSeconds: Math.round(process.uptime()),
    },
  });
});

module.exports = { getHealth };
