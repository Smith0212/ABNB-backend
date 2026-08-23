/**
 * Model bake-off — which embedding model to build on.
 *
 * The choice of embedding model is baked into the schema (vector(N) is a fixed
 * width) and into every stored vector, so it is worth measuring rather than
 * taking from a leaderboard. Leaderboards rank models on generic benchmarks;
 * what matters here is how well a model separates the topics that actually
 * appear in this project's reviews.
 *
 *   node scripts/embed-compare.js
 *
 * Three numbers per model:
 *
 *   within  average similarity between two reviews on the SAME topic   → high
 *   cross   average similarity between two reviews on DIFFERENT topics → low
 *   gap     within - cross
 *
 * `gap` is the one that matters. Retrieval only needs the ranking to be right,
 * but this project thresholds in two places — the RAG relevance floor and the
 * summary-invalidation novelty score — and a threshold needs the two
 * populations to actually be far apart. A model that scores everything between
 * 0.5 and 0.7 ranks fine and thresholds terribly.
 *
 * `trap` is the sentiment blind spot: praise and complaint on the same topic.
 * Every model here scores it high. That is a property of embeddings, not a bug
 * in one model, and it is why the novelty weight also reads review.rating.
 *
 * Re-run this against real seed reviews once they are embedded — eight
 * hand-written sentences are a signal, not a proof.
 */

const LABELLED = [
  ["We slept like babies, not a sound all night",     "noise"],
  ["No street noise at all, incredibly restful",      "noise"],
  ["So peaceful, we never heard the neighbours",      "noise"],
  ["The bathroom was spotless when we arrived",       "clean"],
  ["Immaculate throughout, clearly deep cleaned",     "clean"],
  ["Everything was hygienic and freshly wiped down",  "clean"],
  ["The host left us a bottle of wine",               "host"],
  ["Our host messaged us straight away to help",      "host"],
];

const TRAP = [
  "The wifi was excellent, I worked from the flat all week",
  "The wifi was unusable, I could not work at all",
];

/**
 * `pooling` is per-model and not a free choice: it has to match how the model
 * was trained. Both are measured for bge because its documentation says CLS
 * and the measurement disagreed — worth keeping visible rather than assuming.
 */
const CANDIDATES = [
  { model: "Xenova/all-MiniLM-L6-v2", pooling: "mean", dims: 384 },
  { model: "Xenova/bge-small-en-v1.5", pooling: "cls", dims: 384 },
  { model: "Xenova/bge-small-en-v1.5", pooling: "mean", dims: 384 },
];

const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const avg = (xs) => xs.reduce((sum, x) => sum + x, 0) / xs.length;

async function main() {
  const { pipeline } = await import("@huggingface/transformers");

  const results = [];

  for (const candidate of CANDIDATES) {
    const extract = await pipeline("feature-extraction", candidate.model);
    const opts = { pooling: candidate.pooling, normalize: true };

    const started = Date.now();
    const vectors = (await extract(LABELLED.map((row) => row[0]), opts)).tolist();
    const msPerText = (Date.now() - started) / LABELLED.length;

    const within = [];
    const cross = [];
    for (let i = 0; i < vectors.length; i++) {
      for (let j = i + 1; j < vectors.length; j++) {
        const score = dot(vectors[i], vectors[j]);
        (LABELLED[i][1] === LABELLED[j][1] ? within : cross).push(score);
      }
    }

    const trapVectors = (await extract(TRAP, opts)).tolist();

    results.push({
      name: `${candidate.model.split("/")[1]} / ${candidate.pooling}`,
      within: avg(within),
      cross: avg(cross),
      gap: avg(within) - avg(cross),
      trap: dot(trapVectors[0], trapVectors[1]),
      dims: vectors[0].length,
      msPerText,
    });
  }

  results.sort((a, b) => b.gap - a.gap);

  console.log("");
  console.log("  model / pooling                       dims  within  cross    gap   trap    ms");
  console.log("  " + "─".repeat(80));
  results.forEach((r, i) => {
    const marker = i === 0 ? " ←" : "";
    console.log(
      `  ${r.name.padEnd(36)}${String(r.dims).padStart(4)}` +
      `   ${r.within.toFixed(3)}  ${r.cross.toFixed(3)}  ${r.gap.toFixed(3)}` +
      `  ${r.trap.toFixed(3)}  ${r.msPerText.toFixed(0).padStart(4)}${marker}`
    );
  });

  console.log("");
  console.log("  gap  = separation between same-topic and different-topic pairs.");
  console.log("         Bigger is better: it is the room a threshold has to work in.");
  console.log("  trap = 'wifi excellent' vs 'wifi unusable'. High everywhere — embeddings");
  console.log("         encode topic, not sentiment. Hence the rating term in the");
  console.log("         novelty weight.");
  console.log("");
}

main().catch((err) => {
  console.error("\nFailed:", err.message);
  process.exit(1);
});
