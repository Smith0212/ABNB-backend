/**
 * Choosing which reviews represent a listing.
 *
 * The summariser can afford to send about fifty reviews to the model. The
 * question is which fifty, and the original answer — the fifty most recent —
 * is wrong in a way that only shows up on listings with real history: a
 * recurring complaint that stopped being recent becomes invisible, however
 * many guests raised it. On the seeded corpus, one listing has twenty-six
 * reviews about a broken lift and not one of them is in the latest fifty.
 *
 * This module answers it differently: cluster the listing's reviews by
 * meaning, then draw from every cluster in proportion to its size. Every theme
 * gets a voice, and a theme with two hundred near-identical reviews spends the
 * slots it deserves rather than all of them.
 *
 * Pure functions over vectors — no database, no model, no I/O. That is
 * deliberate: this is the part with actual algorithmic content, and it should
 * be testable by calling it.
 */

/** Vectors from the embedding service are L2-normalised, so dot == cosine. */
const cosine = (a, b) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
};

const distance = (a, b) => 1 - cosine(a, b);

/** Mean of a set of vectors, renormalised so it stays comparable by dot product. */
const centroidOf = (vectors) => {
  const dims = vectors[0].length;
  const sum = new Array(dims).fill(0);

  for (const vector of vectors) {
    for (let i = 0; i < dims; i++) sum[i] += vector[i];
  }

  let magnitude = 0;
  for (let i = 0; i < dims; i++) {
    sum[i] /= vectors.length;
    magnitude += sum[i] * sum[i];
  }
  magnitude = Math.sqrt(magnitude);

  // A cluster whose members cancel out exactly would divide by zero. It cannot
  // happen with real text, but a zero vector poisons every later comparison
  // silently, so it is worth the branch.
  if (magnitude === 0) return sum;
  return sum.map((value) => value / magnitude);
};

/**
 * Pick `k` maximally spread-out reviews to seed the clusters.
 *
 * This is k-means++ without the randomness: start from the most typical review
 * — the one closest to the centre of everything — then repeatedly take
 * whichever review is furthest from everything already chosen.
 *
 * Determinism is the reason for dropping the random element, and it is not
 * cosmetic. The cluster ordinals are stored and later used to track drift per
 * theme; if a regeneration could shuffle them, "theme 3" would mean something
 * different each time and per-theme tracking would be meaningless. Starting
 * from a computed point rather than a random one makes the seeding a function
 * of the data alone.
 */
const seedClusters = (vectors, k) => {
  const overall = centroidOf(vectors);

  let first = 0;
  let bestSimilarity = -Infinity;
  vectors.forEach((vector, i) => {
    const similarity = cosine(vector, overall);
    if (similarity > bestSimilarity) {
      bestSimilarity = similarity;
      first = i;
    }
  });

  const seeds = [first];
  // Distance from each review to the nearest seed so far, maintained
  // incrementally rather than recomputed — the whole loop is then O(n·k).
  const nearest = vectors.map((vector) => distance(vector, vectors[first]));

  while (seeds.length < k) {
    let candidate = -1;
    let furthest = -Infinity;

    for (let i = 0; i < vectors.length; i++) {
      if (nearest[i] > furthest && !seeds.includes(i)) {
        furthest = nearest[i];
        candidate = i;
      }
    }

    // Fewer distinct positions than clusters asked for: every remaining review
    // sits on top of an existing seed. Stop rather than emit duplicates.
    if (candidate === -1) break;

    seeds.push(candidate);
    for (let i = 0; i < vectors.length; i++) {
      nearest[i] = Math.min(nearest[i], distance(vectors[i], vectors[candidate]));
    }
  }

  return seeds.map((i) => vectors[i]);
};

const assign = (vectors, centroids) =>
  vectors.map((vector) => {
    let best = 0;
    let bestSimilarity = -Infinity;
    centroids.forEach((centroid, c) => {
      const similarity = cosine(vector, centroid);
      if (similarity > bestSimilarity) {
        bestSimilarity = similarity;
        best = c;
      }
    });
    return best;
  });

