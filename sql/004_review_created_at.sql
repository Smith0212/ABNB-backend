-- Creation timestamps on reviews, layered on 001.
--
-- `date_label` is display text ("2 weeks ago"), so it can't be compared or
-- ordered on. This gives reviews a real clock, which is what lets the review
-- summary ask "how many reviews arrived since I was generated?".
--
-- Wrapped in a DO block so it is safe to apply on its own to an already-seeded
-- database, without the drop-and-reseed that `npm run db:init` performs: the
-- backfill runs only on the first add, never on a re-run.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_name = 'reviews'
       AND column_name = 'created_at'
  ) THEN
    ALTER TABLE reviews
      ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now();

    -- Rows that predate the column would otherwise all share one instant.
    -- Spreading them by `id` keeps timestamps consistent with the recency
    -- convention the rest of the code uses (reviews are seeded newest-first,
    -- so ascending id is newest-first).
    UPDATE reviews SET created_at = now() - (id * INTERVAL '1 day');
  END IF;
END
$$;

-- The summary's freshness check counts rows in one listing newer than a given
-- instant, which is exactly this index.
CREATE INDEX IF NOT EXISTS reviews_listing_created_idx
  ON reviews (listing_id, created_at);
