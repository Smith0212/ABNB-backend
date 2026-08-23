const SavedListing = require("../models/savedListing.model");
const Listing = require("../models/listing.model");
const ApiError = require("../utils/apiError");
const { HTTP_STATUS } = require("../config/constants");
const CODES = require("../config/errorCodes");

/**
 * The wishlist.
 *
 * `saved` is the state the client wants, not an instruction to flip. That
 * distinction is what makes the heart safe to double-tap: two identical
 * requests produce the same end state, whereas two "toggle" requests would
 * cancel out and leave the icon lying about what is stored.
 */
async function setSaved(userId, { listingId, saved }) {
  const listing = await Listing.findByIdentifier(listingId);
  if (!listing) {
    throw new ApiError(
      HTTP_STATUS.NOT_FOUND,
      `Listing not found: ${listingId}`,
      CODES.NOT_FOUND
    );
  }

  // `_id` is the internal foreign key; `id` is the uuid the client sent and the
  // one it gets back. The two are never interchangeable and the underscore is
  // what makes a mix-up visible at the call site.
  const isSaved = saved
    ? await SavedListing.save(userId, listing._id)
    : await SavedListing.unsave(userId, listing._id);

  return { listingId: listing.id, slug: listing.slug, isSaved };
}

async function listSaved(userId, { page, limit }) {
  const { total, rows } = await SavedListing.findByUserId(userId, {
    limit,
    offset: (page - 1) * limit,
  });

  return {
    data: {
      listings: rows.map((row) => ({
        ...Listing.toCard(row),
        savedAt: row.saved_at,
      })),
    },
    meta: { page, limit, total },
  };
}

module.exports = { setSaved, listSaved };
