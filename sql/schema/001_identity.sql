-- ---------------------------------------------------------------------------
-- Identity — accounts, live sessions, one-time codes.
--
-- Conventions used by every file in this folder:
--   * every externally-addressable row carries an opaque `uuid`; the BIGSERIAL
--     `id` stays internal, so ids are never enumerable from the client
--   * money is NUMERIC, never float
--   * timestamps are TIMESTAMPTZ, written by the database
--
-- Every file is idempotent (CREATE ... IF NOT EXISTS, guarded ALTERs), so
-- `db:migrate` can reach an existing installation and `db:init` can build a
-- fresh one from the same text.
-- ---------------------------------------------------------------------------

-- gen_random_uuid() is built in on PostgreSQL 13+. On 12 or older this
-- extension supplies it; on 13+ the statement is a harmless no-op.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id                BIGSERIAL PRIMARY KEY,
  uuid              UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  -- Split, matching the reference schema. The API still exposes one `name`,
  -- assembled in models/user.model — see the note there on why the split is
  -- worth having even though nothing displays the halves separately.
  first_name        TEXT NOT NULL,
  last_name         TEXT,
  email             TEXT NOT NULL,
  password_hash     TEXT NOT NULL,
  phone             TEXT,
  avatar_url        TEXT,
  date_of_birth     DATE,
  is_email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  status            TEXT NOT NULL DEFAULT 'active',
  last_login_at     TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_status_valid CHECK (status IN ('active', 'blocked', 'deleted'))
);

/*
 * Case-insensitive uniqueness, enforced by the database rather than by the
 * service.
 *
 * The service also checks before inserting, but that check is racy: two
 * simultaneous signups can both pass it. The index cannot be raced, and
 * auth.service turns PostgreSQL's 23505 into a friendly 409. Application check
 * = good error message; database constraint = actual guarantee. You want both.
 */
CREATE UNIQUE INDEX IF NOT EXISTS users_email_idx ON users (lower(email));
CREATE INDEX IF NOT EXISTS users_status_idx ON users (status);

/*
 * Live sessions. A row per issued token; revoking it is what makes logout
 * invalidate an otherwise-valid JWT. Without this table a signed token stays
 * valid until it expires no matter what the user does, so "sign out
 * everywhere" and "reset the password" would both be cosmetic.
 */
CREATE TABLE IF NOT EXISTS user_sessions (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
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
CREATE INDEX IF NOT EXISTS user_sessions_expiry_idx ON user_sessions (expires_at);

/*
 * Forgot-password and email-verification codes. Only hashes are stored, so a
 * database leak yields nothing a caller can present — the same reasoning that
 * keeps password_hash out of every response.
 */
CREATE TABLE IF NOT EXISTS otp_codes (
  id               BIGSERIAL PRIMARY KEY,
  user_id          BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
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
