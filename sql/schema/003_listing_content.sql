-- ---------------------------------------------------------------------------
-- Listing content — the tables that replaced the JSONB document.
--
-- Every one of these used to be a JSONB column on `listings`. The old rule was
-- "normalise what you filter, denormalise what you display", and by that rule
-- keeping them as blobs was defensible: nothing queried inside them.
--
-- What changed is that the catalogue grew. Nine listings sharing one amenity
-- list meant nine copies of it, and correcting a typo in "Hairdryer" meant
-- rewriting nine documents. Amenities are now a catalogue every listing points
-- at, which is what makes "show me places with a pool" expressible at all.
-- ---------------------------------------------------------------------------

/*
 * The Photo Tour's category rail: Living room, Bedroom, Kitchen…
 *
 * The reference schema hangs this off a `room_group` string on the image row.
 * A table instead, because the rail renders a name, a thumbnail *and* a short
 * amenity summary per group — metadata that belongs to the group, not repeated
 * onto each of its photos.
 */
CREATE TABLE IF NOT EXISTS listing_room_groups (
  id               BIGSERIAL PRIMARY KEY,
  listing_id       BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  code             TEXT NOT NULL,
  name             TEXT NOT NULL,
  amenities_summary TEXT NOT NULL DEFAULT '',
  position         SMALLINT NOT NULL DEFAULT 0,
  UNIQUE (listing_id, code)
);

CREATE INDEX IF NOT EXISTS listing_room_groups_listing_idx
  ON listing_room_groups (listing_id, position);

/*
 * Every photo, in one table.
 *
 * Three flags rather than three tables, because they are not mutually
 * exclusive — the same file is usually both the cover and the first hero shot:
 *   is_cover      the single image a browse card shows  (at most one per listing)
 *   is_hero       part of the 5-up grid at the top of the listing page
 *   room_group_id which Photo Tour category it belongs to, NULL for hero-only
 */
CREATE TABLE IF NOT EXISTS listing_images (
  id            BIGSERIAL PRIMARY KEY,
  listing_id    BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  room_group_id BIGINT REFERENCES listing_room_groups (id) ON DELETE CASCADE,
  url           TEXT NOT NULL,
  alt_text      TEXT,
  caption       TEXT,
  sort_order    SMALLINT NOT NULL DEFAULT 0,
  is_hero       BOOLEAN NOT NULL DEFAULT FALSE,
  is_cover      BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS listing_images_listing_idx
  ON listing_images (listing_id, sort_order);
CREATE INDEX IF NOT EXISTS listing_images_hero_idx
  ON listing_images (listing_id, sort_order) WHERE is_hero;
CREATE INDEX IF NOT EXISTS listing_images_group_idx
  ON listing_images (room_group_id, sort_order) WHERE room_group_id IS NOT NULL;

/*
 * At most one cover per listing, enforced rather than trusted. Browse pulls the
 * cover with a LATERAL LIMIT 1, so a second cover row would not error — it
 * would silently show whichever the planner reached first, and the card image
 * would change between deploys.
 */
CREATE UNIQUE INDEX IF NOT EXISTS listing_images_one_cover_idx
  ON listing_images (listing_id) WHERE is_cover;

/*
 * The amenity catalogue, shared by every listing.
 *
 * `code` is the stable identifier ('wifi', 'pool'); `label` is what the UI
 * prints and can be reworded without touching a single listing. `icon_key`
 * names a component in the frontend's icon set.
 */
CREATE TABLE IF NOT EXISTS amenities (
  id         BIGSERIAL PRIMARY KEY,
  code       TEXT NOT NULL UNIQUE,
  label      TEXT NOT NULL,
  category   TEXT NOT NULL DEFAULT 'General',
  icon_key   TEXT NOT NULL,
  sort_order SMALLINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS amenities_category_idx ON amenities (category, sort_order);

CREATE TABLE IF NOT EXISTS listing_amenities (
  listing_id   BIGINT NOT NULL REFERENCES listings (id)  ON DELETE CASCADE,
  amenity_id   BIGINT NOT NULL REFERENCES amenities (id) ON DELETE CASCADE,
  -- FALSE renders struck through — "Unavailable: Carbon monoxide alarm" is
  -- information a guest needs, so absence is recorded rather than omitted.
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  -- Whether it appears in the 10-item grid above "Show all N amenities".
  is_preview   BOOLEAN NOT NULL DEFAULT FALSE,
  note         TEXT,
  sort_order   SMALLINT NOT NULL DEFAULT 0,
  PRIMARY KEY (listing_id, amenity_id)
);

CREATE INDEX IF NOT EXISTS listing_amenities_amenity_idx ON listing_amenities (amenity_id);
CREATE INDEX IF NOT EXISTS listing_amenities_preview_idx
  ON listing_amenities (listing_id, sort_order) WHERE is_preview;

-- The three bullets directly under the host row.
CREATE TABLE IF NOT EXISTS listing_highlights (
  id         BIGSERIAL PRIMARY KEY,
  listing_id BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  icon_key   TEXT NOT NULL,
  title      TEXT NOT NULL,
  subtitle   TEXT,
  position   SMALLINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS listing_highlights_listing_idx
  ON listing_highlights (listing_id, position);

-- "Where you'll sleep".
CREATE TABLE IF NOT EXISTS sleeping_arrangements (
  id          BIGSERIAL PRIMARY KEY,
  listing_id  BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  room_name   TEXT NOT NULL,
  bed_summary TEXT NOT NULL,
  icon_key    TEXT NOT NULL DEFAULT 'bed',
  image_url   TEXT,
  position    SMALLINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS sleeping_arrangements_listing_idx
  ON sleeping_arrangements (listing_id, position);

-- "Things to know": house rules, safety & property, cancellation policy.
CREATE TABLE IF NOT EXISTS listing_policies (
  id         BIGSERIAL PRIMARY KEY,
  listing_id BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  section    TEXT NOT NULL,
  text       TEXT NOT NULL,
  position   SMALLINT NOT NULL DEFAULT 0,
  CONSTRAINT listing_policies_section_valid
    CHECK (section IN ('house_rules', 'safety_property', 'cancellation'))
);

CREATE INDEX IF NOT EXISTS listing_policies_listing_idx
  ON listing_policies (listing_id, section, position);

/*
 * The per-category score bars in the reviews section.
 *
 * Stored rather than derived, because reviews carry one overall rating and no
 * per-category breakdown — there is nothing to aggregate these from. (The star
 * *distribution* beside them is different: that IS derived, with a GROUP BY
 * over the reviews themselves. See models/review.model.ratingDistribution.)
 */
CREATE TABLE IF NOT EXISTS listing_rating_breakdown (
  listing_id BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  category   TEXT NOT NULL,
  score      NUMERIC(3, 2) NOT NULL DEFAULT 0,
  PRIMARY KEY (listing_id, category),
  CONSTRAINT listing_rating_breakdown_category_valid
    CHECK (category IN ('cleanliness', 'accuracy', 'check_in',
                        'communication', 'location', 'value')),
  CONSTRAINT listing_rating_breakdown_score_valid CHECK (score >= 0 AND score <= 5)
);
