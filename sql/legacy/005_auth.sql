-- Accounts, sessions and one-time codes, layered on 001–004.
--
-- 002 gave `users` only email/name/password_hash. Full auth needs an opaque
-- external id, a verification flag, a lifecycle status, and the profile fields
-- signup collects.
--
-- `name` stays a single display-name column. The reference project splits it
-- into first/last, but reviews.name already denormalises the same value and one
-- source of truth is worth more here than field-level parity.
--
-- Written to be re-runnable: this can be applied to an already-seeded database
-- on its own, without the drop-and-reseed `npm run db:init` performs.

-- gen_random_uuid() is built in on PostgreSQL 13+. On 12 or older this
-- extension supplies it; on 13+ the statement is a harmless no-op.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS uuid          UUID UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS phone         TEXT,
  ADD COLUMN IF NOT EXISTS avatar_url    TEXT,
  ADD COLUMN IF NOT EXISTS date_of_birth DATE,
  ADD COLUMN IF NOT EXISTS status        TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_valid;
ALTER TABLE users ADD CONSTRAINT users_status_valid
  CHECK (status IN ('active', 'blocked', 'deleted'));

/*
 * Grandfathering accounts that predate verification — including the seeded
 * demo login — happens exactly once, on the run that first adds the column.
 *
 * The obvious `UPDATE users SET is_email_verified = TRUE WHERE created_at <
 * now()` cannot do this: `created_at < now()` is true of *every* row, so a
 * second run would silently verify every account that had signed up in the
 * meantime and hand them the write access the verified-gate exists to withhold.
 * Gating on the column's own absence is what makes the backfill a one-time act.
 */
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name   = 'users'
       AND column_name  = 'is_email_verified'
  ) THEN
    ALTER TABLE users ADD COLUMN is_email_verified BOOLEAN NOT NULL DEFAULT FALSE;
    UPDATE users SET is_email_verified = TRUE;
  END IF;
END $$;

/*
 * Live sessions. A row per issued token; revoking it is what makes logout
 * invalidate an otherwise-valid JWT. Without this table a signed token is
 * valid until it expires no matter what the user does, so "sign out
 * everywhere" and "reset the password" would both be cosmetic.
 */
CREATE TABLE IF NOT EXISTS user_sessions (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  token_type TEXT NOT NULL DEFAULT 'access',
  user_agent TEXT,
  ip_address TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT user_sessions_type_valid CHECK (token_type IN ('access', 'refresh'))
);

-- Every lookup is "is this token still live?", so the index carries the
-- predicate rather than making the planner filter revoked rows out afterwards.
CREATE INDEX IF NOT EXISTS user_sessions_live_idx
  ON user_sessions (user_id) WHERE revoked_at IS NULL;

-- Expired rows are dead weight; a sweep can find them without a full scan.
CREATE INDEX IF NOT EXISTS user_sessions_expiry_idx ON user_sessions (expires_at);

/*
 * Forgot-password and email-verification codes. Only hashes are stored, so a
 * database leak yields nothing a caller can present — the same reasoning that
 * keeps password_hash out of every response.
 */
CREATE TABLE IF NOT EXISTS otp_codes (
  id               SERIAL PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  email            TEXT NOT NULL,
  code_hash        CHAR(64) NOT NULL,
  purpose          TEXT NOT NULL DEFAULT 'forgot_password',
  attempts         SMALLINT NOT NULL DEFAULT 0,
  expires_at       TIMESTAMPTZ NOT NULL,
  verified_at      TIMESTAMPTZ,
  consumed_at      TIMESTAMPTZ,
  reset_token_hash CHAR(64),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT otp_purpose_valid CHECK (purpose IN ('forgot_password', 'email_verify'))
);

-- "The one outstanding code for this user and purpose."
CREATE INDEX IF NOT EXISTS otp_codes_active_idx
  ON otp_codes (user_id, purpose) WHERE consumed_at IS NULL;

-- Reset tokens are looked up by hash alone — the caller presents no user id.
CREATE INDEX IF NOT EXISTS otp_codes_reset_token_idx
  ON otp_codes (reset_token_hash) WHERE reset_token_hash IS NOT NULL;
