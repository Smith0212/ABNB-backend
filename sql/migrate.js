/**
 * Applies the schema to an existing database. Seeds nothing, destroys nothing.
 *
 * Every file in sql/schema/ is written to be idempotent — CREATE TABLE IF NOT
 * EXISTS, CREATE INDEX IF NOT EXISTS, guarded ALTERs — so running this against
 * a database that is already current is a no-op, and running it against one
 * that is behind brings it forward.
 *
 * Usage: npm run db:migrate
 */
const { pool } = require("../src/config/db");
const logger = require("../src/utils/logger");
const { runSchema } = require("./lib/runner");
const { reconcile } = require("./catalogue");

(async () => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await runSchema(client);

    /*
     * Last, and outside the schema files on purpose.
     *
     * The cached aggregates are maintained incrementally by the review write
     * path, so they are only ever as correct as the last delta applied. A
     * migrate is the natural moment to repair any drift — and it must run after
     * the schema, because it reads columns the schema may have just added.
     */
    logger.info("Reconciling review aggregates");
    await reconcile(client);

    await client.query("COMMIT");
    logger.info("Schema is up to date.");
  } catch (err) {
    await client.query("ROLLBACK");
    logger.error(err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
})();
