import { memoryAdapter } from "../src/adapters/memory.ts";
import { migrate, postgresAdapter } from "../src/adapters/postgres.ts";
import { createAuth, type RusAuthConfig } from "../src/auth.ts";
import { memoryEmail } from "../src/email/index.ts";
import { scryptHasher } from "../src/password.ts";
import type { DatabaseAdapter } from "../src/types.ts";
import { wirePool } from "./pg-wire.ts";

export const SECRET = "test-secret-test-secret-test-secret-0001";
export const PASSWORD = "correct horse battery";

export type Kind = "memory" | "postgres";

/** Postgres runs when RUSAUTH_TEST_PG=host:port:user:database is set. */
export function adapterKinds(): Kind[] {
  return process.env.RUSAUTH_TEST_PG ? ["memory", "postgres"] : ["memory"];
}

let pool: ReturnType<typeof wirePool> | null = null;

export async function pgPool() {
  if (!pool) {
    const [host = "127.0.0.1", port = "5432", user = "postgres", database = "postgres"] =
      (process.env.RUSAUTH_TEST_PG ?? "").split(":");
    pool = wirePool({ host, port: Number(port), user, database });
    await pool.query(
      "DROP TABLE IF EXISTS rusauth_accounts, rusauth_user_roles, rusauth_rate_limits, rusauth_verifications, rusauth_sessions, rusauth_users, rusauth_schema_migrations CASCADE",
    );
    await migrate(pool);
  }
  return pool;
}

export function closePool() {
  pool?.end();
  pool = null;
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
      "TRUNCATE rusauth_accounts, rusauth_user_roles, rusauth_rate_limits, rusauth_verifications, rusauth_sessions, rusauth_users CASCADE",
    );
    db = postgresAdapter(p, { now: clock.now });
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
