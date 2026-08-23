-- ---------------------------------------------------------------------------
-- Reviews.
--
-- The biggest change from the first release is the primary key. Reviews used to
-- be keyed `(listing_id, id)` with no sequence behind `id`, so inserting one
-- meant reading MAX(id)+1 — a race two concurrent reviewers both lost, and the
-- reason review.model held a per-listing advisory lock. A plain BIGSERIAL
-- removes the race and the lock with it. The transaction around the insert
-- stays, because that guards something real: the listing's cached aggregate.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS reviews (
  id                  BIGSERIAL PRIMARY KEY,
  uuid                UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  listing_id          BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  -- NULL for seeded rows, which have no account behind them, and for reviews
  -- whose author later deletes their account. The review is a historical
  -- record; the account going away must not erase it.
  user_id             BIGINT REFERENCES users (id)    ON DELETE SET NULL,
  -- Which stay this review is about, when it came from one.
  booking_id          BIGINT REFERENCES bookings (id) ON DELETE SET NULL,

  /*
   * Denormalised author, copied from the user at insert time rather than
   * joined on every read.
   *
   * Two reasons: seeded reviews have no account to join to, and a review is a
   * historical record — it should read the same next year even if the author
   * renames themselves. The cost is the classic one: a rename doesn't
   * propagate. That is the correct trade for a review and the wrong trade for,
   * say, a user's current email.
   */
  author_name         TEXT NOT NULL,
  author_avatar_url   TEXT,
  author_location     TEXT,
  author_joined_label TEXT,

  rating              SMALLINT NOT NULL,
  comment             TEXT NOT NULL,

  /*
   * Nullable on purpose. Seeded rows carry hand-written text ("2 weeks ago");
   * rows written through the API carry NULL and the label is derived at read
   * time from `created_at`. Freezing "just now" into a row would leave it still
   * saying "just now" next month.
   */
  date_label          TEXT,

  status              TEXT NOT NULL DEFAULT 'published',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT reviews_status_valid CHECK (status IN ('published', 'removed')),
  CONSTRAINT reviews_rating_valid CHECK (rating BETWEEN 1 AND 5)
);

/*
 * One live review per guest per listing, enforced by the database.
 *
 * Partial in two ways, and both matter:
 *   `user_id IS NOT NULL`     seeded rows all have a NULL author and would
 *                             otherwise collide with each other.
 *   `status = 'published'`    a guest who removes their review would otherwise
 *                             be permanently barred from writing another,
 *                             because the removed row still occupies the slot.
 *
 * This is the index MySQL cannot express, and the reason this schema stayed on
 * PostgreSQL: a plain UNIQUE (listing_id, user_id) gets the rule wrong in both
 * directions.
 */
CREATE UNIQUE INDEX IF NOT EXISTS reviews_listing_user_idx
  ON reviews (listing_id, user_id)
  WHERE user_id IS NOT NULL AND status = 'published';

-- Every listing-page read is "the published ones, newest first". Also what
-- answers `countCreatedAfter` — the L2 summary freshness check — without
-- reading a single review body.
CREATE INDEX IF NOT EXISTS reviews_listing_published_idx
  ON reviews (listing_id, created_at DESC) WHERE status = 'published';
