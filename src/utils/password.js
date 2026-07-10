const crypto = require("crypto");
const { promisify } = require("util");

const scrypt = promisify(crypto.scrypt);

/**
 * Password hashing on Node's built-in scrypt — no native bcrypt dependency.
 * Stored format: scrypt$<saltHex>$<keyHex>, so the salt travels with the hash
 * and the algorithm can be swapped later without a migration.
 */
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;

async function hash(plain) {
  const salt = crypto.randomBytes(SALT_LENGTH);
  const key = await scrypt(plain, salt, KEY_LENGTH);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

async function verify(plain, stored) {
  const [scheme, saltHex, keyHex] = String(stored).split("$");
  if (scheme !== "scrypt" || !saltHex || !keyHex) return false;

  const key = Buffer.from(keyHex, "hex");
  const candidate = await scrypt(plain, Buffer.from(saltHex, "hex"), key.length);

  // Constant-time compare: never leak how much of the hash matched.
  return crypto.timingSafeEqual(key, candidate);
}

module.exports = { hash, verify };
