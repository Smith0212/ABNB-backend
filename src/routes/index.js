const { Router } = require("express");
const healthRoutes = require("./health.routes");
const listingRoutes = require("./listing.routes");
const authRoutes = require("./auth.routes");
const bookingRoutes = require("./booking.routes");
const reviewRoutes = require("./review.routes");
const saveRoutes = require("./save.routes");
const reportRoutes = require("./report.routes");
const rateLimit = require("../middlewares/rateLimit.middleware");
const { RATE_LIMIT } = require("../config/constants");

/**
 * Mounts every resource router. app.js attaches this under API_PREFIX
 * (/api/v1), so paths here are relative to that prefix.
 */
const router = Router();

/**
 * A ceiling under everything, so no single address can saturate the API.
 * Mounted after /health so an uptime probe is never the thing that gets
 * throttled — and before the resources, so the tighter per-route budgets in
 * auth.routes and elsewhere apply on top of it rather than instead of it.
 */
router.use("/health", healthRoutes);
router.use(rateLimit(RATE_LIMIT.GLOBAL));

router.use("/auth", authRoutes);
router.use("/listings", listingRoutes);
router.use("/bookings", bookingRoutes);
// The pre-rename path, kept so anything already pointing at it keeps working.
router.use("/reservations", bookingRoutes);
router.use("/reviews", reviewRoutes);
router.use("/saves", saveRoutes);
router.use("/reports", reportRoutes);

module.exports = router;
