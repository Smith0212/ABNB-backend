const Redis = require("ioredis");
const env = require("./env");
const logger = require("../utils/logger");

/**
 * Shared Redis connection, in the shape of config/db.js: the only module that
 * knows where Redis lives. Everything else reaches it through src/cache/.
 *
 * `client` is null when REDIS_URL is unset. That is a supported way to run the
 * API, not an error — src/cache/ treats a missing client exactly as it treats
 * an unreachable one, so the whole cache layer disappears and reads fall
 * through to PostgreSQL.
 */
let client = null;

if (env.redis.enabled) {
  client = new Redis(env.redis.url, {
    /**
     * The two settings the fail-open design depends on.
     *
     * By default ioredis is helpful about outages: it buffers commands in
     * memory while disconnected and retries each one 20 times. That turns
     * "Redis is down" into "requests hang" — the cache calls never return, so
     * the code below them that falls back to PostgreSQL never runs. Failing
     * immediately is what makes the fallback reachable.
     */
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 5000,
    // Back off on reconnects rather than hammering a provider that is down.
    retryStrategy: (attempt) => Math.min(attempt * 200, 5000),
  });

  client.on("ready", () => logger.info("Redis connected — review summary cache active"));

  /**
   * ioredis emits 'error' on every failed connection attempt. An EventEmitter
   * with no 'error' listener throws, which would take the process down over an
   * optional cache. Log and carry on.
   */
  client.on("error", (err) => logger.error(`Redis error: ${err.message}`));
}

/**
 * True only when a command issued right now would actually reach Redis.
 * Checked before every call, so a mid-flight disconnect reads as a cache miss
 * instead of a thrown error.
 */
const isReady = () => client !== null && client.status === "ready";

/** Boot check and health endpoint. Throws when Redis is configured but unreachable. */
async function checkConnection() {
  if (!client) return false;
  return (await client.ping()) === "PONG";
}

module.exports = { client, isReady, checkConnection };
