import {
  UniqueViolationError,
  type DatabaseAdapter,
  type InvitationRecord,
  type MemberRecord,
  type OAuthAccountRecord,
  type OrganizationRecord,
  type SessionRecord,
  type UserPatch,
  type UserRecord,
  type VerificationPurpose,
  type VerificationRecord,
} from "../types.ts";

/* ------------------------------------------------------------------ */
/* Driver contract                                                     */
/* ------------------------------------------------------------------ */

type Row = Record<string, unknown>;

/** Anything with a parameterised query method: pg Pool/Client, Neon Pool... */
export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: Row[]; rowCount?: number | null }>;
}

/** A pool that can hand out a dedicated client, needed for transactions. */
export interface PoolLike extends Queryable {
  connect?(): Promise<Queryable & { release(): void }>;
}

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

/**
 * Versioned migrations. Never edit a released entry: add a new one.
 * Applied by `migrate()` (and later by `npx rusauth migrate`).
 */
export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: "init",
    sql: `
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
`,
  },
  {
    version: 2,
    name: "roles",
    sql: `
CREATE TABLE rusauth_user_roles (
  user_id    text NOT NULL REFERENCES rusauth_users (id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role ~ '^[a-z][a-z0-9_-]{0,31}$'),
  granted_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);
CREATE INDEX rusauth_user_roles_role_idx ON rusauth_user_roles (role);
CREATE INDEX rusauth_users_created_at_idx ON rusauth_users (created_at DESC, id DESC);
`,
  },
  {
    version: 3,
    name: "accounts",
    sql: `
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
`,
  },
  {
    version: 4,
    name: "image_key",
    sql: `
ALTER TABLE rusauth_users ADD COLUMN image_key text;
`,
  },
  {
    version: 5,
    name: "suspension_two_factor",
    sql: `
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
`,
  },
  {
    version: 6,
    name: "organizations",
    sql: `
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
`,
  },
];

const MIGRATION_TABLE = `
CREATE TABLE IF NOT EXISTS rusauth_schema_migrations (
  version    integer PRIMARY KEY,
  name       text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)`;

/**
 * Applies pending migrations in one transaction, under an advisory lock so
 * two deploys running at once cannot both migrate. Run it as a deliberate
 * step (a script or CLI), not on every request.
 */
export async function migrate(pool: PoolLike): Promise<{ applied: number[] }> {
  return withTransaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('rusauth_schema_migrations'))");
    await client.query(MIGRATION_TABLE);

    const done = new Set(
      (await client.query("SELECT version FROM rusauth_schema_migrations")).rows.map((r) =>
        Number(r.version),
      ),
    );

    const applied: number[] = [];

    for (const migration of MIGRATIONS) {
      if (done.has(migration.version)) continue;

      await client.query(migration.sql);
      await client.query("INSERT INTO rusauth_schema_migrations (version, name) VALUES ($1, $2)", [
        migration.version,
        migration.name,
      ]);
      applied.push(migration.version);
    }

    return { applied };
  });
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

async function withTransaction<T>(pool: PoolLike, fn: (client: Queryable) => Promise<T>): Promise<T> {
  if (!pool.connect) {
    throw new Error(
      "[rusauth] Transactions need a pool with connect() (for example pg Pool or @neondatabase/serverless Pool).",
    );
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The connection is broken; the original error matters more.
    }
    throw error;
  } finally {
    client.release();
  }
}

// Drivers return different types (Date or string, true or 't'): normalise.
const toDate = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const toBool = (value: unknown): boolean => value === true || value === "t" || value === "true";
const toStr = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

/** Postgres text[] arrives as a JS array (pg) or as "{a,b}" text (other drivers). */
function toRoles(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== "string") return [];

  const inner = value.replace(/^\{|\}$/g, "");
  return inner ? inner.split(",") : [];
}

/** Every user query returns the row plus its roles. */
const USER_COLUMNS_SQL = `u.*, COALESCE(
  (SELECT array_agg(r.role ORDER BY r.role) FROM rusauth_user_roles r WHERE r.user_id = u.id),
  '{}'::text[]) AS roles`;

