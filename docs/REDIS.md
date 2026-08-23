# Redis in the ABNB backend

How Redis is wired up, what it actually does on each request, how it makes the
AI review summary cheap, and how the per-IP rate limiter works.

Written to be readable start to finish. Every claim below points at the file and
line that implements it.

---

## 1. The short version

Redis does exactly **two jobs** in this project:

| # | Job | Why Redis and not PostgreSQL |
| - | --- | --- |
| 1 | **Cache the AI review summary** | The summary comes from a hosted LLM: it costs money and takes seconds. Redis answers the same question in under a millisecond, and shares that answer across every server instance. |
| 2 | **Count requests per IP for rate limiting** | The counter must be *shared*. A counter held in Node memory resets on deploy and is per-process, so running 3 servers would silently triple everyone's limit. |

There is a third, supporting job that falls out of job 1: a **distributed lock**,
so that when ten people click "Summarise reviews" at the same moment, exactly one
server calls the LLM and the other nine get that same answer.

And the single most important design property:

> **Redis is optional.** With `REDIS_URL` unset — or set but the server is on
> fire — the API still boots, still serves every endpoint, and still returns
> summaries. It just gets slower and stops rate limiting. Nothing 500s.

That property is not an accident; it is enforced at every layer, and section 4
explains the mechanism.

---

## 2. File map

Everything Redis-related lives in five files plus two consumers.

```
src/
├─ config/
│  ├─ env.js                    ← reads REDIS_URL / REDIS_KEY_PREFIX
│  └─ redis.js                  ← THE connection. The only file that knows where Redis is.
├─ cache/
│  ├─ cacheStore.js             ← fail-open JSON wrapper (get/set/del/incr). Never throws.
│  ├─ keys.js                   ← every key name in the app is built here
│  ├─ lock.js                   ← distributed lock (SET NX + Lua release)
│  └─ reviewSummary.cache.js    ← the summary feature's view of Redis
├─ services/
│  └─ reviewSummary.service.js  ← the 4-tier read path (the optimisation itself)
└─ middlewares/
   └─ rateLimit.middleware.js   ← the fixed-window limiter
```

The layering is strict and worth internalising:

```
                       reviewSummary.service.js      rateLimit.middleware.js
                                  │                            │
                       reviewSummary.cache.js                  │
                                  │                            │
                     cacheStore.js  ·  lock.js  ·  keys.js     │
                                  │                            │
                                  └───────► config/redis.js ◄──┘
                                                  │
                                              ioredis
```

