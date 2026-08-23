-- Booking + auth schema, layered on 001.
-- Runs after 001_schema.sql (filename order); 001 has already recreated
-- listings/reservations by the time this executes.

DROP TABLE IF EXISTS listing_blocked_dates CASCADE;
DROP TABLE IF EXISTS users CASCADE;

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Emails are compared case-insensitively; store lowercased and index it.
CREATE UNIQUE INDEX users_email_lower_idx ON users (lower(email));

-- Host-blocked date ranges. `until` is inclusive.
CREATE TABLE listing_blocked_dates (
  id         SERIAL PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  from_date  DATE NOT NULL,
  until_date DATE NOT NULL,
  reason     TEXT NOT NULL DEFAULT '',
  CONSTRAINT blocked_range_valid CHECK (until_date >= from_date)
);

CREATE INDEX listing_blocked_dates_listing_idx
  ON listing_blocked_dates (listing_id, from_date);

-- Pricing + bookable window. `price` stays the display total the UI already
-- renders ("₹28,499 for 5 nights"); nightly_price is what quotes compute from.
ALTER TABLE listings
  ADD COLUMN nightly_price    NUMERIC(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN cleaning_fee     NUMERIC(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN service_fee_rate NUMERIC(5, 4)  NOT NULL DEFAULT 0,
  ADD COLUMN tax_rate         NUMERIC(5, 4)  NOT NULL DEFAULT 0,
  ADD COLUMN max_guests       INTEGER        NOT NULL DEFAULT 1,
  ADD COLUMN bookable_from    DATE,
  ADD COLUMN bookable_until   DATE;

-- Reservations gain an owner, a lifecycle and a stored price breakdown.
ALTER TABLE reservations
  ADD COLUMN user_id     INTEGER REFERENCES users (id) ON DELETE CASCADE,
  ADD COLUMN status      TEXT NOT NULL DEFAULT 'confirmed',
  ADD COLUMN subtotal    NUMERIC(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN cleaning    NUMERIC(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN service_fee NUMERIC(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN taxes       NUMERIC(10, 2) NOT NULL DEFAULT 0;

-- `total` is written from the server-recomputed quote, never from the client.
ALTER TABLE reservations
  ALTER COLUMN total TYPE NUMERIC(10, 2);

ALTER TABLE reservations
  ADD CONSTRAINT reservations_status_valid
    CHECK (status IN ('confirmed', 'cancelled')),
  ADD CONSTRAINT reservations_dates_valid
    CHECK (check_out > check_in),
  ADD CONSTRAINT reservations_guests_positive
    CHECK (guests > 0);

-- Overlap lookups for the availability + booking paths hit this constantly.
CREATE INDEX reservations_listing_dates_idx
  ON reservations (listing_id, check_in, check_out)
  WHERE status = 'confirmed';

CREATE INDEX reservations_user_idx ON reservations (user_id, created_at DESC);
