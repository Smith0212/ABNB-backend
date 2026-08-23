# ABNB Backend

Standalone Node.js/Express REST API for the ABNB frontend (and future mobile
clients). PostgreSQL via plain `pg` (no ORM), Joi validation, JWT auth,
consistent response envelope, central error handling.

## Run

```bash
npm install
cp .env.example .env    # then fill in DB credentials + JWT secret
npm run db:init         # DESTRUCTIVE: drops everything, applies the schema, seeds
npm run dev             # nodemon → http://localhost:4000/api/v1
```

`REDIS_URL` is optional — see [Review summary cache](#review-summary-cache).
An existing database can take the files in `sql/schema/` on their own; each is
additive and re-runnable, so it needs no drop-and-reseed.

## Endpoints

| Method | Path                                 | Auth   | Description                              |
| ------ | ------------------------------------ | ------ | ---------------------------------------- |
| GET    | `/api/v1/health`                     | —      | server + database status                 |
| POST   | `/api/v1/auth/signup`                | —      | create an account, returns a token pair  |
| POST   | `/api/v1/auth/signin`                | —      | sign in, returns a token pair            |
| GET    | `/api/v1/auth/me`                    | Bearer | the signed-in user                       |
| GET    | `/api/v1/listings`                   | —      | listing summaries                        |
| GET    | `/api/v1/listings/:id`               | —      | full listing document + flat photo index |
| GET    | `/api/v1/listings/:id/reviews`       | —      | reviews + rating aggregates (paginated)  |
| POST   | `/api/v1/listings/:id/reviews`       | Bearer | publish a review (one per guest)         |
| POST   | `/api/v1/listings/:id/review-summary`| —      | AI summary of the latest reviews         |
| GET    | `/api/v1/listings/:id/availability`  | —      | bookable window, host blocks, booked days|
| GET    | `/api/v1/listings/:id/quote`         | —      | priced breakdown for a stay              |
| POST   | `/api/v1/listings/:id/bookings`      | Bearer | book a stay                              |
| GET    | `/api/v1/bookings`                   | Bearer | the signed-in user's bookings            |
| GET    | `/api/v1/bookings/:uuid`             | Bearer | one booking                              |
| PATCH  | `/api/v1/bookings/:uuid/cancel`      | Bearer | cancel a booking                         |
| POST   | `/api/v1/saves`                      | Bearer | add/remove a listing from the wishlist   |
| GET    | `/api/v1/saves`                      | Bearer | the wishlist                             |
| GET    | `/api/v1/reports/reasons`            | —      | the report reason catalogue              |
| POST   | `/api/v1/reports`                    | —      | report a listing (auth optional)         |
| DELETE | `/api/v1/reviews/:uuid`              | Bearer | remove your own review                   |

Every response uses the same envelope:

```json
{ "success": true,  "message": "...", "data": { } }
{ "success": false, "message": "...", "errors": [ ] }
```

### Query parameters

- `GET /listings/:id/reviews` — `page`, `limit` (≤50), `sort`
  (`recent` | `oldest` | `highest` | `lowest`), `mention` (a review chip
  label such as `Cleanliness`; filters to reviews whose body mentions it).
- `GET /listings/:id/quote` — `checkIn`, `checkOut` (`YYYY-MM-DD`), `guests`.
  Rejects past, blocked, booked and out-of-window dates rather than pricing
  them, so the UI can explain *why* a stay isn't available.

### Booking rules

A stay occupies the half-open interval `[checkIn, checkOut)` — the checkout
day is free for the next guest. Host blocks (`listing_blocked_dates`) are
inclusive of both ends.

`POST /listings/:id/bookings` takes dates and guests only: the total is
always recomputed server-side from the listing's `nightly_price`, so a price
in the request body is ignored. Conflicts are re-checked inside the insert
transaction (with the listing row locked), so two concurrent bookings for the
same dates cannot both succeed — the loser gets a `409`.

### Review summary cache

`POST /listings/:id/review-summary` sends the listing's most recent reviews to
a hosted LLM and returns a short paragraph. The call is slow and metered, so
the result is served from the cheapest source that still holds a good one:

| Tier | Where | Cost of a hit |
| ---- | ----- | ------------- |
| L0 | an in-process promise | dedups two clicks on one instance |
| L1 | Redis | one `GET`, **zero** PostgreSQL queries |
| L2 | `listings.review_summary` | two queries; refills L1 on the way out |
| L3 | the model | seconds, and money |

The response carries `source` (`redis` \| `postgres` \| `llm`) so you can see
which tier answered, and `cached`.

New reviews are the only thing that invalidates a summary — not age. The text
is a function of the reviews, so with no new ones a regeneration would pay the
model to reproduce the paragraph it already has.

The L1 read path never checks anything: `POST /listings/:id/reviews` announces
itself instead, bumping a counter in Redis, and once
`REVIEW_SUMMARY.INVALIDATE_AFTER_NEW_REVIEWS` (2) have arrived the cached
summary is dropped so the next request regenerates it. L2 has nobody telling it
anything, so it asks — one indexed `COUNT` of the reviews written after its
summary was, against the same threshold. Redis' 7-day TTL is a memory bound, not
a freshness rule: when it fires, L2 usually just counts, finds nothing new, and
refills Redis with the same document.

Lower the threshold to 1 to regenerate on every review, at proportionally more
cost. To retire summaries after a prompt change, clear the column
(`UPDATE listings SET review_summary = NULL`) — bumping `CACHE.VERSION` only
clears Redis.

Only one instance calls the model for a given listing at a time: the winner
takes a Redis lock (`SET … NX`), and anyone who loses waits for the winner's
result to appear rather than paying for a duplicate.

**Redis is optional.** With `REDIS_URL` unset — or set but unreachable — every
cache call reads as a miss, summaries are served from `listings.review_summary`
as before, and the rate limiter passes everything through. `/health` reports
`cache` as `connected`, `unavailable` or `disabled` to tell those apart.

Full walkthrough of the Redis layer — the connection, the fail-open wrapper, the
keyspace, the four cache tiers, the distributed lock and the rate limiter — in
[docs/REDIS.md](docs/REDIS.md).

### Auth

`npm run db:init` seeds a demo account: `guest@example.com` / `password123`.
Passwords are hashed with bcrypt at cost 10 (see `utils/password.js`),
so there is no native bcrypt dependency.

```bash
curl -X POST http://localhost:4000/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"guest@example.com","password":"password123"}'
```

Browsers may only call the API from an origin listed in `CORS_ORIGINS`
(defaults to `http://localhost:3000`).

## Database

```
sql/
├── schema/          the schema, in dependency order. Every file is idempotent
│   ├── 001_identity.sql          users · user_sessions · otp_codes
│   ├── 002_hosts_listings.sql    hosts · co-hosts · listings
│   ├── 003_listing_content.sql   photos · amenities · highlights · policies
│   ├── 004_bookings.sql          bookings · blocked dates · overlap constraint
│   ├── 005_reviews.sql           reviews
│   └── 006_saves_reports.sql     wishlist · report reasons · reports
├── catalogue/       the seed data and the writers that insert it
│   ├── data.json         the hand-authored listing
│   ├── listings.js       23 variants built from it
│   ├── amenities.js      the shared amenity catalogue
│   ├── adapter.js        nested document → normalised rows
│   ├── writers.js        every INSERT, in one place
│   └── index.js          orchestration, shared by init and seed
├── lib/
│   ├── drop.sql          wipes the schema (used only by db:init)
│   ├── reconcile.sql     re-derives the cached review aggregates
│   └── runner.js         applies schema/*.sql in filename order
└── legacy/          the pre-normalisation migration chain, kept for reference
```

Three commands, and the difference between them matters:

| Command | Effect | Safe on a database with real data? |
| --- | --- | --- |
| `npm run db:migrate` | Applies `schema/*.sql`, then reconciles aggregates | **Yes** — every file is idempotent and seeds nothing |
| `npm run db:seed` | Adds any catalogue listing whose slug is missing | **Yes** — existing rows are never updated |
| `npm run db:init` | Drops every table, reapplies, reseeds | **No. It destroys everything.** |

The destruction lives in one clearly-named file (`lib/drop.sql`) invoked by one
clearly destructive command. The previous layout opened `001_schema.sql` with
`DROP TABLE … CASCADE`, so "apply the schema" and "delete everything" were the
same act and only the calling script knew the difference.

**Why the schema is normalised.** The listing document used to live in a dozen
JSONB columns. That was defensible for one listing and stopped being defensible
at twenty-four: the same fifty amenities were copied into every row, and "show
me places with a pool" was not an expressible query. See ARCHITECTURE.md §5.

## Adding a new resource

Replicate the `listing` example through each layer:

1. `sql/schema/00X_*.sql` — table definition (`npm run db:migrate`, or `db:init` to rebuild)
2. `src/models/<entity>.model.js` — parameterized SQL functions on the pool
3. `src/validations/<resource>.validation.js` — Joi schemas per action
4. `src/services/<resource>.service.js` — only if logic outgrows the controller
5. `src/controllers/<resource>.controller.js` — thin, asyncHandler-wrapped
6. `src/routes/<resource>.routes.js` — mount in `src/routes/index.js`

Conventions: all routes under `/api/v1`; parameterized queries only
(`$1, $2, …`); controllers never contain SQL; errors thrown as `ApiError`
reach the central handler; `authenticate` middleware guards protected routes
and attaches `req.user`.
