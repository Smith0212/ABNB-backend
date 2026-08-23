/**
 * Exercise the semantic search API against a running server.
 *
 *   npm run dev                          # in one terminal
 *   node scripts/try-search.js           # in another — runs the demo suite
 *   node scripts/try-search.js "is the wifi any good"
 *   node scripts/try-search.js "quiet"  --listing anjuna-banyan-villa --limit 3
 *
 * Every query is run twice: once through the semantic endpoint, and once as
 * the substring match the endpoint replaced. Printing both side by side is the
 * only honest way to show what was gained — a ranked list on its own always
 * looks plausible, because vector search always returns its top k whether or
 * not anything in the corpus is actually relevant.
 */
const { pool } = require("../src/config/db");

const BASE = process.env.API_BASE || "http://127.0.0.1:4000/api/v1";

/**
 * Queries chosen to fail in different ways, not to flatter the feature.
 *
 * The first three have no lexical overlap with the reviews that answer them —
 * that is the case ILIKE cannot do at all. The fourth is the opposite: a rare
 * literal string, which is where embeddings are weakest and a keyword index
 * still wins. The last should return nothing above the floor, because nothing
 * in the corpus is about it; a system that answers it confidently is broken.
 */
const SUITE = [
  { q: "could we sleep undisturbed", note: "paraphrase — no shared words" },
  { q: "is the building accessible with heavy bags", note: "infers the lift complaints" },
  { q: "can I take work calls from here", note: "maps onto wifi + desk reviews" },
  { q: "spotless", note: "single word — literal match also works" },
  { q: "was there a problem with the swimming pool heater", note: "nothing covers this" },
];

const DEFAULT_LISTING = "mirashya-ug10";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};

const listing = flag("listing", DEFAULT_LISTING);
const limit = Number(flag("limit", 10));
const adhoc = args.filter((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--listing" && args[args.indexOf(a) - 1] !== "--limit");

const clip = (text, n) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > n ? flat.slice(0, n - 1) + "…" : flat;
};

/** What the old substring search would have returned for the same words. */
async function keywordBaseline(slug, q) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS whole,
            (SELECT count(*)::int FROM reviews r2
               JOIN listings l2 ON l2.id = r2.listing_id
              WHERE l2.slug = $1 AND r2.status = 'published'
                AND r2.comment ILIKE ANY (
                  SELECT '%' || w || '%' FROM unnest(string_to_array($2, ' ')) AS w
                  WHERE length(w) > 3)) AS any_word
       FROM reviews r
       JOIN listings l ON l.id = r.listing_id
      WHERE l.slug = $1 AND r.status = 'published' AND r.comment ILIKE $3`,
    [slug, q, `%${q}%`]
  );
  return rows[0];
}

async function runQuery(q) {
  const url = `${BASE}/listings/${listing}/reviews/search?q=${encodeURIComponent(q)}&limit=${limit}`;

  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    console.error(`\n  Cannot reach ${BASE} — is the server running? (npm run dev)\n`);
    process.exit(1);
  }

  const payload = await res.json().catch(() => null);

  console.log("");
  console.log(`  Q  "${q}"`);
  console.log("  " + "─".repeat(76));

  if (!res.ok) {
    console.log(`     HTTP ${res.status}  ${payload?.message ?? "(no message)"}`);
    return;
  }

  const baseline = await keywordBaseline(listing, q);
  console.log(
    `     keyword   ILIKE '%${clip(q, 34)}%'  →  ${baseline.whole} review(s)` +
    `   ·  any word over 3 chars → ${baseline.any_word}`
  );

  // `data.reviews`, not `data`: the list is nested because the frontend client
  // merges `meta` onto `data`, and spreading a bare array through an object
  // literal would turn the list into `{ 0: …, 1: … }`.
  const { data: { reviews }, meta } = payload;
  console.log(`     semantic  ${meta.matches} of ${meta.searchable} above floor ${meta.floor}`);

  if (reviews.length === 0) {
    console.log("               (nothing cleared the floor — correct when the corpus says nothing)");
    return;
  }

  reviews.forEach((r) => {
    const bar = "█".repeat(Math.round(r.similarity * 24)).padEnd(24, "·");
    console.log(`       ${r.similarity.toFixed(3)} ${bar} [${r.rating}★] ${clip(r.review, 62)}`);
  });
}

(async () => {
  console.log(`\n  listing: ${listing}    limit: ${limit}    api: ${BASE}`);

  const queries = adhoc.length > 0
    ? adhoc.map((q) => ({ q, note: "" }))
    : SUITE;

  for (const { q, note } of queries) {
    await runQuery(q);
    if (note) console.log(`               ${note}`);
  }

  console.log("");
  await pool.end();
})();
