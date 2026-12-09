-- RusAuth migration 2: roles
-- Prefer migrate() from @rusauth/core/postgres; it also records the version.
CREATE TABLE rusauth_user_roles (
  user_id    text NOT NULL REFERENCES rusauth_users (id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role ~ '^[a-z][a-z0-9_-]{0,31}$'),
  granted_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);
CREATE INDEX rusauth_user_roles_role_idx ON rusauth_user_roles (role);
CREATE INDEX rusauth_users_created_at_idx ON rusauth_users (created_at DESC, id DESC);
