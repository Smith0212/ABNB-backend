const { pool } = require("../config/db");
const { RATING_CATEGORIES } = require("../config/constants");

/**
 * Everything that decorates a listing for display: photos, amenities,
 * highlights, beds, policies, score bars.
 *
 * These were JSONB columns on `listings` and are now six child tables. They
 * live in one model rather than six files because they share a single caller —
 * `listing.service.getListingDocument` wants all of them or none — and because
 * each is fifteen lines that would otherwise be fifteen lines plus a header.
 *
 * Every function here returns the *API* shape, not the row shape. That is what
 * keeps the normalisation invisible to the frontend: the listing document the
 * browser receives is byte-for-byte what it received when these were blobs.
 *
 * Each is one indexed query and they are issued together with `Promise.all`, so
 * the page waits for the slowest rather than the sum. That is fine at this size
 * and is the obvious thing to cache when it stops being fine — see the
 * cache-aside sketch in ARCHITECTURE.md §14.
 */

/* ------------------------------------------------------------------- photos */

/**
 * The hero grid and the Photo Tour, from the one `listing_images` table.
 *
 * Two passes over one result set rather than two queries: the rows are already
 * in memory and grouping them here costs nothing, where a second round trip
 * would cost a network hop.
 */
async function findImages(listingId) {
  const { rows } = await pool.query(
    `SELECT i.url, i.alt_text, i.caption, i.sort_order, i.is_hero,
            g.id AS group_id, g.code AS group_code, g.name AS group_name,
            g.amenities_summary, g.position AS group_position
       FROM listing_images i
       LEFT JOIN listing_room_groups g ON g.id = i.room_group_id
      WHERE i.listing_id = $1
      ORDER BY g.position NULLS FIRST, i.sort_order, i.id`,
    [listingId]
  );

  const heroImages = rows
    .filter((r) => r.is_hero)
    .map((r) => ({ src: r.url, alt: r.alt_text }));

  const groups = new Map();
  for (const row of rows) {
    if (!row.group_id) continue;
    if (!groups.has(row.group_id)) {
      groups.set(row.group_id, {
        id: row.group_code,
        name: row.group_name,
        thumbnail: row.url,
        amenities: row.amenities_summary,
        images: [],
      });
    }
    groups.get(row.group_id).images.push(row.url);
  }

  return { heroImages, roomCategories: [...groups.values()] };
}

/* ---------------------------------------------------------------- amenities */

/**
 * The 10-item preview grid and the full categorised list behind "Show all N".
 *
 * `is_available = FALSE` is not an omission — it renders struck through, so
 * "Smoke alarm not reported" is something the page can state rather than
 * something a guest has to notice is missing.
 */
async function findAmenities(listingId) {
  const { rows } = await pool.query(
    `SELECT a.code, a.label, a.category, a.icon_key,
            la.is_available, la.is_preview, la.note, la.sort_order,
            a.sort_order AS catalogue_order
       FROM listing_amenities la
       JOIN amenities a ON a.id = la.amenity_id
      WHERE la.listing_id = $1
      ORDER BY a.category, a.sort_order, a.id`,
    [listingId]
  );

  const amenitiesPreview = rows
    .filter((r) => r.is_preview)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((r) => ({
      // The preview renders unavailable items with the "no" glyph, which is why
      // the icon is chosen here rather than stored twice in the catalogue.
      icon: r.is_available ? r.icon_key : "no",
      label: r.label,
      ...(r.is_available ? {} : { notIncluded: true }),
    }));

  const byCategory = new Map();
  for (const row of rows) {
    if (!byCategory.has(row.category)) byCategory.set(row.category, []);
    byCategory.get(row.category).push({
      icon: row.is_available ? row.icon_key : "no",
      label: row.label,
      ...(row.note ? { note: row.note } : {}),
      ...(row.is_available ? {} : { notIncluded: true }),
    });
  }

  const amenityCategories = [...byCategory.entries()].map(([category, items]) => ({
    category,
    items,
  }));

  return { amenitiesPreview, amenityCategories };
}

/* ------------------------------------------------------ highlights and beds */

async function findHighlights(listingId) {
  const { rows } = await pool.query(
    `SELECT icon_key, title, subtitle FROM listing_highlights
      WHERE listing_id = $1 ORDER BY position, id`,
    [listingId]
  );
  return rows.map((r) => ({ icon: r.icon_key, title: r.title, text: r.subtitle }));
}

async function findSleepingArrangements(listingId) {
  const { rows } = await pool.query(
    `SELECT room_name, bed_summary, image_url FROM sleeping_arrangements
      WHERE listing_id = $1 ORDER BY position, id`,
    [listingId]
  );
  return rows.map((r) => ({
    image: r.image_url,
    title: r.room_name,
    subtitle: r.bed_summary,
  }));
}

/* ----------------------------------------------------------------- policies */

/**
 * "Things to know", regrouped into the three columns the page renders.
 *
 * The column order is fixed here rather than taken from the rows: the section
 * is an enum of exactly three values and the page has exactly three columns, so
 * a `position` on the section would be a sort key with nothing to sort.
 */
const POLICY_COLUMNS = [
  { section: "cancellation", icon: "calendar", title: "Cancellation policy" },
  { section: "house_rules", icon: "keyline", title: "House rules" },
  { section: "safety_property", icon: "shield", title: "Safety & property" },
];

async function findPolicies(listingId) {
  const { rows } = await pool.query(
    `SELECT section, text FROM listing_policies
      WHERE listing_id = $1 ORDER BY section, position, id`,
    [listingId]
  );

  return POLICY_COLUMNS.flatMap((column) => {
    const items = rows.filter((r) => r.section === column.section).map((r) => r.text);
    // A listing with nothing to say about safety shows two columns, not an
    // empty third with a heading and no content under it.
    return items.length ? [{ icon: column.icon, title: column.title, items }] : [];
  });
}

/* ------------------------------------------------------- rating score bars */

/**
 * The six category bars. Their labels and icons are presentation, so they live
 * in constants beside the enum they key off, not in six more table columns.
 */
async function findRatingCategories(listingId) {
  const { rows } = await pool.query(
    "SELECT category, score FROM listing_rating_breakdown WHERE listing_id = $1",
    [listingId]
  );
  const scores = new Map(rows.map((r) => [r.category, Number(r.score)]));

  return Object.entries(RATING_CATEGORIES).flatMap(([key, meta]) =>
    scores.has(key)
      ? [{ label: meta.label, value: scores.get(key).toFixed(1), icon: meta.icon }]
      : []
  );
}

module.exports = {
  findImages,
  findAmenities,
  findHighlights,
  findSleepingArrangements,
  findPolicies,
  findRatingCategories,
};
