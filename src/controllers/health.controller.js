const { checkConnection } = require("../config/db");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess } = require("../utils/response");

const getHealth = asyncHandler(async (_req, res) => {
  let database = "connected";
  try {
    await checkConnection();
  } catch {
    database = "unavailable";
  }
  sendSuccess(res, {
    message: "Service healthy",
    data: { server: "up", database, uptimeSeconds: Math.round(process.uptime()) },
  });
});

module.exports = { getHealth };
