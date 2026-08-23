-- Reviews become writable, layered on 001–003.
--
-- The seeded table has no author and no timestamp, and expresses recency as
-- *ascending* id (id 1 is "1 week ago", id 6 is the oldest). That works for a
-- fixed set of rows but leaves a genuinely new review with no id to take —
-- it would need id 0, then -1. So recency moves onto a real timestamp and id
-- goes back to being nothing more than a per-listing identifier.
--
-- Written to be re-runnable: this can be applied to an already-seeded
-- database on its own, without the drop-and-reseed `npm run db:init` performs.

ALTER TABLE reviews
  ADD COLUMN IF NOT EXISTS user_id    INTEGER REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;

-- Backfill in the order the old id scheme implied: id 1 is the most recent,
-- so it gets the most recent timestamp. Only NULL rows are touched, which is
-- what makes a second run a no-op rather than a rewrite of real history.
UPDATE reviews
   SET created_at = now() - (id * INTERVAL '1 day')
 WHERE created_at IS NULL;

ALTER TABLE reviews
  ALTER COLUMN created_at SET DEFAULT now(),
  ALTER COLUMN created_at SET NOT NULL;

-- Seeded rows carry hand-written display text ("2 weeks ago"). A row inserted
-- today has no such text and must not have one frozen into it — "just now"
-- would still say "just now" next month. NULL means "derive the label from
-- created_at at read time" (see models/review.model.js).
ALTER TABLE reviews
  ALTER COLUMN date_label DROP NOT NULL;

-- Every review read is scoped to one listing and ordered by recency.
CREATE INDEX IF NOT EXISTS reviews_listing_created_idx
  ON reviews (listing_id, created_at DESC);

-- A guest reviews a stay once. Partial, so the seeded rows (user_id NULL,
-- no account behind them) are exempt rather than colliding with each other.
CREATE UNIQUE INDEX IF NOT EXISTS reviews_listing_user_idx
  ON reviews (listing_id, user_id)
  WHERE user_id IS NOT NULL;
