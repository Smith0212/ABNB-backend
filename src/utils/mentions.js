const { MENTION_TOPICS } = require("../config/constants");

/**
 * The review "mention" chips.
 *
 * Shared between the read path (the listing document, the reviews modal) and
 * the write path (publishing or removing a review), because all three have to
 * agree: a chip whose count came from one query and whose filter came from a
 * different keyword list is a chip that says "Cleanliness 6" and then filters
 * to five reviews. One source for the icons, the keywords and the shape.
 */

/** `{ Comfort: ["comfort", "comfy", …], … }` — the ILIKE terms per chip. */
const keywordsByLabel = Object.fromEntries(
  Object.entries(MENTION_TOPICS).map(([label, topic]) => [label, topic.keywords])
);

/** The chips, with counts that are computed rather than remembered. */
const mentionChips = (counts) =>
  Object.entries(MENTION_TOPICS).map(([label, topic]) => ({
    icon: topic.icon,
    label,
    count: counts[label] ?? 0,
  }));

module.exports = { keywordsByLabel, mentionChips };
