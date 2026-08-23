const bcrypt = require("bcrypt");

/**
 * Password hashing.
 *
 * bcrypt at 10 rounds — deliberately slow, so a leaked `users` table cannot be
 * brute-forced at the speed a general-purpose hash would allow. The cost
 * factor travels inside the stored string (`$2b$10$…`), so raising it later
 * only affects new hashes and old ones keep verifying.
 *
 * This replaced a scrypt implementation, and the change is not backwards
 * compatible: `verify` cannot read a `scrypt$…` hash. Any database seeded
 * before the switch must be re-seeded (`npm run db:init`) or have its rows
 * rehashed, or every existing account fails to sign in.
 */
const SALT_ROUNDS = 10;

/**
 * A hash of nothing anyone can present, used to burn the same CPU on a sign-in
 * for an address with no account as for one with. Without it, "no such user"
 * returns in microseconds while a real user waits for bcrypt, and the
 * difference is a reliable oracle for which emails are registered.
 *
 * Generated once at load rather than per request — it is the *comparison* that
 * has to cost the same, not the setup.
 */
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", SALT_ROUNDS);

const hash = (plain) => bcrypt.hash(plain, SALT_ROUNDS);

/** bcrypt.compare is already constant-time for a given hash. */
const verify = (plain, stored) => bcrypt.compare(plain, stored);

/** Discards the result; called only for its timing. */
const burnTiming = (plain) => bcrypt.compare(plain, DUMMY_HASH).then(() => false);

module.exports = { hash, verify, burnTiming };
