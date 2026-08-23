/**
 * Shows what the summary cache does with different kinds of new review.
 *
 * The old rule regenerated after any two arrivals. This scores each review
 * against the themes the current summary covers, and only spends a model call
 * when something genuinely new has been said.
 *
 *   node scripts/try-drift.js [listing-slug]
 */
const { pool } = require("../src/config/db");
const Listing = require("../src/models/listing.model");
const embeddings = require("../src/services/embedding.service");
const { noveltyWeight } = require("../src/utils/representative");
const { REVIEW_SUMMARY } = require("../src/config/constants");

const CANDIDATES = [
  { label: "near-duplicate of a covered theme", rating: 5,
    text: "The flat was spotless when we arrived, not a speck anywhere" },
  { label: "another covered theme, restated",   rating: 5,
    text: "Ten minutes from everything we wanted to see, on foot" },
  { label: "covered topic, OPPOSITE verdict",   rating: 1,
    text: "The flat was filthy — the kitchen was disgusting and the bed unmade" },
  { label: "genuinely new subject",             rating: 2,
    text: "There is an aggressive stray dog in the courtyard that scared our children" },
  { label: "another new subject",               rating: 1,
    text: "The gas hob leaked and we could smell it through the night" },
];

(async () => {
  const slug = process.argv[2] || "mirashya-ug10";
  const listing = await Listing.findByIdentifier(slug);
  const themes = await Listing.findSummaryThemes(listing._id);
  const avg = listing.reviewSummary?.averageRating ?? listing.rating ?? 4;

  console.log(`\n  ${slug}   themes: ${themes.length}   average rating the summary was built on: ${avg}`);
  console.log(`  budget: ${REVIEW_SUMMARY.DRIFT_BUDGET}   volume backstop: ${REVIEW_SUMMARY.MAX_NEW_REVIEWS_BEFORE_FORCE} reviews\n`);

  const vectors = await embeddings.embedDocuments(CANDIDATES.map((c) => c.text));

  console.log("  Each review scored on its own:");
  console.log("  " + "─".repeat(74));
  CANDIDATES.forEach((c, i) => {
    const w = noveltyWeight({ embedding: vectors[i], rating: c.rating }, themes, avg);
    const bar = "█".repeat(Math.round(w * 22)).padEnd(22, "·");
    console.log(`   ${w.toFixed(2)} ${bar} [${c.rating}★] ${c.label}`);
  });

  console.log("\n  How many of each it takes to force a regeneration:");
  console.log("  " + "─".repeat(74));
  CANDIDATES.forEach((c, i) => {
    const w = noveltyWeight({ embedding: vectors[i], rating: c.rating }, themes, avg);
    const byDrift = Math.ceil(REVIEW_SUMMARY.DRIFT_BUDGET / w);
    const needed = Math.min(byDrift, REVIEW_SUMMARY.MAX_NEW_REVIEWS_BEFORE_FORCE);
    const why = byDrift <= REVIEW_SUMMARY.MAX_NEW_REVIEWS_BEFORE_FORCE ? "novelty budget" : "volume backstop";
    console.log(`   ${String(needed).padStart(2)} review(s)  via ${why.padEnd(16)} ${c.label}`);
  });

  console.log(`\n  Under the old rule every one of these took ${REVIEW_SUMMARY.INVALIDATE_AFTER_NEW_REVIEWS}.\n`);
  await pool.end();
})();
