const { pool } = require("../config/db");

const toApi = (row) => ({
  id: row.id,
  title: row.title,
  price: row.price,
  rating: row.rating,
  image: row.image,
});

async function findByListingId(listingId) {
  const { rows } = await pool.query(
    "SELECT * FROM nearby_stays WHERE listing_id = $1 ORDER BY position",
    [listingId]
  );
  return rows.map(toApi);
}

module.exports = { findByListingId };