/** Escapes LIKE wildcards so a search for "50%" means the literal text. */
function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function userFrom(row: Row): UserRecord {
  return {
    id: String(row.id),
    email: String(row.email),
    emailVerified: toBool(row.email_verified),
    name: toStr(row.name),
    image: toStr(row.image),
    imageKey: toStr(row.image_key),
    bannedAt: row.banned_at == null ? null : toDate(row.banned_at),
    banReason: toStr(row.ban_reason),
    bannedUntil: row.banned_until == null ? null : toDate(row.banned_until),
    twoFactorSecret: toStr(row.two_factor_secret),
    twoFactorEnabledAt: row.two_factor_enabled_at == null ? null : toDate(row.two_factor_enabled_at),
    twoFactorLastStep: row.two_factor_last_step == null ? null : Number(row.two_factor_last_step),
    passwordHash: toStr(row.password_hash),
    roles: toRoles(row.roles),
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

function sessionFrom(row: Row): SessionRecord {
  return {
    id: String(row.id),
    tokenHash: String(row.token_hash),
    userId: String(row.user_id),
    createdAt: toDate(row.created_at),
    expiresAt: toDate(row.expires_at),
    lastActiveAt: toDate(row.last_active_at),
    ipAddress: toStr(row.ip_address),
    userAgent: toStr(row.user_agent),
  };
}

function verificationFrom(row: Row): VerificationRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    purpose: String(row.purpose) as VerificationPurpose,
    email: String(row.email),
    codeHash: String(row.code_hash),
    attempts: Number(row.attempts),
    createdAt: toDate(row.created_at),
    expiresAt: toDate(row.expires_at),
  };
}

function accountFrom(row: Row): OAuthAccountRecord {
  return {
    provider: String(row.provider),
    providerAccountId: String(row.provider_account_id),
    userId: String(row.user_id),
    email: toStr(row.email),
    createdAt: toDate(row.created_at),
  };
}

function orgFrom(row: Row): OrganizationRecord {
  return { id: String(row.id), slug: String(row.slug), name: String(row.name), createdAt: toDate(row.created_at), updatedAt: toDate(row.updated_at) };
}

function memberFrom(row: Row): MemberRecord {
  return { organizationId: String(row.organization_id), userId: String(row.user_id), role: String(row.role), createdAt: toDate(row.created_at) };
}

function invitationFrom(row: Row): InvitationRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    email: String(row.email),
    role: String(row.role),
    invitedBy: toStr(row.invited_by),
    createdAt: toDate(row.created_at),
    expiresAt: toDate(row.expires_at),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505";
}

const USER_COLUMNS: Record<keyof UserPatch, string> = {
  email: "email",
  emailVerified: "email_verified",
  name: "name",
  image: "image",
  imageKey: "image_key",
  bannedAt: "banned_at",
  banReason: "ban_reason",
  bannedUntil: "banned_until",
  twoFactorSecret: "two_factor_secret",
  twoFactorEnabledAt: "two_factor_enabled_at",
  twoFactorLastStep: "two_factor_last_step",
  passwordHash: "password_hash",
};

/* ------------------------------------------------------------------ */
/* Adapter                                                             */
/* ------------------------------------------------------------------ */

export interface PostgresAdapterOptions {
  /** Clock used for updated_at and rate-limit windows. For tests. */
  now?: () => Date;
}

