const { pool } = require("../config/db");

const toApi = (row) => ({
  id: row.id,
  name: row.name,
  thumbnail: row.thumbnail,
  amenities: row.amenities,
  images: row.images,
});

async function findByListingId(listingId) {
  const { rows } = await pool.query(
    "SELECT * FROM room_categories WHERE listing_id = $1 ORDER BY position",
    [listingId]
  );
  return rows.map(toApi);
}

module.exports = { findByListingId };
