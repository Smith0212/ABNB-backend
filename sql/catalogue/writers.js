/**
 * Every INSERT the seeders perform, in one place.
 *
 * `init.js` (destructive rebuild) and `seed.js` (additive, safe on a live
 * database) need exactly the same rows written the same way. They used to
 * define their own copies, which meant a new column had to be added twice and
 * the two drifted the first time somebody forgot.
 *
 * Every writer here is safe to run twice: each one either targets a natural
 * unique key with ON CONFLICT DO NOTHING, or is only ever called for a listing
 * the caller just created.
 */

/* ------------------------------------------------------------------ lookups */

/**
 * Insert the amenity catalogue and hand back a code -> id map.
 *
 * DO UPDATE, not DO NOTHING, and the only writer here that updates: the
 * catalogue is reference data, so a reworded label or a corrected icon should
 * reach an existing database. It carries no per-listing state to clobber.
 */
async function upsertAmenities(client, catalogue) {
  const ids = new Map();
  for (const amenity of catalogue) {
    const { rows } = await client.query(
      `INSERT INTO amenities (code, label, category, icon_key, sort_order)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (code) DO UPDATE
         SET label = EXCLUDED.label,
             category = EXCLUDED.category,
             icon_key = EXCLUDED.icon_key,
             sort_order = EXCLUDED.sort_order
       RETURNING id`,
      [amenity.code, amenity.label, amenity.category, amenity.iconKey, amenity.sortOrder]
    );
    ids.set(amenity.code, rows[0].id);
  }
  return ids;
}

/* -------------------------------------------------------------------- users */

async function insertUser(client, user, passwordHash) {
  const { rows } = await client.query(
    `INSERT INTO users (first_name, last_name, email, password_hash, is_email_verified)
     VALUES ($1, $2, lower($3), $4, $5)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [user.firstName, user.lastName, user.email, passwordHash, user.verified]
  );
  return rows[0]?.id ?? null;
}

/* -------------------------------------------------------------------- hosts */

/**
 * Hosts have no natural key — two unrelated people may host under the same
 * display name — so the caller matches on the name it seeded with and reuses
 * the row rather than adding a second "Mirashya Homes".
 */
async function insertHost(client, host) {
  const existing = await client.query(
    "SELECT id FROM hosts WHERE display_name = $1 LIMIT 1",
    [host.displayName]
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const { rows } = await client.query(
    `INSERT INTO hosts
       (display_name, initials, avatar_url, is_superhost, is_verified, years_hosting,
        review_count, rating, response_rate, response_time, born_decade, school)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     RETURNING id`,
    [
      host.displayName, host.initials, host.avatarUrl, host.isSuperhost,
      host.isVerified, host.yearsHosting, host.reviewCount, host.rating,
      host.responseRate, host.responseTime, host.bornDecade, host.school,
    ]
  );
  const hostId = rows[0].id;

  for (const [columnIndex, column] of (host.coHostColumns ?? []).entries()) {
    for (const [position, person] of column.entries()) {
      await client.query(
        `INSERT INTO host_co_hosts (host_id, name, avatar_url, column_index, position, letter, palette)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [hostId, person.name, person.avatar ?? null, columnIndex, position,
         person.letter ?? null, person.palette ?? null]
      );
    }
  }
  return hostId;
}

/* ----------------------------------------------------------------- listings */

const LISTING_COLUMNS = [
  "slug", "host_id", "title", "headline", "property_type", "room_type",
  "city", "region", "country", "latitude", "longitude",
  "max_guests", "bedrooms", "beds", "bathrooms",
  "price_per_night", "currency", "cleaning_fee", "service_fee_rate", "tax_rate",
  "bookable_from", "bookable_until", "minimum_nights", "maximum_nights",
  "check_in_window", "check_out_time", "cancellation_date",
  "is_guest_favorite", "description", "neighbourhood", "neighbourhood_more", "status",
];

const listingValues = (l, hostId) => [
  l.slug, hostId, l.title, l.headline, l.propertyType, l.roomType,
  l.city, l.region, l.country, l.latitude, l.longitude,
  l.maxGuests, l.bedrooms, l.beds, l.bathrooms,
  l.pricePerNight, l.currency, l.cleaningFee, l.serviceFeeRate, l.taxRate,
  l.bookableFrom, l.bookableUntil, l.minimumNights, l.maximumNights,
  l.checkInWindow, l.checkOutTime, l.cancellationDate,
  l.isGuestFavorite, l.description, l.neighbourhood, l.neighbourhoodMore, l.status,
];

/**
 * @param ageMinutes how far to backdate `created_at`.
 *
 * Every listing would otherwise share the transaction's `now()`, leaving
 * "oldest published listing" — which is how the home page picks what to show —
 * to break its tie alphabetically and land on whichever slug sorts first.
 * Backdating in seed order makes the hand-authored listing genuinely the oldest,
 * so `/listings/featured` is deterministic.
 *
 * DO NOTHING, not DO UPDATE: an existing row may carry a generated
 * `review_summary`, a corrected price, or edits made through the API. Seed data
 * has no business overwriting any of that.
 *
 * @returns the new listing's id, or null when the slug was already taken.
 */
