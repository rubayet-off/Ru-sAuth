-- RusAuth migration 6: organizations
-- Prefer migrate() from @rusauth/core/postgres; it also records the version.
CREATE TABLE rusauth_organizations (
  id         text PRIMARY KEY,
  slug       text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$'),
  name       text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX rusauth_organizations_slug_key ON rusauth_organizations (slug);

CREATE TABLE rusauth_members (
  organization_id text NOT NULL REFERENCES rusauth_organizations (id) ON DELETE CASCADE,
  user_id         text NOT NULL REFERENCES rusauth_users (id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role ~ '^[a-z][a-z0-9_-]{0,31}$'),
  created_at      timestamptz NOT NULL,
  PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX rusauth_members_user_id_idx ON rusauth_members (user_id);

CREATE TABLE rusauth_invitations (
  id              text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES rusauth_organizations (id) ON DELETE CASCADE,
  email           text NOT NULL,
  role            text NOT NULL,
  invited_by      text,
  created_at      timestamptz NOT NULL,
  expires_at      timestamptz NOT NULL
);
CREATE UNIQUE INDEX rusauth_invitations_org_email_key ON rusauth_invitations (organization_id, email);
CREATE INDEX rusauth_invitations_email_idx ON rusauth_invitations (email);
