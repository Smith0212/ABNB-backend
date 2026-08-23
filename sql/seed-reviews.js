/**
 * Generates a review corpus deep enough to develop retrieval against.
 *
 * The seeded catalogue ships about four reviews per listing, which is enough
 * to render a listing page and not enough to build anything on: retrieving
 * "the 8 most relevant" from a pool of 4 returns all of them, clustering 4
 * reviews into 6 themes is meaningless, and a 50-review prompt budget never
 * binds. None of the retrieval work is testable at that size.
 *
 * So this fills the gap. Reviews are composed from a bank of per-theme,
 * per-sentiment clauses rather than written by a model — three reasons:
 *
 *   1. The theme of every generated review is *known*, which turns the corpus
 *      into ground truth. Clustering can be checked against it, and the golden
 *      set in eval/ can be written from it rather than guessed.
 *   2. It is deterministic. A fixed PRNG seed means the same corpus every run,
 *      so a retrieval score that moves is a code change and not new data.
 *   3. It costs nothing and takes seconds.
 *
 * Usage: npm run db:seed:reviews
 *
 * Idempotent: it tops each listing up to its target and inserts nothing on a
 * second run. To undo it, `npm run db:init` rebuilds from the catalogue.
 */
const { pool } = require("../src/config/db");
const logger = require("../src/utils/logger");
const { runFile } = require("./lib/runner");

/* -------------------------------------------------------------------------- */
/* Deterministic randomness                                                    */
/* -------------------------------------------------------------------------- */

/**
 * mulberry32 — small, fast, and seeded, which is the only property that
 * matters here. Math.random() would give a different corpus every run and make
 * any change in a retrieval metric impossible to attribute.
 */
const makeRandom = (seed) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const random = makeRandom(20260821);
const pick = (list) => list[Math.floor(random() * list.length)];
const between = (min, max) => min + Math.floor(random() * (max - min + 1));

/* -------------------------------------------------------------------------- */
/* The clause bank                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Themes, and the phrasings a guest might use for each.
 *
 * Phrasings within a theme deliberately share as little vocabulary as
 * possible — "we slept well", "no traffic noise", "silent after dark". A bank
 * built on repeated keywords would let a plain ILIKE search score as well as a
 * semantic one, and the corpus would prove nothing.
 *
 * `positive` and `negative` exist for every theme on purpose: they are what
 * makes the corpus able to demonstrate that embeddings encode topic and not
 * sentiment. A search for one theme returns both its praise and its
 * complaints, which is correct behaviour for retrieval and exactly why the
 * summary-invalidation rule needs the rating alongside the vector.
 */
const THEMES = {
  cleanliness: {
    positive: [
      "The flat was spotless when we arrived, not a speck anywhere",
      "Immaculate throughout — you could tell it had been deep cleaned",
      "Everything was hygienic and freshly laundered",
      "Bathroom sparkled and the linen smelled properly washed",
    ],
    negative: [
      "The bathroom had not been cleaned properly before we got there",
      "Found hair in the shower and dust under the bed",
      "The kitchen surfaces were sticky and the bin had not been emptied",
    ],
  },
  noise: {
    positive: [
      "We slept like babies, not a sound all night",
      "Rare to find somewhere this peaceful in the middle of a city",
      "Silent after dark, which we really needed",
      "Never heard the neighbours once",
    ],
    negative: [
      "There is building work next door that starts around seven every morning",
      "Traffic noise came straight through the windows all night",
      "The bar downstairs runs until two and you hear every bit of it",
      "Thin walls — we could follow the conversation in the next room",
    ],
  },
  location: {
    positive: [
      "Ten minutes from everything we wanted to see, on foot",
      "The neighbourhood is wonderful, full of small cafes and markets",
      "Perfectly placed for the station and the old town",
      "Right by the water, we walked everywhere",
    ],
    negative: [
      "Further from the centre than the photos suggest — you will want taxis",
      "The surrounding streets felt uncomfortable to walk after dark",
    ],
  },
  check_in: {
    positive: [
      "Self check-in was seamless, the code worked first time",
      "Getting the keys took about a minute, instructions were clear",
      "Arrived late and the whole handover was effortless",
    ],
    negative: [
      "The lockbox code did not work and we waited outside for forty minutes",
      "Check-in instructions arrived only after we messaged twice",
    ],
  },
  communication: {
    positive: [
      "The host replied within minutes every time we asked anything",
      "Our host went out of their way to recommend places to eat",
      "Genuinely warm hosting, we felt looked after the whole stay",
      "They left us a bottle of wine and a handwritten note",
    ],
    negative: [
      "Messages went unanswered for most of a day",
      "Felt like we were bothering the host by asking a simple question",
    ],
  },
  wifi_work: {
    positive: [
      "Worked from here all week — fast connection, proper desk, good chair",
      "The internet handled video calls without a single drop",
      "Set up perfectly for remote work, monitor height and all",
    ],
    negative: [
      "The wifi kept dropping and I could not hold a call",
      "Internet was too slow to work on, had to find a cafe",
    ],
  },
  comfort: {
    positive: [
      "The bed is genuinely the most comfortable I have slept in away from home",
      "Sofa, bedding and blackout blinds all excellent",
      "Warm, soft and easy to settle into after long days out",
    ],
    negative: [
      "The mattress sags badly in the middle",
      "Only one thin blanket and the heating was unreliable",
    ],
  },
  amenities: {
    positive: [
      "The kitchen has everything you would actually cook with",
      "Pool was pristine and never crowded",
      "Air conditioning in every room, which mattered in August",
      "Washing machine and dryer were a small luxury on a long trip",
    ],
    negative: [
      "The kitchen is missing basics — no sharp knife, one pan",
      "Air conditioning in the bedroom did not work the whole stay",
    ],
  },
  value: {
    positive: [
      "For what we paid this was outstanding",
      "Cheaper than the hotels nearby and twice the space",
    ],
    negative: [
      "The cleaning fee pushes this past what it is worth",
      "Overpriced for what you actually get once the extras are added",
    ],
  },
  accuracy: {
    positive: [
      "Exactly as pictured, no surprises at all",
      "The listing describes it honestly, which is rarer than it should be",
    ],
    negative: [
      "Considerably smaller than the wide-angle photos imply",
      "Two of the amenities listed simply were not there",
    ],
  },
  lift: {
    positive: [
      "The lift made hauling suitcases to the fifth floor painless",
    ],
    negative: [
      "The lift was out of service for our entire stay and it is five floors up",
      "Broken lift again — the stairs with luggage are no joke",
      "No working lift, which the listing really ought to mention",
    ],
  },
};

