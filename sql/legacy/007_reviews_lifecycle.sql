-- Review soft delete and external ids, layered on 001–006.
--
-- Two things drive this. A review needs an opaque external id so
-- `DELETE /reviews/:id` can't be aimed at another guest's row by guessing a
-- small integer; and deletion has to be a soft one, because `listings.rating`
-- is now maintained incrementally and an aggregate you add to must also be an
-- aggregate you can subtract from exactly once.
--
-- Written to be re-runnable against an already-seeded database.

ALTER TABLE reviews
  ADD COLUMN IF NOT EXISTS uuid      UUID UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS status    TEXT NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS stayed_in TEXT;

ALTER TABLE reviews DROP CONSTRAINT IF EXISTS reviews_status_valid;
ALTER TABLE reviews ADD CONSTRAINT reviews_status_valid
  CHECK (status IN ('published', 'removed'));

ALTER TABLE reviews DROP CONSTRAINT IF EXISTS reviews_rating_valid;
ALTER TABLE reviews ADD CONSTRAINT reviews_rating_valid
  CHECK (rating BETWEEN 1 AND 5);

/*
 * Replaces the 004 index.
 *
 * 004 said "one review per user per listing, ever". That is too strong once
 * deletion exists: a guest who removes their review would be permanently
 * barred from writing another, because the removed row still occupies the
 * slot. Adding `status = 'published'` to the predicate scopes the rule to
 * *live* reviews, which is what it always meant.
 *
 * Seeded rows (user_id NULL, no account behind them) stay exempt.
 */
DROP INDEX IF EXISTS reviews_listing_user_idx;
CREATE UNIQUE INDEX IF NOT EXISTS reviews_listing_user_idx
  ON reviews (listing_id, user_id)
  WHERE user_id IS NOT NULL AND status = 'published';

-- Every listing-page read is "the published ones, newest first".
CREATE INDEX IF NOT EXISTS reviews_listing_published_idx
  ON reviews (listing_id, created_at DESC) WHERE status = 'published';
