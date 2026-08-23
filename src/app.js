const express = require("express");
const routes = require("./routes");
const cors = require("./middlewares/cors.middleware");
const { notFound, errorHandler } = require("./middlewares/error.middleware");
const { API_PREFIX } = require("./config/constants");
const logger = require("./utils/logger");

/**
 * Express app assembly — middleware, routes, error handling.
 * No listen() here; server.js owns the process lifecycle.
 */
const app = express();

/**
 * Take the client address from the platform proxy's X-Forwarded-For header.
 *
 * Render, Railway and friends terminate TLS in front of the app, so without
 * this every request reports the proxy's address as req.ip — and the per-IP
 * rate limiter would then count the whole internet as one visitor, letting
 * the first person to hit the limit lock out everybody else.
 *
 * `1` trusts exactly one hop. Trusting all hops would let a client spoof its
 * own address by sending the header itself.
 */
app.set("trust proxy", 1);

// Before the body parsers so preflights short-circuit without reading a body.
app.use(cors);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Tiny request log (swap for morgan/pino-http later if needed)
app.use((req, res, next) => {
  res.on("finish", () => {
    logger.info(`[HTTP] ${req.method} ${req.originalUrl} → ${res.statusCode}`);
  });
  next();
});

app.use(API_PREFIX, routes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
