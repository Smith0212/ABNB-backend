/**
 * Seeding, shared by both entry points.
 *
 * `db:init` rebuilds from nothing and `db:seed` tops up a live database, but
 * the rows they write are identical — so the writing lives here and the two
 * scripts differ only in what they do *around* it (drop the schema or don't).
 */
const fs = require("fs");
const path = require("path");
const password = require("../../src/utils/password");
const { buildCatalogue, BLOCKED_DATES, DEMO_USERS } = require("./adapter");
const writers = require("./writers");

/**
 * Insert the catalogue, skipping any listing whose slug is already present.
 *
 * Hosts are looked up once per display name and reused, so the eight listings
 * that share a host share its row rather than creating eight near-duplicates.
 *
 * @returns a summary the calling script logs.
 */
async function seedCatalogue(client) {
  const { amenityCatalogue, listings } = buildCatalogue();
  const amenityIds = await writers.upsertAmenities(client, amenityCatalogue);

  const hostIds = new Map();
  const inserted = [];
  const skipped = [];
  let blocks = 0;
  let reviews = 0;

  for (const [index, listing] of listings.entries()) {
    let hostId = hostIds.get(listing.host.displayName);
    if (!hostId) {
      hostId = await writers.insertHost(client, listing.host);
      hostIds.set(listing.host.displayName, hostId);
    }

    // Backdated in catalogue order — see writers.insertListing on why.
    const listingId = await writers.insertListing(
      client,
      listing,
      hostId,
      listings.length - index
    );

    if (listingId) {
      await writers.insertListingContent(client, listingId, listing, amenityIds);
      await writers.insertReviews(client, listingId, listing.reviews);
      inserted.push(listing.slug);
      reviews += listing.reviews.length;
      blocks += await writers.insertBlockedDates(
        client,
        listingId,
        BLOCKED_DATES[listing.slug] ?? []
      );
      continue;
    }

    /*
     * The listing was already there, so its content is left completely alone.
     * Host blocks are the one exception: they are additive, uniquely keyed on
     * (listing, from, until), and a demo whose calendar has nothing greyed out
     * doesn't demonstrate anything. Re-running adds only ranges that are
     * genuinely missing.
     */
    skipped.push(listing.slug);
    const { rows } = await client.query("SELECT id FROM listings WHERE slug = $1", [
      listing.slug,
    ]);
    if (rows[0]) {
      blocks += await writers.insertBlockedDates(
        client,
        rows[0].id,
        BLOCKED_DATES[listing.slug] ?? []
      );
    }
  }

  return { inserted, skipped, blocks, reviews, amenities: amenityCatalogue.length };
}

/** Ready-to-use accounts, so every flow is testable straight after seeding. */
async function seedUsers(client) {
  const created = [];
  for (const user of DEMO_USERS) {
    const id = await writers.insertUser(client, user, await password.hash(user.password));
    if (id) created.push(user);
  }
  return created;
}

/**
 * Re-derive listings.rating / rating_sum / reviews_count from the review rows.
 *
 * Always last. The schema files run before a single row exists, and the write
 * path maintains these incrementally — so seeding rows without this leaves
 * every listing showing a rating of zero.
 */
async function reconcile(client) {
  await client.query(
    fs.readFileSync(path.join(__dirname, "..", "lib", "reconcile.sql"), "utf8")
  );
}

module.exports = { seedCatalogue, seedUsers, reconcile, DEMO_USERS };
