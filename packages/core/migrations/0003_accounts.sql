-- RusAuth migration 3: accounts
-- Prefer migrate() from @rusauth/core/postgres; it also records the version.
ALTER TABLE rusauth_verifications DROP CONSTRAINT IF EXISTS rusauth_verifications_purpose_check;
ALTER TABLE rusauth_verifications ADD CONSTRAINT rusauth_verifications_purpose_check
  CHECK (purpose ~ '^[a-z][a-z-]{0,39}$');

CREATE TABLE rusauth_accounts (
  provider            text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  provider_account_id text NOT NULL CHECK (length(provider_account_id) BETWEEN 1 AND 255),
  user_id             text NOT NULL REFERENCES rusauth_users (id) ON DELETE CASCADE,
  email               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_account_id)
);
CREATE INDEX rusauth_accounts_user_id_idx ON rusauth_accounts (user_id);
