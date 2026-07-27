-- AI-generated review summary, layered on 001.
-- Runs after 001_schema.sql and 002_booking_auth.sql (filename order).

-- One column rather than several: the summary text alone can't tell you
-- whether it is still current, so the freshness metadata travels with it.
--   { text, generatedAt, reviewCount, model }
-- NULL means "never generated" — the UI's button is what fills it in.
-- IF NOT EXISTS so this can also be applied on its own to an already-seeded
-- database, without the drop-and-reseed that `npm run db:init` performs.
ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS review_summary JSONB;
