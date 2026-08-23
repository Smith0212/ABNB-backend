-- ---------------------------------------------------------------------------
-- Wishlist and listing reports.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS saved_listings (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users (id)    ON DELETE CASCADE,
  listing_id BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Also the conflict target for the idempotent save toggle, so a double-tap
  -- inserts nothing rather than raising.
  UNIQUE (user_id, listing_id)
);

-- "Is this listing saved?" on a listing page the visitor may not own.
CREATE INDEX IF NOT EXISTS saved_listings_listing_idx ON saved_listings (listing_id);
-- The wishlist itself: one user's saves, newest first.
CREATE INDEX IF NOT EXISTS saved_listings_user_idx ON saved_listings (user_id, created_at DESC);

/*
 * The report reason catalogue. A table rather than a constant so the UI reads
 * it from the API and the wording can change without shipping a frontend
 * build — and so `listing_reports.reason_id` is a real foreign key instead of
 * free text nobody validates.
 */
CREATE TABLE IF NOT EXISTS report_reasons (
  id          BIGSERIAL PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  label       TEXT NOT NULL,
  description TEXT,
  position    INTEGER NOT NULL DEFAULT 0,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS listing_reports (
  id            BIGSERIAL PRIMARY KEY,
  uuid          UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  listing_id    BIGINT NOT NULL REFERENCES listings (id)       ON DELETE CASCADE,
  -- Nullable: reporting stays open to signed-out visitors, and an account being
  -- deleted must not erase the report it filed.
  user_id       BIGINT          REFERENCES users (id)          ON DELETE SET NULL,
  reason_id     BIGINT NOT NULL REFERENCES report_reasons (id),
  details       TEXT,
  contact_email TEXT,
  status        TEXT NOT NULL DEFAULT 'open',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT listing_reports_status_valid
    CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed'))
);

-- "Has this user already got an open report on this listing?"
CREATE INDEX IF NOT EXISTS listing_reports_open_idx
  ON listing_reports (listing_id, user_id) WHERE status = 'open';

/*
 * Seed the catalogue. ON CONFLICT keeps a re-run from duplicating rows while
 * still letting the wording be corrected in place — `is_active` is deliberately
 * not overwritten, so a reason switched off by an operator stays off.
 */
INSERT INTO report_reasons (code, label, description, position) VALUES
  ('inaccurate',   'It''s inaccurate or incorrect',
   'The photos, description, amenities or location don''t match the real place.', 1),
  ('not_real',     'It''s not a real place',
   'The address doesn''t exist, or the listing is a duplicate of another one.', 2),
  ('scam',         'It''s a scam',
   'The host asked to be paid outside Aurevia, or is trying to take a deposit.', 3),
  ('offensive',    'It''s offensive',
   'The content is discriminatory, threatening or otherwise inappropriate.', 4),
  ('something_else', 'It''s something else',
   'Tell us what''s wrong and we''ll take a look.', 5)
ON CONFLICT (code) DO UPDATE
  SET label       = EXCLUDED.label,
      description = EXCLUDED.description,
      position    = EXCLUDED.position;
