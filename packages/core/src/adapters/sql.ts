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

/**
 * One implementation of the database contract for SQLite and MySQL (and
 * MariaDB). Plain `?` placeholders and no RETURNING, so the same SQL runs on
 * both. Times are stored as milliseconds since 1970 (BIGINT), booleans as 0/1.
 */

type Row = Record<string, unknown>;

export interface SqlDriver {
  dialect: "sqlite" | "mysql";
  query(sql: string, params?: unknown[]): Promise<Row[]>;
  execute(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  /** Runs fn in one transaction; nested calls reuse it. */
  transaction<T>(fn: (driver: SqlDriver) => Promise<T>): Promise<T>;
}

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

function schema(dialect: "sqlite" | "mysql"): string[] {
  // Indexed text needs a length in MySQL; SQLite ignores it.
  const id = "VARCHAR(64)";
  const short = "VARCHAR(255)";
  const long = dialect === "mysql" ? "TEXT" : "TEXT";
  const int = dialect === "mysql" ? "BIGINT" : "INTEGER";
  const bool = dialect === "mysql" ? "TINYINT(1)" : "INTEGER";
  const table = (body: string) => (dialect === "mysql" ? `${body} ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin` : body);
  const cascade = "ON DELETE CASCADE";

  return [
    table(`CREATE TABLE rusauth_users (
      id ${id} PRIMARY KEY,
      email ${short} NOT NULL UNIQUE,
      email_verified ${bool} NOT NULL DEFAULT 0,
      name ${short},
      image ${long},
      image_key ${short},
      password_hash ${long},
      banned_at ${int},
      ban_reason ${long},
      banned_until ${int},
      two_factor_secret ${long},
      two_factor_enabled_at ${int},
      two_factor_last_step ${int},
      created_at ${int} NOT NULL,
      updated_at ${int} NOT NULL
    )`),
    "CREATE INDEX rusauth_users_created_idx ON rusauth_users (created_at, id)",
    table(`CREATE TABLE rusauth_sessions (
      id ${id} PRIMARY KEY,
      token_hash ${id} NOT NULL UNIQUE,
      user_id ${id} NOT NULL,
      created_at ${int} NOT NULL,
      expires_at ${int} NOT NULL,
      last_active_at ${int} NOT NULL,
      ip_address ${id},
      user_agent ${long},
      FOREIGN KEY (user_id) REFERENCES rusauth_users (id) ${cascade}
    )`),
    "CREATE INDEX rusauth_sessions_user_idx ON rusauth_sessions (user_id)",
    "CREATE INDEX rusauth_sessions_expires_idx ON rusauth_sessions (expires_at)",
    table(`CREATE TABLE rusauth_verifications (
      id ${id} PRIMARY KEY,
      user_id ${id} NOT NULL,
      purpose ${id} NOT NULL,
      email ${short} NOT NULL,
      code_hash ${id} NOT NULL,
      attempts ${int} NOT NULL DEFAULT 0,
      created_at ${int} NOT NULL,
      expires_at ${int} NOT NULL,
      UNIQUE (user_id, purpose),
      FOREIGN KEY (user_id) REFERENCES rusauth_users (id) ${cascade}
    )`),
    "CREATE INDEX rusauth_verifications_expires_idx ON rusauth_verifications (expires_at)",
    table(`CREATE TABLE rusauth_rate_limits (
      rl_key ${id} PRIMARY KEY,
      count ${int} NOT NULL,
      reset_at ${int} NOT NULL
    )`),
    table(`CREATE TABLE rusauth_user_roles (
      user_id ${id} NOT NULL,
      role ${id} NOT NULL,
      granted_by ${id},
      created_at ${int} NOT NULL,
      PRIMARY KEY (user_id, role),
      FOREIGN KEY (user_id) REFERENCES rusauth_users (id) ${cascade}
    )`),
    "CREATE INDEX rusauth_user_roles_role_idx ON rusauth_user_roles (role)",
    table(`CREATE TABLE rusauth_accounts (
      provider ${id} NOT NULL,
      provider_account_id ${short} NOT NULL,
      user_id ${id} NOT NULL,
      email ${short},
      created_at ${int} NOT NULL,
      PRIMARY KEY (provider, provider_account_id),
      FOREIGN KEY (user_id) REFERENCES rusauth_users (id) ${cascade}
    )`),
    "CREATE INDEX rusauth_accounts_user_idx ON rusauth_accounts (user_id)",
    table(`CREATE TABLE rusauth_backup_codes (
      user_id ${id} NOT NULL,
      code_hash ${id} NOT NULL,
      PRIMARY KEY (user_id, code_hash),
      FOREIGN KEY (user_id) REFERENCES rusauth_users (id) ${cascade}
    )`),
  ];
}

function organizationsSchema(dialect: "sqlite" | "mysql"): string[] {
  const id = "VARCHAR(64)";
  const short = "VARCHAR(255)";
  const int = dialect === "mysql" ? "BIGINT" : "INTEGER";
  const table = (body: string) => (dialect === "mysql" ? `${body} ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin` : body);

  return [
    table(`CREATE TABLE rusauth_organizations (
      id ${id} PRIMARY KEY,
      slug VARCHAR(48) NOT NULL UNIQUE,
      name ${short} NOT NULL,
      created_at ${int} NOT NULL,
      updated_at ${int} NOT NULL
    )`),
    table(`CREATE TABLE rusauth_members (
      organization_id ${id} NOT NULL,
      user_id ${id} NOT NULL,
      role ${id} NOT NULL,
      created_at ${int} NOT NULL,
      PRIMARY KEY (organization_id, user_id),
      FOREIGN KEY (organization_id) REFERENCES rusauth_organizations (id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES rusauth_users (id) ON DELETE CASCADE
    )`),
    "CREATE INDEX rusauth_members_user_idx ON rusauth_members (user_id)",
    table(`CREATE TABLE rusauth_invitations (
      id ${id} PRIMARY KEY,
      organization_id ${id} NOT NULL,
      email ${short} NOT NULL,
      role ${id} NOT NULL,
      invited_by ${id},
      created_at ${int} NOT NULL,
      expires_at ${int} NOT NULL,
      UNIQUE (organization_id, email),
      FOREIGN KEY (organization_id) REFERENCES rusauth_organizations (id) ON DELETE CASCADE
    )`),
    "CREATE INDEX rusauth_invitations_email_idx ON rusauth_invitations (email)",
  ];
}

/** Versioned migrations for SQLite and MySQL. Never edit a released one. */
export function sqlMigrations(dialect: "sqlite" | "mysql"): { version: number; name: string; statements: string[] }[] {
  return [
    { version: 1, name: "init", statements: schema(dialect) },
    { version: 2, name: "organizations", statements: organizationsSchema(dialect) },
  ];
}

/** Creates or updates the tables. Run once at deploy, not per request. */
export async function migrateSql(driver: SqlDriver): Promise<{ applied: number[] }> {
  const int = driver.dialect === "mysql" ? "BIGINT" : "INTEGER";
  await driver.execute(
    `CREATE TABLE IF NOT EXISTS rusauth_schema_migrations (version ${int} PRIMARY KEY, name VARCHAR(100) NOT NULL, applied_at ${int} NOT NULL)`,
  );

  if (driver.dialect === "mysql") await driver.query("SELECT GET_LOCK('rusauth_migrate', 30)");

  try {
    const done = new Set((await driver.query("SELECT version FROM rusauth_schema_migrations")).map((r) => Number(r.version)));
    const applied: number[] = [];

    for (const migration of sqlMigrations(driver.dialect)) {
      if (done.has(migration.version)) continue;
      // MySQL commits DDL implicitly; each statement is applied in order.
      await driver.transaction(async (tx) => {
        for (const statement of migration.statements) await tx.execute(statement);
        await tx.execute("INSERT INTO rusauth_schema_migrations (version, name, applied_at) VALUES (?, ?, ?)", [
          migration.version,
          migration.name,
          Date.now(),
        ]);
      });
      applied.push(migration.version);
    }
    return { applied };
  } finally {
    if (driver.dialect === "mysql") await driver.query("SELECT RELEASE_LOCK('rusauth_migrate')");
  }
}

/* ------------------------------------------------------------------ */
/* Row helpers                                                         */
/* ------------------------------------------------------------------ */

const ms = (date: Date | null | undefined) => (date ? date.getTime() : null);
const toDate = (value: unknown) => new Date(Number(value));
const toDateOrNull = (value: unknown) => (value === null || value === undefined ? null : toDate(value));
const toStr = (value: unknown) => (value === null || value === undefined ? null : String(value));
const toBool = (value: unknown) => value === true || value === 1 || value === "1" || value === 1n;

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
  const e = error as { code?: unknown; errno?: unknown; message?: unknown };
  return (
    e?.code === "ER_DUP_ENTRY" ||
    e?.errno === 1062 ||
    e?.code === "SQLITE_CONSTRAINT_UNIQUE" ||
    e?.code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
    (typeof e?.message === "string" && /UNIQUE constraint failed|PRIMARY KEY constraint failed/.test(e.message))
  );
}

