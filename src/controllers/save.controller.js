const saveService = require("../services/save.service");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess, buildMeta } = require("../utils/response");

/** The wishlist. Both routes require a verified account. */

const setSaved = asyncHandler(async (req, res) => {
  const data = await saveService.setSaved(req.user.id, req.body);
  sendSuccess(res, {
    message: data.isSaved ? "Saved to your wishlist" : "Removed from your wishlist",
    data,
  });
});

const listSaved = asyncHandler(async (req, res) => {
  const { data, meta } = await saveService.listSaved(req.user.id, req.query);
  sendSuccess(res, { message: "Wishlist fetched", data, meta: buildMeta(meta) });
});

module.exports = { setSaved, listSaved };