/**
 * Cluster review vectors into at most `k` themes.
 *
 * Lloyd's algorithm, stopped early. Full convergence is not worth waiting for:
 * the output feeds a proportional sample and a novelty threshold, neither of
 * which can tell the difference between a converged clustering and a nearly
 * converged one. Iterations stop as soon as no review changes cluster.
 *
 * @returns {{ assignments: number[], centroids: number[][] }}
 */
function cluster(vectors, k, { maxIterations = 12 } = {}) {
  const wanted = Math.min(k, vectors.length);
  let centroids = seedClusters(vectors, wanted);
  let assignments = assign(vectors, centroids);

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    const groups = centroids.map(() => []);
    assignments.forEach((c, i) => groups[c].push(vectors[i]));

    // An emptied cluster keeps its previous centroid rather than being dropped,
    // so the ordinals stay stable across regenerations even when a theme
    // temporarily loses all its members.
    const moved = groups.map((group, c) =>
      group.length > 0 ? centroidOf(group) : centroids[c]
    );

    const next = assign(vectors, moved);
    const settled = next.every((c, i) => c === assignments[i]);

    centroids = moved;
    assignments = next;
    if (settled) break;
  }

  return { assignments, centroids };
}

/**
 * Allocate `total` sample slots across clusters, in proportion to their size.
 *
 * Largest-remainder rather than plain rounding, so the allocations always sum
 * to exactly `total` — rounding each share independently overshoots or
 * undershoots and would quietly send 47 or 53 reviews to a prompt budgeted for
 * 50.
 *
 * Every non-empty cluster is guaranteed at least one slot before proportion is
 * applied. That floor is the entire point of the exercise: a theme raised by
 * eight guests out of three hundred rounds to zero under pure proportion, and
 * a theme that rounds to zero is a theme the summary cannot mention.
 */
const allocate = (sizes, total) => {
  const nonEmpty = sizes.filter((size) => size > 0).length;
  if (nonEmpty === 0) return sizes.map(() => 0);

  // More clusters than slots: one each, in size order, until the slots run out.
  if (total <= nonEmpty) {
    const order = sizes
      .map((size, i) => ({ size, i }))
      .filter((entry) => entry.size > 0)
      .sort((a, b) => b.size - a.size)
      .slice(0, total);
    const quota = sizes.map(() => 0);
    order.forEach((entry) => { quota[entry.i] = 1; });
    return quota;
  }

  const population = sizes.reduce((sum, size) => sum + size, 0);
  const spare = total - nonEmpty;

  const shares = sizes.map((size) =>
    size === 0 ? 0 : (size / population) * spare
  );
  const quota = sizes.map((size, i) => (size === 0 ? 0 : 1 + Math.floor(shares[i])));

  let remaining = total - quota.reduce((sum, q) => sum + q, 0);
  const byRemainder = shares
    .map((share, i) => ({ remainder: share - Math.floor(share), i }))
    .filter((entry) => sizes[entry.i] > 0)
    .sort((a, b) => b.remainder - a.remainder);

  for (let i = 0; remaining > 0 && byRemainder.length > 0; i++, remaining--) {
    quota[byRemainder[i % byRemainder.length].i] += 1;
  }

  /*
   * Cap each cluster at its own size, then hand the surplus to clusters that
   * still have room.
   *
   * Without the second pass the sample quietly comes up short: a small cluster
   * awarded more slots than it has members loses the difference, and a listing
   * with 28 reviews and a budget of 50 sent only 24 of them. Every review left
   * behind is one the summariser could have read for free.
   */
  const capped = quota.map((q, i) => Math.min(q, sizes[i]));
  let surplus = total - capped.reduce((sum, q) => sum + q, 0);

  while (surplus > 0) {
    // Largest cluster with spare capacity first, so the extra slots go where
    // there is most left unsaid.
    let target = -1;
    let room = 0;
    for (let i = 0; i < capped.length; i++) {
      const spare = sizes[i] - capped[i];
      if (spare > room) {
        room = spare;
        target = i;
      }
    }
    if (target === -1) break;   // every cluster is exhausted
    capped[target] += 1;
    surplus -= 1;
  }

  return capped;
};