export function postgresAdapter(pool: PoolLike, options: PostgresAdapterOptions = {}): DatabaseAdapter {
  const now = options.now ?? (() => new Date());

  function build(client: Queryable, inTransaction: boolean): DatabaseAdapter {
    const q = (text: string, params?: unknown[]) => client.query(text, params);

    const adapter: DatabaseAdapter = {
      transaction(fn) {
        if (inTransaction) return fn(adapter);
        return withTransaction(pool, (txClient) => fn(build(txClient, true)));
      },

      async findUserById(id) {
        const { rows } = await q(`SELECT ${USER_COLUMNS_SQL} FROM rusauth_users u WHERE u.id = $1`, [id]);
        return rows[0] ? userFrom(rows[0]) : null;
      },

      async findUserByEmail(email) {
        const { rows } = await q(`SELECT ${USER_COLUMNS_SQL} FROM rusauth_users u WHERE u.email = $1`, [email]);
        return rows[0] ? userFrom(rows[0]) : null;
      },

      async createUser(user) {
        const time = now();

        try {
          const { rows } = await q(
            `INSERT INTO rusauth_users (id, email, email_verified, name, password_hash, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING *, '{}'::text[] AS roles`,
            [user.id, user.email, user.emailVerified, user.name, user.passwordHash, time],
          );
          return userFrom(rows[0]!);
        } catch (error) {
          if (isUniqueViolation(error)) throw new UniqueViolationError("email");
          throw error;
        }
      },

      async updateUser(id, patch) {
        const sets: string[] = [];
        const params: unknown[] = [id];

        for (const [field, column] of Object.entries(USER_COLUMNS) as [keyof UserPatch, string][]) {
          if (patch[field] !== undefined) {
            params.push(patch[field]);
            sets.push(`${column} = $${params.length}`);
          }
        }

        params.push(now());
        sets.push(`updated_at = $${params.length}`);

        try {
          const { rows } = await q(
            `WITH u AS (UPDATE rusauth_users SET ${sets.join(", ")} WHERE id = $1 RETURNING *)
             SELECT ${USER_COLUMNS_SQL} FROM u`,
            params,
          );
          return rows[0] ? userFrom(rows[0]) : null;
        } catch (error) {
          if (isUniqueViolation(error)) throw new UniqueViolationError("email");
          throw error;
        }
      },

      async deleteUser(id) {
        const result = await q("DELETE FROM rusauth_users WHERE id = $1", [id]);
        return (result.rowCount ?? 0) > 0;
      },

      async createSession(s) {
        await q(
          `INSERT INTO rusauth_sessions
             (id, token_hash, user_id, created_at, expires_at, last_active_at, ip_address, user_agent)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [s.id, s.tokenHash, s.userId, s.createdAt, s.expiresAt, s.lastActiveAt, s.ipAddress, s.userAgent],
        );
      },

      async findSessionByTokenHash(tokenHash) {
        const { rows } = await q("SELECT * FROM rusauth_sessions WHERE token_hash = $1", [tokenHash]);
        return rows[0] ? sessionFrom(rows[0]) : null;
      },

      async listUserSessions(userId) {
        const { rows } = await q("SELECT * FROM rusauth_sessions WHERE user_id = $1", [userId]);
        return rows.map(sessionFrom);
      },

      async updateSession(id, patch) {
        await q(
          `UPDATE rusauth_sessions
           SET expires_at = COALESCE($2, expires_at), last_active_at = COALESCE($3, last_active_at)
           WHERE id = $1`,
          [id, patch.expiresAt ?? null, patch.lastActiveAt ?? null],
        );
      },

      async deleteSession(id, userId) {
        const result =
          userId === undefined
            ? await q("DELETE FROM rusauth_sessions WHERE id = $1", [id])
            : await q("DELETE FROM rusauth_sessions WHERE id = $1 AND user_id = $2", [id, userId]);
        return (result.rowCount ?? 0) > 0;
      },

      async deleteUserSessions(userId, exceptId) {
        const result = await q(
          "DELETE FROM rusauth_sessions WHERE user_id = $1 AND ($2::text IS NULL OR id <> $2)",
          [userId, exceptId ?? null],
        );
        return result.rowCount ?? 0;
      },

      async createVerification(v) {
        // One active code per user and purpose: a new one replaces the old.
        await q(
          `INSERT INTO rusauth_verifications (id, user_id, purpose, email, code_hash, attempts, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (user_id, purpose) DO UPDATE SET
             id = EXCLUDED.id, email = EXCLUDED.email, code_hash = EXCLUDED.code_hash,
             attempts = EXCLUDED.attempts, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at`,
          [v.id, v.userId, v.purpose, v.email, v.codeHash, v.attempts, v.createdAt, v.expiresAt],
        );
      },

      async findVerification(id) {
        const { rows } = await q("SELECT * FROM rusauth_verifications WHERE id = $1", [id]);
        return rows[0] ? verificationFrom(rows[0]) : null;
      },

      async findLatestVerification(userId, purpose) {
        const { rows } = await q(
          "SELECT * FROM rusauth_verifications WHERE user_id = $1 AND purpose = $2",
          [userId, purpose],
        );
        return rows[0] ? verificationFrom(rows[0]) : null;
      },

      async consumeVerificationAttempt(id, maxAttempts) {
        const { rows } = await q(
          `UPDATE rusauth_verifications SET attempts = attempts + 1
           WHERE id = $1 AND attempts < $2 RETURNING *`,
          [id, maxAttempts],
        );
        return rows[0] ? verificationFrom(rows[0]) : null;
      },

      async deleteVerification(id) {
        const result = await q("DELETE FROM rusauth_verifications WHERE id = $1", [id]);
        return (result.rowCount ?? 0) > 0;
      },

      async deleteUserVerifications(userId, purpose) {
        await q(
          "DELETE FROM rusauth_verifications WHERE user_id = $1 AND ($2::text IS NULL OR purpose = $2)",
          [userId, purpose ?? null],
        );
      },

      async addUserRole(userId, role, grantedBy) {
        try {
          const result = await q(
            `INSERT INTO rusauth_user_roles (user_id, role, granted_by, created_at)
             VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, role) DO NOTHING`,
            [userId, role, grantedBy, now()],
          );
          return (result.rowCount ?? 0) > 0;
        } catch (error) {
          // 23503: the user does not exist (foreign key).
          if ((error as { code?: unknown }).code === "23503") return false;
          throw error;
        }
      },

      async removeUserRole(userId, role, { keepAtLeastOne }) {
        // One statement: lock every holder of the role first (FOR UPDATE), so
        // two concurrent removals are serialised and the second one sees the
        // first one's result. The last holder is never removed.
        const { rows } = await q(
          `WITH holders AS (
             SELECT user_id FROM rusauth_user_roles WHERE role = $2 FOR UPDATE
           ),
           removed AS (
             DELETE FROM rusauth_user_roles
             WHERE user_id = $1 AND role = $2
               AND (NOT $3::boolean OR (SELECT count(*) FROM holders) > 1)
             RETURNING 1
           )
           SELECT (SELECT count(*) FROM removed) AS removed,
                  EXISTS (SELECT 1 FROM holders WHERE user_id = $1) AS had`,
          [userId, role, keepAtLeastOne],
        );

        const row = rows[0]!;
        if (Number(row.removed) > 0) return "removed";
        return toBool(row.had) ? "last-holder" : "not-found";
      },

      async listUsers(query) {
        const { rows } = await q(
          `SELECT ${USER_COLUMNS_SQL} FROM rusauth_users u
           WHERE ($1::boolean OR u.email_verified)
             AND ($2::text IS NULL OR EXISTS (
                   SELECT 1 FROM rusauth_user_roles r WHERE r.user_id = u.id AND r.role = $2))
             AND ($3::text IS NULL OR u.email ILIKE $3 OR u.name ILIKE $3)
             AND ($4::timestamptz IS NULL OR (u.created_at, u.id) < ($4::timestamptz, $5::text))
           ORDER BY u.created_at DESC, u.id DESC
           LIMIT $6`,
          [
            query.includeUnverified,
            query.role ?? null,
            query.search ? likePattern(query.search) : null,
            query.cursor?.createdAt ?? null,
            query.cursor?.id ?? null,
            query.limit,
          ],
        );
        return rows.map(userFrom);
      },

      async advanceTwoFactorStep(userId, step) {
        const result = await q(
          `UPDATE rusauth_users SET two_factor_last_step = $2
           WHERE id = $1 AND (two_factor_last_step IS NULL OR two_factor_last_step < $2)`,
          [userId, step],
        );
        return (result.rowCount ?? 0) > 0;
      },

      async replaceBackupCodes(userId, codeHashes) {
        await q("DELETE FROM rusauth_backup_codes WHERE user_id = $1", [userId]);
        if (codeHashes.length > 0) {
          // Plain placeholders: every driver supports them (not all send arrays).
          const values = codeHashes.map((_, i) => `($1, $${i + 2})`).join(", ");
          await q(`INSERT INTO rusauth_backup_codes (user_id, code_hash) VALUES ${values}`, [userId, ...codeHashes]);
        }
      },

      async consumeBackupCode(userId, codeHash) {
        const result = await q("DELETE FROM rusauth_backup_codes WHERE user_id = $1 AND code_hash = $2", [userId, codeHash]);
        return (result.rowCount ?? 0) > 0;
      },

      async countBackupCodes(userId) {
        const { rows } = await q("SELECT count(*) AS n FROM rusauth_backup_codes WHERE user_id = $1", [userId]);
        return Number(rows[0]?.n ?? 0);
      },

      async createOrganization(o) {
        try {
          await q("INSERT INTO rusauth_organizations (id, slug, name, created_at, updated_at) VALUES ($1, $2, $3, $4, $5)", [
            o.id, o.slug, o.name, o.createdAt, o.updatedAt,
          ]);
        } catch (error) {
          if (isUniqueViolation(error)) throw new UniqueViolationError("slug");
          throw error;
        }
      },
      async findOrganization(id) {
        const { rows } = await q("SELECT * FROM rusauth_organizations WHERE id = $1", [id]);
        return rows[0] ? orgFrom(rows[0]) : null;
      },
      async findOrganizationBySlug(slug) {
        const { rows } = await q("SELECT * FROM rusauth_organizations WHERE slug = $1", [slug]);
        return rows[0] ? orgFrom(rows[0]) : null;
      },
      async updateOrganization(id, patch) {
        try {
          const { rows } = await q(
            `UPDATE rusauth_organizations SET name = COALESCE($2, name), slug = COALESCE($3, slug), updated_at = $4
             WHERE id = $1 RETURNING *`,
            [id, patch.name ?? null, patch.slug ?? null, now()],
          );
          return rows[0] ? orgFrom(rows[0]) : null;
        } catch (error) {
          if (isUniqueViolation(error)) throw new UniqueViolationError("slug");
          throw error;
        }
      },
      async deleteOrganization(id) {
        return ((await q("DELETE FROM rusauth_organizations WHERE id = $1", [id])).rowCount ?? 0) > 0;
      },
      async addMember(m) {
        try {
          const result = await q(
            `INSERT INTO rusauth_members (organization_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)
             ON CONFLICT (organization_id, user_id) DO NOTHING`,
            [m.organizationId, m.userId, m.role, m.createdAt],
          );
          return (result.rowCount ?? 0) > 0;
        } catch (error) {
          if ((error as { code?: unknown }).code === "23503") return false;
          throw error;
        }
      },
      async findMember(orgId, userId) {
        const { rows } = await q("SELECT * FROM rusauth_members WHERE organization_id = $1 AND user_id = $2", [orgId, userId]);
        return rows[0] ? memberFrom(rows[0]) : null;
      },
      async listMembers(orgId) {
        const { rows } = await q("SELECT * FROM rusauth_members WHERE organization_id = $1 ORDER BY created_at, user_id", [orgId]);
        return rows.map(memberFrom);
      },
      async listUserMemberships(userId) {
        const { rows } = await q(
          `SELECT m.organization_id, m.user_id, m.role, m.created_at AS member_created_at, o.*
           FROM rusauth_members m JOIN rusauth_organizations o ON o.id = m.organization_id
           WHERE m.user_id = $1 ORDER BY o.name, o.id`,
          [userId],
        );
        return rows.map((row) => ({
          member: memberFrom({ ...row, created_at: row.member_created_at }),
          organization: orgFrom(row),
        }));
      },
      async setMemberRole(orgId, userId, role, { protectedRoles }) {
        // Lock the organization's members first, so two changes at once are
        // serialised and the second sees the first one's result.
        const { rows } = await q(
          `WITH locked AS (
             SELECT user_id, role FROM rusauth_members WHERE organization_id = $1 FOR UPDATE
           ),
           target AS (SELECT role FROM locked WHERE user_id = $2),
           allowed AS (
             SELECT EXISTS (SELECT 1 FROM target) AS found,
                    NOT EXISTS (SELECT 1 FROM target WHERE role = ANY($4::text[]))
                      OR ($3::text IS NOT NULL AND $3::text = ANY($4::text[]))
                      OR EXISTS (SELECT 1 FROM locked WHERE user_id <> $2 AND role = ANY($4::text[])) AS ok
           ),
           updated AS (
             UPDATE rusauth_members SET role = $3
             WHERE organization_id = $1 AND user_id = $2 AND $3::text IS NOT NULL AND (SELECT ok FROM allowed)
             RETURNING 1
           ),
           deleted AS (
             DELETE FROM rusauth_members
             WHERE organization_id = $1 AND user_id = $2 AND $3::text IS NULL AND (SELECT ok FROM allowed)
             RETURNING 1
           )
           SELECT (SELECT found FROM allowed) AS found, (SELECT ok FROM allowed) AS ok`,
          [orgId, userId, role, `{${protectedRoles.join(",")}}`],
        );
        const row = rows[0]!;
        if (!toBool(row.found)) return "not-found";
        return toBool(row.ok) ? "done" : "last-owner";
      },
      async createInvitation(i) {
        await q(
          `INSERT INTO rusauth_invitations (id, organization_id, email, role, invited_by, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (organization_id, email) DO UPDATE SET id = EXCLUDED.id, role = EXCLUDED.role,
             invited_by = EXCLUDED.invited_by, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at`,
          [i.id, i.organizationId, i.email, i.role, i.invitedBy, i.createdAt, i.expiresAt],
        );
      },
      async findInvitation(id) {
        const { rows } = await q("SELECT * FROM rusauth_invitations WHERE id = $1", [id]);
        return rows[0] ? invitationFrom(rows[0]) : null;
      },
      async listInvitations(orgId) {
        const { rows } = await q("SELECT * FROM rusauth_invitations WHERE organization_id = $1 ORDER BY created_at", [orgId]);
        return rows.map(invitationFrom);
      },
      async listInvitationsByEmail(email) {
        const { rows } = await q("SELECT * FROM rusauth_invitations WHERE email = $1 ORDER BY created_at", [email]);
        return rows.map(invitationFrom);
      },
      async deleteInvitation(id) {
        return ((await q("DELETE FROM rusauth_invitations WHERE id = $1", [id])).rowCount ?? 0) > 0;
      },

      async findOAuthAccount(provider, providerAccountId) {
        const { rows } = await q(
          "SELECT * FROM rusauth_accounts WHERE provider = $1 AND provider_account_id = $2",
          [provider, providerAccountId],
        );
        return rows[0] ? accountFrom(rows[0]) : null;
      },

      async createOAuthAccount(a) {
        try {
          await q(
            `INSERT INTO rusauth_accounts (provider, provider_account_id, user_id, email, created_at)
             VALUES ($1, $2, $3, $4, $5)`,
            [a.provider, a.providerAccountId, a.userId, a.email, a.createdAt],
          );
        } catch (error) {
          if (isUniqueViolation(error)) throw new UniqueViolationError("oauth account");
          throw error;
        }
      },

      async listUserOAuthAccounts(userId) {
        const { rows } = await q(
          "SELECT * FROM rusauth_accounts WHERE user_id = $1 ORDER BY created_at",
          [userId],
        );
        return rows.map(accountFrom);
      },

      async hitRateLimit(key, windowMs) {
        const time = now();
        const resetAt = new Date(time.getTime() + windowMs);

        const { rows } = await q(
          `INSERT INTO rusauth_rate_limits (key, count, reset_at) VALUES ($1, 1, $2)
           ON CONFLICT (key) DO UPDATE SET
             count    = CASE WHEN rusauth_rate_limits.reset_at <= $3 THEN 1 ELSE rusauth_rate_limits.count + 1 END,
             reset_at = CASE WHEN rusauth_rate_limits.reset_at <= $3 THEN EXCLUDED.reset_at ELSE rusauth_rate_limits.reset_at END
           RETURNING count, reset_at`,
          [key, resetAt, time],
        );

        return { count: Number(rows[0]!.count), resetAt: toDate(rows[0]!.reset_at) };
      },

      async deleteExpired({ now: time, unverifiedUsersCreatedBefore }) {
        const sessions = await q("DELETE FROM rusauth_sessions WHERE expires_at <= $1", [time]);
        const verifications = await q("DELETE FROM rusauth_verifications WHERE expires_at <= $1", [time]);
        await q("DELETE FROM rusauth_rate_limits WHERE reset_at <= $1", [time]);
        await q("DELETE FROM rusauth_invitations WHERE expires_at <= $1", [time]);
        const users = await q(
          "DELETE FROM rusauth_users WHERE email_verified = false AND created_at < $1",
          [unverifiedUsersCreatedBefore],
        );

        return {
          users: users.rowCount ?? 0,
          sessions: sessions.rowCount ?? 0,
          verifications: verifications.rowCount ?? 0,
        };
      },
    };

    return adapter;
  }

  return build(pool, false);
}