function userFrom(row: Row, roles: string[]): UserRecord {
  return {
    id: String(row.id),
    email: String(row.email),
    emailVerified: toBool(row.email_verified),
    name: toStr(row.name),
    image: toStr(row.image),
    imageKey: toStr(row.image_key),
    passwordHash: toStr(row.password_hash),
    roles,
    bannedAt: toDateOrNull(row.banned_at),
    banReason: toStr(row.ban_reason),
    bannedUntil: toDateOrNull(row.banned_until),
    twoFactorSecret: toStr(row.two_factor_secret),
    twoFactorEnabledAt: toDateOrNull(row.two_factor_enabled_at),
    twoFactorLastStep: row.two_factor_last_step === null || row.two_factor_last_step === undefined ? null : Number(row.two_factor_last_step),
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

const USER_COLUMNS: Record<keyof UserPatch, [string, (v: unknown) => unknown]> = {
  email: ["email", (v) => v],
  emailVerified: ["email_verified", (v) => (v ? 1 : 0)],
  name: ["name", (v) => v],
  image: ["image", (v) => v],
  imageKey: ["image_key", (v) => v],
  passwordHash: ["password_hash", (v) => v],
  bannedAt: ["banned_at", (v) => ms(v as Date | null)],
  banReason: ["ban_reason", (v) => v],
  bannedUntil: ["banned_until", (v) => ms(v as Date | null)],
  twoFactorSecret: ["two_factor_secret", (v) => v],
  twoFactorEnabledAt: ["two_factor_enabled_at", (v) => ms(v as Date | null)],
  twoFactorLastStep: ["two_factor_last_step", (v) => v],
};

function likePattern(search: string): string {
  return `%${search.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/* ------------------------------------------------------------------ */
/* Adapter                                                             */
/* ------------------------------------------------------------------ */

export function sqlAdapter(driver: SqlDriver, options: { now?: () => Date } = {}): DatabaseAdapter {
  const now = options.now ?? (() => new Date());
  const forUpdate = driver.dialect === "mysql" ? " FOR UPDATE" : "";

  // One backslash as the LIKE escape: MySQL string literals treat a
  // backslash as an escape character, SQLite's do not.
  const escape = driver.dialect === "mysql" ? "'\\\\'" : "'\\'";

  function build(d: SqlDriver, inTransaction: boolean): DatabaseAdapter {
    /** Runs fn inside a transaction: the current one, or a new one. */
    const inTx = <T,>(fn: (tx: SqlDriver) => Promise<T>): Promise<T> => (inTransaction ? fn(d) : d.transaction(fn));

    async function rolesOf(userIds: string[]): Promise<Map<string, string[]>> {
      const map = new Map<string, string[]>(userIds.map((id) => [id, []]));
      if (userIds.length === 0) return map;
      const rows = await d.query(
        `SELECT user_id, role FROM rusauth_user_roles WHERE user_id IN (${userIds.map(() => "?").join(", ")}) ORDER BY role`,
        userIds,
      );
      for (const row of rows) map.get(String(row.user_id))?.push(String(row.role));
      return map;
    }

    async function usersFrom(rows: Row[]): Promise<UserRecord[]> {
      const roles = await rolesOf(rows.map((r) => String(r.id)));
      return rows.map((row) => userFrom(row, roles.get(String(row.id)) ?? []));
    }

    async function oneUser(where: string, value: unknown): Promise<UserRecord | null> {
      const rows = await d.query(`SELECT * FROM rusauth_users WHERE ${where} = ?`, [value]);
      return rows[0] ? (await usersFrom(rows))[0]! : null;
    }

    const adapter: DatabaseAdapter = {
      transaction(fn) {
        if (inTransaction) return fn(adapter);
        return d.transaction((tx) => fn(build(tx, true)));
      },

      findUserById: (id) => oneUser("id", id),
      findUserByEmail: (email) => oneUser("email", email),

      async createUser(user) {
        const time = now().getTime();
        try {
          await d.execute(
            `INSERT INTO rusauth_users (id, email, email_verified, name, password_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [user.id, user.email, user.emailVerified ? 1 : 0, user.name, user.passwordHash, time, time],
          );
        } catch (error) {
          if (isUniqueViolation(error)) throw new UniqueViolationError("email");
          throw error;
        }
        return (await adapter.findUserById(user.id))!;
      },

      async updateUser(id, patch) {
        const sets: string[] = [];
        const params: unknown[] = [];
        for (const [field, [column, convert]] of Object.entries(USER_COLUMNS) as [keyof UserPatch, [string, (v: unknown) => unknown]][]) {
          if (patch[field] !== undefined) {
            sets.push(`${column} = ?`);
            params.push(convert(patch[field]));
          }
        }
        sets.push("updated_at = ?");
        params.push(now().getTime(), id);

        try {
          await d.execute(`UPDATE rusauth_users SET ${sets.join(", ")} WHERE id = ?`, params);
        } catch (error) {
          if (isUniqueViolation(error)) throw new UniqueViolationError("email");
          throw error;
        }
        return adapter.findUserById(id);
      },

      async deleteUser(id) {
        return (await d.execute("DELETE FROM rusauth_users WHERE id = ?", [id])).changes > 0;
      },

      async createSession(s) {
        await d.execute(
          `INSERT INTO rusauth_sessions (id, token_hash, user_id, created_at, expires_at, last_active_at, ip_address, user_agent)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [s.id, s.tokenHash, s.userId, ms(s.createdAt), ms(s.expiresAt), ms(s.lastActiveAt), s.ipAddress, s.userAgent],
        );
      },

      async findSessionByTokenHash(tokenHash) {
        const rows = await d.query("SELECT * FROM rusauth_sessions WHERE token_hash = ?", [tokenHash]);
        return rows[0] ? sessionFrom(rows[0]) : null;
      },

      async listUserSessions(userId) {
        return (await d.query("SELECT * FROM rusauth_sessions WHERE user_id = ?", [userId])).map(sessionFrom);
      },

      async updateSession(id, patch) {
        await d.execute(
          "UPDATE rusauth_sessions SET expires_at = COALESCE(?, expires_at), last_active_at = COALESCE(?, last_active_at) WHERE id = ?",
          [ms(patch.expiresAt), ms(patch.lastActiveAt), id],
        );
      },

      async deleteSession(id, userId) {
        const result =
          userId === undefined
            ? await d.execute("DELETE FROM rusauth_sessions WHERE id = ?", [id])
            : await d.execute("DELETE FROM rusauth_sessions WHERE id = ? AND user_id = ?", [id, userId]);
        return result.changes > 0;
      },

      async deleteUserSessions(userId, exceptId) {
        return (
          await d.execute("DELETE FROM rusauth_sessions WHERE user_id = ? AND (? IS NULL OR id <> ?)", [
            userId,
            exceptId ?? null,
            exceptId ?? null,
          ])
        ).changes;
      },

      async createVerification(v) {
        const values = [v.id, v.userId, v.purpose, v.email, v.codeHash, v.attempts, ms(v.createdAt), ms(v.expiresAt)];
        const insert = `INSERT INTO rusauth_verifications (id, user_id, purpose, email, code_hash, attempts, created_at, expires_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
        await d.execute(
          driver.dialect === "mysql"
            ? `${insert} ON DUPLICATE KEY UPDATE id = VALUES(id), email = VALUES(email), code_hash = VALUES(code_hash),
               attempts = VALUES(attempts), created_at = VALUES(created_at), expires_at = VALUES(expires_at)`
            : `${insert} ON CONFLICT (user_id, purpose) DO UPDATE SET id = excluded.id, email = excluded.email,
               code_hash = excluded.code_hash, attempts = excluded.attempts, created_at = excluded.created_at,
               expires_at = excluded.expires_at`,
          values,
        );
      },

      async findVerification(id) {
        const rows = await d.query("SELECT * FROM rusauth_verifications WHERE id = ?", [id]);
        return rows[0] ? verificationFrom(rows[0]) : null;
      },

      async findLatestVerification(userId, purpose) {
        const rows = await d.query("SELECT * FROM rusauth_verifications WHERE user_id = ? AND purpose = ?", [userId, purpose]);
        return rows[0] ? verificationFrom(rows[0]) : null;
      },

      async consumeVerificationAttempt(id, maxAttempts) {
        // The increment and the limit check are one statement: atomic.
        const result = await d.execute(
          "UPDATE rusauth_verifications SET attempts = attempts + 1 WHERE id = ? AND attempts < ?",
          [id, maxAttempts],
        );
        return result.changes > 0 ? adapter.findVerification(id) : null;
      },

      async deleteVerification(id) {
        return (await d.execute("DELETE FROM rusauth_verifications WHERE id = ?", [id])).changes > 0;
      },

      async deleteUserVerifications(userId, purpose) {
        await d.execute("DELETE FROM rusauth_verifications WHERE user_id = ? AND (? IS NULL OR purpose = ?)", [
          userId,
          purpose ?? null,
          purpose ?? null,
        ]);
      },

      async addUserRole(userId, role, grantedBy) {
        try {
          const result = await d.execute(
            driver.dialect === "mysql"
              ? "INSERT IGNORE INTO rusauth_user_roles (user_id, role, granted_by, created_at) VALUES (?, ?, ?, ?)"
              : "INSERT OR IGNORE INTO rusauth_user_roles (user_id, role, granted_by, created_at) VALUES (?, ?, ?, ?)",
            [userId, role, grantedBy, now().getTime()],
          );
          return result.changes > 0;
        } catch {
          return false; // the user does not exist (foreign key)
        }
      },

      async removeUserRole(userId, role, { keepAtLeastOne }) {
        // Lock every holder first (MySQL: FOR UPDATE; SQLite: the write
        // transaction is exclusive), so two removals cannot both pass.
        return inTx(async (tx) => {
          const holders = (await tx.query(`SELECT user_id FROM rusauth_user_roles WHERE role = ?${forUpdate}`, [role])).map((r) =>
            String(r.user_id),
          );
          if (!holders.includes(userId)) return "not-found" as const;
          if (keepAtLeastOne && holders.length <= 1) return "last-holder" as const;
          await tx.execute("DELETE FROM rusauth_user_roles WHERE user_id = ? AND role = ?", [userId, role]);
          return "removed" as const;
        });
      },

      async listUsers(query) {
        const where: string[] = [];
        const params: unknown[] = [];
        if (!query.includeUnverified) where.push("u.email_verified = 1");
        if (query.role) {
          where.push("EXISTS (SELECT 1 FROM rusauth_user_roles r WHERE r.user_id = u.id AND r.role = ?)");
          params.push(query.role);
        }
        if (query.search) {
          where.push(`(LOWER(u.email) LIKE ? ESCAPE ${escape} OR LOWER(COALESCE(u.name, '')) LIKE ? ESCAPE ${escape})`);
          params.push(likePattern(query.search), likePattern(query.search));
        }
        if (query.cursor) {
          where.push("(u.created_at < ? OR (u.created_at = ? AND u.id < ?))");
          params.push(ms(query.cursor.createdAt), ms(query.cursor.createdAt), query.cursor.id);
        }
        params.push(query.limit);

        const rows = await d.query(
          `SELECT u.* FROM rusauth_users u ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
           ORDER BY u.created_at DESC, u.id DESC LIMIT ?`,
          params,
        );
        return usersFrom(rows);
      },

      async advanceTwoFactorStep(userId, step) {
        const result = await d.execute(
          "UPDATE rusauth_users SET two_factor_last_step = ? WHERE id = ? AND (two_factor_last_step IS NULL OR two_factor_last_step < ?)",
          [step, userId, step],
        );
        return result.changes > 0;
      },

      async replaceBackupCodes(userId, codeHashes) {
        await inTx(async (tx) => {
          await tx.execute("DELETE FROM rusauth_backup_codes WHERE user_id = ?", [userId]);
          for (const hash of codeHashes) {
            await tx.execute("INSERT INTO rusauth_backup_codes (user_id, code_hash) VALUES (?, ?)", [userId, hash]);
          }
        });
      },

      async consumeBackupCode(userId, codeHash) {
        return (await d.execute("DELETE FROM rusauth_backup_codes WHERE user_id = ? AND code_hash = ?", [userId, codeHash])).changes > 0;
      },

      async countBackupCodes(userId) {
        const rows = await d.query("SELECT COUNT(*) AS n FROM rusauth_backup_codes WHERE user_id = ?", [userId]);
        return Number(rows[0]?.n ?? 0);
      },

      async createOrganization(o) {
        try {
          await d.execute("INSERT INTO rusauth_organizations (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", [
            o.id, o.slug, o.name, ms(o.createdAt), ms(o.updatedAt),
          ]);
        } catch (error) {
          if (isUniqueViolation(error)) throw new UniqueViolationError("slug");
          throw error;
        }
      },
      async findOrganization(id) {
        const rows = await d.query("SELECT * FROM rusauth_organizations WHERE id = ?", [id]);
        return rows[0] ? orgFrom(rows[0]) : null;
      },
      async findOrganizationBySlug(slug) {
        const rows = await d.query("SELECT * FROM rusauth_organizations WHERE slug = ?", [slug]);
        return rows[0] ? orgFrom(rows[0]) : null;
      },
      async updateOrganization(id, patch) {
        try {
          await d.execute("UPDATE rusauth_organizations SET name = COALESCE(?, name), slug = COALESCE(?, slug), updated_at = ? WHERE id = ?", [
            patch.name ?? null, patch.slug ?? null, now().getTime(), id,
          ]);
        } catch (error) {
          if (isUniqueViolation(error)) throw new UniqueViolationError("slug");
          throw error;
        }
        return adapter.findOrganization(id);
      },
      async deleteOrganization(id) {
        return (await d.execute("DELETE FROM rusauth_organizations WHERE id = ?", [id])).changes > 0;
      },
      async addMember(m) {
        try {
          const result = await d.execute(
            driver.dialect === "mysql"
              ? "INSERT IGNORE INTO rusauth_members (organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?)"
              : "INSERT OR IGNORE INTO rusauth_members (organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?)",
            [m.organizationId, m.userId, m.role, ms(m.createdAt)],
          );
          return result.changes > 0;
        } catch {
          return false; // the organization or user does not exist
        }
      },
      async findMember(orgId, userId) {
        const rows = await d.query("SELECT * FROM rusauth_members WHERE organization_id = ? AND user_id = ?", [orgId, userId]);
        return rows[0] ? memberFrom(rows[0]) : null;
      },
      async listMembers(orgId) {
        return (await d.query("SELECT * FROM rusauth_members WHERE organization_id = ? ORDER BY created_at, user_id", [orgId])).map(memberFrom);
      },
      async listUserMemberships(userId) {
        const rows = await d.query(
          `SELECT m.role AS member_role, m.created_at AS member_created_at, o.*
           FROM rusauth_members m JOIN rusauth_organizations o ON o.id = m.organization_id
           WHERE m.user_id = ? ORDER BY o.name, o.id`,
          [userId],
        );
        return rows.map((row) => ({
          member: { organizationId: String(row.id), userId, role: String(row.member_role), createdAt: toDate(row.member_created_at) },
          organization: orgFrom(row),
        }));
      },
      async setMemberRole(orgId, userId, role, { protectedRoles }) {
        return inTx(async (tx) => {
          // Lock the organization's members (MySQL: FOR UPDATE; SQLite: the
          // write transaction is exclusive).
          const all = await tx.query(`SELECT user_id, role FROM rusauth_members WHERE organization_id = ?${forUpdate}`, [orgId]);
          const target = all.find((r) => String(r.user_id) === userId);
          if (!target) return "not-found" as const;

          const isProtected = (r: unknown) => r !== null && protectedRoles.includes(String(r));
          if (isProtected(target.role) && !isProtected(role)) {
            if (!all.some((r) => String(r.user_id) !== userId && isProtected(r.role))) return "last-owner" as const;
          }

          if (role === null) await tx.execute("DELETE FROM rusauth_members WHERE organization_id = ? AND user_id = ?", [orgId, userId]);
          else await tx.execute("UPDATE rusauth_members SET role = ? WHERE organization_id = ? AND user_id = ?", [role, orgId, userId]);
          return "done" as const;
        });
      },
      async createInvitation(i) {
        const values = [i.id, i.organizationId, i.email, i.role, i.invitedBy, ms(i.createdAt), ms(i.expiresAt)];
        const insert = "INSERT INTO rusauth_invitations (id, organization_id, email, role, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)";
        await d.execute(
          driver.dialect === "mysql"
            ? `${insert} ON DUPLICATE KEY UPDATE id = VALUES(id), role = VALUES(role), invited_by = VALUES(invited_by),
               created_at = VALUES(created_at), expires_at = VALUES(expires_at)`
            : `${insert} ON CONFLICT (organization_id, email) DO UPDATE SET id = excluded.id, role = excluded.role,
               invited_by = excluded.invited_by, created_at = excluded.created_at, expires_at = excluded.expires_at`,
          values,
        );
      },
      async findInvitation(id) {
        const rows = await d.query("SELECT * FROM rusauth_invitations WHERE id = ?", [id]);
        return rows[0] ? invitationFrom(rows[0]) : null;
      },
      async listInvitations(orgId) {
        return (await d.query("SELECT * FROM rusauth_invitations WHERE organization_id = ? ORDER BY created_at", [orgId])).map(invitationFrom);
      },
      async listInvitationsByEmail(email) {
        return (await d.query("SELECT * FROM rusauth_invitations WHERE email = ? ORDER BY created_at", [email])).map(invitationFrom);
      },
      async deleteInvitation(id) {
        return (await d.execute("DELETE FROM rusauth_invitations WHERE id = ?", [id])).changes > 0;
      },

      async findOAuthAccount(provider, providerAccountId) {
        const rows = await d.query("SELECT * FROM rusauth_accounts WHERE provider = ? AND provider_account_id = ?", [
          provider,
          providerAccountId,
        ]);
        return rows[0] ? accountFrom(rows[0]) : null;
      },

      async createOAuthAccount(a) {
        try {
          await d.execute(
            "INSERT INTO rusauth_accounts (provider, provider_account_id, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)",
            [a.provider, a.providerAccountId, a.userId, a.email, ms(a.createdAt)],
          );
        } catch (error) {
          if (isUniqueViolation(error)) throw new UniqueViolationError("oauth account");
          throw error;
        }
      },

      async listUserOAuthAccounts(userId) {
        return (await d.query("SELECT * FROM rusauth_accounts WHERE user_id = ? ORDER BY created_at", [userId])).map(accountFrom);
      },

      async hitRateLimit(key, windowMs) {
        const time = now().getTime();
        const resetAt = time + windowMs;
        await d.execute(
          driver.dialect === "mysql"
            ? `INSERT INTO rusauth_rate_limits (rl_key, count, reset_at) VALUES (?, 1, ?)
               ON DUPLICATE KEY UPDATE count = IF(reset_at <= ?, 1, count + 1), reset_at = IF(reset_at <= ?, VALUES(reset_at), reset_at)`
            : `INSERT INTO rusauth_rate_limits (rl_key, count, reset_at) VALUES (?, 1, ?)
               ON CONFLICT (rl_key) DO UPDATE SET
                 count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END,
                 reset_at = CASE WHEN reset_at <= ? THEN excluded.reset_at ELSE reset_at END`,
          [key, resetAt, time, time],
        );
        const rows = await d.query("SELECT count, reset_at FROM rusauth_rate_limits WHERE rl_key = ?", [key]);
        return { count: Number(rows[0]?.count ?? 1), resetAt: toDate(rows[0]?.reset_at ?? resetAt) };
      },

      async deleteExpired({ now: time, unverifiedUsersCreatedBefore }) {
        const t = time.getTime();
        const sessions = await d.execute("DELETE FROM rusauth_sessions WHERE expires_at <= ?", [t]);
        const verifications = await d.execute("DELETE FROM rusauth_verifications WHERE expires_at <= ?", [t]);
        await d.execute("DELETE FROM rusauth_rate_limits WHERE reset_at <= ?", [t]);
        await d.execute("DELETE FROM rusauth_invitations WHERE expires_at <= ?", [t]);
        const users = await d.execute("DELETE FROM rusauth_users WHERE email_verified = 0 AND created_at < ?", [
          unverifiedUsersCreatedBefore.getTime(),
        ]);
        return { users: users.changes, sessions: sessions.changes, verifications: verifications.changes };
      },
    };

    return adapter;
  }

  return build(driver, false);
}

