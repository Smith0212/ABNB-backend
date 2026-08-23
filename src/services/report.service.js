const Report = require("../models/report.model");
const Listing = require("../models/listing.model");
const ApiError = require("../utils/apiError");
const { HTTP_STATUS } = require("../config/constants");
const CODES = require("../config/errorCodes");

/**
 * Listing reports.
 *
 * Reporting stays open to signed-out visitors: someone who has not made an
 * account is exactly the person most likely to have just been scammed by a
 * listing. The token is read when present so the report can be attributed and
 * duplicates blocked, but its absence is never a reason to refuse one.
 */

async function getReasons() {
  return { reasons: await Report.findActiveReasons() };
}

async function createReport(user, { listingId, reasonCode, details, contactEmail }) {
  const listing = await Listing.findByIdentifier(listingId);
  if (!listing) {
    throw new ApiError(
      HTTP_STATUS.NOT_FOUND,
      `Listing not found: ${listingId}`,
      CODES.NOT_FOUND
    );
  }

  const reason = await Report.findReasonByCode(reasonCode);
  if (!reason) {
    // 422, with the error bound to the field, so the form can highlight the
    // reason list rather than showing a banner about a code the user never saw.
    throw new ApiError(
      HTTP_STATUS.UNPROCESSABLE,
      "That isn't a reason we recognise",
      [{ field: "reasonCode", message: "Choose one of the listed reasons" }],
      CODES.VALIDATION_FAILED
    );
  }

  /**
   * Only enforceable for signed-in reporters — an anonymous visitor has no
   * identity to deduplicate against, and rate limiting is what covers that
   * case instead.
   */
  if (await Report.hasOpenReport(listing._id, user?.id)) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "You've already reported this listing. We're looking into it.",
      CODES.DUPLICATE
    );
  }

  const report = await Report.create({
    // Internal id for the foreign key; the uuid goes back in the response.
    listingId: listing._id,
    userId: user?.id ?? null,
    reasonId: reason.id,
    details: details ?? null,
    // Falls back to the signed-in address so a follow-up is possible without
    // asking for something the account already knows.
    contactEmail: contactEmail ?? user?.email ?? null,
  });

  return { report: { ...report, reasonCode: reason.code, listingId: listing.id } };
}

module.exports = { getReasons, createReport };
