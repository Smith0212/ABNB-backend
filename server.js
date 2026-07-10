const env = require("./src/config/env");
const app = require("./src/app");
const { checkConnection, pool } = require("./src/config/db");
const logger = require("./src/utils/logger");

/** Process entry point: verify DB connectivity, then start listening. */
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

  const server = app.listen(env.port, () => {
    logger.info(`ABNB API listening on http://localhost:${env.port}/api/v1`);
  });

  const shutdown = (signal) => {
    logger.info(`${signal} received — shutting down`);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
})();
