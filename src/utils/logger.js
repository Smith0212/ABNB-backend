const chalk = require("chalk");

/**
 * Minimal levelled logger. Swap for pino/winston later without touching
 * call sites.
 *
 * Colour lives here rather than at the call sites: a message stays a plain
 * template string wherever it is written, and this file decides how it looks.
 * That keeps `logger.info(...)` readable and makes a palette change one edit
 * rather than a hundred.
 *
 * Messages may open with a category tag — `logger.info("[REDIS] cache hit")` —
 * and the whole line is then printed in that category's colour, so a busy
 * terminal can be scanned by colour alone: what did Redis do, what did the
 * database do.
 *
 * chalk disables itself when stdout is not a TTY, so piping to a file or to a
 * platform log collector yields clean text with no escape codes in it.
 */

/** One colour per subsystem, roughly by brand so they are easy to learn. */
const CATEGORY_COLOURS = {
  REDIS: chalk.red, // Redis' own colour
  DB: chalk.blue, // PostgreSQL's
  SUMMARY: chalk.magenta, // the feature itself, spanning both
  LLM: chalk.green, // the outside world
  HTTP: chalk.cyan, // request/response lines
};

const LEVELS = {
  info: { label: "INFO ", colour: chalk.blue, write: console.log },
  warn: { label: "WARN ", colour: chalk.yellow, write: console.warn },
  error: { label: "ERROR", colour: chalk.red.bold, write: console.error },
};

const TAG = /^\[([A-Z][A-Z ]*)\]\s*/;

/**
 * Pick the colour the whole line is printed in.
 *
 * Severity wins over category: a Redis warning is a warning first and a Redis
 * message second, so WARN and ERROR keep their own colour rather than
 * disappearing into the category palette. INFO lines — nearly all of them —
 * take the colour of whatever subsystem produced them.
 */
const lineColour = (level, msg) => {
  if (level !== LEVELS.info) return level.colour;

  const match = TAG.exec(msg);
  const colour = match && CATEGORY_COLOURS[match[1]];
  return colour ?? level.colour; // untagged, or a tag with no palette entry
};

const log = (level) => (msg) => {
  const text = String(msg);
  const colour = lineColour(level, text);

  // The tag keeps its bold so the eye still lands on it first, but timestamp,
  // level and message body now all carry the category's colour.
  const body = text.replace(TAG, (_, name) => chalk.bold(`[${name}]`) + " ");

  level.write(colour(`${new Date().toISOString()} ${level.label} ${body}`));
};

module.exports = {
  info: log(LEVELS.info),
  warn: log(LEVELS.warn),
  error: log(LEVELS.error),
};
