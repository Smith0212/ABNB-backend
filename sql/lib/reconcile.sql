-- Re-derives the cached review aggregates from the review rows themselves.
--
-- `listings.rating` / `rating_sum` / `reviews_count` are maintained
-- incrementally by the review write path: +1 and +rating on insert, the
-- negative delta on soft delete. That is O(1) per write instead of an
-- aggregate over the whole table, but it is only ever as correct as the last
-- delta applied — a crash between the insert and the update, or a row edited
-- straight in psql, leaves it drifting with nothing to notice.
--
-- Running this makes the drift repairable at any time: the rows are the truth,
-- these three columns are a cache of them.
--
-- NOT a numbered migration, and deliberately not in the directory `db:init`
-- globs. It has to run *after* seeding, and anything named NNN_*.sql runs
-- before. Both `db:init` and `db:migrate` invoke it as their final step.

UPDATE listings l SET
  rating_sum = COALESCE((
    SELECT SUM(r.rating) FROM reviews r
     WHERE r.listing_id = l.id AND r.status = 'published'
  ), 0),
  reviews_count = COALESCE((
    SELECT COUNT(*) FROM reviews r
     WHERE r.listing_id = l.id AND r.status = 'published'
  ), 0);

-- Two decimal places, matching NUMERIC(3,2) — storing more would round on
-- write anyway and make the stored value disagree with a recomputed one.
UPDATE listings SET rating =
  CASE WHEN reviews_count = 0 THEN 0
       ELSE ROUND(rating_sum::numeric / reviews_count, 2) END;
