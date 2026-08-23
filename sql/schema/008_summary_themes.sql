/*
 * The coverage map of a listing's review summary.
 *
 * One row per theme the current summary was built from: the centroid of a
 * cluster of that listing's review vectors, and how many reviews sit in it.
 *
 * This exists to answer a question a review count cannot: *has anything new
 * been said?* The original rule dropped a cached summary once two new reviews
 * arrived, which treats the 201st "great location" review as equal evidence to
 * the first report of a broken lift. With a coverage map, a new review's
 * distance from the nearest theme measures how much it actually adds — near
 * zero for a paraphrase of what fifty other guests already said, large for a
 * subject nobody has raised.
 *
 * Written in the same transaction as the summary, so a summary and its map can
 * never describe different things.
 *
 * `ordinal` is stable across regenerations by construction — see
 * utils/representative.js, which seeds clusters deterministically. That
 * matters for a later step: per-theme invalidation needs "theme 3" to mean the
 * same thing next week as it does today, or drift cannot be tracked per theme.
 */
CREATE TABLE IF NOT EXISTS listing_summary_themes (
  listing_id   BIGINT NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  ordinal      SMALLINT NOT NULL,
  centroid     vector(384) NOT NULL,
  member_count INT NOT NULL,

  /*
   * The review nearest this centroid. Costs nothing and makes the clustering
   * inspectable: printing the exemplars tells you at a glance whether the
   * themes are ["cleanliness", "the lift", "noise"] or eight indistinguishable
   * variations on "lovely stay" — the difference between a novelty score that
   * works and one that waves everything through.
   */
  exemplar_id  BIGINT REFERENCES reviews (id) ON DELETE SET NULL,

  PRIMARY KEY (listing_id, ordinal)
);

-- Every read is "all themes for one listing", which the primary key serves.
-- No further index earns its keep at eight rows per listing.

/*
 * How spread out a theme's members are: the mean cosine distance from the
 * centroid to the reviews assigned to it.
 *
 * Added because raw distance to a centroid is not a usable measure of novelty.
 * A centroid is the average of its members, and the average of a hundred
 * differently-worded reviews about cleanliness is close to none of them — on
 * this corpus a textbook paraphrase of a covered theme still sits 0.37 away,
 * which is most of the way to the score a genuinely new subject gets. The
 * absolute number says nothing without knowing what "close" means for that
 * particular cluster.
 *
 * With a radius, novelty becomes relative: a review sitting at its nearest
 * theme's typical distance is typical, and scores ~0. Only a review beyond the
 * spread of everything already covered scores high.
 *
 * DEFAULT 0 keeps rows written before this column existed behaving exactly as
 * they did — a radius of zero reduces the formula to the raw distance.
 */
ALTER TABLE listing_summary_themes
  ADD COLUMN IF NOT EXISTS radius REAL NOT NULL DEFAULT 0;
