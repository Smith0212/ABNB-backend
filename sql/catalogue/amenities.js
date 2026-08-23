/**
 * The global amenity catalogue.
 *
 * Derived from the hand-authored listing's `amenityCategories` rather than
 * retyped, because the two would drift the first time a label was corrected in
 * one and not the other. This module is the only place that knows how a
 * catalogue entry is built; `writers.js` just inserts what it returns.
 */
const fs = require("fs");
const path = require("path");

const base = JSON.parse(
  fs.readFileSync(path.join(__dirname, "data.json"), "utf8")
).listing;

/** "Free parking on premises" -> "free-parking-on-premises". */
const slugify = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/**
 * Amenities the preview grid shows as *unavailable* — struck through, with the
 * "no" icon. They are still catalogue entries; what differs is the
 * `is_available` flag on the listing's row, so "Smoke alarm not reported" is
 * information the page can show rather than an omission it can't explain.
 */
const UNAVAILABLE_LABELS = new Set(["Smoke alarm", "Carbon monoxide alarm"]);

/**
 * Build the catalogue, one entry per (category, label).
 *
 * A label can legitimately appear under two categories — "Cot" belongs to both
 * "Bedroom and laundry" and "Family", and the listing page surfaces it in both. `code` is
 * UNIQUE, so the second occurrence takes a category-qualified code. Only the
 * repeats pay that cost; the common case stays a clean 'wifi' or 'pool'.
 */
function buildAmenityCatalogue() {
  const seen = new Set();
  const catalogue = [];
  let order = 0;

  for (const group of base.amenityCategories) {
    for (const item of group.items) {
      const plain = slugify(item.label);
      const code = seen.has(plain) ? `${plain}-${slugify(group.category)}` : plain;
      seen.add(code);
      seen.add(plain);

      catalogue.push({
        code,
        label: item.label,
        category: group.category,
        // The preview's icon wins where the two disagree: the category list
        // renders "Exterior security cameras" with the workspace glyph, which
        // is a seed-data slip, not a design decision worth preserving.
        iconKey: previewIcon(item.label) ?? item.icon,
        sortOrder: order++,
      });
    }
  }
  return catalogue;
}

const previewIcon = (label) =>
  base.amenitiesPreview.find((p) => p.label === label && p.icon !== "no")?.icon ?? null;

/**
 * Which catalogue entries a listing shows in its 10-item preview grid, in the
 * order the grid renders them.
 *
 * Matched by label rather than by code: the preview list in the seed data is
 * authored independently of the category list, and label is the only field the
 * two reliably share.
 */
function previewSelection(catalogue) {
  return base.amenitiesPreview
    .map((item, index) => {
      const entry =
        catalogue.find((a) => a.label === item.label) ??
        // A preview item with no catalogue twin would silently vanish from the
        // grid. Nothing in the seed data hits this today; the throw is what
        // makes it a build failure rather than a missing row if that changes.
        (() => {
          throw new Error(`Preview amenity "${item.label}" is not in the catalogue`);
        })();

      return {
        code: entry.code,
        isAvailable: !item.notIncluded && !UNAVAILABLE_LABELS.has(item.label),
        sortOrder: index,
      };
    });
}

module.exports = { buildAmenityCatalogue, previewSelection, UNAVAILABLE_LABELS, slugify };
