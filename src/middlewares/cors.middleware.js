const env = require("../config/env");

/**
 * Minimal CORS for the browser calls the frontend makes directly (booking,
 * auth, paginated reviews). The server-rendered listing fetch never needs it.
 *
 * Origins are allow-listed from CORS_ORIGINS rather than reflected, because
 * these routes take a bearer token — an open `*` with credentials would let
 * any site drive the API on a signed-in user's behalf.
 */
const cors = (req, res, next) => {
  const origin = req.headers.origin;

  if (origin && env.corsOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    // Same URL can answer differently per Origin; keep caches honest.
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
    res.setHeader("Access-Control-Max-Age", "600");
  }

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  return next();
};

module.exports = cors;
