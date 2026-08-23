const crypto = require("crypto");
const ApiError = require("../utils/apiError");
const { HTTP_STATUS, EMBEDDING } = require("../config/constants");
const logger = require("../utils/logger");

/**
 * Text → vector.
 *
 * This is the only module that knows which embedding model is in use — the
 * same boundary llm.service.js draws around the summarisation provider, and
 * for the same reason: a model swap should be one file's problem.
 *
 * The model runs in this process rather than behind an API. Three reasons, in
 * order of weight: the summariser's provider (Groq) serves no embeddings
 * endpoint, so a hosted model would mean a second vendor and key; embedding
 * happens on the write path and in bulk backfills, where a per-call network
 * round trip dominates the actual work; and a local model has no quota to
 * exhaust while the retrieval thresholds are still being calibrated.
 *
 * The cost is ~13ms of CPU per text and a one-off ~30MB weight download into
 * node_modules/.cache on first use.
 */

/**
 * Chosen by measurement, not by leaderboard — see scripts/embed-compare.js.
 *
 * bge-small-en-v1.5 scores better on generic retrieval benchmarks but packs
 * every pair into a narrow 0.5–0.7 similarity band. That ranks fine and
 * thresholds badly, and this project thresholds in two places that matter: the
 * relevance floor below which a question is answered "not enough guests have
 * mentioned this", and the novelty score that decides whether a new review
 * justifies regenerating a summary. all-MiniLM-L6-v2 separates same-topic from
 * different-topic pairs by 0.25 against bge's 0.16, which is the room those
 * thresholds need.
 *
 * Re-run the comparison against real reviews before changing this. Changing it
 * invalidates every stored vector — see embedding_model in schema/007.
 */
const MODEL = "Xenova/all-MiniLM-L6-v2";

/** Mean pooling then L2-normalise: the recipe this model was trained for. */
const POOLING = "mean";

/**
 * The pipeline, as a promise rather than a value.
 *
 * Loading takes about a second, and the write path can easily ask for two
 * embeddings before the first load finishes. Caching the promise means the
 * second caller waits on the first load instead of starting a second one —
 * the same reason reviewSummary.service keeps in-flight generations in a Map.
 */
let pipelinePromise = null;

/**
 * @huggingface/transformers is ESM-only and this project is CommonJS, hence
 * the dynamic import. It happens once.
 */
async function getPipeline() {
  if (pipelinePromise) return pipelinePromise;

  pipelinePromise = (async () => {
    const startedAt = Date.now();
    logger.info(`[EMBED] Loading ${MODEL} (first run downloads weights)`);

    const { pipeline } = await import("@huggingface/transformers");
    const extract = await pipeline("feature-extraction", MODEL);

    logger.info(`[EMBED] ${MODEL} ready in ${Date.now() - startedAt}ms`);
    return extract;
  })().catch((err) => {
    // Don't cache a failed load: a transient download failure should not
    // poison every later call for the lifetime of the process.
    pipelinePromise = null;
    throw err;
  });

  return pipelinePromise;
}

const unavailable = (detail) => {
  logger.error(`Embedding unavailable: ${detail}`);
  return new ApiError(
    HTTP_STATUS.SERVICE_UNAVAILABLE,
    "Search is unavailable right now. Please try again shortly."
  );
};

/**
 * @param {string[]} texts
 * @returns {Promise<number[][]>} one L2-normalised vector per input, in order.
 */
async function embedAll(texts) {
  if (texts.length === 0) return [];

  let vectors;
  try {
    const extract = await getPipeline();
    const output = await extract(texts, { pooling: POOLING, normalize: true });
    vectors = output.tolist();
  } catch (err) {
    throw unavailable(err.message);
  }

  /*
   * The dimension is baked into the schema as vector(384). If a model change
   * ever slips through without the matching migration, every INSERT fails on a
   * type error far from the cause. Checking here names the actual problem.
   */
  if (vectors[0].length !== EMBEDDING.DIMENSIONS) {
    throw unavailable(
      `${MODEL} returned ${vectors[0].length} dimensions, schema expects ${EMBEDDING.DIMENSIONS}`
    );
  }

  return vectors;
}

/**
 * Embed content to be stored and searched against — a review body, a listing's
 * composed document.
 *
 * Separate from embedQuery deliberately, even though this model treats them
 * identically. Retrieval models commonly expect an instruction prefix on the
 * query side only (bge wants "Represent this sentence for searching relevant
 * passages: "), and getting that wrong costs accuracy silently. Keeping two
 * entry points means the convention lives here, once, instead of in every
 * caller that has to remember it.
 */
const embedDocument = async (text) => (await embedAll([text]))[0];

const embedDocuments = (texts) => embedAll(texts);

/** Embed a search query or a user's question. */
const embedQuery = async (text) => (await embedAll([text]))[0];

/**
 * Render a vector as a pgvector literal, for binding as a query parameter.
 *
 * pgvector accepts '[0.1,0.2,...]'::vector. Passing a JS array to node-postgres
 * would send a PostgreSQL array instead, which is a different type and fails.
 */
const toSql = (vector) => `[${vector.join(",")}]`;

/**
 * Identity of the text that was embedded, for the content_hash column.
 *
 * Whitespace-normalised first, so a reformatted-but-identical body does not
 * read as a change and trigger a pointless re-embed.
 */
const hashContent = (text) =>
  crypto.createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex");

/**
 * Load the model ahead of the first request.
 *
 * Optional. Without it the first search of a process pays the ~1s load; call
 * it from server startup to move that cost off the user's request. Failure is
 * logged and swallowed — a warm-up that could not run is not a reason to
 * refuse to boot.
 */
const warm = () =>
  getPipeline().catch((err) => logger.warn(`[EMBED] Warm-up failed: ${err.message}`));

module.exports = {
  MODEL,
  embedDocument,
  embedDocuments,
  embedQuery,
  toSql,
  hashContent,
  warm,
};
