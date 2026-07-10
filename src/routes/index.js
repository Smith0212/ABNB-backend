const { Router } = require("express");
const healthRoutes = require("./health.routes");
const listingRoutes = require("./listing.routes");
const authRoutes = require("./auth.routes");
const reservationRoutes = require("./reservation.routes");

/**
 * Mounts every resource router. app.js attaches this under API_PREFIX
 * (/api/v1), so paths here are relative to that prefix.
 */
const router = Router();

router.use("/health", healthRoutes);
router.use("/auth", authRoutes);
router.use("/listings", listingRoutes);
router.use("/reservations", reservationRoutes);

module.exports = router;
