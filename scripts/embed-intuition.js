/**
 * Phase 0 — intuition, before any schema change.
 *
 * Embeds a handful of review-shaped sentences and prints how close they are to
 * each other. Nothing here touches PostgreSQL, Redis or the LLM; the whole
 * point is to see the numbers behind "semantically similar" before building
 * anything that depends on them.
 *
 * Run it, then edit REVIEWS and run it again. Predicting a score before you
 * see it is the skill this script exists to build.
 *
 *   node scripts/embed-intuition.js
 *
 * The first run downloads ~30MB of model weights to ./node_modules/.cache and
 * takes a minute. Every run after that is local and offline.
 */

const MODEL = "Xenova/all-MiniLM-L6-v2";

/** Deliberately chosen: two clear topics, no shared vocabulary within a topic. */
const REVIEWS = [
  "We slept like babies, not a sound all night",       // noise
  "No street noise at all, incredibly restful",        // noise
  "So peaceful, we never heard the neighbours",        // noise
  "The bathroom was spotless when we arrived",         // cleanliness
  "Immaculate throughout, clearly deep cleaned",       // cleanliness
  "The host left us a bottle of wine",                 // hospitality
];

/**
 * The pair that decides a design choice in the invalidation rule.
 *
 * Same topic, opposite verdict. If these score high, then vector distance
 * alone cannot tell a rave apart from a complaint, and any "has anything new
 * been said?" check built only on embeddings will wave the complaint through
 * as already-covered.
 */
const SENTIMENT_TRAP = [
  "The wifi was excellent, I worked from the flat all week",
  "The wifi was unusable, I could not work at all",
];

const QUERIES = [
  "is it quiet at night?",
  "how clean was the place?",
];

const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);

/**
 * For L2-normalised vectors the dot product IS the cosine similarity — the
 * denominator is 1. Section 1 verifies the vectors really are normalised
 * rather than taking the model card's word for it.
 */
const cosine = dot;

const norm = (v) => Math.sqrt(dot(v, v));

/** Colour-free bar so the shape of the number is visible at a glance. */
const bar = (score) => {
  const filled = Math.max(0, Math.min(20, Math.round(score * 20)));
  return "█".repeat(filled) + "·".repeat(20 - filled);
};

const label = (text, width = 46) =>
  (text.length > width ? text.slice(0, width - 1) + "…" : text).padEnd(width);

const rule = (char = "─") => console.log(char.repeat(78));

const heading = (n, title) => {
  console.log("");
  rule("━");
  console.log(`${n}. ${title}`);
  rule("━");
};

