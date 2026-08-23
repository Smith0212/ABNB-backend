-- Guest split, opaque ids and cancellation, layered on 001–007.
--
-- Written to be re-runnable against an already-seeded database.

ALTER TABLE reservations
  ADD COLUMN IF NOT EXISTS uuid            UUID UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS reference       TEXT,
  ADD COLUMN IF NOT EXISTS adults          SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS children        SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS infants         SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pets            SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS currency        TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS message_to_host TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_at    TIMESTAMPTZ;

-- Existing rows carried occupancy in `guests` alone. Attribute all of it to
-- adults: the split wasn't recorded, and guessing children would be inventing
-- data. Idempotent — the second run finds adults already raised and matches
-- nothing.
UPDATE reservations SET adults = GREATEST(guests, 1) WHERE adults = 1 AND guests > 1;

/*
 * A human-quotable booking reference ("HM3F9A2C41B").
 *
 * The DEFAULT is what matters: `reference` is NOT NULL, and backfilling the
 * existing rows without one would leave every *future* INSERT — which has no
 * reason to know this column exists — failing on the constraint.
 *
 * Ten hex characters, not eight. Random references collide by the birthday
 * bound, so 8 characters (4.3e9 values) would start colliding around 65k
 * reservations; 10 (1.1e12) pushes that past a million. The unique index
 * below is the backstop either way — a collision surfaces as a failed insert,
 * never as two bookings sharing a reference.
 */
ALTER TABLE reservations
  ALTER COLUMN reference
    SET DEFAULT 'HM' || upper(substr(md5(gen_random_uuid()::text), 1, 10));

UPDATE reservations
   SET reference = 'HM' || upper(substr(md5(id::text || uuid::text), 1, 10))
 WHERE reference IS NULL;
ALTER TABLE reservations ALTER COLUMN reference SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS reservations_reference_idx ON reservations (reference);

-- 002 allowed only confirmed/cancelled; a past stay is neither.
ALTER TABLE reservations DROP CONSTRAINT IF EXISTS reservations_status_valid;
ALTER TABLE reservations ADD CONSTRAINT reservations_status_valid
  CHECK (status IN ('confirmed', 'cancelled', 'completed'));

/*
 * `guests` stays the occupancy count, written by the server as
 * adults + children, and this constraint holds the two in step — so no code
 * path can update one and forget the other. Infants and pets are recorded but
 * excluded from occupancy, matching the reference behaviour.
 */
ALTER TABLE reservations DROP CONSTRAINT IF EXISTS reservations_guest_split_valid;
ALTER TABLE reservations ADD CONSTRAINT reservations_guest_split_valid
  CHECK (guests = adults + children);

ALTER TABLE reservations DROP CONSTRAINT IF EXISTS reservations_guest_split_positive;
ALTER TABLE reservations ADD CONSTRAINT reservations_guest_split_positive
  CHECK (adults >= 1 AND children >= 0 AND infants >= 0 AND pets >= 0);

/*
 * Cancelling frees the dates, so `cancelled_at` must be set exactly when the
 * status says it was — a cancelled row with no timestamp is unauditable.
 *
 * Rows cancelled before the column existed have to be backfilled first, or
 * adding the constraint fails on them. `created_at` is the only timestamp
 * those rows carry; it is a floor, not the real moment, but it beats NULL.
 */
UPDATE reservations
   SET cancelled_at = created_at
 WHERE status = 'cancelled' AND cancelled_at IS NULL;

UPDATE reservations
   SET cancelled_at = NULL
 WHERE status <> 'cancelled' AND cancelled_at IS NOT NULL;

ALTER TABLE reservations DROP CONSTRAINT IF EXISTS reservations_cancelled_at_valid;
ALTER TABLE reservations ADD CONSTRAINT reservations_cancelled_at_valid
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL));

-- Trips are listed newest-first for one user; reservations are addressed by
-- uuid externally, and the unique constraint above already indexes that.
CREATE INDEX IF NOT EXISTS reservations_user_created_idx
  ON reservations (user_id, created_at DESC);