/* ------------------------------------------------------------------ */
/* Drivers                                                             */
/* ------------------------------------------------------------------ */

/** The part of node:sqlite (DatabaseSync) and better-sqlite3 RusAuth uses. */
export interface SqliteDatabaseLike {
  exec(sql: string): unknown;
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number | bigint };
  };
}

/**
 * SQLite through node:sqlite (`new DatabaseSync(file)`) or better-sqlite3.
 * One connection: transactions are queued so they never interleave.
 * For one server process (SQLite files are not shared between servers).
 */
export function sqliteDriver(db: SqliteDatabaseLike): SqlDriver {
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");

  let queue: Promise<unknown> = Promise.resolve();

  /** Runs fn when every earlier transaction has finished. */
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }

  const convert = (params: unknown[]) => params.map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p === undefined ? null : p));

  function direct(): SqlDriver {
    return {
      dialect: "sqlite",
      async query(sql, params = []) {
        return db.prepare(sql).all(...convert(params)) as Row[];
      },
      async execute(sql, params = []) {
        return { changes: Number(db.prepare(sql).run(...convert(params)).changes) };
      },
      transaction: (fn) => fn(direct()),
    };
  }

  const inside = direct();

  const outside: SqlDriver = {
    dialect: "sqlite",
    // Single statements also wait for open transactions, so they never run
    // in the middle of someone else's transaction.
    query: (sql, params) => exclusive(() => inside.query(sql, params)),
    execute: (sql, params) => exclusive(() => inside.execute(sql, params)),
    transaction: (fn) =>
      exclusive(async () => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn(inside);
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }),
  };

  return outside;
}

