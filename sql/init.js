/**
 * Simple database init script (no migration framework):
 * runs every .sql file in this folder in filename order, then seeds the
 * example listing from seed-data.json.
 *
 * Usage: npm run db:init
 */
const fs = require("fs");
const path = require("path");
const { pool } = require("../src/config/db");
const password = require("../src/utils/password");
const logger = require("../src/utils/logger");

/**
 * Booking defaults for the seeded listing. The UI prints `price` as the total
 * for `nights` ("₹28,499 for 5 nights"), so the nightly rate is that total
 * over those nights — NUMERIC(10,2) keeps 28499/5 = 5699.80 exact.
 *
 * Fees stay zero so a 5-night quote totals exactly the ₹28,499 already shown
 * on the page; the columns exist for listings that do charge them.
 *
 * bookable_until reproduces the calendar's previously hardcoded cutoff
 * (nothing from 22 Nov 2026 onward), now sourced from the database.
 */
const BOOKING_DEFAULTS = {
  cleaningFee: 0,
  serviceFeeRate: 0,
  taxRate: 0,
  maxGuests: 3, // from capacity: "3 guests · 1 bedroom · 1 bed · 1 bathroom"
  bookableFrom: "2026-01-01",
  bookableUntil: "2026-11-21",
};

/**
 * Host blocks, so the calendar has real unavailable days to grey out.
 * Deliberately outside the calendar's default Oct–Nov 2026 view: the page must
 * render identically to the reference at rest (see AGENTS.md parity rules).
 * Navigate back a month or two to see them applied.
 */
const BLOCKED_DATES = [
  { from: "2026-08-12", until: "2026-08-15", reason: "Owner stay" },
  { from: "2026-09-03", until: "2026-09-05", reason: "Maintenance" },
];

const DEMO_USER = {
  email: "guest@example.com",
  name: "Demo Guest",
  password: "password123",
};

const seed = JSON.parse(
  fs.readFileSync(path.join(__dirname, "seed-data.json"), "utf8")
).listing;

async function runSqlFiles(client) {
  const files = fs
    .readdirSync(__dirname)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    logger.info(`Running ${file}`);
    await client.query(fs.readFileSync(path.join(__dirname, file), "utf8"));
  }
}

async function seedListing(client) {
  await client.query(
    `INSERT INTO listings (
       id, title, type, capacity, rating, reviews_count, price, nights,
       guests, cancellation_date, location, description, hero_images, host,
       co_hosts, highlights, sleeping_arrangements, amenities_preview,
       amenity_categories, rating_breakdown, review_mentions, neighbourhood,
       things_to_know, nightly_price, cleaning_fee, service_fee_rate,
       tax_rate, max_guests, bookable_from, bookable_until
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,
               $24,$25,$26,$27,$28,$29,$30)`,
    [
      seed.id,
      seed.title,
      seed.type,
      seed.capacity,
      seed.rating,
      seed.reviewsCount,
      seed.price,
      seed.nights,
      seed.guests,
      seed.cancellationDate,
      seed.location,
      seed.description,
      JSON.stringify(seed.heroImages),
      JSON.stringify(seed.host),
      JSON.stringify(seed.coHosts),
      JSON.stringify(seed.highlights),
      JSON.stringify(seed.sleepingArrangements),
      JSON.stringify(seed.amenitiesPreview),
      JSON.stringify(seed.amenityCategories),
      JSON.stringify(seed.ratingBreakdown),
      JSON.stringify(seed.reviewMentions),
      JSON.stringify(seed.neighbourhood),
      JSON.stringify(seed.thingsToKnow),
      (seed.price / seed.nights).toFixed(2),
      BOOKING_DEFAULTS.cleaningFee,
      BOOKING_DEFAULTS.serviceFeeRate,
      BOOKING_DEFAULTS.taxRate,
      BOOKING_DEFAULTS.maxGuests,
      BOOKING_DEFAULTS.bookableFrom,
      BOOKING_DEFAULTS.bookableUntil,
    ]
  );

  for (const block of BLOCKED_DATES) {
    await client.query(
      `INSERT INTO listing_blocked_dates (listing_id, from_date, until_date, reason)
       VALUES ($1,$2,$3,$4)`,
      [seed.id, block.from, block.until, block.reason]
    );
  }

  for (const review of seed.reviews) {
    // `created_at` mirrors the backfill in 004: reviews are seeded newest-first,
    // so ascending id maps to progressively older timestamps. Without this every
    // seeded review would share one instant and the ordering would be arbitrary.
    await client.query(
      `INSERT INTO reviews (id, listing_id, name, avatar, joined_year, rating, date_label, body, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() - ($1 * INTERVAL '1 day'))`,
      [
        review.id,
        seed.id,
        review.name,
        review.avatar,
        review.joinedYear,
        review.rating,
        review.date,
        review.review,
      ]
    );
  }

  for (const [position, room] of seed.roomCategories.entries()) {
    await client.query(
      `INSERT INTO room_categories (listing_id, position, id, name, thumbnail, amenities, images)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [seed.id, position, room.id, room.name, room.thumbnail, room.amenities, JSON.stringify(room.images)]
    );
  }

  for (const [position, stay] of seed.nearbyStays.entries()) {
    await client.query(
      `INSERT INTO nearby_stays (id, listing_id, position, title, price, rating, image)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [stay.id, seed.id, position, stay.title, stay.price, stay.rating, stay.image]
    );
  }
}

/** A ready-to-use account, so the booking flow is testable straight after init. */
async function seedDemoUser(client) {
  await client.query(
    `INSERT INTO users (email, name, password_hash) VALUES (lower($1), $2, $3)`,
    [DEMO_USER.email, DEMO_USER.name, await password.hash(DEMO_USER.password)]
  );
}

(async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await runSqlFiles(client);
    await seedListing(client);
    await seedDemoUser(client);
    await client.query("COMMIT");
    logger.info(
      `Seeded listing "${seed.id}" with ${seed.reviews.length} reviews, ` +
        `${seed.roomCategories.length} room categories, ${seed.nearbyStays.length} nearby stays, ` +
        `${BLOCKED_DATES.length} blocked ranges.`
    );
    logger.info(`Demo account: ${DEMO_USER.email} / ${DEMO_USER.password}`);
  } catch (err) {
    await client.query("ROLLBACK");
    logger.error(err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
})();
