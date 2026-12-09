import { createKeyRing, randomId, randomToken, seal, unseal } from "./crypto.ts";
import {
  defaultCodeTemplate,
  defaultNoticeTemplate,
  type CodeEmailTemplate,
  type NoticeEmailTemplate,
  type NoticeKind,
} from "./email/index.ts";
import { createOAuthEngine, type OAuthConfig, type OAuthProfile } from "./oauth.ts";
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
  type ImageFormat,
  type PasswordHasher,
  type StorageAdapter,
  type UploadTicket,
  type RequestContext,
  type Session,
  type User,
  type UserRecord,
  type VerificationPurpose,
} from "./types.ts";
import { isValidEmail, maskEmail, normalizeEmail, normalizeName } from "./validation.ts";
import {
  BUILT_IN_PERMISSIONS,
  canManageRole,
  createRoleModel,
  permissionsAllow,
  type RolesConfig,
} from "./rbac.ts";
import {
  createVerificationEngine,
  DEFAULT_VERIFICATION_OPTIONS,
  type CodeChallenge,
  type VerificationOptions,
} from "./verification.ts";

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

/** How a signed-in user proves it is really them before a sensitive action. */
export type ConfirmMethod = "password" | "email-code";

/** Actions that can require confirmation. */
export type SensitiveAction = "change-email" | "delete-account";

/**
 * What the user gives to confirm: their password, or a code from
 * `requestConfirmationCode` (sent to their current email).
 */
export type Confirmation = { password: string } | { verificationId: string; code: string };

/**
 * Your app decides the flow. `confirmWith` lists the accepted ways to
 * confirm (any one is enough), or "none" to skip confirmation.
 * Default for both actions: ["password", "email-code"].
 */
export interface AccountConfig {
  changeEmail?: {
    confirmWith?: ConfirmMethod[] | "none";
    /** Email the old address after a change. Default true. */
    notifyOldEmail?: boolean;
    /** Sign out other devices after a change (callers can override). Default true. */
    revokeOtherSessions?: boolean;
  };
  deleteAccount?: {
    confirmWith?: ConfirmMethod[] | "none";
  };
  /**
   * Runs before any user is deleted (by themselves or by an admin), for
   * your own clean-up such as deleting their uploaded photo. If it throws,
   * the user is not deleted and INTERNAL_ERROR is returned.
   */
  beforeDelete?: (user: User) => Promise<void> | void;
}

/** Profile images: where they are stored and what is accepted. */
export interface ImageConfig {
  /** For example cloudinaryStorage({...}) from "@rusauth/core/storage". */
  storage: StorageAdapter;
  /** Default ["png", "jpg"] ("jpg" covers .jpeg). */
  formats?: ImageFormat[];
  /** Largest accepted file in bytes. Default 5 MiB. */
  maxBytes?: number;
  /** Seconds the browser has to upload and confirm. Default 900. */
  uploadExpiresIn?: number;
  /** Folder (key prefix) for images. Default "rusauth/avatars". */
  folder?: string;
}

const IMAGE_FORMATS: readonly ImageFormat[] = ["png", "jpg", "webp", "gif", "avif"];

function readImageConfig(config: ImageConfig | undefined) {
  if (!config) return null;
  if (!config.storage) throw new RusAuthConfigError("image.storage is required.");

  const formats = config.formats ?? ["png", "jpg"];
  if (formats.length === 0 || formats.some((f) => !(IMAGE_FORMATS as readonly string[]).includes(f))) {
    throw new RusAuthConfigError(`image.formats must be a non-empty list of: ${IMAGE_FORMATS.join(", ")}.`);
  }

  const maxBytes = config.maxBytes ?? 5 * 1024 * 1024;
  if (!Number.isInteger(maxBytes) || maxBytes < 1024 || maxBytes > 100 * 1024 * 1024) {
    throw new RusAuthConfigError("image.maxBytes must be a whole number between 1 KiB and 100 MiB.");
  }

  const folder = config.folder ?? "rusauth/avatars";
  if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(folder)) {
    throw new RusAuthConfigError("image.folder may only use letters, digits, '-', '_' and '/'.");
  }

  return {
    storage: config.storage,
    formats: [...new Set(formats)],
    maxBytes,
    expiresIn: config.uploadExpiresIn ?? 900,
    folder,
  };
}

/** Services report "jpeg" or "jpg"; RusAuth uses "jpg" for both. */
function normalizeFormat(format: string): string {
  const lower = format.toLowerCase();
  return lower === "jpeg" ? "jpg" : lower;
}

const CONFIRM_METHODS: readonly ConfirmMethod[] = ["password", "email-code"];
const CONFIRM_PURPOSE: Record<SensitiveAction, VerificationPurpose> = {
  "change-email": "confirm-change-email",
  "delete-account": "confirm-delete-account",
};

