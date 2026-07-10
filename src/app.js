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

// Before the body parsers so preflights short-circuit without reading a body.
app.use(cors);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Tiny request log (swap for morgan/pino-http later if needed)
app.use((req, res, next) => {
  res.on("finish", () => {
    logger.info(`${req.method} ${req.originalUrl} → ${res.statusCode}`);
  });
  next();
});

app.use(API_PREFIX, routes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