/** The part of a mysql2/promise Pool RusAuth uses. */
export interface MysqlPoolLike {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
  getConnection(): Promise<{
    query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
    beginTransaction(): Promise<void>;
    commit(): Promise<void>;
    rollback(): Promise<void>;
    release(): void;
  }>;
}

/**
 * MySQL 8+ or MariaDB 10.5+ through mysql2:
 * `mysqlDriver(mysql.createPool({ uri: process.env.DATABASE_URL }))`.
 */
export function mysqlDriver(pool: MysqlPoolLike): SqlDriver {
  const convert = (params: unknown[]) => params.map((p) => (p === undefined ? null : p));

  function on(target: { query: MysqlPoolLike["query"] }, transaction: SqlDriver["transaction"]): SqlDriver {
    return {
      dialect: "mysql",
      async query(sql, params = []) {
        const [rows] = await target.query(sql, convert(params));
        return rows as Row[];
      },
      async execute(sql, params = []) {
        const [result] = await target.query(sql, convert(params));
        return { changes: Number((result as { affectedRows?: number }).affectedRows ?? 0) };
      },
      transaction,
    };
  }

  const root: SqlDriver = on(pool, async (fn) => {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const tx: SqlDriver = on(connection, (inner) => inner(tx));
      const result = await fn(tx);
      await connection.commit();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        // The connection is broken; the original error matters more.
      }
      throw error;
    } finally {
      connection.release();
    }
  });

  return root;
}

/* ------------------------------------------------------------------ */
/* Short forms                                                         */
/* ------------------------------------------------------------------ */

export const sqliteAdapter = (db: SqliteDatabaseLike, options?: { now?: () => Date }) => sqlAdapter(sqliteDriver(db), options);
export const mysqlAdapter = (pool: MysqlPoolLike, options?: { now?: () => Date }) => sqlAdapter(mysqlDriver(pool), options);
export const migrateSqlite = (db: SqliteDatabaseLike) => migrateSql(sqliteDriver(db));
export const migrateMysql = (pool: MysqlPoolLike) => migrateSql(mysqlDriver(pool));
