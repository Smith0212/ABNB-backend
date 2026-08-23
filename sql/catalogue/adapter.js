/**
 * The seed catalogue, in the shape the normalised schema wants.
 *
 * The authored content still lives where it always did — `data.json` holds the
 * hand-written listing, `listings.js` holds the variants built from it — and
 * both still describe a listing as one nested document. This module is the
 * adapter between that and the tables: it parses the display strings into the
 * structured columns, and splits the nested arrays into child rows.
 *
 * Keeping the adapter separate from the authored data is deliberate. Rewriting
 * 24 listings into row-per-table literals would have made the content
 * unreadable and unreviewable, and the transformation is the part that benefits
 * from being written once and tested.
 */
const fs = require("fs");
const path = require("path");
const { buildAmenityCatalogue, previewSelection } = require("./amenities");

const base = JSON.parse(
  fs.readFileSync(path.join(__dirname, "data.json"), "utf8")
).listing;

/**
 * Booking defaults for the hand-authored listing. The reference page prints its
 * price as a total for 5 nights ("₹28,499 for 5 nights"), so the nightly rate is
 * that total over those nights — NUMERIC(10,2) keeps 28499/5 = 5699.80 exact.
 *
 * Fees stay zero so a 5-night quote totals exactly the ₹28,499 already shown on
 * the page; the columns exist for listings that do charge them, and the
 * generated catalogue does.
 */
const BASE_DEFAULTS = {
  cleaningFee: 0,
  serviceFeeRate: 0,
  taxRate: 0,
  bookableFrom: "2026-01-01",
  bookableUntil: "2026-11-21",
  city: "Candolim",
  region: "Goa",
  country: "India",
  latitude: 15.5144,
  longitude: 73.7625,
  currency: "INR",
  status: "published",
  isGuestFavorite: true,
  minimumNights: 1,
  maximumNights: 365,
};

/**
 * Host blocks, so the calendar has real unavailable days to grey out. Keyed by
 * slug; the base listing's two ranges sit outside the calendar's default
 * Oct–Nov 2026 view deliberately — navigate back a month or two to see them.
 */
const BLOCKED_DATES = {
  "mirashya-ug10": [
    { from: "2026-08-12", until: "2026-08-15", reason: "Owner stay" },
    { from: "2026-09-03", until: "2026-09-05", reason: "Maintenance" },
  ],
  "sandbar-loft-candolim": [{ from: "2026-10-20", until: "2026-10-24", reason: "Owner stay" }],
  "aguada-courtyard-house": [
    { from: "2026-10-08", until: "2026-10-12", reason: "Pool resurfacing" },
    { from: "2026-11-14", until: "2026-11-18", reason: "Private event" },
  ],
  "manali-pine-chalet": [{ from: "2026-10-28", until: "2026-11-04", reason: "Seasonal close" }],
  "palolem-palm-villa": [{ from: "2026-10-15", until: "2026-10-19", reason: "Owner stay" }],
  "jaipur-pink-city-riad": [{ from: "2026-11-05", until: "2026-11-09", reason: "Wedding booking" }],
  "fort-kochi-teak-house": [{ from: "2026-10-22", until: "2026-10-26", reason: "Roof repairs" }],
  "manali-solang-lodge": [{ from: "2026-11-20", until: "2026-11-30", reason: "Seasonal close" }],
  "colaba-heritage-flat": [{ from: "2026-10-09", until: "2026-10-11", reason: "Deep clean" }],
};

const DEMO_USERS = [
  { firstName: "Demo", lastName: "Guest", email: "guest@example.com", password: "password123", verified: true },
  // Signed up but never confirmed the code — the verified-gate is only
  // demonstrable if there is an account it actually turns away.
  { firstName: "Pending", lastName: "Guest", email: "unverified@example.com", password: "password123", verified: false },
];

/* ------------------------------------------------------------- string parsing */

