/**
 * Runs the .sql files in sql/schema/, in filename order.
 *
 * Order is the numeric prefix and nothing else, because the dependencies are
 * real: listings reference hosts, bookings reference listings, reviews
 * reference bookings. Inserting a file means picking a number that puts it
 * after everything it depends on.
 */
const fs = require("fs");
const path = require("path");
const logger = require("../../src/utils/logger");

const SQL_ROOT = path.join(__dirname, "..");

/** Run one .sql file, addressed relative to sql/. */
async function runFile(client, relativePath) {
  const full = path.join(SQL_ROOT, relativePath);
  await client.query(fs.readFileSync(full, "utf8"));
}

async function runSchema(client) {
  const dir = path.join(SQL_ROOT, "schema");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

  for (const file of files) {
    logger.info(`Applying schema/${file}`);
    await client.query(fs.readFileSync(path.join(dir, file), "utf8"));
  }
  return files;
}

module.exports = { runSchema, runFile };