Nothing above `config/redis.js` imports `ioredis`. Only two places touch the raw
client: [lock.js](../src/cache/lock.js) (it needs `SET NX` and `EVAL`, which the
JSON wrapper doesn't expose) and
[rateLimit.middleware.js](../src/middlewares/rateLimit.middleware.js) (it needs
`INCR` + `EXPIRE` as a pair).

---

## 3. Layer 1 — the connection

### 3.1 Configuration

[src/config/env.js:92-98](../src/config/env.js#L92-L98)

```js
redis: {
  url: process.env.REDIS_URL || "",
  enabled: Boolean(process.env.REDIS_URL),
  keyPrefix: process.env.REDIS_KEY_PREFIX || "abnb",
}
```

Note what is **missing**: `required()`. Every other critical setting (`DB_HOST`,
`JWT_SECRET`) goes through `required()` and crashes the process at boot if
absent. `REDIS_URL` deliberately does not. Absent simply means "the cache layer
is switched off".

`REDIS_KEY_PREFIX` namespaces every key, so one Redis instance can host dev and
production without a stray `FLUSHDB` or a shared listing id crossing between
them.

> Managed providers (Upstash, Aiven, Render) hand out a `rediss://` URL — the
> second `s` is TLS. A local Redis is `redis://localhost:6379`.

### 3.2 The client

[src/config/redis.js](../src/config/redis.js)

```js
let client = null;

if (env.redis.enabled) {
  client = new Redis(env.redis.url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 5000,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5000),
  });
}
```

Those first two options are the ones that make the whole fail-open design work,
and they are worth understanding properly because **the defaults would break it
silently**.

**`enableOfflineQueue: false`**

By default, ioredis is "helpful" during an outage: if you issue a command while
disconnected, it doesn't fail — it parks the command in an in-memory queue and
promises to send it once the connection returns. Combined with
`maxRetriesPerRequest: 20` (also the default), a command against a dead Redis
doesn't error, it just… hangs.

Now look at what that would do to this codebase. Every cache call is written as:

```js
const hit = await summaryCache.read(id);   // if this hangs, we never get here
if (hit) return hit;
// ...fall back to PostgreSQL
```

If `read()` never returns, **the fallback code never runs**. "Redis is down"
would turn into "every request that touches the cache hangs forever" — the exact
opposite of graceful degradation. Failing *immediately* is what makes the
PostgreSQL fallback reachable.

**`retryStrategy`** backs off gently (200ms, 400ms, 600ms … capped at 5s) rather
than hammering a provider that is already struggling.

### 3.3 The error listener that keeps the process alive

```js
client.on("error", (err) => logger.error(`Redis error: ${err.message}`));
```

This is not decoration. In Node, an `EventEmitter` that emits `'error'` with **no
listener attached** throws the error as an uncaught exception, which kills the
process. ioredis emits `'error'` on every failed reconnect attempt. Without this
one line, a Redis outage would crash the API — over an *optional* cache.

### 3.4 `isReady()` — the guard checked before every single command

```js
const isReady = () => client !== null && client.status === "ready";
```

Three states collapse into one boolean:

| `client.status` | Meaning | `isReady()` |
| --- | --- | --- |
| `null` client | `REDIS_URL` never set | `false` |
| `connecting` / `reconnecting` | mid-outage, coming back | `false` |
| `ready` | commands will actually reach Redis | `true` |

Because this is checked immediately before each command rather than once at
startup, a disconnect that happens *between* two requests reads as a plain cache
miss instead of an exception.

### 3.5 Boot and shutdown

[server.js:24-33](../server.js#L24-L33) — Redis is optional **in both
directions**: not configured is a supported way to run, and configured-but-down
still boots. Either way you get a warning line and the server starts:

```
WARN  REDIS_URL not set — review summary cache disabled
```
```
ERROR Redis connection failed: connect ECONNREFUSED 127.0.0.1:6379
WARN  Starting anyway — summaries will be served from PostgreSQL
```

[server.js:44](../server.js#L44) — on `SIGINT`/`SIGTERM`:

```js
await redis.client?.quit().catch(() => {});
```

`quit()` rather than `disconnect()`: it lets in-flight commands finish first.
`disconnect()` would drop them mid-write.

---

## 4. Layer 2 — the fail-open wrapper

[src/cache/cacheStore.js](../src/cache/cacheStore.js)

This file has one rule, and it is absolute:

> **Nothing in this file ever throws.**

A cache is an optimisation. Every possible failure — Redis unconfigured,
unreachable, mid-reconnect, out of memory, returning corrupt JSON — must read to
the caller as *"not in the cache"*, so the caller falls through to PostgreSQL.
The alternative is returning a 500 on a request the database could have served
perfectly well.

Every function follows the same three-part shape:

```js
async function getJson(key) {
  if (!isReady()) return null;                    // 1. guard
  try {
    const raw = await client.get(key);
    return raw ? JSON.parse(raw) : null;          // 2. work
  } catch (err) {
    logger.warn(`Cache read failed (${key}): ${err.message}`);
    return null;                                  // 3. swallow → looks like a miss
  }
}
```

| Function | Redis command | Returns on success | Returns on any failure |
| --- | --- | --- | --- |
| `getJson(key)` | `GET` + `JSON.parse` | the object | `null` |
| `setJson(key, val, ttl)` | `SET key json EX ttl` | `true` | `false` |
| `del(...keys)` | `DEL` | number deleted | `0` |
| `incr(key)` | `INCR` | the new count | `null` |

The consequence, and it is the whole point:

> **A caller cannot distinguish "Redis is off" from "genuine cache miss."**

That single property is what allows `REDIS_URL` to be optional without a single
`if (redisEnabled)` branch anywhere in the business logic.

The one exception is `incr()` returning `null`, which
[reviewSummary.cache.js:56](../src/cache/reviewSummary.cache.js#L56) does treat
specially — see section 6.5.

---

## 5. Layer 3 — key naming

[src/cache/keys.js](../src/cache/keys.js)

Redis is a flat keyspace with no schema. It will happily let two features pick
the same key and silently overwrite each other, and you will find out in
production. So **every key name in the application is built in this one file**.

```js
const ns = (...parts) => [env.redis.keyPrefix, CACHE.VERSION, ...parts].join(":");
```

Anatomy:

```
abnb : v1 : listing : mirashya-ug10 : review-summary
 └┬─┘  └┬┘  └────────────┬─────────┘  └──────┬─────┘
prefix  ver           subject               field
```

### The complete keyspace

| Builder | Actual key | Type | Written by | Removed by |
| --- | --- | --- | --- | --- |
| `reviewSummary(id)` | `abnb:v1:listing:<id>:review-summary` | JSON string | `summaryCache.write()` | 7-day TTL, or 2 new reviews |
| `reviewsSince(id)` | `abnb:v1:listing:<id>:reviews-since` | integer | `INCR` per new review | reset to gone on write / on threshold |
| `reviewSummaryLock(id)` | `abnb:v1:lock:review-summary:<id>` | UUID string | `lock.acquire()` | 30s TTL, or `lock.release()` |
| `rateLimit(bucket, ip)` | `abnb:v1:rl:summary:<ip>` | integer | `INCR` per request | window TTL (600s) |
| `rateLimit(bucket, ip)` | `abnb:v1:rl:review-write:<ip>` | integer | `INCR` per request | window TTL (3600s) |

### Why the `v1` in the middle

[constants.js:52](../src/config/constants.js#L52) — `CACHE.VERSION`. Every key
carries it. When you change the shape of the cached document **or the LLM's
prompt**, you bump `v1` → `v2` and every old key becomes instantly unreachable.

That is dramatically cheaper and safer than scanning the keyspace for keys to
delete, and the abandoned `v1` keys clean themselves up when their TTLs expire.
One character, whole Redis cache retired.

> **It only retires Redis.** The durable copy in `listings.review_summary`
> carries no version, so after a *prompt* change L2 will happily serve the
> old-prompt text straight back and refill the new `v2` keys with it. Clearing
> the column is what actually forces regeneration — see section 6.3.

---

## 6. The review summary — where the real optimisation is

### 6.1 What is being optimised

`POST /api/v1/listings/:id/review-summary` returns a short AI paragraph
describing what guests keep saying about a listing.

Producing it means:

1. Load the 50 most recent reviews from PostgreSQL
   ([review.model.js:96](../src/models/review.model.js#L96))
2. Build a prompt from them ([llm.service.js:38](../src/services/llm.service.js#L38))
3. Call a hosted LLM over HTTP and wait
   ([llm.service.js:78](../src/services/llm.service.js#L78))

Step 3 is the problem. It takes **seconds**, and it is **metered** — you pay per
call. The endpoint is public and unauthenticated. Without a cache, every single
page view that presses that button is a fresh bill and a multi-second spinner,
even though the answer is identical to the one produced ten seconds ago.

The summary is also *slow-changing data*: it describes recurring themes across
50 reviews. One new review almost never changes the text. That mismatch —
expensive to compute, rarely changes — is the textbook case for caching.

### 6.2 The four tiers

[src/services/reviewSummary.service.js](../src/services/reviewSummary.service.js)

```
   request
      │
      ▼
 ┌─────────────────────────────────────────────┐
 │ L1  Redis            GET (~1ms)             │  hit → return, 0 DB queries
 └─────────────────────────────────────────────┘
      │ miss
      ▼
 ┌─────────────────────────────────────────────┐
 │ L2  listings.review_summary   (2 queries)   │  fresh → return, refills L1
 └─────────────────────────────────────────────┘
      │ stale / empty
      ▼
 ┌─────────────────────────────────────────────┐
 │ L0  in-process promise map                  │  already running here → join it
 └─────────────────────────────────────────────┘
      │ nothing in flight
      ▼
 ┌─────────────────────────────────────────────┐
 │ Redis lock (SET NX)  ── lost? ──► wait for winner's result
 │      │ won                                  │
 │ L3  the LLM          seconds + money        │
 └─────────────────────────────────────────────┘
      │
      ▼  write to PostgreSQL, then write to Redis
```

| Tier | Where | Cost of a hit | Shared between servers? | Survives restart? |
| --- | --- | --- | --- | --- |
| **L0** | a JS `Map` of in-flight promises | free, no I/O | ❌ no | ❌ no |
| **L1** | Redis | one `GET`, **zero** DB queries | ✅ yes | ✅ yes (until TTL) |
| **L2** | `listings.review_summary` column | `findById` + an indexed `COUNT` | ✅ yes | ✅ yes, permanently |
| **L3** | the LLM | seconds, and money | — | — |

A miss walks down the ladder; a hit refills the tier above it on the way back
up. So a flushed Redis costs **one PostgreSQL query per listing**, not a fresh
LLM call — and a newly-deployed instance warms itself on first use.

The response carries `source` (`redis` / `postgres` / `redis-wait` / `llm`) and
`cached`, so you can see which tier answered.

### 6.3 The read path, step by step

Walking [`generate()`](../src/services/reviewSummary.service.js#L136):

**Step 1 — Redis, before anything else** ([line 141-150](../src/services/reviewSummary.service.js#L141-L150))

```js
const hit = await summaryCache.read(id);
if (hit) return { ...hit, cached: true, source: "redis" };
```

Note this runs *before* `Listing.findById(id)` — before the 404 check. That's
deliberate: a cache hit must touch PostgreSQL **zero** times, and the 404 check
loses nothing by coming second, because a cached summary can only exist for a
listing that existed when it was generated.

Notice also what this step does **not** do: it never asks "is this summary still
accurate?" It can't — checking accuracy means counting the listing's reviews in
PostgreSQL, which is precisely the query the cache exists to eliminate. **The
mere presence of the key is the freshness guarantee.** Section 6.4 explains how
that's kept true.

**Step 2 — load the listing** ([line 174-177](../src/services/reviewSummary.service.js#L174-L177))

404 if it's gone. Note that only the listing row is read here — **not** the
reviews. That ordering is deliberate; see step 3.

**Step 3 — L2, the durable copy** ([line 179-217](../src/services/reviewSummary.service.js#L179-L217))

This is the path taken after a Redis restart, a key eviction, or a TTL expiry.
Crucially, **none of those tell you the summary is wrong** — they say Redis
forgot it, which is a different thing entirely. So L2 asks one question, and
only one:

> How many reviews were written *after* this summary was?

```js
const stored = listing.reviewSummary;
const generatedAt = refresh ? null : coveredUpTo(stored);

if (generatedAt !== null) {
  const arrived = await Review.countCreatedAfter(id, new Date(generatedAt));

  if (!hasDrifted(arrived)) {                    // ← indexed COUNT, no bodies
    await summaryCache.write(id, stored);        // ← refill L1
    return { ...stored, cached: true, source: "postgres" };
  }
}

// only now, having decided to regenerate, do we pay for the review bodies
const sampledAt = new Date();
const reviews = await Review.findLatestForSummary(id, REVIEW_SUMMARY.MAX_REVIEWS);
```

`coveredUpTo()` just reads the watermark off the stored document (`null` if
there's no summary or its timestamp won't parse). `countCreatedAfter()` is an
index-only `COUNT` that reads no review text — because the point of the question
is to decide whether the text is worth fetching. Under the threshold, the
summary stands: return it and refill L1 on the way out.

Only when the count says regenerate are the 50 review bodies loaded. So a hit on
this tier costs `findById` + a `COUNT`, and never fetches rows it won't use.

**Why age is not part of this.** A summary is a function of its input. If no new
reviews have arrived, an old summary and a freshly generated one describe the
same 50 reviews — regenerating would spend a model call to reproduce the
paragraph already in hand. *Old is not the same as wrong.* An age-based rule
would bill you on a timer for listings nobody is reviewing.

The corollary, worth being explicit about: with age gone, **new reviews are the
only thing that invalidates a summary.** A listing that never gets another
review keeps its current text indefinitely. To force new text you need one of:

| | |
| --- | --- |
| `?refresh=true` | one listing, on demand |
| `UPDATE listings SET review_summary = NULL WHERE …` | any set of listings — the way to roll out a changed prompt |
| a new review crossing the threshold | the normal path |

Note that bumping `CACHE.VERSION` is *not* on that list. It clears Redis, but L2
still holds the old document and will immediately serve it back and refill L1.
Retiring summaries after a prompt change means clearing the column.

**Why "count what's newer" and not "compare totals".** The check used to be
`Math.abs(summary.reviewCount - reviewCount)`. That's subtly broken: both
numbers are clamped at `MAX_REVIEWS` (50), so for any listing that has passed
50 reviews they are *permanently equal* — drift is always 0, and the L2 copy
could never be marked stale no matter how many reviews arrived. Counting rows
newer than the summary's own timestamp has no ceiling and is correct at any
listing size.

**Step 4 — L0, the in-process guard** ([line 179-183](../src/services/reviewSummary.service.js#L179-L183))

```js
const pending = inFlight.get(id);
if (pending) return pending;    // same promise, no second LLM call
```

A `Map` of generations currently running *in this process*. This catches the
overwhelmingly common case — someone double-clicks the button — at zero I/O
cost. It cannot help across servers, because it's a JavaScript variable and each
process has its own copy. That's what the Redis lock is for.

**Step 5 — L3, guarded generation** — see section 6.6.

**Step 6 — persist to both tiers** ([line 65-78](../src/services/reviewSummary.service.js#L65-L78))

```js
const stored = await Listing.updateReviewSummary(id, summary) ?? summary;  // durable
await summaryCache.write(id, stored);                                      // fast
```

PostgreSQL first (to keep it), Redis second (to serve it). And it caches what the
database *actually stored* — the `RETURNING` value — not what we hoped it would.

### 6.4 The write path — how the cache learns it's stale

This is the cleverest part of the design, and the part most worth understanding.

**The problem.** A cache needs to know when its content is out of date. The
obvious way is to check on read: "count the reviews, compare to the count stored
in the summary." But that check *is a database query*, and eliminating database
queries is the entire point. Checking freshness on every read would mean the
cache saves you the LLM call but not the DB round trip.

**The solution.** Move the freshness decision off the read path and onto the
**write** path — which runs far less often. Instead of readers asking "am I
stale?", the writer announces "something changed."

[review.service.js:75-77](../src/services/review.service.js#L75-L77) — after
every successful review insert:

```js
reviewSummaryService
  .noteNewReview(listingId)
  .catch((err) => logger.warn(`Summary invalidation failed...`));
```

Deliberately **not awaited**. The review is already committed to PostgreSQL; a
Redis hiccup must not turn a successful write into a failed HTTP request. Worst
case if this never runs: the summary stays cached until its TTL — an out-of-date
paragraph, not lost data.

**The counter, not a delete.**
[reviewSummary.cache.js:50-73](../src/cache/reviewSummary.cache.js#L50-L73)

```js
const drift = await cacheStore.incr(keys.reviewsSince(listingId));

if (drift < REVIEW_SUMMARY.INVALIDATE_AFTER_NEW_REVIEWS) {
  return { drift, invalidated: false };            // keep the cached summary
}

await cacheStore.del(keys.reviewSummary(listingId), keys.reviewsSince(listingId));
```

The naive approach would be to delete the summary on every new review. But the
summary describes themes across up to 50 reviews — one new voice almost never
changes the text. Deleting per review means paying the LLM repeatedly to
regenerate *an almost identical paragraph*.

So instead: **count the drift**, and only invalidate once enough have piled up
that the summary genuinely might be behind.

The counter lives in its own key rather than inside the summary document, which
means recording a new review is a single `INCR` — no read-modify-write, no JSON
parse, no race between two concurrent reviewers.

With `INVALIDATE_AFTER_NEW_REVIEWS = 2`
([constants.js:42](../src/config/constants.js#L42)):

| Event | `reviews-since` | `review-summary` key | Log line |
| --- | --- | --- | --- |
| summary generated | *(deleted)* | ✅ present | `[REDIS] Wrote summary…` |
| review #1 arrives | `1` | ✅ kept | `[REDIS] Counter bumped — 1/2 new reviews; cached summary kept` |
| review #2 arrives | *(deleted)* | ❌ **deleted** | `[REDIS] CACHE CLEARED — 2 new reviews…; next request will hit the LLM` |
| next summary request | — | regenerated | `[LLM] CALLING MODEL…` |

Note the counter is deleted alongside the summary, so it starts from zero again.
`write()` also deletes it
([reviewSummary.cache.js:34](../src/cache/reviewSummary.cache.js#L34)) — a
freshly generated summary covers every review that exists right now, so by
definition the number of reviews it *doesn't* cover is zero.

**Result:** there are exactly two ways a *Redis key* can disappear.

1. Enough new reviews arrived → `noteNewReview()` deleted it
2. It simply got old → the TTL deleted it

Only the first means the summary is actually out of date. The second just means
Redis forgot it — and L2 is what tells those two apart, at the cost of one
`COUNT`. Between them, nothing else can make a present key untrustworthy, which
is what licenses the read path to return it without checking anything.

### 6.5 The numbers that govern staleness

| Constant | Value | Applies to | What it does |
| --- | --- | --- | --- |
| `REVIEW_SUMMARY.INVALIDATE_AFTER_NEW_REVIEWS` | 2 | L1 **and** L2 | **The only thing that invalidates a summary.** L1 counts new reviews as they arrive; L2 counts rows newer than the summary. |
| `CACHE.SUMMARY_TTL_SECONDS` | 7 days | L1 (Redis) | A *memory bound*, not a freshness rule — see below. |

**The TTL does not mean "regenerate after 7 days."** When it fires, the next
request drops to L2, which counts new reviews and — if none arrived — hands back
the very same document and refills Redis with it. The user sees identical text
and you pay for one `COUNT`, not a model call. Shorten the TTL to hold less in
Redis at the cost of more of those counts; lengthen it for the reverse. It
changes memory usage, never content.

**Why L1 and L2 apply that one rule differently.** L1 is *told*:
`noteNewReview()` deletes the key once the threshold is crossed, so a key that
exists is trustworthy by construction and L1 checks nothing at all. L2 has
nobody announcing anything to it, so it works the answer out for itself with
`coveredUpTo()` + `countCreatedAfter()`. Same rule, opposite directions —
pushed on the write path, pulled on the read path.

**Why the two tiers must agree on the number.** They read the same constant on
purpose. If Redis tolerated 5 new reviews and PostgreSQL tolerated 2, the same
summary would be served from Redis and rejected from PostgreSQL moments later,
and visitors would see the summary text flicker depending on which tier happened
to answer their request.

**What `generatedAt` actually marks.** It is stamped when the reviews were
*read*, not when the model replied
([callModelAndStore](../src/services/reviewSummary.service.js#L114)). Those are
one to three seconds apart, and the gap matters now that L2 counts against this
timestamp: stamping it afterwards would make a review inserted mid-generation
look *older* than the summary that never saw it, and L2 would treat it as
already covered. Stamping the moment the input was sampled makes the field mean
precisely what the freshness check reads it as — "this summary covers every
review that existed as of here".

**When Redis is unavailable** ([reviewSummary.cache.js:56](../src/cache/reviewSummary.cache.js#L56)),
`incr()` returns `null` and there is nothing to invalidate — but nothing is lost
either: with no Redis, reads fall through to L2, whose count-based check notices
the new review on its own without being told.

### 6.6 Stampede protection — three layers

The scenario: a listing goes viral. Twenty people load the page and press
"Summarise" within the same second, across three server instances. Without
protection that's twenty LLM calls producing twenty identical paragraphs, and
twenty times the bill.

**Layer 1 — `inFlight` Map** (section 6.3, step 4). Free, catches repeats within
one process. Cannot see other processes.

**Layer 2 — the Redis lock.**
[src/cache/lock.js](../src/cache/lock.js)

```js
const token = randomUUID();
const ok = await client.set(key, token, "PX", ttlMs, "NX");
```

`SET key value NX` means *"set this, but only if the key doesn't already exist."*
Redis executes commands one at a time on a single thread, so among any number of
simultaneous callers **exactly one** gets `ok`. No ties, no coordination
protocol, no consensus algorithm.

`PX 30000` sets a 30-second expiry, so a server that crashes mid-generation
cannot deadlock the listing forever.

**The release script, and why it isn't just `DEL`.**
[lock.js:34-39](../src/cache/lock.js#L34-L39)

```lua
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
```

Here's the bug a plain `DEL` would create:

```
t=0    Server A acquires the lock (TTL 30s), starts calling the LLM
t=30   A is slow. The lock EXPIRES on its own.
t=31   Server B acquires the (now free) lock, starts its own LLM call
t=32   A finally finishes and calls DEL — deleting *B's* lock
t=33   Server C acquires the lock and starts a third LLM call
       → two concurrent generations, the exact thing the lock exists to prevent
```

Each acquisition stores a **random UUID token**. Release checks that the token
still matches before deleting, so a lock can only ever be released by whoever
currently owns it. The check-and-delete runs as a Lua script because Redis
executes scripts atomically — a `GET` then a separate `DEL` from Node would leave
a window between them where the lock could expire and be re-taken.

**Layer 3 — the losers wait instead of failing.**
[reviewSummary.service.js:99-118](../src/services/reviewSummary.service.js#L99-L118)

A caller that loses the lock has three options: call the LLM anyway (wasteful),
return an error (bad UX), or **wait for the winner's result**. It waits:

```js
const filled = await summaryCache.waitForFill(id);
if (filled) return { ...filled, cached: true, source: "redis-wait" };
```

[`waitForFill`](../src/cache/reviewSummary.cache.js#L94) polls Redis every 250ms
for up to 25 seconds. Polling rather than pub/sub is deliberate: the wait is a
few seconds, and subscribing would mean holding a *second dedicated Redis
connection* open permanently to deliver one message.

If the winner never delivers (crashed, or the LLM timed out), the loser returns
the same **503** the LLM service itself returns. The holder's lock expires within
seconds, so the client's retry will simply win it.

**The three timeouts are ordered on purpose:**

```
LLM_TIMEOUT_MS       20s  ─────────────►         the work
SUMMARY_WAIT_TIMEOUT 25s  ───────────────────►   losers give up
SUMMARY_LOCK_TTL     30s  ─────────────────────────►  lock expires
```

Each must be strictly larger than the one above it. If the lock expired before
the LLM call finished, a second caller would start generating while the first was
still running — the one thing the lock exists to prevent. If losers waited longer
than the lock lives, they'd still be polling after the lock had been handed to
someone else.

**Degraded mode.** If Redis is down, `acquire()` returns the `DEGRADED` symbol
([lock.js:23](../src/cache/lock.js#L23)) and the caller proceeds **unguarded** —
exactly how the code behaved before the lock existed. Degrading to a possible
duplicate LLM call is far better than degrading to no summary at all.

### 6.7 Worked traces

The logger tags lines by subsystem and colours whole lines by tag
([logger.js](../src/utils/logger.js)), so you can read the cache behaviour
straight out of the terminal: **`[REDIS]` red, `[DB]` blue, `[LLM]` green,
`[SUMMARY]` magenta.**

**A. First ever request for a listing (fully cold)**

```
[REDIS]   CACHE MISS — no summary in Redis for mirashya-ug10, falling through to PostgreSQL
[DB]      Read 34 review(s) from PostgreSQL for summarising mirashya-ug10
[SUMMARY] mirashya-ug10: no usable summary in Redis or PostgreSQL — needs generating
[LLM]     CALLING MODEL — model=qwen/qwen3.6-27b reviews=34 timeout=20000ms
[LLM]     MODEL RESPONDED — model=qwen/qwen3.6-27b in 1840ms, 312 chars
[DB]      Wrote summary for mirashya-ug10 to PostgreSQL
[REDIS]   Wrote summary for mirashya-ug10 to Redis — next read is served from cache
[HTTP]    POST /api/v1/listings/mirashya-ug10/review-summary → 200
```
→ `source: "llm"`, ~1.9s, one LLM call paid for.

**B. Every subsequent request**

```
[REDIS]   CACHE HIT — summary for mirashya-ug10 served from Redis, no DB or LLM call
[HTTP]    POST /api/v1/listings/mirashya-ug10/review-summary → 200
```
→ `source: "redis"`, ~1ms, zero DB queries, zero cost. **This is the optimisation.**

**C. Redis was restarted / the key expired**

```
[REDIS]   CACHE MISS — no summary in Redis for mirashya-ug10, falling through to PostgreSQL
[DB]      SUMMARY FROM POSTGRES — stored summary for mirashya-ug10 still stands (0/2 new reviews since it was generated), no LLM call; refilling Redis
[HTTP]    POST /api/v1/listings/mirashya-ug10/review-summary → 200
```
→ `source: "postgres"`. A wiped cache costs **one `findById` plus one indexed
`COUNT` per listing, once** — no review bodies read, and no re-run of the LLM
across your whole catalogue. The next request is back to trace B.

If instead enough reviews *had* landed while Redis was down, the same path
continues into a regeneration, and you see the count that caused it:

```
[DB]      Stored summary for mirashya-ug10 has fallen behind — 3 review(s) written since it was generated; regenerating
[DB]      Read 37 review(s) from PostgreSQL for summarising mirashya-ug10
[LLM]     CALLING MODEL — …
```

**D. Two new reviews arrive**

```
[DB]      Inserted review 91af… for listing mirashya-ug10 into PostgreSQL
[REDIS]   Counter bumped for mirashya-ug10 — 1/2 new reviews; cached summary kept
...
[DB]      Inserted review c30b… for listing mirashya-ug10 into PostgreSQL
[REDIS]   CACHE CLEARED for mirashya-ug10 — 2 new reviews since it was generated; next request will hit the LLM
```
Next summary request replays trace A.

**E. Two servers, same instant**

```
server-1:  [SUMMARY] mirashya-ug10: no usable summary … — needs generating
server-1:  [LLM] CALLING MODEL — …
server-2:  [REDIS] LOCK HELD ELSEWHERE — another server is already generating mirashya-ug10; waiting for its result instead of calling the LLM
server-1:  [LLM] MODEL RESPONDED — … in 1840ms
server-1:  [REDIS] Wrote summary for mirashya-ug10 to Redis
server-2:  [REDIS] Picked up the other server's summary for mirashya-ug10 from Redis — no LLM call made here
```
Both clients get a real summary. **One** was paid for.

**F. `?refresh=true`**

```
[SUMMARY] mirashya-ug10: refresh=true — skipping Redis and PostgreSQL, regenerating
[LLM]     CALLING MODEL — …
```
Skips both cache tiers but **still takes the lock** — a double-clicked
"Regenerate" is still one model call. (The frontend's normal button does *not*
send `refresh`; it asks for the summary and lets the server decide whether the
cached copy still stands — see [GuestFavCard.js:19-24](../../ABNB-clone-main/src/components/listing/GuestFavCard.js#L19-L24).)

### 6.8 What it actually saves

For one listing being viewed 1,000 times in a week, with 3 new reviews arriving:

| | Without Redis | With Redis |
| --- | --- | --- |
| LLM calls | ~1,000 | 2 (initial + one invalidation) |
| PostgreSQL queries | ~2,000 | ~4 |
| Typical response time | 1–3s | ~1ms |
| Concurrent-click duplicates | one per click | one per cluster |

---

## 7. Rate limiting

[src/middlewares/rateLimit.middleware.js](../src/middlewares/rateLimit.middleware.js)

### 7.1 Why it exists

`POST /listings/:id/review-summary` is **public, unauthenticated, and calls a
metered external model.** A `while(true)` loop against it is free for the
attacker and expensive for you. The two protected endpoints are exactly the two
that cost something:

| Bucket | Endpoint | Limit | Window | Why |
| --- | --- | --- | --- | --- |
| `summary` | `POST /listings/:id/review-summary` | **10** requests | 600s (10 min) | Calls a paid LLM. No auth required, so nothing else stands between a loop and your bill. |
| `review-write` | `POST /listings/:id/reviews` | **20** requests | 3600s (1 hr) | Authenticated and cheap, but a loop would still churn the cache and the listing's review count. |

Defined in [constants.js:70-77](../src/config/constants.js#L70-L77) and attached
in [listing.routes.js](../src/routes/listing.routes.js#L27):

```js
router.post("/:id/review-summary", rateLimit(RATE_LIMIT.REVIEW_SUMMARY), validate(...), handler);
```

### 7.2 The algorithm: fixed-window counter

Two Redis commands, and that's the whole thing:

```js
const key = keys.rateLimit(bucket, req.ip);      // abnb:v1:rl:summary:203.0.113.9

hits = await client.incr(key);                   // 1. count this request
if (hits === 1) await client.expire(key, windowSeconds);   // 2. start the clock

if (hits > max) return next(new ApiError(429, "Too many requests..."));
return next();
```

`INCR` on a key that doesn't exist creates it at `1` — so there's no separate
"first request" branch, no initialisation, and no race between two simultaneous
first requests.

A concrete run against `summary` (limit 10 / 600s):

| Time | Request | `INCR` returns | Also runs | Verdict |
| --- | --- | --- | --- | --- |
| 0s | 1st | `1` | `EXPIRE key 600` | ✅ pass |
| 2s | 2nd | `2` | — | ✅ pass |
| … | … | … | — | ✅ pass |
| 40s | 10th | `10` | — | ✅ pass (10 is not > 10) |
| 41s | 11th | `11` | — | ❌ **429** |
| 45s | 12th | `12` | — | ❌ 429 |
| 600s | — | *key auto-deleted by Redis* | | |
| 601s | 13th | `1` | `EXPIRE key 600` | ✅ pass |

The counter **deletes itself** when the window ends. There is no cleanup job, no
cron, no growing table — which is exactly why Redis is the right tool for this.

### 7.3 Why `EXPIRE` only when `hits === 1`

This is the subtle line, and getting it wrong disables the limiter without any
error appearing anywhere.

```js
if (hits === 1) await client.expire(key, windowSeconds);
```

If you called `EXPIRE` on **every** request, each request would push the
expiry 600 seconds into the future. A client sending one request every 599
seconds would keep resetting the clock forever — the window would never end, the
counter would never reset, and it would eventually 429 permanently. Meanwhile a
client sending steady traffic would keep the key alive indefinitely.

Setting the expiry only at creation means the window is anchored to the **first**
request in it and ends 600 seconds later, no matter what happens in between.

### 7.4 Who is "one client": `req.ip`

```js
const key = keys.rateLimit(bucket, req.ip);
```

This depends on [app.js:25](../src/app.js#L25):

```js
app.set("trust proxy", 1);
```

Platforms like Render and Railway terminate TLS in front of your app, so the
socket Express sees comes from the *proxy*, not the visitor. Without
`trust proxy`, `req.ip` would be the proxy's address **for every single
visitor** — meaning all users share one counter, and the first person to send 10
requests locks out the entire internet.

`1` trusts exactly one hop. Trusting *all* hops would be the opposite bug:
clients could spoof `X-Forwarded-For` themselves and get a fresh counter per
request, bypassing the limit entirely.

### 7.5 What the client sees

`next(new ApiError(429, ...))` routes into the central error handler, which emits
the standard envelope:

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json

{ "success": false, "message": "Too many requests. Please wait a little before trying again.", "errors": [] }
```

No `Retry-After` or `X-RateLimit-*` headers are sent — see section 10.

### 7.6 Fail-open, in two places

```js
if (!isReady()) return next();            // Redis off or disconnected
...
} catch (err) {
  logger.warn(`Rate limit check failed (${key}): ${err.message}`);
  return next();                          // command failed mid-flight
}
```

**No Redis means no limiting.** That's a deliberate trade, and the code says so:
blocking every request when the cache is down would take a *working* endpoint
offline to protect a budget. If your LLM bill matters more than availability,
change both `next()` calls to `next(new ApiError(503, ...))` — the decision is
confined to this file.

### 7.7 Misconfiguration fails at startup, not at runtime

```js
if (!bucket || !Number.isFinite(windowSeconds) || !Number.isFinite(max)) {
  throw new Error(`rateLimit misconfigured: ...`);
}
```

This runs when the route file is loaded, not per request. Without it, a typo like
`{ BUCKET: "summary", WINDOW_SECONDS: 600, MAXX: 10 }` would leave `max`
`undefined`, make every `hits > undefined` comparison `false`, and **silently
disable the limiter** — a hole that nothing would surface until the invoice
arrived.

### 7.8 The known trade-off: boundary bursts

A fixed window resets on the clock rather than sliding, so a burst straddling a
boundary can land up to **2× the limit**:

```
09:50:00  window A opens
09:59:59  10 requests  →  counter = 10, all pass
10:00:00  window A expires, key deleted
10:00:01  10 requests  →  counter = 1..10, all pass
          → 20 requests in 2 seconds against a "10 per 10 minutes" limit
```

For protecting a metered LLM quota this is acceptable — 20 calls is not a
disaster, and sustained abuse is still capped at 10 per window. If it ever isn't
acceptable, the fix is a sorted-set sliding window (`ZADD` a timestamp per
request, `ZREMRANGEBYSCORE` the ones outside the window, `ZCARD` to count), and
it is a change confined to this one file — nothing else knows how the counting
works.

---

## 8. What happens when Redis goes away

Kill Redis while the API is running and here is the complete behaviour change:

| Feature | Redis up | Redis down / not configured |
| --- | --- | --- |
| `GET /listings/:id` | unaffected | unaffected |
| Summary read (L1) | ~1ms cache hit | miss → L2 PostgreSQL (2 queries) |
| Summary freshness | counter-driven invalidation | L2 counts reviews itself — still correct |
| New review → invalidate | `INCR`, delete at threshold | no-op, logged; L2 notices on its own |
| Cross-server single-flight | one LLM call per cluster | `DEGRADED` → possible duplicate calls |
| In-process dedup (L0) | works | works (it's pure JS) |
| Rate limiting | enforced | **not enforced** — all requests pass |
| `/api/v1/health` → `cache` | `"connected"` | `"unavailable"` or `"disabled"` |
| HTTP errors caused | none | none |

The health endpoint reports **three** states, not two
([health.controller.js:12](../src/controllers/health.controller.js#L12)) — an API
deliberately run without Redis (`"disabled"`) and one whose Redis has fallen over
(`"unavailable"`) behave identically but mean very different things on a
dashboard.

---

## 9. Reference

### Environment variables

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `REDIS_URL` | ❌ | `""` (disabled) | `redis://…` plain, `rediss://…` TLS |
| `REDIS_KEY_PREFIX` | ❌ | `abnb` | Namespaces every key; lets one instance host dev + prod |

### Tunable constants — [src/config/constants.js](../src/config/constants.js)

| Constant | Value | Effect of changing it |
| --- | --- | --- |
| `CACHE.VERSION` | `"v1"` | Bump to retire every **Redis** key instantly (do this when the cached shape changes). Note it does not touch `listings.review_summary` — after a prompt change, also clear that column |
| `CACHE.SUMMARY_TTL_SECONDS` | 7 days | How long a summary stays in Redis. Expiry costs one `COUNT` at L2, not a regeneration — it bounds memory, not content |
| `CACHE.SUMMARY_LOCK_TTL_MS` | 30,000 | Must stay **>** `LLM_TIMEOUT_MS` |
| `CACHE.SUMMARY_WAIT_TIMEOUT_MS` | 25,000 | Must stay **<** the lock TTL |
| `CACHE.SUMMARY_WAIT_INTERVAL_MS` | 250 | Poll frequency while waiting for another server |
| `REVIEW_SUMMARY.INVALIDATE_AFTER_NEW_REVIEWS` | 2 | The only invalidation rule. `1` = regenerate on every review (max freshness, max cost); higher = staler and cheaper |
| `RATE_LIMIT.REVIEW_SUMMARY` | 10 / 600s | Per-IP budget for LLM calls |
| `RATE_LIMIT.CREATE_REVIEW` | 20 / 3600s | Per-IP budget for review writes |

### Inspecting a running cache

```bash
# everything this app owns
redis-cli --scan --pattern 'abnb:v1:*'

# the cached summary and its remaining life (seconds)
redis-cli GET 'abnb:v1:listing:mirashya-ug10:review-summary'
redis-cli TTL 'abnb:v1:listing:mirashya-ug10:review-summary'

# how many reviews have arrived since it was generated (0/absent .. 1)
redis-cli GET 'abnb:v1:listing:mirashya-ug10:reviews-since'

# is anyone generating right now?
redis-cli GET 'abnb:v1:lock:review-summary:mirashya-ug10'

# someone's rate-limit counter and how long until it resets
redis-cli GET  'abnb:v1:rl:summary:203.0.113.9'
redis-cli TTL  'abnb:v1:rl:summary:203.0.113.9'

# watch every command the app issues, live
redis-cli MONITOR
```

### Proving the cache works

```bash
# 1st call — watch for [LLM] CALLING MODEL in the server log
curl -sX POST localhost:4000/api/v1/listings/mirashya-ug10/review-summary | jq .data.source
# → "llm"

# 2nd call — no LLM, no DB
curl -sX POST localhost:4000/api/v1/listings/mirashya-ug10/review-summary | jq .data.source
# → "redis"

# force a regeneration
curl -sX POST 'localhost:4000/api/v1/listings/mirashya-ug10/review-summary?refresh=true' | jq .data.source
# → "llm"

# prove the limiter (11th call in 10 minutes)
for i in $(seq 1 11); do
  curl -so /dev/null -w '%{http_code}\n' -X POST localhost:4000/api/v1/listings/mirashya-ug10/review-summary
done
# → 200 ×10, then 429
```

---

## 10. Caveats and known gaps

Honest list of things that are true of the current code.

1. **Nothing expires a summary on time.** Since age was removed from the L2
   check, a listing that stops receiving reviews keeps its current summary
   forever — L1's TTL fires, L2 counts zero new reviews, and refills L1 with the
   same text. That is the intended policy (identical input, identical output),
   but it means a changed prompt or a switched model reaches existing listings
   only via `?refresh=true` or `UPDATE listings SET review_summary = NULL`.
   There is no timer that would eventually do it for you.

2. **Deletions don't invalidate.** L2 asks "how many reviews are newer than the
   summary", which by construction only sees additions. Nothing in the API
   deletes reviews today, so this is theoretical — but if a delete endpoint is
   ever added, a shrinking listing would keep its summary until someone forces a
   refresh. (The original `Math.abs(reviewCount - …)` comparison did notice
   deletions, but was broken in a much worse way: both operands were clamped at
   `MAX_REVIEWS = 50`, so past 50 reviews the drift was permanently 0 and the
   stored summary could never be marked stale at all.)

3. **Fixed-window bursts** — up to 2× the limit across a window boundary
   (section 7.8).

4. **No rate-limit headers.** A 429 carries no `Retry-After` or `X-RateLimit-*`,
   so clients can't back off intelligently. Both values are already known at that
   point in the middleware (`max`, `hits`, and a `TTL` call would give the
   reset), so adding them is a few lines.

5. **The limiter counts before validation.**
   `rateLimit(...)` is mounted *before* `validate(...)` on the route, so a
   malformed request that 400s still consumes a slot. That's the safer ordering
   (validation isn't free either), just worth knowing when debugging.

6. **`waitForFill` holds a request open for up to 25 seconds.** A loser of the
   lock race occupies a connection while polling. Fine at this scale; under heavy
   contention you'd want a shorter wait or a 202-style "generating" response.

7. **A `reviews-since` counter can linger.** It's created by `INCR` with no
   expiry of its own, and is only removed when it hits the threshold or when a
   summary is written. A listing that receives exactly one review and then never
   another keeps a single tiny integer key indefinitely. Harmless, but it is the
   one key in the design without a TTL.

8. **Degraded mode can duplicate LLM calls.** If Redis drops out at the moment
   several servers need the same summary, the lock returns `DEGRADED` and each
   proceeds unguarded. This is the intended trade — a duplicate paragraph costs
   money; no paragraph costs the feature.
