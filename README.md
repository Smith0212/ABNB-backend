# ABNB Backend

Standalone Node.js/Express REST API for the ABNB frontend (and future mobile
clients). PostgreSQL via plain `pg` (no ORM), Joi validation, JWT auth,
consistent response envelope, central error handling.

## Run

```bash
npm install
cp .env.example .env    # then fill in DB credentials + JWT secret
npm run db:init         # runs sql/*.sql + seeds the example listing
npm run dev             # nodemon → http://localhost:4000/api/v1
```

## Endpoints

| Method | Path                                 | Auth   | Description                              |
| ------ | ------------------------------------ | ------ | ---------------------------------------- |
| GET    | `/api/v1/health`                     | —      | server + database status                 |
| POST   | `/api/v1/auth/register`              | —      | create an account, returns a JWT         |
| POST   | `/api/v1/auth/login`                 | —      | sign in, returns a JWT                   |
| GET    | `/api/v1/auth/me`                    | Bearer | the signed-in user                       |
| GET    | `/api/v1/listings`                   | —      | listing summaries                        |
| GET    | `/api/v1/listings/:id`               | —      | full listing document + flat photo index |
| GET    | `/api/v1/listings/:id/reviews`       | —      | reviews + rating aggregates (paginated)  |
| GET    | `/api/v1/listings/:id/availability`  | —      | bookable window, host blocks, booked days|
| GET    | `/api/v1/listings/:id/quote`         | —      | priced breakdown for a stay              |
| POST   | `/api/v1/listings/:id/reservations`  | Bearer | book a stay                              |
| GET    | `/api/v1/reservations`               | Bearer | the signed-in user's reservations        |
| GET    | `/api/v1/reservations/:id`           | Bearer | one reservation                          |
| DELETE | `/api/v1/reservations/:id`           | Bearer | cancel a reservation                     |
| POST   | `/api/v1/listings`                   | Bearer | create listing (example protected route) |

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

`POST /listings/:id/reservations` takes dates and guests only: the total is
always recomputed server-side from the listing's `nightly_price`, so a price
in the request body is ignored. Conflicts are re-checked inside the insert
transaction (with the listing row locked), so two concurrent bookings for the
same dates cannot both succeed — the loser gets a `409`.

### Auth

`npm run db:init` seeds a demo account: `guest@example.com` / `password123`.
Passwords are hashed with Node's built-in `scrypt` (see `utils/password.js`),
so there is no native bcrypt dependency.

```bash
curl -X POST http://localhost:4000/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"guest@example.com","password":"password123"}'
```

Browsers may only call the API from an origin listed in `CORS_ORIGINS`
(defaults to `http://localhost:3000`).

## Adding a new resource

Replicate the `listing` example through each layer:

1. `sql/00X_*.sql` — table definition (re-run `npm run db:init`)
2. `src/models/<entity>.model.js` — parameterized SQL functions on the pool
3. `src/validations/<resource>.validation.js` — Joi schemas per action
4. `src/services/<resource>.service.js` — only if logic outgrows the controller
5. `src/controllers/<resource>.controller.js` — thin, asyncHandler-wrapped
6. `src/routes/<resource>.routes.js` — mount in `src/routes/index.js`

Conventions: all routes under `/api/v1`; parameterized queries only
(`$1, $2, …`); controllers never contain SQL; errors thrown as `ApiError`
reach the central handler; `authenticate` middleware guards protected routes
and attaches `req.user`.
