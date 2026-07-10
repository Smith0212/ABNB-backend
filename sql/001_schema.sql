-- ABNB backend schema.
-- One listing with its child collections; reservations capture booking quotes.
-- Run via `npm run db:init` (or manually with psql -f).

-- CASCADE: 002 adds tables that reference these, and init.js re-runs both.
DROP TABLE IF EXISTS reservations CASCADE;
DROP TABLE IF EXISTS reviews CASCADE;
DROP TABLE IF EXISTS room_categories CASCADE;
DROP TABLE IF EXISTS nearby_stays CASCADE;
DROP TABLE IF EXISTS listings CASCADE;

CREATE TABLE listings (
  id                    TEXT PRIMARY KEY,
  title                 TEXT NOT NULL,
  type                  TEXT NOT NULL,
  capacity              TEXT NOT NULL,
  rating                NUMERIC(3, 2) NOT NULL DEFAULT 0,
  reviews_count         INTEGER NOT NULL DEFAULT 0,
  price                 INTEGER NOT NULL,
  nights                INTEGER NOT NULL DEFAULT 1,
  guests                TEXT NOT NULL DEFAULT '1 guest',
  cancellation_date     TEXT NOT NULL DEFAULT '',
  location              TEXT NOT NULL,
  description           TEXT NOT NULL DEFAULT '',
  hero_images           JSONB NOT NULL DEFAULT '[]'::jsonb,
  host                  JSONB NOT NULL DEFAULT '{}'::jsonb,
  co_hosts              JSONB NOT NULL DEFAULT '[]'::jsonb,
  highlights            JSONB NOT NULL DEFAULT '[]'::jsonb,
  sleeping_arrangements JSONB NOT NULL DEFAULT '[]'::jsonb,
  amenities_preview     JSONB NOT NULL DEFAULT '[]'::jsonb,
  amenity_categories    JSONB NOT NULL DEFAULT '[]'::jsonb,
  rating_breakdown      JSONB NOT NULL DEFAULT '{}'::jsonb,
  review_mentions       JSONB NOT NULL DEFAULT '[]'::jsonb,
  neighbourhood         JSONB NOT NULL DEFAULT '{}'::jsonb,
  things_to_know        JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE reviews (
  id          INTEGER NOT NULL,
  listing_id  TEXT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  avatar      TEXT,
  joined_year TEXT NOT NULL,
  rating      INTEGER NOT NULL,
  date_label  TEXT NOT NULL,
  body        TEXT NOT NULL,
  PRIMARY KEY (listing_id, id)
);

CREATE TABLE room_categories (
  listing_id TEXT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  id         TEXT NOT NULL,
  name       TEXT NOT NULL,
  thumbnail  TEXT NOT NULL,
  amenities  TEXT NOT NULL DEFAULT '',
  images     JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (listing_id, id)
);

CREATE TABLE nearby_stays (
  id         INTEGER NOT NULL,
  listing_id TEXT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  title      TEXT NOT NULL,
  price      TEXT NOT NULL,
  rating     TEXT NOT NULL,
  image      TEXT NOT NULL,
  PRIMARY KEY (listing_id, id)
);

CREATE TABLE reservations (
  id          SERIAL PRIMARY KEY,
  listing_id  TEXT NOT NULL REFERENCES listings (id),
  check_in    DATE NOT NULL,
  check_out   DATE NOT NULL,
  guests      INTEGER NOT NULL,
  nights      INTEGER NOT NULL,
  total       INTEGER NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
