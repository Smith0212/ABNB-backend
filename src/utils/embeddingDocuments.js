/**
 * What text actually gets embedded, for each kind of row.
 *
 * Shared between the backfill (sql/embed.js) and the write paths, because the
 * two must agree exactly. If the backfill embeds a listing's title plus its
 * amenities and the write path embeds only the title, then a listing's vector
 * means something different depending on which code last touched it — and
 * nothing anywhere would report a problem. The content_hash column is computed
 * over the output of these functions, so a disagreement would also make the
 * backfill re-embed the same rows forever.
 */

/**
 * A review is embedded as its body and nothing else.
 *
 * The rating is deliberately left out. Appending "5/5" would put a number into
 * a space built for meaning, and every 5-star review would gain a little
 * similarity to every other 5-star review regardless of what they say — noise
 * in exactly the dimension that matters here. The rating is a first-class
 * signal elsewhere (it is the sentiment term the novelty score needs, because
 * embeddings cannot tell praise from complaint); it just does not belong
 * inside the vector.
 */
const reviewDocument = (review) => review.comment.replace(/\s+/g, " ").trim();

/**
 * A listing is embedded as a composed document, not as any single column.
 *
 * A guest searching "quiet place near the beach for a family" is matching
 * against several facts at once: what kind of property it is, where it is, how
 * many it sleeps, what it offers. None of those live in `title`. Assembling
 * them into one document is what lets a query like that match at all.
 *
 * The description is truncated because the model silently ignores anything past
 * roughly 200 words — text beyond the cap is not an error, it simply has no
 * effect on the vector, and a listing whose defining detail sits in paragraph
 * three would never match on it. Truncating deliberately at least makes the
 * boundary visible and puts the structured fields ahead of the prose.
 */
const MAX_DESCRIPTION_CHARS = 700;

const listingDocument = (listing) => {
  const place = [listing.city, listing.region, listing.country].filter(Boolean).join(", ");

  return [
    listing.title,
    [listing.property_type, listing.room_type].filter(Boolean).join(" · "),
    place,
    listing.max_guests ? `Sleeps ${listing.max_guests}` : "",
    (listing.amenities || []).join(", "),
    (listing.description || "").slice(0, MAX_DESCRIPTION_CHARS),
  ]
    .filter((part) => part && part.trim())
    .join("\n")
    .replace(/[ \t]+/g, " ")
    .trim();
};

module.exports = { reviewDocument, listingDocument, MAX_DESCRIPTION_CHARS };