function readConfirmWith(value: unknown, path: string): ConfirmMethod[] | "none" {
  if (value === undefined) return [...CONFIRM_METHODS];
  if (value === "none") return "none";
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((m) => !(CONFIRM_METHODS as readonly unknown[]).includes(m))
  ) {
    throw new RusAuthConfigError(
      `${path} must be "none" or a non-empty array of "password" and/or "email-code".`,
    );
  }
  return [...new Set(value as ConfirmMethod[])];
}

/** Thrown inside a transaction to roll it back and return this result. */
class Abort {
  readonly result: Result<never>;
  constructor(result: Result<never>) {
    this.result = result;
  }
}

export interface RusAuthConfig {
  /** Random secret, at least 32 characters. An array (newest first) allows rotation. */
  secret: string | string[];
  database: DatabaseAdapter;
  email: {
    adapter: EmailAdapter;
    /** Shown in emails. */
    appName: string;
    templates?: Partial<Record<VerificationPurpose, CodeEmailTemplate>>;
    /** Security notices, such as "your email was changed". */
    notices?: Partial<Record<NoticeKind, NoticeEmailTemplate>>;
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
  /** Sign in with Google (and later more providers). */
  oauth?: OAuthConfig;
  /** Email change, account deletion and their confirmation rules. */
  account?: AccountConfig;
  /** Profile images (upload straight from the browser to your storage). */
  image?: ImageConfig;
  /**
   * Role name → permissions. Default `{ user: [], admin: ["*"] }`.
   * Give your admin role "*" or the built-in "users:read" and "roles:assign".
   */
  roles?: RolesConfig;
  /**
   * Role(s) every new account gets. Default "user" with the default roles,
   * none with custom roles unless set. `null` for none.
   */
  defaultRole?: string | string[] | null;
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

/** Who may do something: any of `role`, and all of `permission`. */
export interface AccessRule {
  role?: string | string[];
  permission?: string | string[];
}

export interface UserPage {
  users: User[];
  /** Pass to the next call to get the following page; null at the end. */
  nextCursor: string | null;
}

function encodeCursor(user: UserRecord): string {
  return Buffer.from(`${user.createdAt.toISOString()}|${user.id}`).toString("base64url");
}

function decodeCursor(value: unknown): { createdAt: Date; id: string } | null | "invalid" {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 200) return "invalid";

  const [iso = "", id = ""] = Buffer.from(value, "base64url").toString("utf8").split("|");
  const createdAt = new Date(iso);

  return Number.isNaN(createdAt.getTime()) || !/^[A-Za-z0-9_-]{1,64}$/.test(id) ? "invalid" : { createdAt, id };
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

  const roleModel = createRoleModel(config.roles, config.defaultRole);

  /** The application-facing user: no password hash, live roles and permissions. */
  function toUser(record: UserRecord): User {
    const { passwordHash, imageKey: _imageKey, roles: stored, ...user } = record;
    const roles = roleModel.activeRoles(stored);
    return { ...user, roles, hasPassword: passwordHash !== null, permissions: roleModel.permissionsOf(roles) };
  }

  const oauth = createOAuthEngine({ config: config.oauth, keys, now, logError });
  const linkByEmail = config.oauth?.linkByEmail ?? true;

  const confirmWith: Record<SensitiveAction, ConfirmMethod[] | "none"> = {
    "change-email": readConfirmWith(config.account?.changeEmail?.confirmWith, "account.changeEmail.confirmWith"),
    "delete-account": readConfirmWith(config.account?.deleteAccount?.confirmWith, "account.deleteAccount.confirmWith"),
  };
  const notifyOldEmail = config.account?.changeEmail?.notifyOldEmail ?? true;
  const revokeOnEmailChange = config.account?.changeEmail?.revokeOtherSessions ?? true;
  const noticeTemplates = config.email.notices ?? {};
  const images = readImageConfig(config.image);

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

  /** Session + access rule check shared by authorize() and the admin API. */
  async function authorizeToken(token: unknown, rule: AccessRule) {
    const resolved = await requireSession(token);
    if (!resolved) return fail<never>("UNAUTHORIZED");

    const user = toUser(resolved.user);
    const roles = rule.role === undefined ? [] : typeof rule.role === "string" ? [rule.role] : rule.role;
    const permissions =
      rule.permission === undefined ? [] : typeof rule.permission === "string" ? [rule.permission] : rule.permission;

    const roleOk = roles.length === 0 || roles.some((role) => user.roles.includes(role));
    const permissionOk = permissions.every((permission) => permissionsAllow(user.permissions, permission));

    if (!roleOk || !permissionOk) return fail<never>("PERMISSION_DENIED");

    return ok({ user, session: toSession(resolved.record) });
  }

  async function listUsersInternal(input: {
    role?: unknown;
    search?: unknown;
    includeUnverified?: unknown;
    limit?: unknown;
    cursor?: unknown;
  }): Promise<Result<UserPage>> {
    if (input.role !== undefined && input.role !== null && input.role !== "" && !roleModel.isRole(input.role)) {
      return fail("INVALID_ROLE");
    }

    const cursor = decodeCursor(input.cursor);
    if (cursor === "invalid") return fail("INVALID_INPUT", { details: { field: "cursor" } });

    const requested = Number(input.limit ?? 20);
    const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 100) : 20;
    const search = typeof input.search === "string" ? input.search.trim().slice(0, 100) : "";

    const rows = await db.listUsers({
      ...(roleModel.isRole(input.role) ? { role: input.role } : {}),
      ...(search ? { search } : {}),
      includeUnverified: input.includeUnverified === true || input.includeUnverified === "true",
      limit: limit + 1,
      ...(cursor ? { cursor } : {}),
    });

    const page = rows.slice(0, limit);

    return ok({
      users: page.map(toUser),
      nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]!) : null,
    });
  }

  /**
   * Gives or takes a role. `actor` is null for trusted server code
   * (auth.admin), which skips the permission checks.
   */
  async function changeRole(
    actor: User | null,
    action: "assign" | "remove",
    input: { userId: unknown; role: unknown },
    options: { allowRemovingLastHolder?: boolean } = {},
  ): Promise<Result<{ user: User }>> {
    if (!roleModel.isRole(input.role)) return fail("INVALID_ROLE");
    const role = input.role;

    if (actor) {
      // Roles that can themselves manage roles ("*" or roles:assign) are
      // handled only by full admins, so role-management power cannot spread
      // from one compromised moderator account to others.
      if (roleModel.protectedRoles.has(role) && !actor.permissions.includes("*")) {
        return fail("PERMISSION_DENIED", {
          message: "Only a full admin can give or take a role that manages roles.",
        });
      }

      // No escalation: every permission of the role must be one the actor has.
      if (!canManageRole(actor.permissions, roleModel.roles.get(role) ?? [])) {
        return fail("PERMISSION_DENIED", {
          message: "You can only give or take roles whose permissions you have yourself.",
        });
      }
    }

    const target =
      typeof input.userId === "string" && input.userId.length <= 64 ? await db.findUserById(input.userId) : null;
    if (!target) return fail("USER_NOT_FOUND");

    if (action === "assign") {
      await db.addUserRole(target.id, role, actor?.id ?? null);
    } else {
      const outcome = await db.removeUserRole(target.id, role, {
        keepAtLeastOne: roleModel.protectedRoles.has(role) && options.allowRemovingLastHolder !== true,
      });
      if (outcome === "last-holder") return fail("LAST_ADMIN");
    }

    const updated = await db.findUserById(target.id);
    return updated ? ok({ user: toUser(updated) }) : fail("USER_NOT_FOUND");
  }

  function isSensitiveAction(value: unknown): value is SensitiveAction {
    return value === "change-email" || value === "delete-account";
  }

  /**
   * Checks the confirmation the app's flow asks for. Returns null when the
   * user is confirmed, or the failure to return.
   */
  async function confirmIdentity(
    user: UserRecord,
    action: SensitiveAction,
    confirm: unknown,
    context: RequestContext,
  ): Promise<Result<never> | null> {
    const methods = confirmWith[action];
    if (methods === "none") return null;

    const proof = confirm && typeof confirm === "object" ? (confirm as Record<string, unknown>) : {};

    if (proof.password !== undefined && methods.includes("password")) {
      if (!user.passwordHash) return fail("PASSWORD_NOT_SET");

      const blocked = await limited([["passwordCheckPerUser", user.id]]);
      if (blocked) return blocked;

      const password = typeof proof.password === "string" ? proof.password : "";
      const check = await passwords.verify(user.passwordHash, password);
      return check.valid ? null : fail("INVALID_CREDENTIALS");
    }

    if (proof.verificationId !== undefined && methods.includes("email-code")) {
      const blocked = await limited([["verifyCodePerIp", context.ipAddress]]);
      if (blocked) return blocked;

      const checked = await codes.check(db, {
        verificationId: proof.verificationId,
        code: proof.code,
        purpose: CONFIRM_PURPOSE[action],
        userId: user.id,
        consume: true,
      });
      if (!checked.ok) return checked;

      // The code was sent to an address the account no longer has.
      return checked.data.email === user.email ? null : fail("INVALID_CODE");
    }

    return fail("CONFIRMATION_REQUIRED", {
      details: { methods: methods.filter((m) => m !== "password" || user.passwordHash !== null) },
    });
  }

  /** Sends a security notice. Never fails the caller: errors are logged. */
  function sendNotice(kind: NoticeKind, to: string, newEmail: string): Promise<void> {
    const template = noticeTemplates[kind] ?? defaultNoticeTemplate;
    const content = template({ appName: config.email.appName, kind, to, newEmailMasked: maskEmail(newEmail) });

    const sending = config.email.adapter.send({ to, ...content }).catch((error: unknown) => {
      logError("Sending a notice email failed", error);
    });

    if (config.backgroundTask) {
      config.backgroundTask(sending);
      return Promise.resolve();
    }
    return sending;
  }

  /**
   * Deletes a user and everything linked to it (sessions, codes, roles,
   * OAuth accounts). With `keepLastAdmin`, the last holder of a role that
   * manages roles is never deleted, even when two deletions race.
   */
  async function deleteUserRecord(
    record: UserRecord,
    options: { keepLastAdmin: boolean },
  ): Promise<Result<{ deleted: true }>> {
    const guarded = options.keepLastAdmin
      ? roleModel.activeRoles(record.roles).filter((role) => roleModel.protectedRoles.has(role))
      : [];

    // Cheap check first, so beforeDelete does not run for a deletion that
    // is going to be refused. The locked check below is the real guard.
    for (const role of guarded) {
      const holders = await db.listUsers({ role, includeUnverified: true, limit: 2 });
      if (holders.length < 2) return fail("LAST_ADMIN");
    }

    if (config.account?.beforeDelete) {
      try {
        await config.account.beforeDelete(toUser(record));
      } catch (error) {
        logError("beforeDelete failed; the user was not deleted", error);
        return fail("INTERNAL_ERROR");
      }
    }

    // The photo goes first: if it cannot be deleted, the user stays, so no
    // file is left behind without an owner.
    if (images && record.imageKey) {
      try {
        await images.storage.delete(record.imageKey);
      } catch (error) {
        logError("Deleting the profile image failed; the user was not deleted", error);
        return fail("STORAGE_ERROR");
      }
    }

    try {
      await db.transaction(async (tx) => {
        for (const role of guarded) {
          const outcome = await tx.removeUserRole(record.id, role, { keepAtLeastOne: true });
          if (outcome === "last-holder") throw new Abort(fail("LAST_ADMIN"));
        }
        await tx.deleteUser(record.id);
      });
    } catch (error) {
      if (error instanceof Abort) return error.result;
      throw error;
    }

    return ok({ deleted: true });
  }

  /**
   * Finds or creates the user for a verified OAuth profile. Runs in one
   * transaction; on a race with a parallel first sign-in it is retried once.
   */
  async function resolveOAuthUser(profile: OAuthProfile): Promise<Result<{ user: UserRecord; isNewUser: boolean }>> {
    const attempt = () =>
      db.transaction(async (tx): Promise<Result<{ user: UserRecord; isNewUser: boolean }>> => {
        const linked = await tx.findOAuthAccount(profile.provider, profile.providerAccountId);

        if (linked) {
          const user = await tx.findUserById(linked.userId);
          return user ? ok({ user, isNewUser: false }) : fail("OAUTH_FAILED");
        }

        // Without the provider's word that the email is theirs, the email
        // could belong to someone else: never use it.
        if (!profile.emailVerified) return fail("OAUTH_EMAIL_NOT_VERIFIED");

        const link = (userId: string) =>
          tx.createOAuthAccount({
            provider: profile.provider,
            providerAccountId: profile.providerAccountId,
            userId,
            email: profile.email,
            createdAt: now(),
          });

        const existing = await tx.findUserByEmail(profile.email);

        if (existing?.emailVerified) {
          if (!linkByEmail) return fail("EMAIL_IN_USE");
          await link(existing.id);
          return ok({ user: existing, isNewUser: false });
        }

        // An unverified sign-up with this email was never proven; the
        // provider just proved the inbox. Replace it so whoever chose that
        // password cannot get into this person's account (pre-hijacking).
        if (existing) await tx.deleteUser(existing.id);

        const created = await tx.createUser({
          id: randomId(),
          email: profile.email,
          emailVerified: true,
          name: profile.name,
          passwordHash: null,
        });
        for (const role of roleModel.defaultRoles) await tx.addUserRole(created.id, role, null);
        await link(created.id);

        const withImage = profile.image ? await tx.updateUser(created.id, { image: profile.image }) : null;
        return ok({ user: { ...(withImage ?? created), roles: [...roleModel.defaultRoles] }, isNewUser: true });
      });

    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof UniqueViolationError)) throw error;
      return attempt();
    }
  }

  /** Deletes a stored image without failing the caller (logged instead). */
  async function deleteImageQuietly(key: string | null) {
    if (!images || !key) return;
    try {
      await images.storage.delete(key);
    } catch (error) {
      logError(`Deleting an old profile image failed (${key})`, error);
    }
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

          const user = await tx.createUser({ id, email, emailVerified: false, name, passwordHash });

          for (const role of roleModel.defaultRoles) await tx.addUserRole(user.id, role, null);

          return ok({ ...user, roles: [...roleModel.defaultRoles] });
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

    /* ---------------------------- Account ---------------------------- */

    /** Updates profile fields. Only fields that are present change. */
    async updateProfile(token: unknown, input: { name?: unknown }): Promise<Result<{ user: User }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      if (!("name" in input)) return ok({ user: toUser(resolved.user) });

      const name = normalizeName(input.name);
      if (name === undefined) return fail("INVALID_INPUT", { details: { field: "name" } });

      const updated = await db.updateUser(resolved.user.id, { name });
      return updated ? ok({ user: toUser(updated) }) : fail("UNAUTHORIZED");
    },

    /** Linked sign-in providers, for an account settings page. */
    async listAccounts(token: unknown): Promise<Result<{ accounts: { provider: string; email: string | null; createdAt: Date }[]; hasPassword: boolean }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const accounts = await db.listUserOAuthAccounts(resolved.user.id);
      return ok({
        accounts: accounts.map((a) => ({ provider: a.provider, email: a.email, createdAt: a.createdAt })),
        hasPassword: resolved.user.passwordHash !== null,
      });
    },

    /**
     * Emails a code to the user's current address, to confirm a sensitive
     * action ("change-email" or "delete-account"). Only when your config
     * accepts "email-code" for that action.
     */
    async requestConfirmationCode(
      token: unknown,
      input: { action: unknown },
      context: RequestContext = {},
    ): Promise<Result<{ verification: CodeChallenge; emailSent: boolean }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      if (!isSensitiveAction(input.action)) return fail("INVALID_INPUT", { details: { field: "action" } });

      const methods = confirmWith[input.action];
      if (methods === "none" || !methods.includes("email-code")) {
        return fail("INVALID_INPUT", { message: "Email-code confirmation is not enabled for this action." });
      }

      const user = resolved.user;
      const blocked = await limited([
        ["sendCodePerEmail", user.email],
        ["sendCodePerIp", context.ipAddress],
      ]);
      if (blocked) return blocked;

      const issued = await codes.issue(db, { userId: user.id, email: user.email, purpose: CONFIRM_PURPOSE[input.action] });
      return ok({ verification: issued.challenge, emailSent: issued.sent || issued.reused });
    },

    /**
     * Step 1 of changing email: confirms the user (as your config requires)
     * and emails a code to the new address. The email only changes in step 2,
     * after the new address is proven. If the address belongs to another
     * account, the answer looks the same but no code is sent, so this cannot
     * be used to discover who has an account.
     */
    async requestEmailChange(
      token: unknown,
      input: { newEmail: unknown; confirm?: unknown },
      context: RequestContext = {},
    ): Promise<Result<{ verification: CodeChallenge; emailSent: boolean }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const user = resolved.user;
      const newEmail = normalizeEmail(input.newEmail);
      if (!isValidEmail(newEmail)) return fail("INVALID_EMAIL");
      if (newEmail === user.email) return fail("INVALID_INPUT", { details: { field: "newEmail", reason: "unchanged" } });

      const blocked = await limited([
        ["sendCodePerEmail", newEmail],
        ["sendCodePerIp", context.ipAddress],
      ]);
      if (blocked) return blocked;

      const denied = await confirmIdentity(user, "change-email", input.confirm, context);
      if (denied) return denied;

      const holder = await db.findUserByEmail(newEmail);
      if (holder && holder.id !== user.id && holder.emailVerified) {
        return ok({ verification: codes.decoy(), emailSent: true });
      }

      const issued = await codes.issue(db, { userId: user.id, email: newEmail, purpose: "change-email" });
      return ok({ verification: issued.challenge, emailSent: issued.sent || issued.reused });
    },

    /**
     * Step 2: the code from the new address. Changes the email, marks it
     * verified, cancels other pending codes, signs out other devices (unless
     * turned off) and notifies the old address.
     */
    async confirmEmailChange(
      token: unknown,
      input: { verificationId: unknown; code: unknown; revokeOtherSessions?: unknown },
      context: RequestContext = {},
    ): Promise<Result<{ user: User; revokedSessions: number }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const blocked = await limited([["verifyCodePerIp", context.ipAddress]]);
      if (blocked) return blocked;

      const checked = await codes.check(db, {
        verificationId: input.verificationId,
        code: input.code,
        purpose: "change-email",
        userId: resolved.user.id,
        consume: true,
      });
      if (!checked.ok) return checked;

      const newEmail = checked.data.email;
      const revoke = typeof input.revokeOtherSessions === "boolean" ? input.revokeOtherSessions : revokeOnEmailChange;
      let oldEmail = resolved.user.email;

      let outcome: Result<{ user: User; revokedSessions: number }>;

      try {
        outcome = await db.transaction(async (tx) => {
          const current = await tx.findUserById(resolved.user.id);
          if (!current) return fail("UNAUTHORIZED");
          oldEmail = current.email;

          const holder = await tx.findUserByEmail(newEmail);
          if (holder && holder.id !== current.id) {
            if (holder.emailVerified) return fail("EMAIL_IN_USE");
            // An unverified sign-up; this user just proved the inbox.
            await tx.deleteUser(holder.id);
          }

          const updated = await tx.updateUser(current.id, { email: newEmail, emailVerified: true });
          await tx.deleteUserVerifications(current.id);

          const revokedSessions = revoke ? await tx.deleteUserSessions(current.id, resolved.record.id) : 0;

          return ok({ user: toUser(updated ?? current), revokedSessions });
        });
      } catch (error) {
        if (error instanceof UniqueViolationError) return fail("EMAIL_IN_USE");
        throw error;
      }

      if (outcome.ok && notifyOldEmail && oldEmail !== newEmail) {
        await sendNotice("email-changed", oldEmail, newEmail);
      }

      return outcome;
    },

    /**
     * Permanently deletes the signed-in user's account and everything linked
     * to it. Confirmation follows your config. The last admin cannot delete
     * themselves (LAST_ADMIN): give the role to someone else first.
     */
    async deleteAccount(
      token: unknown,
      input: { confirm?: unknown } = {},
      context: RequestContext = {},
    ): Promise<Result<{ deleted: true }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const denied = await confirmIdentity(resolved.user, "delete-account", input.confirm, context);
      if (denied) return denied;

      return deleteUserRecord(resolved.user, { keepLastAdmin: true });
    },

    /* ------------------------- Profile image ------------------------- */

    /**
     * Step 1 of a photo upload: a signed, short-lived ticket for uploading
     * straight from the browser to your storage. POST `upload.fields` plus
     * the file (as `upload.fileField`) to `upload.url`, then call setImage
     * with `uploadId`. The ticket only allows the configured formats.
     */
    async createImageUpload(token: unknown): Promise<
      Result<{ uploadId: string; upload: UploadTicket; formats: ImageFormat[]; maxBytes: number; expiresAt: Date }>
    > {
      if (!images) return fail("INVALID_INPUT", { message: "Profile images are not configured." });

      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const blocked = await limited([["imageUploadPerUser", resolved.user.id]]);
      if (blocked) return blocked;

      const current = now();
      const expiresAt = new Date(current.getTime() + images.expiresIn * 1000);
      const key = `${images.folder}/${resolved.user.id}/${randomToken(12)}`;

      let upload: UploadTicket;
      try {
        upload = await images.storage.createUpload({ key, formats: images.formats, now: current, expiresAt });
      } catch (error) {
        logError("Creating an image upload failed", error);
        return fail("STORAGE_ERROR");
      }

      const uploadId = seal(keys.current("upload"), JSON.stringify({ u: resolved.user.id, k: key, e: expiresAt.getTime() }));

      return ok({ uploadId, upload, formats: [...images.formats], maxBytes: images.maxBytes, expiresAt });
    },

    /**
     * Step 2: checks the uploaded file with the storage service itself (real
     * format and size, not what the browser claims) and makes it the
     * profile image. A rejected file is deleted. The old image is deleted.
     */
    async setImage(token: unknown, input: { uploadId: unknown }): Promise<Result<{ user: User }>> {
      if (!images) return fail("INVALID_INPUT", { message: "Profile images are not configured." });

      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const raw = typeof input.uploadId === "string" ? unseal(keys.all("upload"), input.uploadId) : null;
      type Sealed = { u?: unknown; k?: unknown; e?: unknown };
      let ticket: Sealed | null = null;
      try {
        ticket = raw ? (JSON.parse(raw) as Sealed) : null;
      } catch {
        ticket = null;
      }

      // Only this user's own, unexpired upload.
      if (!ticket || ticket.u !== resolved.user.id || typeof ticket.k !== "string" || typeof ticket.e !== "number") {
        return fail("INVALID_IMAGE", { details: { reason: "invalid" } });
      }
      if (ticket.e <= now().getTime()) return fail("INVALID_IMAGE", { details: { reason: "expired" } });

      const key = ticket.k;
      if (resolved.user.imageKey === key) return ok({ user: toUser(resolved.user) });

      let file: Awaited<ReturnType<StorageAdapter["inspect"]>>;
      try {
        file = await images.storage.inspect(key);
      } catch (error) {
        logError("Checking an uploaded image failed", error);
        return fail("STORAGE_ERROR");
      }

      if (!file) return fail("INVALID_IMAGE", { details: { reason: "missing" } });

      const format = normalizeFormat(file.format);
      const problem = !(images.formats as string[]).includes(format)
        ? "format"
        : file.bytes > images.maxBytes
          ? "size"
          : !/^https:\/\//.test(file.url)
            ? "url"
            : null;

      if (problem) {
        await deleteImageQuietly(key);
        return fail("INVALID_IMAGE", {
          details: { reason: problem, formats: [...images.formats], maxBytes: images.maxBytes },
        });
      }

      const previous = resolved.user.imageKey;
      const updated = await db.updateUser(resolved.user.id, { image: file.url, imageKey: key });
      if (!updated) {
        await deleteImageQuietly(key);
        return fail("UNAUTHORIZED");
      }

      if (previous !== key) await deleteImageQuietly(previous);

      return ok({ user: toUser(updated) });
    },

    /** Removes the profile image (and deletes the file when RusAuth stored it). */
    async removeImage(token: unknown): Promise<Result<{ user: User }>> {
      const resolved = await requireSession(token);
      if (!resolved) return fail("UNAUTHORIZED");

      const updated = await db.updateUser(resolved.user.id, { image: null, imageKey: null });
      if (!updated) return fail("UNAUTHORIZED");

      await deleteImageQuietly(resolved.user.imageKey);
      return ok({ user: toUser(updated) });
    },

    /* ----------------------------- OAuth ----------------------------- */

    /**
     * Starts "Sign in with Google". Redirect the browser to `url`, and keep
     * `state` in an HttpOnly cookie for the callback. The HTTP handler does
     * both for you (GET /oauth/google).
     */
    startOAuth: (input: { provider: unknown; redirectTo?: unknown }) => oauth.start(input),

    /**
     * Finishes the provider sign-in: checks state and PKCE, gets the verified
     * profile, finds, links or creates the user, and starts a session.
     */
    async finishOAuth(
      input: { provider: unknown; code: unknown; state: unknown; sealedState: unknown; error?: unknown },
      context: RequestContext = {},
    ): Promise<Result<SignedIn & { redirectTo: string; isNewUser: boolean }>> {
      const blocked = await limited([["signInPerIp", context.ipAddress]]);
      if (blocked) return blocked;

      const finished = await oauth.finish(input);
      if (!finished.ok) return finished;

      const resolved = await resolveOAuthUser(finished.data.profile);
      if (!resolved.ok) return resolved;

      const session = await sessions.create(db, resolved.data.user.id, context);

      return ok({
        user: toUser(resolved.data.user),
        session,
        redirectTo: finished.data.redirectTo,
        isNewUser: resolved.data.isNewUser,
      });
    },

    /* ---------------------- Roles and permissions -------------------- */

    /**
     * Checks a session against a rule: any of `role`, all of `permission`.
     * Returns UNAUTHORIZED (not signed in) or PERMISSION_DENIED.
     *
     * ```ts
     * const access = await auth.api.authorize(token, { permission: "product:create" });
     * ```
     */
    authorize: (token: unknown, rule: AccessRule) => authorizeToken(token, rule),

    /** Lists users, newest first. Needs "users:read". */
    async listUsers(
      token: unknown,
      input: { role?: unknown; search?: unknown; includeUnverified?: unknown; limit?: unknown; cursor?: unknown } = {},
    ): Promise<Result<UserPage>> {
      const access = await authorizeToken(token, { permission: BUILT_IN_PERMISSIONS.usersRead });
      if (!access.ok) return access;
      return listUsersInternal(input);
    },

    /** One user by id. Needs "users:read". */
    async getUser(token: unknown, input: { userId: unknown }): Promise<Result<{ user: User }>> {
      const access = await authorizeToken(token, { permission: BUILT_IN_PERMISSIONS.usersRead });
      if (!access.ok) return access;

      const user = typeof input.userId === "string" && input.userId.length <= 64 ? await db.findUserById(input.userId) : null;
      return user ? ok({ user: toUser(user) }) : fail("USER_NOT_FOUND");
    },

    /**
     * Gives a role. Needs "roles:assign", and the actor must have every
     * permission of that role (no escalation). Roles that manage roles
     * ("*" or roles:assign) can only be given by a full admin ("*").
     * Takes effect immediately, on existing sessions too.
     */
    async assignRole(token: unknown, input: { userId: unknown; role: unknown }): Promise<Result<{ user: User }>> {
      const access = await authorizeToken(token, { permission: BUILT_IN_PERMISSIONS.rolesAssign });
      if (!access.ok) return access;
      return changeRole(access.data.user, "assign", input);
    },

    /**
     * Takes a role away. Same rules as assignRole. The last holder of an
     * admin-type role ("*" or roles:assign) cannot lose it (LAST_ADMIN).
     */
    async removeRole(token: unknown, input: { userId: unknown; role: unknown }): Promise<Result<{ user: User }>> {
      const access = await authorizeToken(token, { permission: BUILT_IN_PERMISSIONS.rolesAssign });
      if (!access.ok) return access;
      return changeRole(access.data.user, "remove", input);
    },

    /**
     * Deletes another user. Needs "users:delete", and the actor must have
     * every permission the target has. Users who manage roles can only be
     * deleted by a full admin. Use deleteAccount for your own account.
     */
    async deleteUser(token: unknown, input: { userId: unknown }): Promise<Result<{ deleted: true }>> {
      const access = await authorizeToken(token, { permission: BUILT_IN_PERMISSIONS.usersDelete });
      if (!access.ok) return access;

      const actor = access.data.user;
      const target =
        typeof input.userId === "string" && input.userId.length <= 64 ? await db.findUserById(input.userId) : null;
      if (!target) return fail("USER_NOT_FOUND");

      if (target.id === actor.id) {
        return fail("INVALID_INPUT", { message: "Use deleteAccount to delete your own account." });
      }

      const targetUser = toUser(target);
      const managesRoles = targetUser.roles.some((role) => roleModel.protectedRoles.has(role));

      if ((managesRoles && !actor.permissions.includes("*")) || !canManageRole(actor.permissions, targetUser.permissions)) {
        return fail("PERMISSION_DENIED", { message: "You can only delete users whose permissions you have yourself." });
      }

      return deleteUserRecord(target, { keepLastAdmin: true });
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

  /**
   * Trusted server-side operations with no session or permission checks:
   * create the first admin from a script, seed data, run jobs. Never wire
   * these to a client request.
   */
  const admin = {
    assignRole: (userId: string, role: string) => changeRole(null, "assign", { userId, role }),
    removeRole: (userId: string, role: string, options: { allowRemovingLastHolder?: boolean } = {}) =>
      changeRole(null, "remove", { userId, role }, options),
    listUsers: (input: { role?: string; search?: string; includeUnverified?: boolean; limit?: number; cursor?: string } = {}) =>
      listUsersInternal(input),
    async getUser(userId: string): Promise<Result<{ user: User }>> {
      const user = await db.findUserById(userId);
      return user ? ok({ user: toUser(user) }) : fail("USER_NOT_FOUND");
    },
    async findUserByEmail(email: string): Promise<Result<{ user: User }>> {
      const user = await db.findUserByEmail(normalizeEmail(email));
      return user ? ok({ user: toUser(user) }) : fail("USER_NOT_FOUND");
    },
    /** Deletes any user. Runs beforeDelete; refuses the last admin unless allowed. */
    async deleteUser(userId: string, options: { allowDeletingLastAdmin?: boolean } = {}): Promise<Result<{ deleted: true }>> {
      const user = await db.findUserById(userId);
      if (!user) return fail("USER_NOT_FOUND");
      return deleteUserRecord(user, { keepLastAdmin: options.allowDeletingLastAdmin !== true });
    },
    /** Sets profile fields without a session (for example from a seed script). */
    async updateUser(userId: string, input: { name?: string | null; image?: string | null }): Promise<Result<{ user: User }>> {
      const name = "name" in input ? normalizeName(input.name) : null;
      if (name === undefined) return fail("INVALID_INPUT", { details: { field: "name" } });

      const before = "image" in input ? await db.findUserById(userId) : null;
      const updated = await db.updateUser(userId, {
        ...("name" in input ? { name } : {}),
        // An outside URL replaces any image RusAuth stored.
        ...("image" in input ? { image: input.image ?? null, imageKey: null } : {}),
      });
      if (updated && before?.imageKey) await deleteImageQuietly(before.imageKey);
      return updated ? ok({ user: toUser(updated) }) : fail("USER_NOT_FOUND");
    },
  };

  return {
    api,
    admin,
    roles: {
      names: [...roleModel.roles.keys()],
      permissionsOf: (role: string) => [...(roleModel.roles.get(role) ?? [])],
    },
    options: {
      oauthProviders: [...oauth.providers],
      oauthStateMaxAge: oauth.maxAge,
      images: images ? { formats: [...images.formats], maxBytes: images.maxBytes } : null,
      session: sessionOptions,
      verification: verificationOptions,
      passwordPolicy: { minLength: policy.minLength, maxLength: policy.maxLength },
    },
  };
}

export type RusAuth = ReturnType<typeof createAuth>;
