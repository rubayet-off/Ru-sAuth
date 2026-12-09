import {
  UniqueViolationError,
  type DatabaseAdapter,
  type SessionRecord,
  type UserRecord,
  type VerificationRecord,
} from "../types.ts";

/**
 * In-memory database for tests and local experiments. Data is lost when the
 * process stops, and it is not shared between server instances: never use it
 * in production.
 */
export function memoryAdapter(options: { now?: () => Date } = {}): DatabaseAdapter & {
  data: {
    users: Map<string, UserRecord>;
    sessions: Map<string, SessionRecord>;
    verifications: Map<string, VerificationRecord>;
  };
} {
  const now = options.now ?? (() => new Date());
  const users = new Map<string, UserRecord>();
  const sessions = new Map<string, SessionRecord>();
  const verifications = new Map<string, VerificationRecord>();
  const windows = new Map<string, { count: number; resetAt: Date }>();

  const copy = <T extends object>(value: T | undefined | null): T | null =>
    value ? structuredClone(value) : null;

  function removeUserData(userId: string) {
    for (const [id, s] of sessions) if (s.userId === userId) sessions.delete(id);
    for (const [id, v] of verifications) if (v.userId === userId) verifications.delete(id);
  }

  const adapter: DatabaseAdapter = {
    // Single-threaded JS: each awaited call is atomic, which is what the
    // contract needs. There is no rollback, so this is not a full transaction.
    transaction: (fn) => fn(adapter),

    async findUserById(id) {
      return copy(users.get(id));
    },

    async findUserByEmail(email) {
      for (const user of users.values()) if (user.email === email) return copy(user);
      return null;
    },

    async createUser(input) {
      for (const user of users.values()) {
        if (user.email === input.email) throw new UniqueViolationError("email");
      }

      const time = now();
      const record: UserRecord = { ...input, image: null, createdAt: time, updatedAt: time };
      users.set(record.id, record);

      return copy(record)!;
    },

    async updateUser(id, patch) {
      const user = users.get(id);
      if (!user) return null;

      if (patch.email && patch.email !== user.email) {
        for (const other of users.values()) {
          if (other.email === patch.email) throw new UniqueViolationError("email");
        }
      }

      Object.assign(user, patch, { updatedAt: now() });
      return copy(user);
    },

    async deleteUser(id) {
      removeUserData(id);
      return users.delete(id);
    },

    async createSession(session) {
      sessions.set(session.id, structuredClone(session));
    },

    async findSessionByTokenHash(tokenHash) {
      for (const session of sessions.values()) {
        if (session.tokenHash === tokenHash) return copy(session);
      }
      return null;
    },

    async listUserSessions(userId) {
      return [...sessions.values()].filter((s) => s.userId === userId).map((s) => copy(s)!);
    },

    async updateSession(id, patch) {
      const session = sessions.get(id);
      if (session) Object.assign(session, patch);
    },

    async deleteSession(id, userId) {
      const session = sessions.get(id);
      if (!session || (userId !== undefined && session.userId !== userId)) return false;
      return sessions.delete(id);
    },

    async deleteUserSessions(userId, exceptId) {
      let count = 0;
      for (const [id, s] of sessions) {
        if (s.userId === userId && id !== exceptId) {
          sessions.delete(id);
          count += 1;
        }
      }
      return count;
    },

    async createVerification(record) {
      for (const [id, v] of verifications) {
        if (v.userId === record.userId && v.purpose === record.purpose) verifications.delete(id);
      }
      verifications.set(record.id, structuredClone(record));
    },

    async findVerification(id) {
      return copy(verifications.get(id));
    },

    async findLatestVerification(userId, purpose) {
      let latest: VerificationRecord | undefined;
      for (const v of verifications.values()) {
        if (v.userId === userId && v.purpose === purpose && (!latest || v.createdAt > latest.createdAt)) {
          latest = v;
        }
      }
      return copy(latest);
    },

    async consumeVerificationAttempt(id, maxAttempts) {
      const record = verifications.get(id);
      if (!record || record.attempts >= maxAttempts) return null;

      record.attempts += 1;
      return copy(record);
    },

    async deleteVerification(id) {
      return verifications.delete(id);
    },

    async deleteUserVerifications(userId, purpose) {
      for (const [id, v] of verifications) {
        if (v.userId === userId && (!purpose || v.purpose === purpose)) verifications.delete(id);
      }
    },

    async hitRateLimit(key, windowMs) {
      const current = now();
      let window = windows.get(key);

      if (!window || window.resetAt <= current) {
        window = { count: 0, resetAt: new Date(current.getTime() + windowMs) };
        windows.set(key, window);
      }

      window.count += 1;
      return { count: window.count, resetAt: new Date(window.resetAt) };
    },

    async deleteExpired({ now: time, unverifiedUsersCreatedBefore }) {
      let removedUsers = 0;
      let removedSessions = 0;
      let removedVerifications = 0;

      for (const [id, s] of sessions) {
        if (s.expiresAt <= time) {
          sessions.delete(id);
          removedSessions += 1;
        }
      }

      for (const [id, v] of verifications) {
        if (v.expiresAt <= time) {
          verifications.delete(id);
          removedVerifications += 1;
        }
      }

      for (const [key, w] of windows) if (w.resetAt <= time) windows.delete(key);

      for (const [id, u] of users) {
        if (!u.emailVerified && u.createdAt < unverifiedUsersCreatedBefore) {
          removeUserData(id);
          users.delete(id);
          removedUsers += 1;
        }
      }

      return { users: removedUsers, sessions: removedSessions, verifications: removedVerifications };
    },
  };

  return Object.assign(adapter, { data: { users, sessions, verifications } });
}
