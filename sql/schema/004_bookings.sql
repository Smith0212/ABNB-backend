-- ---------------------------------------------------------------------------
-- Bookings and host-blocked dates.
--
-- Renamed from `reservations` to match the reference schema. Date semantics are
-- unchanged and load-bearing: a stay occupies the half-open interval
-- [check_in, check_out) — the checkout day is free for the next guest.
-- Host blocks are stored INCLUSIVE instead; models/availability.model owns that
-- conversion so no caller has to remember the two differ.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS bookings (
  id                  BIGSERIAL PRIMARY KEY,
  uuid                UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  /*
   * A human-quotable reference ("HM3F9A2C41B").
   *
   * Ten hex characters, not eight. Random references collide by the birthday
   * bound, so 8 characters (4.3e9 values) would start colliding around 65k
   * bookings; 10 (1.1e12) pushes that past a million. The unique constraint is
   * the backstop either way — a collision surfaces as a failed insert, never as
   * two bookings sharing a reference.
   */
  reference           TEXT NOT NULL UNIQUE
                        DEFAULT 'HM' || upper(substr(md5(gen_random_uuid()::text), 1, 10)),
  listing_id          BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  user_id             BIGINT NOT NULL REFERENCES users (id)    ON DELETE CASCADE,

  check_in            DATE NOT NULL,
  check_out           DATE NOT NULL,
  nights              SMALLINT NOT NULL,

  -- `guests` is the occupancy count, written by the server as adults+children
  -- and held in step by the constraint below, so no code path can update one
  -- and forget the other. Infants and pets are recorded but excluded from
  -- occupancy, matching the reference behaviour — a cot does not consume a bed.
  guests              SMALLINT NOT NULL,
  adults              SMALLINT NOT NULL DEFAULT 1,
  children            SMALLINT NOT NULL DEFAULT 0,
  infants             SMALLINT NOT NULL DEFAULT 0,
  pets                SMALLINT NOT NULL DEFAULT 0,

  /*
   * The price breakdown, frozen at booking time.
   *
   * Never recomputed from the listing on read: the listing's price may have
   * changed since, and a booking someone already made must not silently
   * reprice. This is why the row stores amounts where the listing stores rates.
   */
  nightly_rate        NUMERIC(10, 2) NOT NULL,
  accommodation_total NUMERIC(10, 2) NOT NULL,
  cleaning_fee        NUMERIC(10, 2) NOT NULL DEFAULT 0,
  service_fee         NUMERIC(10, 2) NOT NULL DEFAULT 0,
  taxes               NUMERIC(10, 2) NOT NULL DEFAULT 0,
  total_amount        NUMERIC(10, 2) NOT NULL,
  currency            CHAR(3) NOT NULL DEFAULT 'INR',

  status              TEXT NOT NULL DEFAULT 'confirmed',
  message_to_host     TEXT,
  cancelled_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT bookings_status_valid
    CHECK (status IN ('pending', 'confirmed', 'cancelled', 'completed')),
  CONSTRAINT bookings_dates_valid CHECK (check_out > check_in),
  CONSTRAINT bookings_nights_valid CHECK (nights = check_out - check_in),
  CONSTRAINT bookings_guest_split_valid CHECK (guests = adults + children),
  CONSTRAINT bookings_guest_split_positive
    CHECK (adults >= 1 AND children >= 0 AND infants >= 0 AND pets >= 0),
  /*
   * Cancelling frees the dates, so `cancelled_at` must be set exactly when the
   * status says it was — a cancelled row with no timestamp is unauditable, and
   * a timestamp on a live booking would misreport it.
   */
  CONSTRAINT bookings_cancelled_at_valid
    CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

/*
 * The overlap check on the booking hot path.
 *
 * Partial on the statuses that actually hold dates, so cancelled and completed
 * rows are not in the index at all. 'pending' is included because a pending
 * booking is one that has claimed nights and not yet paid — if that state is
 * ever used, it must block, and an index that excluded it would silently allow
 * a double-booking the day someone introduces it.
 */
CREATE INDEX IF NOT EXISTS bookings_overlap_idx
  ON bookings (listing_id, check_in, check_out)
  WHERE status IN ('pending', 'confirmed');

-- "My trips", already ordered.
CREATE INDEX IF NOT EXISTS bookings_user_created_idx ON bookings (user_id, created_at DESC);

/*
 * Double-booking, made impossible by the database.
 *
 * models/booking.model already serialises concurrent bookings with
 * SELECT ... FOR UPDATE on the listing row, and that is what produces the
 * friendly "Those dates were just booked" 409. This constraint is the backstop
 * beneath it: the lock is correct only as long as every future code path
 * remembers to take it, and this one cannot be bypassed by code that forgets.
 *
 * Read it as: no two active rows may share a listing AND have overlapping date
 * ranges. '[)' is the same half-open interval the application uses — checkout
 * day free for the next guest. '&&' is "overlaps".
 *
 * Wrapped in a DO block because it needs btree_gist (to mix the `=` on
 * listing_id with the `&&` on the range). On a managed instance that will not
 * install extensions, the row lock alone still holds and the API behaves
 * identically — so a missing extension degrades the guarantee rather than
 * failing the migration.
 */
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS btree_gist;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'bookings_no_overlap'
  ) THEN
    ALTER TABLE bookings ADD CONSTRAINT bookings_no_overlap
      EXCLUDE USING gist (
        listing_id WITH =,
        daterange(check_in, check_out, '[)') WITH &&
      ) WHERE (status IN ('pending', 'confirmed'));
  END IF;
EXCEPTION WHEN insufficient_privilege OR feature_not_supported THEN
  RAISE NOTICE 'btree_gist unavailable — bookings_no_overlap not created; '
               'the FOR UPDATE row lock in booking.model remains the guard.';
END $$;

/*
 * Host-blocked ranges: owner stays, maintenance, seasonal closes.
 *
 * `until_date` is INCLUSIVE — a block of the 12th–15th makes the 15th
 * unavailable. models/availability.model converts it to an exclusive end before
 * comparing it with a booking's half-open interval.
 */
CREATE TABLE IF NOT EXISTS listing_blocked_dates (
  id         BIGSERIAL PRIMARY KEY,
  listing_id BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  from_date  DATE NOT NULL,
  until_date DATE NOT NULL,
  reason     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT listing_blocked_dates_range_valid CHECK (until_date >= from_date),
  -- Also what makes the seeder repeatable: the same block re-inserted is a
  -- conflict to swallow rather than a duplicate greyed-out week.
  UNIQUE (listing_id, from_date, until_date)
);

CREATE INDEX IF NOT EXISTS listing_blocked_dates_listing_idx
  ON listing_blocked_dates (listing_id, from_date);
