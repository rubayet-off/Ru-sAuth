import { memoryAdapter } from "../src/adapters/memory.ts";
import { migrate, postgresAdapter } from "../src/adapters/postgres.ts";
import { migrateMysql, mysqlAdapter, type MysqlPoolLike } from "../src/adapters/mysql.ts";
import { migrateSqlite, sqliteAdapter, type SqliteDatabaseLike } from "../src/adapters/sqlite.ts";
import { createAuth, type RusAuthConfig } from "../src/auth.ts";
import { memoryEmail } from "../src/email/index.ts";
import { scryptHasher } from "../src/password.ts";
import type { DatabaseAdapter } from "../src/types.ts";
import { wirePool } from "./pg-wire.ts";

export const SECRET = "test-secret-test-secret-test-secret-0001";
export const PASSWORD = "correct horse battery";

export type Kind = "memory" | "sqlite" | "postgres" | "mysql";

/**
 * Memory and SQLite (node:sqlite, Node 22.5+) always run. Postgres runs when
 * RUSAUTH_TEST_PG=host:port:user:database is set; MySQL when
 * RUSAUTH_TEST_MYSQL=mysql://user:pass@host:port/database is set (and
 * mysql2 is installed). Use empty test databases: tables are dropped.
 */
export function adapterKinds(): Kind[] {
  return [
    "memory",
    ...(sqliteAvailable ? (["sqlite"] as const) : []),
    ...(process.env.RUSAUTH_TEST_PG ? (["postgres"] as const) : []),
    ...(process.env.RUSAUTH_TEST_MYSQL ? (["mysql"] as const) : []),
  ];
}

type SqliteModule = { DatabaseSync: new (path: string) => SqliteDatabaseLike };
let sqliteModule: SqliteModule | null = null;
try {
  sqliteModule = (await import("node:sqlite" as string)) as unknown as SqliteModule;
} catch {
  sqliteModule = null;
}
const sqliteAvailable = sqliteModule !== null;

let mysqlPool: MysqlPoolLike & { end(): Promise<void> } | null = null;

async function mysqlTestPool() {
  if (!mysqlPool) {
    const mysql = (await import("mysql2/promise" as string)) as {
      createPool(o: { uri: string; connectionLimit: number }): MysqlPoolLike & { end(): Promise<void> };
    };
    mysqlPool = mysql.createPool({ uri: process.env.RUSAUTH_TEST_MYSQL!, connectionLimit: 5 });
    await mysqlPool.query("SET FOREIGN_KEY_CHECKS = 0");
    for (const table of MYSQL_TABLES) await mysqlPool.query(`DROP TABLE IF EXISTS ${table}`);
    await mysqlPool.query("DROP TABLE IF EXISTS rusauth_schema_migrations");
    await mysqlPool.query("SET FOREIGN_KEY_CHECKS = 1");
    await migrateMysql(mysqlPool);
  }
  return mysqlPool;
}

const MYSQL_TABLES = [
  "rusauth_invitations",
  "rusauth_members",
  "rusauth_organizations",
  "rusauth_backup_codes",
  "rusauth_accounts",
  "rusauth_user_roles",
  "rusauth_rate_limits",
  "rusauth_verifications",
  "rusauth_sessions",
  "rusauth_users",
];

let pool: ReturnType<typeof wirePool> | null = null;

export async function pgPool() {
  if (!pool) {
    const [host = "127.0.0.1", port = "5432", user = "postgres", database = "postgres"] =
      (process.env.RUSAUTH_TEST_PG ?? "").split(":");
    pool = wirePool({ host, port: Number(port), user, database });
    await pool.query(
      "DROP TABLE IF EXISTS rusauth_invitations, rusauth_members, rusauth_organizations, rusauth_backup_codes, rusauth_accounts, rusauth_user_roles, rusauth_rate_limits, rusauth_verifications, rusauth_sessions, rusauth_users, rusauth_schema_migrations CASCADE",
    );
    await migrate(pool);
  }
  return pool;
}

export function closePool() {
  pool?.end();
  pool = null;
  void mysqlPool?.end();
  mysqlPool = null;
}

export function makeClock(start = "2026-01-01T00:00:00.000Z") {
  let time = new Date(start).getTime();
  return {
    now: () => new Date(time),
    advance(seconds: number) {
      time += seconds * 1000;
    },
  };
}

export async function setup(kind: Kind, overrides: Partial<RusAuthConfig> = {}) {
  const clock = makeClock();
  const email = memoryEmail();

  let db: DatabaseAdapter;

  if (kind === "postgres") {
    const p = await pgPool();
    await p.query(
      "TRUNCATE rusauth_invitations, rusauth_members, rusauth_organizations, rusauth_backup_codes, rusauth_accounts, rusauth_user_roles, rusauth_rate_limits, rusauth_verifications, rusauth_sessions, rusauth_users CASCADE",
    );
    db = postgresAdapter(p, { now: clock.now });
  } else if (kind === "sqlite") {
    const file = new sqliteModule!.DatabaseSync(":memory:");
    await migrateSqlite(file);
    db = sqliteAdapter(file, { now: clock.now });
  } else if (kind === "mysql") {
    const p = await mysqlTestPool();
    const conn = await p.getConnection();
    try {
      await conn.query("SET FOREIGN_KEY_CHECKS = 0");
      for (const table of MYSQL_TABLES) await conn.query(`TRUNCATE TABLE ${table}`);
      await conn.query("SET FOREIGN_KEY_CHECKS = 1");
    } finally {
      conn.release();
    }
    db = mysqlAdapter(p, { now: clock.now });
  } else {
    db = memoryAdapter({ now: clock.now });
  }

  const auth = createAuth({
    secret: SECRET,
    database: db,
    email: { adapter: email, appName: "Test App" },
    password: { hasher: scryptHasher({ logN: 10 }) },
    rateLimit: false,
    now: clock.now,
    logger: { error: () => {} },
    ...overrides,
  });

  function lastCode(): string {
    const last = email.sent.at(-1);
    const match = last ? /\b(\d{6})\b/.exec(last.text) : null;
    if (!match) throw new Error("No code was emailed");
    return match[1]!;
  }

  async function signedUpUser(address = "user@example.com", password = PASSWORD) {
    const signUp = await auth.api.signUp({ email: address, password, name: "Test User" });
    if (!signUp.ok) throw new Error(`signUp failed: ${signUp.error.code}`);

    const verified = await auth.api.verifyEmail({
      verificationId: signUp.data.verification.verificationId,
      code: lastCode(),
    });
    if (!verified.ok || !verified.data.session) throw new Error("verifyEmail failed");

    return { user: verified.data.user, token: verified.data.session.token };
  }

  return { auth, api: auth.api, db, email, clock, lastCode, signedUpUser };
}

/** Returns a code that is not `code` (same length). */
export function wrongCode(code: string): string {
  return code === "000000" ? "111111" : "000000";
}
