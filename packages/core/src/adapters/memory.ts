import {
  UniqueViolationError,
  type DatabaseAdapter,
  type InvitationRecord,
  type MemberRecord,
  type OAuthAccountRecord,
  type OrganizationRecord,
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
  const roles = new Map<string, Set<string>>();
  const accounts = new Map<string, OAuthAccountRecord>();
  const backupCodes = new Map<string, Set<string>>();
  const organizations = new Map<string, OrganizationRecord>();
  const members = new Map<string, MemberRecord>(); // `${orgId}\u0000${userId}`
  const invitations = new Map<string, InvitationRecord>();
  const memberKey = (orgId: string, userId: string) => `${orgId}\u0000${userId}`;
  const accountKey = (provider: string, id: string) => `${provider}\u0000${id}`;

  const copy = <T extends object>(value: T | undefined | null): T | null =>
    value ? structuredClone(value) : null;

  /** A user record with its current roles attached. */
  function withRoles(user: UserRecord | undefined | null): UserRecord | null {
    if (!user) return null;
    const record = structuredClone(user);
    record.roles = [...(roles.get(user.id) ?? [])];
    return record;
  }

  function removeUserData(userId: string) {
    roles.delete(userId);
    backupCodes.delete(userId);
    for (const [key, m] of members) if (m.userId === userId) members.delete(key);
    for (const [key, a] of accounts) if (a.userId === userId) accounts.delete(key);
    for (const [id, s] of sessions) if (s.userId === userId) sessions.delete(id);
    for (const [id, v] of verifications) if (v.userId === userId) verifications.delete(id);
  }

  const adapter: DatabaseAdapter = {
    // Single-threaded JS: each awaited call is atomic, which is what the
    // contract needs. There is no rollback, so this is not a full transaction.
    transaction: (fn) => fn(adapter),

    async findUserById(id) {
      return withRoles(users.get(id));
    },

    async findUserByEmail(email) {
      for (const user of users.values()) if (user.email === email) return withRoles(user);
      return null;
    },

    async createUser(input) {
      for (const user of users.values()) {
        if (user.email === input.email) throw new UniqueViolationError("email");
      }

      const time = now();
      const record: UserRecord = {
        ...input,
        image: null,
        imageKey: null,
        roles: [],
        bannedAt: null,
        banReason: null,
        bannedUntil: null,
        twoFactorSecret: null,
        twoFactorEnabledAt: null,
        twoFactorLastStep: null,
        createdAt: time,
        updatedAt: time,
      };
      users.set(record.id, record);

      return withRoles(record)!;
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
      return withRoles(user);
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

    async addUserRole(userId, role) {
      if (!users.has(userId)) return false;
      const set = roles.get(userId) ?? new Set<string>();
      if (set.has(role)) return false;
      set.add(role);
      roles.set(userId, set);
      return true;
    },

    async removeUserRole(userId, role, { keepAtLeastOne }) {
      const set = roles.get(userId);
      if (!set?.has(role)) return "not-found";

      if (keepAtLeastOne) {
        let holders = 0;
        for (const s of roles.values()) if (s.has(role)) holders += 1;
        if (holders <= 1) return "last-holder";
      }

      set.delete(role);
      return "removed";
    },

    async listUsers(query) {
      const search = query.search?.toLowerCase();

      return [...users.values()]
        .filter((u) => query.includeUnverified || u.emailVerified)
        .filter((u) => !query.role || roles.get(u.id)?.has(query.role))
        .filter(
          (u) =>
            !search || u.email.includes(search) || (u.name?.toLowerCase().includes(search) ?? false),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
        .filter(
          (u) =>
            !query.cursor ||
            u.createdAt < query.cursor.createdAt ||
            (u.createdAt.getTime() === query.cursor.createdAt.getTime() && u.id < query.cursor.id),
        )
        .slice(0, query.limit)
        .map((u) => withRoles(u)!);
    },

    async advanceTwoFactorStep(userId, step) {
      const user = users.get(userId);
      if (!user || (user.twoFactorLastStep !== null && user.twoFactorLastStep >= step)) return false;
      user.twoFactorLastStep = step;
      return true;
    },

    async replaceBackupCodes(userId, codeHashes) {
      if (codeHashes.length === 0) backupCodes.delete(userId);
      else backupCodes.set(userId, new Set(codeHashes));
    },

    async consumeBackupCode(userId, codeHash) {
      return backupCodes.get(userId)?.delete(codeHash) ?? false;
    },

    async countBackupCodes(userId) {
      return backupCodes.get(userId)?.size ?? 0;
    },

    async createOrganization(org) {
      for (const o of organizations.values()) if (o.slug === org.slug) throw new UniqueViolationError("slug");
      organizations.set(org.id, structuredClone(org));
    },
    async findOrganization(id) {
      return copy(organizations.get(id));
    },
    async findOrganizationBySlug(slug) {
      for (const o of organizations.values()) if (o.slug === slug) return copy(o);
      return null;
    },
    async updateOrganization(id, patch) {
      const org = organizations.get(id);
      if (!org) return null;
      if (patch.slug && patch.slug !== org.slug) {
        for (const o of organizations.values()) if (o.slug === patch.slug) throw new UniqueViolationError("slug");
      }
      Object.assign(org, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)), { updatedAt: now() });
      return copy(org);
    },
    async deleteOrganization(id) {
      for (const [key, m] of members) if (m.organizationId === id) members.delete(key);
      for (const [key, i] of invitations) if (i.organizationId === id) invitations.delete(key);
      return organizations.delete(id);
    },
    async addMember(member) {
      const key = memberKey(member.organizationId, member.userId);
      if (members.has(key) || !organizations.has(member.organizationId) || !users.has(member.userId)) return false;
      members.set(key, structuredClone(member));
      return true;
    },
    async findMember(orgId, userId) {
      return copy(members.get(memberKey(orgId, userId)));
    },
    async listMembers(orgId) {
      return [...members.values()].filter((m) => m.organizationId === orgId).map((m) => copy(m)!);
    },
    async listUserMemberships(userId) {
      return [...members.values()]
        .filter((m) => m.userId === userId && organizations.has(m.organizationId))
        .map((m) => ({ member: copy(m)!, organization: copy(organizations.get(m.organizationId))! }));
    },
    async setMemberRole(orgId, userId, role, { protectedRoles }) {
      const member = members.get(memberKey(orgId, userId));
      if (!member) return "not-found";
      const isProtected = (r: string | null) => r !== null && protectedRoles.includes(r);
      if (isProtected(member.role) && !isProtected(role)) {
        const others = [...members.values()].filter((m) => m.organizationId === orgId && m.userId !== userId && isProtected(m.role));
        if (others.length === 0) return "last-owner";
      }
      if (role === null) members.delete(memberKey(orgId, userId));
      else member.role = role;
      return "done";
    },
    async createInvitation(invitation) {
      for (const [key, i] of invitations) {
        if (i.organizationId === invitation.organizationId && i.email === invitation.email) invitations.delete(key);
      }
      invitations.set(invitation.id, structuredClone(invitation));
    },
    async findInvitation(id) {
      return copy(invitations.get(id));
    },
    async listInvitations(orgId) {
      return [...invitations.values()].filter((i) => i.organizationId === orgId).map((i) => copy(i)!);
    },
    async listInvitationsByEmail(email) {
      return [...invitations.values()].filter((i) => i.email === email).map((i) => copy(i)!);
    },
    async deleteInvitation(id) {
      return invitations.delete(id);
    },

    async findOAuthAccount(provider, providerAccountId) {
      return copy(accounts.get(accountKey(provider, providerAccountId)));
    },

    async createOAuthAccount(record) {
      const key = accountKey(record.provider, record.providerAccountId);
      if (accounts.has(key)) throw new UniqueViolationError("oauth account");
      if (!users.has(record.userId)) throw new Error("User does not exist");
      accounts.set(key, structuredClone(record));
    },

    async listUserOAuthAccounts(userId) {
      return [...accounts.values()].filter((a) => a.userId === userId).map((a) => copy(a)!);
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
      for (const [key, i] of invitations) if (i.expiresAt <= time) invitations.delete(key);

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
