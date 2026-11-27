const env = require("../config/env");

/**
 * Minimal CORS for the browser calls the frontend makes directly (booking,
 * auth, paginated reviews). The server-rendered listing fetch never needs it.
 *
 * CORS_ORIGINS is either an allow-list or the single value `*`.
 *
 * `*` is tolerable here only because auth is a bearer token the client reads
 * from localStorage and sets by hand. The browser never attaches it on its
 * own, and one origin cannot read another's localStorage, so a hostile page
 * still cannot act as a signed-in user — it can only reach what `curl` already
 * could. Were this ever switched to cookie auth, `*` would have to go: the
 * browser would then attach credentials automatically and any site could drive
 * the API on a logged-in user's behalf.
 */
const allowAllOrigins = env.corsOrigins.length === 1 && env.corsOrigins[0] === "*";

const cors = (req, res, next) => {
  const origin = req.headers.origin;

  if (origin && (allowAllOrigins || env.corsOrigins.includes(origin))) {
    // Echo the caller's origin rather than a literal `*`: it keeps the header
    // valid if credentials are ever enabled, and `*` is rejected outright by
    // browsers on a credentialed request.
    res.setHeader("Access-Control-Allow-Origin", origin);
    // Same URL can answer differently per Origin; keep caches honest.
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
    res.setHeader("Access-Control-Max-Age", "600");
  }

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  return next();
};

module.exports = cors;