const OPENERS = [
  "", "", "", // most reviews just start with the substance
  "A really good stay overall.",
  "We had a lovely few days here.",
  "Second time staying and it did not disappoint.",
  "Booked this for a short break.",
  "Stayed here with family for a week.",
];

const CLOSERS = [
  "", "", "",
  "Would happily book again.",
  "Recommended.",
  "Thanks for having us.",
  "We would come back.",
  "Not sure we would return, though.",
];

const NAMES = [
  "Aditi", "Marcus", "Priya", "Elena", "Rohan", "Sofia", "Daniel", "Meera",
  "Tomas", "Grace", "Arjun", "Chloe", "Kenji", "Nadia", "Owen", "Ishita",
  "Lucas", "Farah", "Peter", "Ananya", "Mateo", "Sara", "Ravi", "Hannah",
  "Jonas", "Divya", "Clara", "Nikhil", "Amara", "Ben",
];

const PLACES = [
  "Mumbai, India", "Berlin, Germany", "Lisbon, Portugal", "Toronto, Canada",
  "Bengaluru, India", "Manchester, UK", "Austin, USA", "Melbourne, Australia",
  "Nairobi, Kenya", "Osaka, Japan", "Delhi, India", "Dublin, Ireland",
];

const JOINED = [
  "3 years hosting", "2 years hosting", "1 year hosting", "5 years hosting",
  "New to Aurevia", "4 years hosting",
];

/* -------------------------------------------------------------------------- */
/* Composition                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Ratings follow the clause sentiments rather than being drawn independently.
 *
 * A 5-star review whose text complains about a broken lift is noise that would
 * poison the sentiment term in the novelty score — the one signal that exists
 * precisely because the vector cannot see sentiment. Keeping them consistent
 * is what makes that term measurable.
 */
const ratingFor = (sentiments) => {
  const negatives = sentiments.filter((s) => s === "negative").length;
  if (negatives === 0) return random() < 0.75 ? 5 : 4;
  if (negatives === sentiments.length) return random() < 0.6 ? 2 : 1;
  return random() < 0.6 ? 3 : 4;
};

const composeReview = (themeSpecs) => {
  const sentiments = [];
  const clauses = themeSpecs.map(({ theme, sentiment }) => {
    sentiments.push(sentiment);
    return pick(THEMES[theme][sentiment]);
  });

  const body = [pick(OPENERS), clauses.join(" "), pick(CLOSERS)]
    .filter(Boolean)
    .join(" ")
    .trim();

  return { comment: body, rating: ratingFor(sentiments), themes: themeSpecs };
};

/**
 * The theme mix for one review, at one point in that listing's history.
 *
 * `daysAgo` is an input rather than an afterthought, because two themes are
 * deliberately made time-dependent — and that is the whole point of the
 * generator:
 *
 *   lift   complaints run from roughly 14 months ago to 6 months ago and then
 *          stop. A summary built from the 50 most *recent* reviews cannot see
 *          them at all, while one built from a representative sample across
 *          the whole corpus can. That is the difference §13B exists to
 *          demonstrate, and without planting it there is nothing to observe.
 *
 *   wifi   flips: complaints early, praise later. A summary that carries
 *          claims forward from a previous summary will keep asserting the old
 *          verdict; one that resamples the corpus will not.
 */
