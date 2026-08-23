const { pool } = require("../config/db");

/**
 * Hosts, and the co-host grid the "Meet your host" card renders.
 *
 * `hosts.review_count` and `hosts.rating` are the host's standing across their
 * whole hosting history — content, not an aggregate of the reviews in this
 * database. They are deliberately *not* reconciled by sql/lib/reconcile.sql,
 * which only re-derives the per-listing figures it can actually recompute.
 */

const toApi = (row, coHosts) =>
  row && {
    host: {
      name: row.display_name,
      initials: row.initials,
      avatar: row.avatar_url,
      yearsHosting: row.years_hosting,
      // Stored as an integer, printed with a separator — "1,463 Reviews".
      reviews: row.review_count.toLocaleString("en-IN"),
      // Two decimals in the column, one on the card.
      rating: Number(row.rating).toFixed(2),
      responseRate: row.response_rate,
      responseTime: row.response_time,
      isSuperhost: row.is_superhost,
      isVerified: row.is_verified,
      // The two lines under the host's name. Filtered so a host with neither
      // renders no empty bullets.
      facts: [row.born_decade, row.school].filter(Boolean),
    },
    coHosts,
  };

/**
 * Co-hosts, rebuilt into the column grid the card lays out.
 *
 * `column_index` is stored rather than derived because the wrap point is a
 * design decision — three columns of two, three and two — not a function of the
 * count that a client could recompute.
 */
function toColumns(rows) {
  const columns = [];
  for (const row of rows) {
    (columns[row.column_index] ??= []).push({
      name: row.name,
      avatar: row.avatar_url,
      ...(row.letter ? { letter: row.letter, palette: row.palette } : {}),
    });
  }
  // A gap in column_index would leave a hole the renderer would map over.
  return columns.filter(Boolean);
}

async function findById(hostId) {
  const [host, coHosts] = await Promise.all([
    pool.query("SELECT * FROM hosts WHERE id = $1", [hostId]),
    pool.query(
      `SELECT name, avatar_url, column_index, position, letter, palette
         FROM host_co_hosts WHERE host_id = $1
        ORDER BY column_index, position, id`,
      [hostId]
    ),
  ]);

  return toApi(host.rows[0], toColumns(coHosts.rows)) ?? null;
}

module.exports = { findById };
