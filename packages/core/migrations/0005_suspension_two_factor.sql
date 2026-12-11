-- RusAuth migration 5: suspension_two_factor
-- Prefer migrate() from @rusauth/core/postgres; it also records the version.
ALTER TABLE rusauth_users
  ADD COLUMN banned_at timestamptz,
  ADD COLUMN ban_reason text,
  ADD COLUMN banned_until timestamptz,
  ADD COLUMN two_factor_secret text,
  ADD COLUMN two_factor_enabled_at timestamptz,
  ADD COLUMN two_factor_last_step bigint;

CREATE TABLE rusauth_backup_codes (
  user_id   text NOT NULL REFERENCES rusauth_users (id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);
