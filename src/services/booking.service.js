const Listing = require("../models/listing.model");
const Booking = require("../models/booking.model");
const Availability = require("../models/availability.model");
const ApiError = require("../utils/apiError");
const { HTTP_STATUS } = require("../config/constants");
const CODES = require("../config/errorCodes");

/**
 * Availability, pricing and booking.
 *
 * All date arithmetic is done in UTC on `YYYY-MM-DD` strings so a server in any
 * timezone computes the same night count — `new Date("2026-10-18")` parses as
 * UTC midnight, while `new Date(2026, 9, 18)` would be local midnight.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const parseDay = (iso) => Date.parse(`${iso}T00:00:00.000Z`);
const todayIso = () => new Date().toISOString().slice(0, 10);
const nightsBetween = (checkIn, checkOut) =>
  Math.round((parseDay(checkOut) - parseDay(checkIn)) / DAY_MS);
const addDays = (iso, days) =>
  new Date(parseDay(iso) + days * DAY_MS).toISOString().slice(0, 10);

/** Money is carried as NUMERIC in PostgreSQL; round to paise so totals stay exact. */
const money = (n) => Math.round(n * 100) / 100;

async function requireListing(identifier) {
  const listing = await Listing.findByIdentifier(identifier);
  if (!listing) {
    throw new ApiError(
      HTTP_STATUS.NOT_FOUND,
      `Listing not found: ${identifier}`,
      CODES.NOT_FOUND
    );
  }
  return listing;
}

/**
 * The one pricing function. Pure given the listing — no writes, no locks.
 *
 * Quote and create both call this and nothing else computes a total, which is
 * what guarantees the price shown on the card is the price charged on reserve.
 * The result is then frozen onto the booking row: a later price change must
 * never alter a booking somebody already made.
 */
function priceStay(listing, { checkIn, checkOut }) {
  const nights = nightsBetween(checkIn, checkOut);
  const subtotal = money(listing.nightlyPrice * nights);
  const cleaning = money(listing.cleaningFee);
  const serviceFee = money(subtotal * listing.serviceFeeRate);
  const taxes = money((subtotal + cleaning + serviceFee) * listing.taxRate);

  return {
    nights,
    nightlyPrice: listing.nightlyPrice,
    subtotal,
    cleaning,
    serviceFee,
    taxes,
    total: money(subtotal + cleaning + serviceFee + taxes),
    currency: listing.currency ?? "INR",
  };
}

const occupancy = ({ adults = 1, children = 0 }) => adults + children;

/**
 * Everything that must hold before money changes hands. Runs for both the quote
 * (so the UI can explain *why* dates are refused) and the booking.
 */
async function assertBookable(listing, params) {
  const { checkIn, checkOut } = params;
  const nights = nightsBetween(checkIn, checkOut);

  if (nights < 1) {
    throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Checkout must be after check-in", [
      { field: "checkOut", message: "Choose a date after check-in" },
    ]);
  }
  if (checkIn < todayIso()) {
    throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Check-in date is in the past", [
      { field: "checkIn", message: "Choose a date from today onward" },
    ]);
  }
  if (nights < listing.minimumNights) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `This place has a ${listing.minimumNights}-night minimum`,
      [{ field: "checkOut", message: `Stay at least ${listing.minimumNights} nights` }]
    );
  }
  if (nights > listing.maximumNights) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `This place can be booked for at most ${listing.maximumNights} nights`,
      [{ field: "checkOut", message: `Stay at most ${listing.maximumNights} nights` }]
    );
  }

  /**
   * Infants and pets are recorded but excluded from occupancy, matching
   * the reference behaviour — a cot does not consume a bed.
   */
  const guests = occupancy(params);
  if (guests > listing.maxGuests) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `This place allows at most ${listing.maxGuests} guests`,
      [{ field: "adults", message: `Up to ${listing.maxGuests} guests, not counting infants` }]
    );
  }

  if (listing.bookableFrom && checkIn < listing.bookableFrom) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `This place isn't bookable before ${listing.bookableFrom}`,
      [{ field: "checkIn", message: `Available from ${listing.bookableFrom}` }]
    );
  }
  // Last night is the day before checkout, so checkOut may equal the boundary.
  if (listing.bookableUntil && checkOut > listing.bookableUntil) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `This place isn't bookable after ${listing.bookableUntil}`,
      [{ field: "checkOut", message: `Available until ${listing.bookableUntil}` }]
    );
  }

  // Bookings and host blocks, with the inclusive/exclusive conversion handled
  // once in models/availability.model.
  const available = await Availability.isRangeAvailable(listing._id, checkIn, checkOut);
  if (!available) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Those dates are unavailable",
      [{ field: "checkIn", message: "Some of those nights are already taken" }],
      CODES.UNAVAILABLE_DATES
    );
  }
}

