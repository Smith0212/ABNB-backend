const env = require("./src/config/env");
const app = require("./src/app");
const { checkConnection, pool } = require("./src/config/db");
const redis = require("./src/config/redis");
const logger = require("./src/utils/logger");

/** Process entry point: verify backing services, then start listening. */
(async () => {
  try {
    await checkConnection();
    logger.info(
      `PostgreSQL connected (${env.db.host}:${env.db.port}/${env.db.name})`
    );
  } catch (err) {
    logger.error(`PostgreSQL connection failed: ${err.message}`);
    logger.warn("Starting anyway — /api/v1/health will report database status");
  }

  /**
   * Redis is optional in both directions: not configured is a supported way to
   * run, and configured-but-down still starts. Either way the review summary
   * falls back to PostgreSQL, so neither is worth refusing to boot over.
   */
  if (!env.redis.enabled) {
    logger.warn("REDIS_URL not set — review summary cache disabled");
  } else {
    try {
      await redis.checkConnection();
    } catch (err) {
      logger.error(`Redis connection failed: ${err.message}`);
      logger.warn("Starting anyway — summaries will be served from PostgreSQL");
    }
  }

  const server = app.listen(env.port, () => {
    logger.info(`ABNB API listening on http://localhost:${env.port}/api/v1`);
  });

  const shutdown = (signal) => {
    logger.info(`${signal} received — shutting down`);
    server.close(async () => {
      await pool.end();
      // quit() finishes in-flight commands first; disconnect() would drop them.
      await redis.client?.quit().catch(() => {});
      process.exit(0);
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
})();