/**
 * "3 guests · 1 bedroom · 1 bed · 1 bathroom" -> structured columns.
 *
 * These four numbers used to be stored only inside that sentence, which meant
 * "sleeps at least 4" was not an expressible query. Parsing happens once, here,
 * at seed time — and the sentence is rebuilt from the columns on the way out
 * (models/listing.model `presentation()`), so there is exactly one source of
 * truth and the page still reads the same.
 */
function parseCapacity(capacity) {
  const number = (pattern, fallback) => {
    const match = capacity.match(pattern);
    return match ? Number(match[1]) : fallback;
  };
  return {
    maxGuests: number(/([\d.]+)\s*guests?/i, 2),
    bedrooms: number(/([\d.]+)\s*bedrooms?/i, 1),
    /*
     * The negative lookahead is load-bearing. Without it `beds?` matches the
     * "bed" inside "bedrooms", so "3 bedrooms · 4 beds" reports 3 beds — the
     * bedroom count, silently, for every listing where the two differ.
     */
    beds: number(/([\d.]+)\s*beds?(?![a-z])/i, 1),
    bathrooms: number(/([\d.]+)\s*bathrooms?/i, 1),
  };
}

/** "Entire villa in Candolim, India" -> { roomType, propertyType }. */
function parseType(type) {
  const roomType = type.split(/\s+in\s+/i)[0].trim();
  // "Entire villa" -> "Villa"; "Private room in a flat" -> "Flat". What is left
  // after the occupancy word is the property itself.
  const propertyType = roomType.replace(/^(entire|private room in an?|shared room in an?)\s+/i, "");
  return {
    roomType,
    propertyType: propertyType.charAt(0).toUpperCase() + propertyType.slice(1),
  };
}

/** The "Things to know" columns, keyed to the sections the schema allows. */
const POLICY_SECTIONS = {
  "Cancellation policy": "cancellation",
  "House rules": "house_rules",
  "Safety & property": "safety_property",
};

/** The score-bar labels, keyed to the categories the schema allows. */
const BREAKDOWN_CATEGORIES = {
  Cleanliness: "cleanliness",
  Accuracy: "accuracy",
  "Check-in": "check_in",
  Communication: "communication",
  Location: "location",
  Value: "value",
};

/* ------------------------------------------------------------------ adapter */

/**
 * One authored listing document -> one normalised seed record.
 *
 * @param {object} l a document in the authored (nested) shape
 * @param {Array}  amenityCatalogue from ./amenities, so every listing points at
 *   the same catalogue rows rather than carrying its own copy
 */