/**
 * Choose a representative sample of a listing's reviews, and the coverage map
 * that describes what that sample covers.
 *
 * @param {{ id: number, embedding: number[] }[]} reviews every published,
 *   embedded review for one listing — not a recent window.
 * @param {{ sampleSize: number, themeCount: number }} options
 * @returns {{
 *   sample: object[],
 *   themes: { ordinal: number, centroid: number[], memberCount: number, exemplarId: number }[]
 * }}
 */
function selectRepresentative(reviews, { sampleSize, themeCount }) {
  if (reviews.length === 0) return { sample: [], themes: [] };

  const vectors = reviews.map((review) => review.embedding);
  const { assignments, centroids } = cluster(vectors, themeCount);

  const members = centroids.map(() => []);
  assignments.forEach((c, i) => members[c].push(i));

  const quota = allocate(members.map((group) => group.length), Math.min(sampleSize, reviews.length));

  const sample = [];
  const themes = [];

  centroids.forEach((centroid, c) => {
    /*
     * Within a cluster, the reviews nearest its centroid come first.
     *
     * They are the ones that state the theme most plainly. An outlier on the
     * edge of a cluster is by definition the least typical thing said about
     * it, and spending one of a handful of slots on it would misrepresent what
     * the cluster contains.
     */
    const ranked = members[c]
      .map((i) => ({ i, similarity: cosine(vectors[i], centroid) }))
      .sort((a, b) => b.similarity - a.similarity);

    if (ranked.length > 0) {
      /*
       * The cluster's own spread, which is what makes novelty comparable
       * between themes. A tight cluster of near-identical praise and a broad
       * cluster of loosely-related complaints have very different notions of
       * "nearby", and a single absolute threshold across both is meaningless.
       */
      const radius =
        ranked.reduce((sum, entry) => sum + (1 - entry.similarity), 0) / ranked.length;

      themes.push({
        ordinal: c,
        centroid,
        radius,
        memberCount: ranked.length,
        exemplarId: reviews[ranked[0].i].id,
      });
    }

    ranked.slice(0, quota[c]).forEach((entry) => sample.push(reviews[entry.i]));
  });

  return { sample, themes };
}

/**
 * How much a review adds to what a summary already covers, in [0, 1].
 *
 * Two independent signals, because neither is sufficient alone:
 *
 *   topical    distance to the nearest theme the summary covers. Catches a
 *              subject nobody has raised before.
 *
 *   sentiment  how far this review's rating sits from the average the summary
 *              was built from. Catches the case embeddings structurally cannot
 *              see. Measured on this corpus, "the wifi was excellent" and "the
 *              wifi was unusable" score 0.70 cosine similarity — same topic,
 *              same vocabulary, opposite verdict. Without this term, a listing
 *              whose summary praises the wifi would score a furious wifi review
 *              as already covered and never regenerate.
 *
 * Combined with max() rather than a product or a mean: either signal alone is
 * sufficient reason to regenerate, and multiplying would let a near-zero
 * topical score cancel a five-alarm sentiment score.
 */
function noveltyWeight({ embedding, rating }, themes, averageRating) {
  // No coverage map yet — nothing is covered, so everything is new.
  if (!themes || themes.length === 0) return 1;

  /*
   * Distance measured against each theme's own spread rather than in absolute
   * terms. A review sitting at its nearest theme's typical member distance is
   * typical of that theme and scores 0; only one beyond the spread of anything
   * covered scores high.
   *
   * Without this the measure is badly compressed — every centroid is an
   * average that none of its members sit near, so a faithful paraphrase of a
   * covered theme scored 0.37 against a genuinely new subject's 0.82.
   */
  let topical = 1;
  for (const theme of themes) {
    const radius = theme.radius ?? 0;
    const beyond = (distance(embedding, theme.centroid) - radius) / Math.max(1e-6, 1 - radius);
    topical = Math.min(topical, Math.max(0, Math.min(1, beyond)));
  }

  const sentiment = Math.abs(rating - averageRating) / 4;

  return Math.min(1, Math.max(topical, sentiment));
}

module.exports = {
  selectRepresentative,
  noveltyWeight,
  cluster,
  allocate,
  centroidOf,
  cosine,
  distance,
};
