-- Migration: replace Google auth with email+password auth
-- Removes google_sub; adds password_hash, email_verified_at (unique email
-- already enforced), and two new tables for email verification tokens and
-- password-reset tokens.

-- ---------------------------------------------------------------------------
-- 1. Drop the google_sub unique constraint and column from users
-- ---------------------------------------------------------------------------

ALTER TABLE users DROP CONSTRAINT users_google_sub_key;
ALTER TABLE users DROP COLUMN google_sub;

-- ---------------------------------------------------------------------------
-- 2. Add email uniqueness (email was non-unique before; now it is the login key)
-- ---------------------------------------------------------------------------

ALTER TABLE users ADD CONSTRAINT users_email_key UNIQUE (email);

-- ---------------------------------------------------------------------------
-- 3. Add new columns to users
-- ---------------------------------------------------------------------------

ALTER TABLE users
  ADD COLUMN password_hash    text,
  ADD COLUMN email_verified_at timestamptz;

-- ---------------------------------------------------------------------------
-- 4. Email verification tokens table
-- ---------------------------------------------------------------------------

CREATE TABLE email_verifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  token_hash  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_verifications_token_hash_key UNIQUE (token_hash),
  CONSTRAINT email_verifications_expires_after_creation CHECK (expires_at > created_at)
);

CREATE INDEX email_verifications_user_id_idx  ON email_verifications (user_id);
CREATE INDEX email_verifications_expires_at_idx ON email_verifications (expires_at);

-- ---------------------------------------------------------------------------
-- 5. Password reset tokens table
-- ---------------------------------------------------------------------------

CREATE TABLE password_resets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  token_hash  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT password_resets_token_hash_key UNIQUE (token_hash),
  CONSTRAINT password_resets_expires_after_creation CHECK (expires_at > created_at)
);

CREATE INDEX password_resets_user_id_idx    ON password_resets (user_id);
CREATE INDEX password_resets_expires_at_idx ON password_resets (expires_at);