function toSeedRecord(l, amenityCatalogue) {
  const capacity = parseCapacity(l.capacity);
  const { roomType, propertyType } = parseType(l.type);

  const roomGroups = l.roomCategories.map((room, position) => ({
    code: room.id,
    name: room.name,
    amenitiesSummary: room.amenities,
    position,
    images: room.images,
    thumbnail: room.thumbnail,
  }));

  return {
    slug: l.slug ?? l.id,
    title: l.title,
    headline: l.type,
    propertyType,
    roomType,

    ...capacity,
    city: l.city,
    region: l.region ?? null,
    country: l.country,
    latitude: l.latitude ?? null,
    longitude: l.longitude ?? null,

    pricePerNight: l.nightlyPrice,
    currency: l.currency ?? "INR",
    cleaningFee: l.cleaningFee ?? 0,
    serviceFeeRate: l.serviceFeeRate ?? 0,
    taxRate: l.taxRate ?? 0,

    bookableFrom: l.bookableFrom ?? null,
    bookableUntil: l.bookableUntil ?? null,
    minimumNights: l.minimumNights ?? 1,
    maximumNights: l.maximumNights ?? 365,
    // Pulled out of the house-rules prose so the availability card can print
    // them without the client parsing a sentence.
    checkInWindow: checkInFrom(l.thingsToKnow),
    checkOutTime: checkOutFrom(l.thingsToKnow),
    cancellationDate: l.cancellationDate,

    isGuestFavorite: l.isGuestFavorite ?? false,
    status: l.status ?? "published",
    description: l.description ?? "",
    neighbourhood: l.neighbourhood?.intro ?? null,
    neighbourhoodMore: l.neighbourhood?.more ?? null,

    host: {
      displayName: l.host.name,
      initials: l.host.initials ?? null,
      avatarUrl: l.host.avatar ?? null,
      yearsHosting: l.host.yearsHosting ?? null,
      // Authored as a display string with a thousands separator ("1,463");
      // the column is an integer and the model formats it back on read.
      reviewCount: Number(String(l.host.reviews ?? "0").replace(/[^\d]/g, "")),
      rating: Number(l.host.rating ?? 0),
      responseRate: l.host.responseRate ?? null,
      responseTime: l.host.responseTime ?? null,
      // `facts` is a two-item array: born-decade first, school second.
      bornDecade: l.host.facts?.[0] ?? null,
      school: l.host.facts?.[1] ?? null,
      isSuperhost: Number(l.host.rating ?? 0) >= 4.8,
      isVerified: true,
      coHostColumns: l.coHosts ?? [],
    },

    heroImages: l.heroImages.map((image, sortOrder) => ({
      url: image.src,
      alt: image.alt ?? null,
      sortOrder,
      // The first hero shot doubles as the browse card's cover.
      isCover: sortOrder === 0,
    })),
    roomGroups,

    highlights: l.highlights.map((h, position) => ({
      iconKey: h.icon,
      title: h.title,
      subtitle: h.text,
      position,
    })),

    sleepingArrangements: l.sleepingArrangements.map((room, position) => ({
      roomName: room.title,
      bedSummary: room.subtitle,
      imageUrl: room.image,
      position,
    })),

    policies: l.thingsToKnow.flatMap((column) => {
      const section = POLICY_SECTIONS[column.title];
      if (!section) return [];
      return column.items.map((text, position) => ({ section, text, position }));
    }),

    ratingBreakdown: l.ratingBreakdown.categories.flatMap((c) => {
      const category = BREAKDOWN_CATEGORIES[c.label];
      return category ? [{ category, score: Number(c.value) }] : [];
    }),

    /*
     * Every listing offers the whole catalogue, because every listing in the
     * seed shares the base document's amenity list. The join rows still exist
     * per listing — that is the point of the table — so switching one listing's
     * pool off is now a single row change instead of a JSON edit.
     */
    amenities: (() => {
      const preview = new Map(previewSelection(amenityCatalogue).map((p) => [p.code, p]));
      return amenityCatalogue.map((amenity, index) => {
        const previewed = preview.get(amenity.code);
        return {
          code: amenity.code,
          isAvailable: previewed ? previewed.isAvailable : true,
          isPreview: Boolean(previewed),
          sortOrder: previewed ? previewed.sortOrder : index,
        };
      });
    })(),

    reviews: l.reviews,
  };
}

const ruleMatching = (thingsToKnow, pattern) =>
  thingsToKnow
    .find((column) => column.title === "House rules")
    ?.items.find((item) => pattern.test(item)) ?? null;

const checkInFrom = (ttk) => ruleMatching(ttk, /check-?in/i);
const checkOutFrom = (ttk) => ruleMatching(ttk, /check-?out/i);

/**
 * The hand-authored listing first, then the generated catalogue.
 *
 * Order is meaningful: both seeders backdate `created_at` by position, so the
 * base listing ends up the oldest and `/listings/featured` — which picks the
 * oldest guest favourite — is deterministic rather than incidental.
 */
function buildCatalogue() {
  const amenityCatalogue = buildAmenityCatalogue();

  const baseListing = {
    ...base,
    ...BASE_DEFAULTS,
    slug: base.id,
    nightlyPrice: Number((base.price / base.nights).toFixed(2)),
  };

  const authored = [baseListing, ...require("./listings")];
  return {
    amenityCatalogue,
    listings: authored.map((l) => toSeedRecord(l, amenityCatalogue)),
  };
}

module.exports = {
  BASE_DEFAULTS,
  BLOCKED_DATES,
  DEMO_USERS,
  buildCatalogue,
  parseCapacity,
  parseType,
};