async function insertListing(client, listing, hostId, ageMinutes) {
  const placeholders = LISTING_COLUMNS.map((_, i) => `$${i + 1}`).join(",");
  const { rows } = await client.query(
    `INSERT INTO listings (${LISTING_COLUMNS.join(", ")}, created_at)
     VALUES (${placeholders}, now() - ($${LISTING_COLUMNS.length + 1} * INTERVAL '1 minute'))
     ON CONFLICT (slug) DO NOTHING
     RETURNING id`,
    [...listingValues(listing, hostId), ageMinutes]
  );
  return rows[0]?.id ?? null;
}

/**
 * Everything that hangs off a listing: photos, amenities, highlights, beds,
 * policies, score bars. Called only for a listing this run inserted, so no
 * conflict target is needed on the child rows.
 */
async function insertListingContent(client, listingId, listing, amenityIds) {
  for (const image of listing.heroImages) {
    await client.query(
      `INSERT INTO listing_images (listing_id, url, alt_text, sort_order, is_hero, is_cover)
       VALUES ($1, $2, $3, $4, TRUE, $5)`,
      [listingId, image.url, image.alt, image.sortOrder, image.isCover]
    );
  }

  for (const group of listing.roomGroups) {
    const { rows } = await client.query(
      `INSERT INTO listing_room_groups (listing_id, code, name, amenities_summary, position)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [listingId, group.code, group.name, group.amenitiesSummary, group.position]
    );
    const groupId = rows[0].id;

    for (const [sortOrder, url] of group.images.entries()) {
      await client.query(
        `INSERT INTO listing_images (listing_id, room_group_id, url, alt_text, sort_order)
         VALUES ($1,$2,$3,$4,$5)`,
        [listingId, groupId, url, `${group.name} — ${listing.title}`, sortOrder]
      );
    }
  }

  for (const amenity of listing.amenities) {
    const amenityId = amenityIds.get(amenity.code);
    if (!amenityId) continue;
    await client.query(
      `INSERT INTO listing_amenities (listing_id, amenity_id, is_available, is_preview, sort_order)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (listing_id, amenity_id) DO NOTHING`,
      [listingId, amenityId, amenity.isAvailable, amenity.isPreview, amenity.sortOrder]
    );
  }

  for (const h of listing.highlights) {
    await client.query(
      `INSERT INTO listing_highlights (listing_id, icon_key, title, subtitle, position)
       VALUES ($1,$2,$3,$4,$5)`,
      [listingId, h.iconKey, h.title, h.subtitle, h.position]
    );
  }

  for (const room of listing.sleepingArrangements) {
    await client.query(
      `INSERT INTO sleeping_arrangements (listing_id, room_name, bed_summary, image_url, position)
       VALUES ($1,$2,$3,$4,$5)`,
      [listingId, room.roomName, room.bedSummary, room.imageUrl, room.position]
    );
  }

  for (const policy of listing.policies) {
    await client.query(
      `INSERT INTO listing_policies (listing_id, section, text, position)
       VALUES ($1,$2,$3,$4)`,
      [listingId, policy.section, policy.text, policy.position]
    );
  }

  for (const bar of listing.ratingBreakdown) {
    await client.query(
      `INSERT INTO listing_rating_breakdown (listing_id, category, score)
       VALUES ($1,$2,$3)
       ON CONFLICT (listing_id, category) DO NOTHING`,
      [listingId, bar.category, bar.score]
    );
  }
}

/* ------------------------------------------------------------------ reviews */

/**
 * `created_at` is set explicitly rather than left to its default.
 *
 * Recency lives in that column, so defaulting them all to now() would make
 * every seeded review the same age and leave "newest first" to break ties
 * arbitrarily. Spacing them apart reproduces the authored sequence — and keeps
 * every seeded review older than anything the API inserts later.
 */
async function insertReviews(client, listingId, reviews) {
  for (const review of reviews) {
    await client.query(
      `INSERT INTO reviews
         (listing_id, author_name, author_avatar_url, author_location,
          author_joined_label, rating, comment, date_label, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() - ($9 * INTERVAL '1 day'))`,
      [
        listingId,
        review.name,
        review.avatar ?? null,
        review.stayedIn ?? null,
        review.joinedYear,
        review.rating,
        review.review,
        // The hand-authored listing carries display text ("2 weeks ago"); the
        // generated catalogue leaves it NULL so review.model derives it at read
        // time and it never freezes.
        review.date ?? null,
        review.daysAgo ?? review.id,
      ]
    );
  }
}

/* ------------------------------------------------------------ blocked dates */

async function insertBlockedDates(client, listingId, blocks) {
  let added = 0;
  for (const block of blocks) {
    const { rowCount } = await client.query(
      `INSERT INTO listing_blocked_dates (listing_id, from_date, until_date, reason)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (listing_id, from_date, until_date) DO NOTHING`,
      [listingId, block.from, block.until, block.reason]
    );
    added += rowCount;
  }
  return added;
}

module.exports = {
  upsertAmenities,
  insertUser,
  insertHost,
  insertListing,
  insertListingContent,
  insertReviews,
  insertBlockedDates,
};
