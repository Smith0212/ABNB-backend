const { Pool, types } = require("pg");
const env = require("./env");
const logger = require("../utils/logger");

/**
 * Hand back DATE columns (OID 1082) as the raw `YYYY-MM-DD` string.
 *
 * By default pg builds a Date at *local* midnight, so `.toISOString()` from a
 * timezone east of UTC reports the previous day — a stay booked for the 28th
 * would read back as the 27th. A calendar date carries no time or zone, so
 * the string is the honest representation.
 */
types.setTypeParser(types.builtins.DATE, (value) => value);

/**
 * Shared PostgreSQL connection pool. All models run their parameterized
 * queries through this pool — never create ad-hoc clients elsewhere.
 */
const pool = new Pool({
  host: env.db.host,
  port: env.db.port,
  database: env.db.name,
  user: env.db.user,
  password: env.db.password,
  ssl: env.db.ssl,
});

pool.on("error", (err) => {
  logger.error(`Unexpected PostgreSQL pool error: ${err.message}`);
});

/** Verifies connectivity on boot (and for the health check). */
async function checkConnection() {
  const { rows } = await pool.query("SELECT 1 AS ok");
  return rows[0]?.ok === 1;
}

module.exports = { pool, checkConnection };