const themeMixFor = (daysAgo, deep) => {
  const specs = [];

  if (deep && daysAgo > 180 && daysAgo < 430 && random() < 0.28) {
    specs.push({ theme: "lift", sentiment: "negative" });
  }

  if (deep && random() < 0.16) {
    specs.push({
      theme: "wifi_work",
      sentiment: daysAgo > 300 ? "negative" : "positive",
    });
  }

  const everyday = ["cleanliness", "location", "comfort", "communication",
                    "check_in", "amenities", "value", "accuracy", "noise"];

  const wanted = specs.length > 0 ? between(0, 1) : between(1, 2);
  for (let i = 0; i < wanted; i++) {
    const theme = pick(everyday);
    if (specs.some((s) => s.theme === theme)) continue;
    // Roughly one clause in six is a complaint, which keeps average ratings in
    // the 4.3–4.7 band real listings sit in.
    specs.push({ theme, sentiment: random() < 0.17 ? "negative" : "positive" });
  }

  return specs.length > 0 ? specs : [{ theme: "location", sentiment: "positive" }];
};

/* -------------------------------------------------------------------------- */
/* Insertion                                                                   */
/* -------------------------------------------------------------------------- */

/** Multi-row INSERT — 1,200 single-row round trips is the slow way to do this. */
async function insertBatch(client, listingId, rows) {
  const values = [];
  const params = [];

  rows.forEach((row, i) => {
    const b = i * 8;
    values.push(
      `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, ` +
      `now() - ($${b + 8} * INTERVAL '1 day'))`
    );
    params.push(
      listingId, row.author_name, row.author_avatar_url, row.author_location,
      row.author_joined_label, row.rating, row.comment, row.daysAgo
    );
  });

  await client.query(
    `INSERT INTO reviews
       (listing_id, author_name, author_avatar_url, author_location,
        author_joined_label, rating, comment, created_at)
     VALUES ${values.join(", ")}`,
    params
  );
}

/**
 * `date_label` is left NULL throughout, so review.model derives "3 weeks ago"
 * from created_at at read time. Freezing the phrase into the row would leave a
 * corpus that still says "2 days ago" a year from now.
 */
const buildReview = (daysAgo, deep) => {
  const { comment, rating } = composeReview(themeMixFor(daysAgo, deep));
  const name = pick(NAMES);

  return {
    author_name: name,
    author_avatar_url: `https://i.pravatar.cc/150?u=${name}${between(1, 9999)}`,
    author_location: pick(PLACES),
    author_joined_label: pick(JOINED),
    rating,
    comment,
    daysAgo,
  };
};

/* -------------------------------------------------------------------------- */

/**
 * Two listings get a deep corpus and the rest get a moderate one.
 *
 * Deep is what makes the interesting behaviour observable: a 50-review prompt
 * budget only binds past 50 reviews, and a recency window only *misses*
 * something when there is history behind it. The rest are topped up to a size
 * where per-listing question answering has more than a handful of candidates
 * to rank.
 */
const DEEP_TARGET = 300;
const SHALLOW_MIN = 26;
const SHALLOW_MAX = 44;
const SPAN_DAYS = 900;

(async () => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const { rows: listings } = await client.query(
      `SELECT l.id, l.slug, l.title, count(r.id)::int AS existing
         FROM listings l
         LEFT JOIN reviews r ON r.listing_id = l.id AND r.status = 'published'
        GROUP BY l.id, l.slug, l.title
        ORDER BY l.id`
    );

    if (listings.length === 0) {
      logger.warn("No listings found — run npm run db:seed first.");
      await client.query("ROLLBACK");
      return;
    }

    // The deep pair is chosen by id, not at random, so re-running names the
    // same two listings and any measurement stays comparable.
    const deepIds = new Set(listings.slice(0, 2).map((l) => l.id));
    let inserted = 0;

    for (const listing of listings) {
      const deep = deepIds.has(listing.id);
      const target = deep ? DEEP_TARGET : between(SHALLOW_MIN, SHALLOW_MAX);
      const missing = target - listing.existing;

      if (missing <= 0) {
        logger.info(`${listing.slug}: ${listing.existing} reviews, already at target`);
        continue;
      }

      /*
       * Ages are spread across the span rather than drawn uniformly at random,
       * so the corpus has a shape: no accidental six-month gap, and the
       * planted lift window lands where it is meant to.
       */
      const rows = [];
      for (let i = 0; i < missing; i++) {
        const fraction = (i + random() * 0.8) / missing;
        const daysAgo = Math.max(1, Math.round(fraction * (deep ? SPAN_DAYS : 260)));
        rows.push(buildReview(daysAgo, deep));
      }

      for (let i = 0; i < rows.length; i += 200) {
        await insertBatch(client, listing.id, rows.slice(i, i + 200));
      }

      inserted += missing;
      logger.info(
        `${listing.slug}: +${missing} reviews (${listing.existing} → ${target})` +
        (deep ? "  [deep corpus]" : "")
      );
    }

    // The cached aggregates on listings are maintained by the write path, and
    // this bypassed it. Same repair step db:migrate runs.
    logger.info("Reconciling review aggregates");
    await runFile(client, "lib/reconcile.sql");

    await client.query("COMMIT");
    logger.info(`Done. Inserted ${inserted} review(s).`);
    logger.info("Next: npm run db:embed  — the new rows have no vectors yet.");
  } catch (err) {
    await client.query("ROLLBACK");
    logger.error(err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
})();
