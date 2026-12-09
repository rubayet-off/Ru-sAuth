import { createKeyRing, randomId } from "./crypto.ts";
import { defaultCodeTemplate, type CodeEmailTemplate } from "./email/index.ts";
import { fail, ok, RusAuthConfigError, type Result } from "./errors.ts";
import {
  argon2idHasher,
  checkPassword,
  createPasswordService,
  DEFAULT_PASSWORD_POLICY,
  type PasswordPolicy,
} from "./password.ts";
import {
  createRateLimiter,
  DEFAULT_RATE_LIMITS,
  type RateLimitRules,
} from "./rate-limit.ts";
import {
  createSessionManager,
  DEFAULT_SESSION_OPTIONS,
  toSession,
  type IssuedSession,
  type SessionOptions,
} from "./sessions.ts";
import {
  UniqueViolationError,
  type DatabaseAdapter,
  type EmailAdapter,
  type PasswordHasher,
  type RequestContext,
  type Session,
  type User,
  type UserRecord,
  type VerificationPurpose,
} from "./types.ts";
import { isValidEmail, normalizeEmail, normalizeName } from "./validation.ts";
import {
  createVerificationEngine,
  DEFAULT_VERIFICATION_OPTIONS,
  type CodeChallenge,
  type VerificationOptions,
} from "./verification.ts";

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

export interface RusAuthConfig {
  /** Random secret, at least 32 characters. An array (newest first) allows rotation. */
  secret: string | string[];
  database: DatabaseAdapter;
  email: {
    adapter: EmailAdapter;
    /** Shown in emails. */
    appName: string;
    templates?: Partial<Record<VerificationPurpose, CodeEmailTemplate>>;
  };
  password?: {
    /** Default: Argon2id (needs @node-rs/argon2). */
    hasher?: PasswordHasher;
    policy?: Partial<PasswordPolicy>;
    /**
     * Checks hashes made by another system (for example bcrypt from an older
     * app). A user signing in with a legacy hash is re-hashed automatically.
     */
    legacyVerify?: (hash: string, password: string) => Promise<boolean>;
  };
  session?: Partial<SessionOptions>;
  verification?: Partial<VerificationOptions>;
  /** Override limits, or `false` to disable (tests only). */
  rateLimit?: Partial<RateLimitRules> | false;
  signUp?: {
    /** Sign the user in right after the email code is verified. Default true. */
    autoSignInAfterVerification?: boolean;
    /** Minutes before an unverified sign-up may be deleted by cleanup. Default 60. */
    unverifiedUserTtlMinutes?: number;
  };
  /**
   * Runs work after the response (for example Vercel `waitUntil` or Next.js
   * `after`). Used for password-reset emails so the response time does not
   * reveal whether an account exists.
   */
  backgroundTask?: (task: Promise<unknown>) => void;
  logger?: { error: (message: string, error?: unknown) => void };
  /** For tests. */
  now?: () => Date;
}

/* ------------------------------------------------------------------ */
/* Public result shapes                                                */
/* ------------------------------------------------------------------ */

export interface SignedIn {
  user: User;
  /** `token` must be stored by the client (cookie or bearer) and never logged. */
  session: IssuedSession;
}

export interface PendingVerification {
  user: User;
  verification: CodeChallenge;
  /** False when the email provider failed. The user can request a new code. */
  emailSent: boolean;
}

export type SessionWithFlag = Session & { current: boolean };

export function toUser(record: UserRecord): User {
  const { passwordHash, ...user } = record;
  return { ...user, hasPassword: passwordHash !== null };
}

/* ------------------------------------------------------------------ */
/* createAuth                                                          */
/* ------------------------------------------------------------------ */

