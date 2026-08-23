/**
 * Additive catalogue seeder — safe to run against a database with real data.
 *
 * There are otherwise only two ways to get data in, and neither fits a database
 * that has been migrated but never initialised:
 *
 *   `db:init`    drops every table and rebuilds. Right for a fresh database,
 *                catastrophic for one with accounts and bookings in it.
 *   `db:migrate` applies the schema and seeds nothing at all, by design.
 *
 * Every write is guarded. Listings that already exist are left completely alone
 * — not updated — and their photos, amenities and reviews are not touched.
 * Running this twice changes nothing the second time, and it never writes to
 * users, sessions, bookings, saves or reports.
 *
 * Usage: npm run db:seed
 */
const { pool } = require("../src/config/db");
const logger = require("../src/utils/logger");
const { seedCatalogue, reconcile } = require("./catalogue");

(async () => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const { inserted, skipped, blocks, reviews, amenities } = await seedCatalogue(client);
    await reconcile(client);
    await client.query("COMMIT");

    logger.info(
      `Added ${inserted.length} listing(s), ${reviews} review(s), ${blocks} blocked range(s); ` +
        `${amenities} amenities in the catalogue.`
    );
    if (inserted.length) logger.info(`  new:     ${inserted.join(", ")}`);
    if (skipped.length) logger.info(`  already present, left untouched: ${skipped.length}`);
    logger.info("Review aggregates reconciled.");
  } catch (err) {
    await client.query("ROLLBACK");
    logger.error(err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
})();
