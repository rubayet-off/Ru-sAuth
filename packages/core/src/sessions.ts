import { randomId, randomToken, sha256 } from "./crypto.ts";
import type {
  DatabaseAdapter,
  RequestContext,
  Session,
  SessionRecord,
  UserRecord,
} from "./types.ts";

export interface SessionOptions {
  /** Session lifetime in seconds. Default 10 days. */
  expiresIn: number;
  /**
   * How often an active session's expiry is pushed forward, in seconds.
   * Default 1 day: a session used at least once a day never expires, and the
   * database is written at most once a day per session.
   */
  updateAge: number;
}

export const DEFAULT_SESSION_OPTIONS: SessionOptions = {
  expiresIn: 10 * 24 * 60 * 60,
  updateAge: 24 * 60 * 60,
};

export interface IssuedSession {
  /** Give this to the client once (cookie or bearer). It is never stored. */
  token: string;
  session: Session;
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export function toSession(record: SessionRecord): Session {
  const { tokenHash: _tokenHash, ...session } = record;
  return session;
}

function clip(value: string | null | undefined, max: number): string | null {
  if (!value) return null;
  return value.slice(0, max);
}

export function createSessionManager(
  options: SessionOptions,
  now: () => Date,
) {
  return {
    async create(
      db: DatabaseAdapter,
      userId: string,
      context: RequestContext,
    ): Promise<IssuedSession> {
      const token = randomToken(32);
      const createdAt = now();

      const record: SessionRecord = {
        id: randomId(),
        tokenHash: sha256(token),
        userId,
        createdAt,
        lastActiveAt: createdAt,
        expiresAt: new Date(createdAt.getTime() + options.expiresIn * 1000),
        ipAddress: clip(context.ipAddress, 64),
        userAgent: clip(context.userAgent, 512),
      };

      await db.createSession(record);

      return { token, session: toSession(record) };
    },

    /**
     * Resolves a token to its session and user. Returns null for unknown,
     * malformed or expired tokens (and deletes expired sessions).
     */
    async validate(
      db: DatabaseAdapter,
      token: unknown,
    ): Promise<{ record: SessionRecord; user: UserRecord } | null> {
      if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return null;

      const record = await db.findSessionByTokenHash(sha256(token));

      if (!record) return null;

      const current = now();

      if (record.expiresAt.getTime() <= current.getTime()) {
        await db.deleteSession(record.id);
        return null;
      }

      const user = await db.findUserById(record.userId);

      if (!user) {
        await db.deleteSession(record.id);
        return null;
      }

      // Sliding expiry, written at most once per updateAge.
      const refreshAfter =
        record.expiresAt.getTime() - (options.expiresIn - options.updateAge) * 1000;

      if (current.getTime() >= refreshAfter) {
        const expiresAt = new Date(current.getTime() + options.expiresIn * 1000);

        await db.updateSession(record.id, { expiresAt, lastActiveAt: current });

        record.expiresAt = expiresAt;
        record.lastActiveAt = current;
      }

      return { record, user };
    },
  };
}

export type SessionManager = ReturnType<typeof createSessionManager>;