export function createAuth(config: RusAuthConfig) {
  if (!config.database) throw new RusAuthConfigError("`database` is required.");
  if (!config.email?.adapter) throw new RusAuthConfigError("`email.adapter` is required.");
  if (!config.email.appName) throw new RusAuthConfigError("`email.appName` is required.");

  const db = config.database;
  const now = config.now ?? (() => new Date());
  const keys = createKeyRing(config.secret);
  const logger = config.logger ?? { error: (m: string, e?: unknown) => console.error(`[rusauth] ${m}`, e) };
  const logError = (message: string, error: unknown) => logger.error(message, error);

  const policy: PasswordPolicy = { ...DEFAULT_PASSWORD_POLICY, ...config.password?.policy };
  const hasher = config.password?.hasher ?? argon2idHasher();
  const passwords = createPasswordService(hasher, config.password?.legacyVerify);

  const sessionOptions = { ...DEFAULT_SESSION_OPTIONS, ...config.session };
  const sessions = createSessionManager(sessionOptions, now);

  const verificationOptions = { ...DEFAULT_VERIFICATION_OPTIONS, ...config.verification };
  const codes = createVerificationEngine({
    keys,
    options: verificationOptions,
    email: config.email.adapter,
    appName: config.email.appName,
    templates: config.email.templates ?? {},
    defaultTemplate: defaultCodeTemplate,
    now,
    logError,
  });

  const limiter = createRateLimiter(
    db,
    keys,
    config.rateLimit === false ? false : { ...DEFAULT_RATE_LIMITS, ...config.rateLimit },
  );

  const autoSignIn = config.signUp?.autoSignInAfterVerification ?? true;
  const unverifiedTtlMinutes = config.signUp?.unverifiedUserTtlMinutes ?? 60;

  async function limited(
    hits: Parameters<typeof limiter.check>[0],
  ): Promise<Result<never> | null> {
    const result = await limiter.check(hits);
    return result.limited ? fail("RATE_LIMITED", { retryAfter: result.retryAfter }) : null;
  }

  async function weakPassword(password: unknown, email: string): Promise<Result<never> | null> {
    const problems = await checkPassword(password, policy, { email });
    return problems.length > 0 ? fail("WEAK_PASSWORD", { details: { problems } }) : null;
  }

  async function requireSession(token: unknown) {
    const resolved = await sessions.validate(db, token);
    return resolved ?? null;
  }

  const api = {
    /* ---------------------------- Sign up ---------------------------- */

    /**
     * Creates an unverified account and emails a code. A pending (unverified)
     * sign-up for the same email is replaced with a new user id, so a stranger
     * cannot get the owner to verify an account whose password they chose.
     */
    async signUp(
      input: { email: unknown; password: unknown; name?: unknown },
      context: RequestContext = {},
    ): Promise<Result<PendingVerification>> {
      const email = normalizeEmail(input.email);
      if (!isValidEmail(email)) return fail("INVALID_EMAIL");

      const name = normalizeName(input.name);
      if (name === undefined) return fail("INVALID_INPUT", { details: { field: "name" } });

      const weak = await weakPassword(input.password, email);
      if (weak) return weak;

      const blocked = await limited([
        ["signUpPerIp", context.ipAddress],
        ["sendCodePerEmail", email],
      ]);
      if (blocked) return blocked;

      const passwordHash = await passwords.hash(input.password as string);
      const id = randomId();

      let created: UserRecord;

      try {
        const outcome = await db.transaction(async (tx): Promise<Result<UserRecord>> => {
          const existing = await tx.findUserByEmail(email);

          if (existing?.emailVerified) return fail("EMAIL_IN_USE");

          if (existing) {
            const latest = await tx.findLatestVerification(existing.id, "email-verification");
            const wait = codes.cooldownLeft(latest);

            if (wait > 0) return fail("RATE_LIMITED", { retryAfter: wait });

            await tx.deleteUser(existing.id);
          }

          return ok(
            await tx.createUser({ id, email, emailVerified: false, name, passwordHash }),
          );
        });

        if (!outcome.ok) return outcome;
        created = outcome.data;
      } catch (error) {
        if (error instanceof UniqueViolationError) return fail("EMAIL_IN_USE");
        throw error;
      }

      const issued = await codes.issue(db, {
        userId: created.id,
        email,
        purpose: "email-verification",
      });

      return ok({ user: toUser(created), verification: issued.challenge, emailSent: issued.sent });
    },

    /** Confirms the email with the code. Signs in unless disabled in config. */
    async verifyEmail(
      input: { verificationId: unknown; code: unknown },
      context: RequestContext = {},
    ): Promise<Result<{ user: User; session: IssuedSession | null }>> {
      const blocked = await limited([["verifyCodePerIp", context.ipAddress]]);
      if (blocked) return blocked;

      const checked = await codes.check(db, {
        verificationId: input.verificationId,
        code: input.code,
        purpose: "email-verification",
        consume: true,
      });
      if (!checked.ok) return checked;

      const record = checked.data;

      return db.transaction(async (tx) => {
        const user = await tx.findUserById(record.userId);

        // The account was replaced or its email changed since the code was sent.
        if (!user || user.email !== record.email) return fail("INVALID_CODE");

        const verified = user.emailVerified
          ? user
          : ((await tx.updateUser(user.id, { emailVerified: true })) ?? user);

        await tx.deleteUserVerifications(user.id, "email-verification");

        const session = autoSignIn ? await sessions.create(tx, user.id, context) : null;

        return ok({ user: toUser(verified), session });
      });
    },

    /**
     * Sends a new code for an existing challenge (respecting the cooldown).
     * Unknown ids get a decoy so this cannot be used to probe accounts.
     */
    async resendCode(
      input: { verificationId: unknown },
      context: RequestContext = {},
    ): Promise<Result<{ verification: CodeChallenge }>> {
      const blocked = await limited([["sendCodePerIp", context.ipAddress]]);
      if (blocked) return blocked;

      const id = input.verificationId;
      const record = typeof id === "string" && id.length <= 64 ? await db.findVerification(id) : null;

      if (!record) return ok({ verification: codes.decoy() });

      const perEmail = await limited([["sendCodePerEmail", record.email]]);
      if (perEmail) return perEmail;

      const wait = codes.cooldownLeft(record);
      if (wait > 0) return fail("RATE_LIMITED", { retryAfter: wait });

      const user = await db.findUserById(record.userId);
      if (!user) return ok({ verification: codes.decoy() });

      const issued = await codes.issue(db, {
        userId: user.id,
        email: record.email,
        purpose: record.purpose,
      });

      return ok({ verification: issued.challenge });
    },

    /* ---------------------------- Sign in ---------------------------- */

    /**
     * Signs in with email and password. Wrong email, wrong password and
     * accounts without a password all return INVALID_CREDENTIALS in the same
     * time. With the right password but an unverified email, a code is sent
     * and EMAIL_NOT_VERIFIED is returned with the challenge in `details`.
     */
    async signIn(
      input: { email: unknown; password: unknown },
      context: RequestContext = {},
    ): Promise<Result<SignedIn>> {
      const email = normalizeEmail(input.email);
      const password = typeof input.password === "string" ? input.password : "";

      if (!isValidEmail(email) || password.length === 0) return fail("INVALID_CREDENTIALS");

      const blocked = await limited([
        ["signInPerEmail", email],
        ["signInPerIp", context.ipAddress],
      ]);
      if (blocked) return blocked;

      const tooLong = [...password].length > policy.maxLength;
      const user = await db.findUserByEmail(email);
      const check = await passwords.verify(tooLong ? null : (user?.passwordHash ?? null), password);

      if (!user || !check.valid) return fail("INVALID_CREDENTIALS");

      if (check.rehash) {
        try {
          await db.updateUser(user.id, { passwordHash: await passwords.hash(password) });
        } catch (error) {
          logError("Re-hashing a password failed", error);
        }
      }

      if (!user.emailVerified) {
        const issued = await codes.issue(db, {
          userId: user.id,
          email: user.email,
          purpose: "email-verification",
        });

        return fail("EMAIL_NOT_VERIFIED", {
          details: { verification: issued.challenge, emailSent: issued.sent || issued.reused },
        });
      }

      const session = await sessions.create(db, user.id, context);

      return ok({ user: toUser(user), session });
    },

    /* --------------------------- Sessions ---------------------------- */

    /** Resolves a session token. Use on every authenticated request. */
    async getSession(token: unknown): Promise<Result<{ user: User; session: Session }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      return ok({ user: toUser(resolved.user), session: toSession(resolved.record) });
    },

    /**
     * Starts a session for a user your own code has already authenticated
     * (for example after an OAuth provider confirmed them). Server-side only:
     * never expose this to a client request directly.
     */
    async createSession(
      userId: string,
      context: RequestContext = {},
    ): Promise<Result<{ user: User; session: IssuedSession }>> {
      const user = await db.findUserById(userId);
      if (!user) return fail("UNAUTHORIZED");

      return ok({ user: toUser(user), session: await sessions.create(db, user.id, context) });
    },

    /** Ends the session. Always succeeds, so it is safe to call twice. */
    async signOut(token: unknown): Promise<Result<{ signedOut: true }>> {
      const resolved = await requireSession(token);
      if (resolved) await db.deleteSession(resolved.record.id);

      return ok({ signedOut: true });
    },

    async listSessions(token: unknown): Promise<Result<{ sessions: SessionWithFlag[] }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const current = now();
      const list = (await db.listUserSessions(resolved.user.id))
        .filter((record) => record.expiresAt > current)
        .sort((a, b) => b.lastActiveAt.getTime() - a.lastActiveAt.getTime())
        .map((record) => ({ ...toSession(record), current: record.id === resolved.record.id }));

      return ok({ sessions: list });
    },

    async revokeSession(
      token: unknown,
      input: { sessionId: unknown },
    ): Promise<Result<{ revoked: true; current: boolean }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      if (typeof input.sessionId !== "string") return fail("SESSION_NOT_FOUND");

      const removed = await db.deleteSession(input.sessionId, resolved.user.id);
      if (!removed) return fail("SESSION_NOT_FOUND");

      return ok({ revoked: true, current: input.sessionId === resolved.record.id });
    },

    async revokeOtherSessions(token: unknown): Promise<Result<{ revoked: number }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const revoked = await db.deleteUserSessions(resolved.user.id, resolved.record.id);
      return ok({ revoked });
    },

    /* ------------------------ Forgot password ------------------------ */

    /**
     * Starts a password reset. The response is the same whether or not the
     * account exists. Works for accounts without a password too: proving the
     * inbox is what proves the account.
     */
    async requestPasswordReset(
      input: { email: unknown },
      context: RequestContext = {},
    ): Promise<Result<{ verification: CodeChallenge }>> {
      const email = normalizeEmail(input.email);
      if (!isValidEmail(email)) return fail("INVALID_EMAIL");

      const blocked = await limited([
        ["sendCodePerEmail", email],
        ["sendCodePerIp", context.ipAddress],
      ]);
      if (blocked) return blocked;

      const user = await db.findUserByEmail(email);

      if (!user) {
        // Same database work as the real path, so timing stays similar.
        await db.findLatestVerification(randomId(), "password-reset");
        return ok({ verification: codes.decoy() });
      }

      // With backgroundTask the email is sent after the response, so the
      // response time does not reveal that this account exists.
      const issued = await codes.issue(
        db,
        { userId: user.id, email: user.email, purpose: "password-reset" },
        config.backgroundTask ? { background: config.backgroundTask } : {},
      );

      return ok({ verification: issued.challenge });
    },

    /**
     * Checks a reset code without using it up (one attempt is still counted),
     * for UIs that ask for the code and the new password on separate pages.
     */
    async checkPasswordResetCode(
      input: { verificationId: unknown; code: unknown },
      context: RequestContext = {},
    ): Promise<Result<{ valid: true }>> {
      const blocked = await limited([["verifyCodePerIp", context.ipAddress]]);
      if (blocked) return blocked;

      const checked = await codes.check(db, {
        verificationId: input.verificationId,
        code: input.code,
        purpose: "password-reset",
        consume: false,
      });

      return checked.ok ? ok({ valid: true }) : checked;
    },

    /**
     * Sets a new password with a reset code. Signs out every device and marks
     * the email verified (the code proved the inbox).
     */
    async resetPassword(
      input: { verificationId: unknown; code: unknown; newPassword: unknown },
      context: RequestContext = {},
    ): Promise<Result<{ user: User }>> {
      const blocked = await limited([["verifyCodePerIp", context.ipAddress]]);
      if (blocked) return blocked;

      const pending =
        typeof input.verificationId === "string" && input.verificationId.length <= 64
          ? await db.findVerification(input.verificationId)
          : null;

      // Check the password before using up the code, so a weak password
      // does not cost the user their code.
      const weak = await weakPassword(input.newPassword, pending?.email ?? "");
      if (weak) return weak;

      const checked = await codes.check(db, {
        verificationId: input.verificationId,
        code: input.code,
        purpose: "password-reset",
        consume: true,
      });
      if (!checked.ok) return checked;

      const record = checked.data;
      const passwordHash = await passwords.hash(input.newPassword as string);

      return db.transaction(async (tx) => {
        const user = await tx.findUserById(record.userId);
        if (!user || user.email !== record.email) return fail("INVALID_CODE");

        const updated = await tx.updateUser(user.id, { passwordHash, emailVerified: true });

        await tx.deleteUserSessions(user.id);
        await tx.deleteUserVerifications(user.id, "password-reset");

        return ok({ user: toUser(updated ?? user) });
      });
    },

    /* ---------------------- Change / add password -------------------- */

    /** Changes the password. Needs the current one. Signs out other devices by default. */
    async changePassword(
      token: unknown,
      input: { currentPassword: unknown; newPassword: unknown; revokeOtherSessions?: boolean },
    ): Promise<Result<{ revokedSessions: number }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const user = resolved.user;
      if (!user.passwordHash) return fail("PASSWORD_NOT_SET");

      const blocked = await limited([["passwordCheckPerUser", user.id]]);
      if (blocked) return blocked;

      const current = typeof input.currentPassword === "string" ? input.currentPassword : "";
      const check = await passwords.verify(user.passwordHash, current);
      if (!check.valid) return fail("INVALID_CREDENTIALS");

      const weak = await weakPassword(input.newPassword, user.email);
      if (weak) return weak;

      const passwordHash = await passwords.hash(input.newPassword as string);

      return db.transaction(async (tx) => {
        await tx.updateUser(user.id, { passwordHash });

        const revokedSessions =
          input.revokeOtherSessions === false
            ? 0
            : await tx.deleteUserSessions(user.id, resolved.record.id);

        return ok({ revokedSessions });
      });
    },

    /** Step 1 of adding a password to an account that has none: emails a code. */
    async requestAddPassword(
      token: unknown,
      context: RequestContext = {},
    ): Promise<Result<{ verification: CodeChallenge; emailSent: boolean }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const user = resolved.user;
      if (user.passwordHash) return fail("PASSWORD_ALREADY_SET");

      const blocked = await limited([
        ["sendCodePerEmail", user.email],
        ["sendCodePerIp", context.ipAddress],
      ]);
      if (blocked) return blocked;

      const issued = await codes.issue(db, {
        userId: user.id,
        email: user.email,
        purpose: "add-password",
      });

      return ok({ verification: issued.challenge, emailSent: issued.sent || issued.reused });
    },

    /** Step 2: sets the password with the code. Signs out other devices. */
    async addPassword(
      token: unknown,
      input: { verificationId: unknown; code: unknown; newPassword: unknown },
      context: RequestContext = {},
    ): Promise<Result<{ revokedSessions: number }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const user = resolved.user;
      if (user.passwordHash) return fail("PASSWORD_ALREADY_SET");

      const blocked = await limited([["verifyCodePerIp", context.ipAddress]]);
      if (blocked) return blocked;

      const weak = await weakPassword(input.newPassword, user.email);
      if (weak) return weak;

      const checked = await codes.check(db, {
        verificationId: input.verificationId,
        code: input.code,
        purpose: "add-password",
        userId: user.id,
        consume: true,
      });
      if (!checked.ok) return checked;

      const passwordHash = await passwords.hash(input.newPassword as string);

      return db.transaction(async (tx) => {
        const fresh = await tx.findUserById(user.id);
        if (!fresh) return fail("UNAUTHORIZED");
        if (fresh.passwordHash) return fail("PASSWORD_ALREADY_SET");

        await tx.updateUser(user.id, { passwordHash });
        const revokedSessions = await tx.deleteUserSessions(user.id, resolved.record.id);

        return ok({ revokedSessions });
      });
    },

    /* --------------------------- Maintenance ------------------------- */

    /**
     * Deletes expired sessions, codes and rate-limit windows, and sign-ups
     * that were never verified. Run it on a schedule (for example daily).
     */
    async cleanup() {
      const current = now();

      return db.deleteExpired({
        now: current,
        unverifiedUsersCreatedBefore: new Date(current.getTime() - unverifiedTtlMinutes * 60_000),
      });
    },
  };

  return {
    api,
    options: {
      session: sessionOptions,
      verification: verificationOptions,
      passwordPolicy: { minLength: policy.minLength, maxLength: policy.maxLength },
    },
  };
}

export type RusAuth = ReturnType<typeof createAuth>;
