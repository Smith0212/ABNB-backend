-- ---------------------------------------------------------------------------
-- Hosts and listings — the core of the catalogue.
--
-- What changed from the first release: the listing document used to live in a
-- dozen JSONB columns (hero_images, host, amenity_categories, things_to_know…).
-- Those are now real tables — see 003_listing_content.sql. What stayed JSONB is
-- `review_summary`, and only that, for a reason spelled out below.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS hosts (
  id            BIGSERIAL PRIMARY KEY,
  uuid          UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  -- Nullable: the seeded hosts are content, not accounts. A host that *is* a
  -- user points here; deleting the account leaves the listings standing.
  user_id       BIGINT REFERENCES users (id) ON DELETE SET NULL,
  display_name  TEXT NOT NULL,
  initials      TEXT,
  avatar_url    TEXT,
  is_superhost  BOOLEAN NOT NULL DEFAULT FALSE,
  is_verified   BOOLEAN NOT NULL DEFAULT FALSE,
  hosting_since DATE,
  years_hosting SMALLINT,
  review_count  INTEGER NOT NULL DEFAULT 0,
  rating        NUMERIC(3, 2) NOT NULL DEFAULT 0,
  response_rate TEXT,
  response_time TEXT,
  about         TEXT,
  work          TEXT,
  languages     TEXT,
  born_decade   TEXT,
  school        TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS hosts_user_idx ON hosts (user_id);

/*
 * Co-hosts, as rows rather than a comma-joined string.
 *
 * The reference schema carries `co_host_names VARCHAR(500)`. Each co-host has
 * a name *and* an avatar the UI renders, and splitting a delimited string back
 * apart to pair it with a second delimited string of image paths is the kind
 * of thing that works until a name contains a comma.
 */
CREATE TABLE IF NOT EXISTS host_co_hosts (
  id           BIGSERIAL PRIMARY KEY,
  host_id      BIGINT NOT NULL REFERENCES hosts (id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  avatar_url   TEXT,
  -- The card lays co-hosts out in columns; both coordinates are stored so the
  -- API can hand back the same grid without the client guessing a wrap point.
  column_index SMALLINT NOT NULL DEFAULT 0,
  position     SMALLINT NOT NULL DEFAULT 0,
  -- Fallback monogram for a co-host with no photo: the letter to draw and which
  -- of the UI's tint pairs to draw it in.
  letter       TEXT,
  palette      TEXT
);

CREATE INDEX IF NOT EXISTS host_co_hosts_host_idx
  ON host_co_hosts (host_id, column_index, position);

CREATE TABLE IF NOT EXISTS listings (
  id                  BIGSERIAL PRIMARY KEY,
  uuid                UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  slug                TEXT NOT NULL UNIQUE,
  host_id             BIGINT NOT NULL REFERENCES hosts (id) ON DELETE CASCADE,
  title               TEXT NOT NULL,
  headline            TEXT,

  -- ── Structured facts: everything search, pricing or availability filters on
  property_type       TEXT NOT NULL DEFAULT 'Serviced apartment',
  room_type           TEXT NOT NULL DEFAULT 'Entire place',
  city                TEXT NOT NULL DEFAULT '',
  region              TEXT,
  country             TEXT NOT NULL DEFAULT '',
  latitude            NUMERIC(10, 7),
  longitude           NUMERIC(10, 7),
  max_guests          SMALLINT NOT NULL DEFAULT 2,
  bedrooms            SMALLINT NOT NULL DEFAULT 1,
  beds                SMALLINT NOT NULL DEFAULT 1,
  bathrooms           NUMERIC(3, 1) NOT NULL DEFAULT 1.0,

  /*
   * The display strings the old schema stored — `type`, `capacity`, `location`,
   * `guests` — are gone. Every one of them is now derived from the columns
   * above in models/listing.model (see `presentation()`), because a stored
   * "3 guests · 1 bedroom" that disagrees with `max_guests = 4` is a bug with
   * no single source of truth to arbitrate it.
   */

  -- ── Pricing. The quote is computed from these and nothing else.
  price_per_night     NUMERIC(10, 2) NOT NULL,
  currency            CHAR(3) NOT NULL DEFAULT 'INR',
  cleaning_fee        NUMERIC(10, 2) NOT NULL DEFAULT 0,
  -- Rates, not amounts: the fee scales with the stay, so the listing stores the
  -- multiplier and services/booking.service does the arithmetic once.
  service_fee_rate    NUMERIC(5, 4) NOT NULL DEFAULT 0,
  tax_rate            NUMERIC(5, 4) NOT NULL DEFAULT 0,

  -- ── Booking window
  bookable_from       DATE,
  bookable_until      DATE,
  minimum_nights      SMALLINT NOT NULL DEFAULT 1,
  maximum_nights      SMALLINT NOT NULL DEFAULT 365,
  check_in_window     TEXT,
  check_out_time      TEXT,
  cancellation_date   TEXT,

  -- ── Cached review aggregate
  rating              NUMERIC(3, 2) NOT NULL DEFAULT 0,
  /*
   * Running total of every published review's score. Storing the sum (exact,
   * integers) alongside the count lets a new review update the average in one
   * O(1) write instead of re-aggregating the whole reviews table each time.
   * sql/lib/reconcile.sql re-derives all three whenever they drift.
   */
  rating_sum          INTEGER NOT NULL DEFAULT 0,
  reviews_count       INTEGER NOT NULL DEFAULT 0,
  is_guest_favorite   BOOLEAN NOT NULL DEFAULT FALSE,

  -- ── Prose
  description         TEXT NOT NULL DEFAULT '',
  neighbourhood       TEXT,
  neighbourhood_more  TEXT,

  /*
   * The AI review summary, and the one column that stays JSONB.
   *
   * It is the durable (L2) tier of the summary cache — see
   * services/reviewSummary.service. The summary text alone cannot tell you
   * whether it is still current, so the freshness metadata has to travel with
   * it: { text, generatedAt, reviewCount, model }. Nothing queries *inside* it;
   * it is read whole and written whole, which is exactly the case JSONB is for.
   * NULL means "never generated".
   */
  review_summary      JSONB,

  status              TEXT NOT NULL DEFAULT 'published',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT listings_status_valid CHECK (status IN ('draft', 'published', 'unlisted')),
  CONSTRAINT listings_nights_window_valid
    CHECK (maximum_nights >= minimum_nights AND minimum_nights >= 1),
  CONSTRAINT listings_bookable_window_valid
    CHECK (bookable_until IS NULL OR bookable_from IS NULL OR bookable_until >= bookable_from),
  CONSTRAINT listings_rates_valid
    CHECK (service_fee_rate >= 0 AND service_fee_rate < 1 AND tax_rate >= 0 AND tax_rate < 1)
);

CREATE INDEX IF NOT EXISTS listings_host_idx ON listings (host_id);

/*
 * The browse indexes are the ones the queries need, no more. Each is partial on
 * `status = 'published'` because every catalogue query carries that predicate —
 * draft and unlisted rows are not in the index at all, keeping it small.
 */
-- Browse filters on lower(city); the index has to match the expression the
-- query uses or the planner will never choose it.
CREATE INDEX IF NOT EXISTS listings_city_idx
  ON listings (lower(city)) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS listings_price_idx
  ON listings (price_per_night) WHERE status = 'published';
-- `recommended`, the default sort, orders by exactly these three columns.
CREATE INDEX IF NOT EXISTS listings_recommended_idx
  ON listings (is_guest_favorite DESC, rating DESC, id ASC) WHERE status = 'published';