async function main() {
  // @huggingface/transformers is ESM-only and this project is CommonJS, so it
  // arrives through a dynamic import. The real embedding service will do the
  // same thing, once, and cache the pipeline.
  const { pipeline } = await import("@huggingface/transformers");

  console.log(`\nLoading ${MODEL} … (first run downloads weights)`);
  const started = Date.now();
  const extract = await pipeline("feature-extraction", MODEL);
  console.log(`Ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);

  /** mean pooling over tokens, then L2-normalise — the standard recipe. */
  const embed = async (texts) => {
    const output = await extract(texts, { pooling: "mean", normalize: true });
    return output.tolist();
  };

  // ── 1 ────────────────────────────────────────────────────────────────────
  heading(1, "What actually comes back");

  const t0 = Date.now();
  const vectors = await embed(REVIEWS);
  const elapsed = Date.now() - t0;

  const first = vectors[0];
  console.log(`Input   "${REVIEWS[0]}"`);
  console.log(`Output  [${first.slice(0, 4).map((n) => n.toFixed(4)).join(", ")}, … ]`);
  console.log("");
  console.log(`Dimensions       ${first.length}`);
  console.log(`Vector length    ${norm(first).toFixed(6)}   (1.0 means normalised → dot product = cosine)`);
  console.log(`Speed            ${(elapsed / REVIEWS.length).toFixed(0)}ms per review on this CPU`);
  console.log("");
  console.log("Every sentence, long or short, becomes exactly this many numbers.");
  console.log("That is what makes any two of them comparable.");

  // ── 2 ────────────────────────────────────────────────────────────────────
  heading(2, "Similarity matrix — meaning, not words");

  console.log("");
  console.log(`${" ".repeat(48)}${REVIEWS.map((_, i) => ` r${i + 1} `).join("")}`);
  REVIEWS.forEach((text, i) => {
    const row = REVIEWS.map((_, j) => {
      const score = cosine(vectors[i], vectors[j]);
      return i === j ? "  · " : ` ${score.toFixed(2).slice(1)}`;
    }).join("");
    console.log(`r${i + 1} ${label(text, 44)}${row}`);
  });

  console.log("");
  console.log("r1–r3 are about noise, r4–r5 about cleanliness, r6 about the host.");
  console.log("Check r1 vs r2: no shared content words, high score. That is the whole idea.");
  console.log("Check r1 vs r6: unrelated, low score. That is the floor you will threshold on.");

  // ── 3 ────────────────────────────────────────────────────────────────────
  heading(3, "The blind spot that shapes the invalidation rule");

  const [praise, complaint] = await embed(SENTIMENT_TRAP);
  const trapScore = cosine(praise, complaint);

  console.log("");
  console.log(`  A  "${SENTIMENT_TRAP[0]}"`);
  console.log(`  B  "${SENTIMENT_TRAP[1]}"`);
  console.log("");
  console.log(`  cosine(A, B) = ${trapScore.toFixed(4)}   ${bar(trapScore)}`);
  console.log("");
  console.log("Opposite verdicts, near-identical vectors. Embeddings encode TOPIC far");
  console.log("more strongly than SENTIMENT.");
  console.log("");
  console.log("Consequence for the summary cache: a listing whose summary praises the");
  console.log("wifi would score an angry wifi review as 'already covered' and never");
  console.log("regenerate — the exact failure the feature exists to prevent. This is why");
  console.log("the novelty weight also reads review.rating, which the vector cannot see.");

  // ── 4 ────────────────────────────────────────────────────────────────────
  heading(4, "Ranking a query against the reviews");

  const queryVectors = await embed(QUERIES);

  console.log("");
  for (let q = 0; q < QUERIES.length; q++) {
    console.log(`  "${QUERIES[q]}"`);
    const scored = REVIEWS
      .map((text, i) => ({ text, score: cosine(queryVectors[q], vectors[i]) }))
      .sort((a, b) => b.score - a.score);

    scored.forEach((s) =>
      console.log(`    ${label(s.text)} ${s.score.toFixed(3)}  ${bar(s.score)}`)
    );
    console.log("");
  }

  console.log("Note the gap between the relevant reviews and the irrelevant ones. That");
  console.log("gap is what a similarity threshold cuts on, and it is why this model was");
  console.log("chosen over bge-small — see scripts/embed-compare.js for the measurement.");
  console.log("");
  console.log("Note also that the worst review still scores something. There is no 'no");
  console.log("match' result: vector search always returns your top k, however bad. The");
  console.log("floor is yours to impose.");

  // ── 5 ────────────────────────────────────────────────────────────────────
  heading(5, "Now go break it");

  console.log("");
  console.log("Edit REVIEWS at the top of this file and re-run. Things worth trying:");
  console.log("");
  console.log("  • A sarcastic review        — does the model read the tone or the words?");
  console.log("  • Two listings' addresses   — exact strings are where vectors are WEAKEST");
  console.log("  • A 400-word rambling review — past ~200 words it is silently truncated");
  console.log("  • The same review in Hindi  — this model is English-only; watch it fail");
  console.log("");
  console.log("Predict the score before you look. When you are usually right, you have");
  console.log("the intuition this phase exists to build.");
  rule();
  console.log("");
}

main().catch((err) => {
  console.error("\nFailed:", err.message);
  process.exit(1);
});
