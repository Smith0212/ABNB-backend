const reportService = require("../services/report.service");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess } = require("../utils/response");
const { HTTP_STATUS } = require("../config/constants");

/** Listing reports. Reporting works signed out; the token is read if present. */

const getReasons = asyncHandler(async (_req, res) => {
  const data = await reportService.getReasons();
  sendSuccess(res, { message: "Report reasons fetched", data });
});

const createReport = asyncHandler(async (req, res) => {
  const data = await reportService.createReport(req.user, req.body);
  sendSuccess(res, {
    statusCode: HTTP_STATUS.CREATED,
    message: "Thanks — we've received your report",
    data,
  });
});

module.exports = { getReasons, createReport };
