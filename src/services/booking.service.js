const Listing = require("../models/listing.model");
const Reservation = require("../models/reservation.model");
const BlockedDate = require("../models/blockedDate.model");
const ApiError = require("../utils/apiError");
const { HTTP_STATUS } = require("../config/constants");

/**
 * Availability, pricing and reservation booking.
 *
 * All date arithmetic is done in UTC on `YYYY-MM-DD` strings so a server in
 * any timezone computes the same night count — `new Date("2026-10-18")` parses
 * as UTC midnight, while `new Date(2026, 9, 18)` would be local midnight.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const parseDay = (iso) => Date.parse(`${iso}T00:00:00.000Z`);
const todayIso = () => new Date().toISOString().slice(0, 10);
const nightsBetween = (checkIn, checkOut) =>
  Math.round((parseDay(checkOut) - parseDay(checkIn)) / DAY_MS);

/** Money is carried as NUMERIC in PG; round to paise so totals stay exact. */
const money = (n) => Math.round(n * 100) / 100;

async function requireListing(id) {
  const listing = await Listing.findById(id);
  if (!listing) throw new ApiError(HTTP_STATUS.NOT_FOUND, `Listing not found: ${id}`);
  return listing;
}

/**
 * The calendar needs to grey out days without asking per-day. It gets the
 * bookable window plus the ranges punched out of it: host blocks and confirmed
 * stays. Booked ranges are half-open (`until` is the checkout day, still
 * bookable as someone else's check-in); blocked ranges are inclusive.
 */
async function  getAvailability(id) {
  const listing = await requireListing(id);
  const from = todayIso();

  const [blocked, booked] = await Promise.all([
    BlockedDate.findByListingId(id, from),
    Reservation.findBookedRanges(id, from),
  ]);

  return {
    listingId: id,
    // Never bookable before today, whatever the listing says.
    bookableFrom: listing.bookableFrom && listing.bookableFrom > from ? listing.bookableFrom : from,
    bookableUntil: listing.bookableUntil,
    maxGuests: listing.maxGuests,
    minNights: 1,
    blockedRanges: blocked,
    bookedRanges: booked,
  };
}

/** Priced breakdown for a stay. Pure given the listing — no writes, no locks. */
function priceStay(listing, { checkIn, checkOut, guests }) {
  const nights = nightsBetween(checkIn, checkOut);
  const subtotal = money(listing.nightlyPrice * nights);
  const cleaning = money(listing.cleaningFee);
  const serviceFee = money(subtotal * listing.serviceFeeRate);
  const taxes = money((subtotal + cleaning + serviceFee) * listing.taxRate);

  return {
    listingId: listing.id,
    checkIn,
    checkOut,
    guests,
    nights,
    nightlyPrice: listing.nightlyPrice,
    subtotal,
    cleaning,
    serviceFee,
    taxes,
    total: money(subtotal + cleaning + serviceFee + taxes),
    currency: "INR",
  };
}

/**
 * Everything that must hold before money changes hands. Runs for both the
 * quote (so the UI can explain *why* dates are refused) and the booking.
 */
async function assertBookable(listing, { checkIn, checkOut, guests }) {
  if (nightsBetween(checkIn, checkOut) < 1) {
    throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Checkout must be after check-in");
  }
  if (checkIn < todayIso()) {
    throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Check-in date is in the past");
  }
  if (guests > listing.maxGuests) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `This place allows at most ${listing.maxGuests} guests`
    );
  }
  if (listing.bookableFrom && checkIn < listing.bookableFrom) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `This place isn't bookable before ${listing.bookableFrom}`
    );
  }
  // Last night is the day before checkout, so checkOut may equal the boundary.
  if (listing.bookableUntil && checkOut > listing.bookableUntil) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `This place isn't bookable after ${listing.bookableUntil}`
    );
  }

  const [blocked, booked] = await Promise.all([
    BlockedDate.findConflicting(listing.id, checkIn, checkOut),
    Reservation.findOverlapping(listing.id, checkIn, checkOut),
  ]);

  if (blocked.length > 0) {
    throw new ApiError(HTTP_STATUS.CONFLICT, "Those dates are unavailable", [
      { field: "checkIn", message: `Blocked: ${blocked[0].from} → ${blocked[0].until}` },
    ]);
  }
  if (booked.length > 0) {
    throw new ApiError(HTTP_STATUS.CONFLICT, "Those dates are already booked", [
      { field: "checkIn", message: `Booked: ${booked[0].checkIn} → ${booked[0].checkOut}` },
    ]);
  }
}

/** A quote the UI can render. Rejects unbookable dates rather than pricing them. */
async function getQuote(id, params) {
  const listing = await requireListing(id);
  await assertBookable(listing, params);
  return { quote: priceStay(listing, params) };
}

/**
 * Books a stay. The client sends dates and guests only — the total is always
 * recomputed here, so a tampered price in the request body is ignored.
 */
async function createReservation(id, userId, params) {
  const listing = await requireListing(id);
  await assertBookable(listing, params);

  const quote = priceStay(listing, params);
  const reservation = await Reservation.createChecked(
    { listingId: id, userId, quote, guests: params.guests },
    () => {
      // Lost the race against a concurrent booking for the same dates.
      throw new ApiError(HTTP_STATUS.CONFLICT, "Those dates were just booked");
    }
  );

  return { reservation, listing: { id: listing.id, title: listing.title } };
}

async function listReservations(userId) {
  return { reservations: await Reservation.findByUserId(userId) };
}

async function getReservation(reservationId, userId) {
  const reservation = await Reservation.findById(reservationId);
  if (!reservation) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, `Reservation not found: ${reservationId}`);
  }
  // 404 rather than 403: don't confirm that someone else's reservation exists.
  if (reservation.userId !== userId) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, `Reservation not found: ${reservationId}`);
  }
  return { reservation };
}

async function cancelReservation(reservationId, userId) {
  await getReservation(reservationId, userId);
  const reservation = await Reservation.cancel(reservationId, userId);
  if (!reservation) {
    throw new ApiError(HTTP_STATUS.CONFLICT, "Reservation is already cancelled");
  }
  return { reservation };
}

module.exports = {
  getAvailability,
  getQuote,
  createReservation,
  listReservations,
  getReservation,
  cancelReservation,
};