/**
 * A quote the UI can render. Public — the booking card prices a stay before the
 * guest has signed in, and forcing a sign-in to see a total is how you lose the
 * guest.
 */
async function getQuote(identifier, params) {
  const listing = await requireListing(identifier);
  await assertBookable(listing, params);

  const breakdown = priceStay(listing, params);
  return {
    listingId: listing.id,
    slug: listing.slug,
    checkIn: params.checkIn,
    checkOut: params.checkOut,
    guests: occupancy(params),
    adults: params.adults ?? 1,
    children: params.children ?? 0,
    infants: params.infants ?? 0,
    pets: params.pets ?? 0,
    isAvailable: true,
    /**
     * The day before check-in, as a concrete date. "Free cancellation for 48
     * hours" leaves the guest doing arithmetic; a date they can read off the
     * card does not.
     */
    freeCancellationUntil: addDays(params.checkIn, -1),
    breakdown,
    // Flattened alongside the breakdown so existing callers reading
    // `quote.total` keep working.
    ...breakdown,
  };
}

/**
 * Books a stay.
 *
 * The client sends dates and guests only — the total is always recomputed here,
 * so a tampered price in the request body is ignored. The availability re-check
 * and the INSERT share one transaction (see models/booking.model), which is
 * what makes two guests racing for the same dates resolve to exactly one winner.
 */
async function createBooking(identifier, userId, params) {
  const listing = await requireListing(identifier);
  await assertBookable(listing, params);

  const breakdown = priceStay(listing, params);
  const booking = await Booking.createChecked({
    listingId: listing._id,
    userId,
    checkIn: params.checkIn,
    checkOut: params.checkOut,
    adults: params.adults ?? 1,
    children: params.children ?? 0,
    infants: params.infants ?? 0,
    pets: params.pets ?? 0,
    messageToHost: params.messageToHost ?? null,
    breakdown,
  });

  if (!booking) {
    // Lost the race against a concurrent booking for the same dates.
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Those dates were just booked",
      [{ field: "checkIn", message: "Someone booked these nights a moment ago" }],
      CODES.UNAVAILABLE_DATES
    );
  }

  return {
    booking,
    listing: { id: listing.id, slug: listing.slug, title: listing.title },
  };
}

async function listBookings(userId, { page, limit }) {
  const { total, bookings } = await Booking.findByUserId(userId, {
    limit,
    offset: (page - 1) * limit,
  });
  return { data: { bookings }, meta: { page, limit, total } };
}

async function getBooking(uuid, userId) {
  const booking = await Booking.findByUuid(uuid, userId);
  // 404 rather than 403: don't confirm that someone else's booking exists.
  // A 403 tells an attacker the id was real, which is how ids get enumerated.
  if (!booking) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Booking not found", CODES.NOT_FOUND);
  }
  return { booking };
}

/**
 * Cancelling frees the dates: the partial index behind every availability check
 * is predicated on the active statuses, so the nights become bookable again the
 * moment the status changes.
 */
async function cancelBooking(uuid, userId) {
  const existing = await Booking.findByUuid(uuid, userId);
  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Booking not found", CODES.NOT_FOUND);
  }

  const cancelled = await Booking.cancel(uuid, userId);
  if (!cancelled) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      existing.status === "cancelled"
        ? "This booking is already cancelled"
        : "This booking can no longer be cancelled"
    );
  }
  return { booking: cancelled };
}

module.exports = {
  priceStay,
  getQuote,
  createBooking,
  listBookings,
  getBooking,
  cancelBooking,
};
