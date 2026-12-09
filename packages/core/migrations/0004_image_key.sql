-- RusAuth migration 4: image_key
-- Prefer migrate() from @rusauth/core/postgres; it also records the version.
ALTER TABLE rusauth_users ADD COLUMN image_key text;
