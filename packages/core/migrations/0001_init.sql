-- RusAuth migration 1: init
-- Prefer migrate() from @rusauth/core/postgres; it also records the version.
CREATE TABLE rusauth_users (
  id             text PRIMARY KEY,
  email          text NOT NULL,
  email_verified boolean NOT NULL DEFAULT false,
  name           text,
  image          text,
  password_hash  text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rusauth_users_email_lowercase CHECK (email = lower(email))
);
CREATE UNIQUE INDEX rusauth_users_email_key ON rusauth_users (email);
CREATE INDEX rusauth_users_unverified_idx ON rusauth_users (created_at) WHERE email_verified = false;

CREATE TABLE rusauth_sessions (
  id             text PRIMARY KEY,
  token_hash     text NOT NULL,
  user_id        text NOT NULL REFERENCES rusauth_users (id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL,
  expires_at     timestamptz NOT NULL,
  last_active_at timestamptz NOT NULL,
  ip_address     text,
  user_agent     text
);
CREATE UNIQUE INDEX rusauth_sessions_token_hash_key ON rusauth_sessions (token_hash);
CREATE INDEX rusauth_sessions_user_id_idx ON rusauth_sessions (user_id);
CREATE INDEX rusauth_sessions_expires_at_idx ON rusauth_sessions (expires_at);

CREATE TABLE rusauth_verifications (
  id         text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES rusauth_users (id) ON DELETE CASCADE,
  purpose    text NOT NULL CHECK (purpose IN ('email-verification', 'password-reset', 'add-password')),
  email      text NOT NULL,
  code_hash  text NOT NULL,
  attempts   integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX rusauth_verifications_user_purpose_key ON rusauth_verifications (user_id, purpose);
CREATE INDEX rusauth_verifications_expires_at_idx ON rusauth_verifications (expires_at);

CREATE TABLE rusauth_rate_limits (
  key      text PRIMARY KEY,
  count    integer NOT NULL,
  reset_at timestamptz NOT NULL
);
CREATE INDEX rusauth_rate_limits_reset_at_idx ON rusauth_rate_limits (reset_at);
