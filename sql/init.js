/**
 * Database initialiser — destructive by design.
 *
 * Drops every table, reapplies the schema, then seeds the catalogue and the
 * demo accounts. This wipes whatever was there.
 *
 * For an existing database with real accounts and bookings in it:
 *   `npm run db:migrate`  applies the schema files, seeds nothing, destroys nothing
 *   `npm run db:seed`     adds any missing catalogue listings, destroys nothing
 *
 * Usage: npm run db:init
 */
const { pool } = require("../src/config/db");
const logger = require("../src/utils/logger");
const { runSchema, runFile } = require("./lib/runner");
const { seedCatalogue, seedUsers, reconcile, DEMO_USERS } = require("./catalogue");

(async () => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    logger.info("Dropping existing tables");
    await runFile(client, "lib/drop.sql");

    await runSchema(client);

    const catalogue = await seedCatalogue(client);
    const users = await seedUsers(client);

    logger.info("Reconciling review aggregates");
    await reconcile(client);

    await client.query("COMMIT");

    logger.info(
      `Seeded ${catalogue.inserted.length} listings, ${catalogue.reviews} reviews, ` +
        `${catalogue.amenities} amenities, ${catalogue.blocks} blocked ranges.`
    );
    for (const user of DEMO_USERS) {
      logger.info(
        `Demo account: ${user.email} / ${user.password}` +
          (user.verified ? "" : "  (unverified — blocked from writes)")
      );
    }
    if (users.length !== DEMO_USERS.length) {
      logger.warn("Some demo accounts already existed and were left as they were.");
    }
  } catch (err) {
    await client.query("ROLLBACK");
    logger.error(err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
})();
