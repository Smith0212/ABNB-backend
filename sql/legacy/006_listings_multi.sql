-- Makes listings searchable, layered on 001–005.
--
-- `location` and `capacity` are display strings and `price` is the rendered
-- total ("₹28,499 for 5 nights"). All three stay exactly as they are — the UI
-- prints them verbatim. Search and "nearby" need structured columns *beside*
-- them, which is what this adds.
--
-- Written to be re-runnable against an already-seeded database.

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS slug              TEXT,
  ADD COLUMN IF NOT EXISTS city              TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS region            TEXT,
  ADD COLUMN IF NOT EXISTS country           TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS latitude          NUMERIC(10, 7),
  ADD COLUMN IF NOT EXISTS longitude         NUMERIC(10, 7),
  ADD COLUMN IF NOT EXISTS currency          TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS status            TEXT NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS is_guest_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS minimum_nights    SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS maximum_nights    SMALLINT NOT NULL DEFAULT 365,
  -- Running total of every published review's score. Stored beside the count
  -- so a new review updates the average in one O(1) write instead of
  -- re-aggregating the whole reviews table.
  ADD COLUMN IF NOT EXISTS rating_sum        INTEGER NOT NULL DEFAULT 0;

ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_status_valid;
ALTER TABLE listings ADD CONSTRAINT listings_status_valid
  CHECK (status IN ('draft', 'published', 'unlisted'));

ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_nights_window_valid;
ALTER TABLE listings ADD CONSTRAINT listings_nights_window_valid
  CHECK (maximum_nights >= minimum_nights AND minimum_nights >= 1);

-- `id` is already a human-readable string key, so it seeds the slug.
UPDATE listings SET slug = id WHERE slug IS NULL;
ALTER TABLE listings ALTER COLUMN slug SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS listings_slug_idx ON listings (slug);

/*
 * Derive city / region / country from the display string for rows seeded
 * before these columns existed ("Candolim, Goa, India").
 *
 * Only rows with a still-empty city are touched, which is what makes a second
 * run a no-op rather than a rewrite of values the seed set deliberately.
 * A two-part location has no region — "Goa, India" is city + country, and
 * claiming "India" as the region would put it on the nearby rail's key.
 */
UPDATE listings SET
  city = btrim(split_part(location, ',', 1)),
  region = CASE
             WHEN array_length(string_to_array(location, ','), 1) >= 3
             THEN NULLIF(btrim(split_part(location, ',', 2)), '')
           END,
  country = btrim(
    split_part(location, ',', GREATEST(array_length(string_to_array(location, ','), 1), 1))
  )
WHERE btrim(city) = '' AND location <> '';

-- Browse filters on lower(city); the index has to match the expression the
-- query uses or it will never be chosen.
CREATE INDEX IF NOT EXISTS listings_city_idx
  ON listings (lower(city)) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS listings_price_idx
  ON listings (nightly_price) WHERE status = 'published';
-- `recommended`, the default sort, orders by exactly these three columns.
CREATE INDEX IF NOT EXISTS listings_recommended_idx
  ON listings (is_guest_favorite DESC, rating DESC, id ASC) WHERE status = 'published';

/*
 * The aggregate re-derivation the brief put here has moved to
 * sql/lib/reconcile.sql.
 *
 * It reads `reviews.status`, which 007 is what adds — running it here would
 * fail on a fresh database with "column r.status does not exist". Keeping it
 * in a file both `db:init` and `db:migrate` run *last* also fixes the second
 * half of the problem: on a fresh init the migrations execute before any row
 * is seeded, so a re-derivation living in any migration would aggregate over
 * an empty table and then be overwritten by the seed anyway.
 */

/*
 * `nearby_stays` is dead.
 *
 * It held five hardcoded cards per listing — a title, a price string and a
 * rating string, pointing at nothing. With a real catalogue in `listings`,
 * "nearby" becomes a query for other published listings in the same city, so
 * the cards link somewhere and their prices are the prices actually charged.
 */
DROP TABLE IF EXISTS nearby_stays CASCADE;
