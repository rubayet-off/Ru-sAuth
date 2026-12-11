/* ------------------------------------------------------------------ */
/* Records                                                             */
/* ------------------------------------------------------------------ */

export interface UserRecord {
  id: string;
  /** Always stored trimmed and lower-cased. */
  email: string;
  emailVerified: boolean;
  name: string | null;
  image: string | null;
  /**
   * Storage key of an image RusAuth uploaded (so it can delete it later).
   * Null for no image or an outside URL such as a Google photo.
   */
  imageKey: string | null;
  /** Null for accounts that have no password yet (for example OAuth-only). */
  passwordHash: string | null;
  /** Role names stored for this user (unsorted). */
  roles: string[];
  /** Suspension: set while the account is suspended (banned). */
  bannedAt: Date | null;
  banReason: string | null;
  /** Null with bannedAt set means suspended until lifted. */
  bannedUntil: Date | null;
  /** Encrypted TOTP secret; set during setup, kept after enabling. */
  twoFactorSecret: string | null;
  /** When two-factor sign-in was turned on; null when off. */
  twoFactorEnabledAt: Date | null;
  /** Last TOTP time step used, so a code cannot be used twice. */
  twoFactorLastStep: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The user as returned to applications: never includes the password hash.
 * `roles` holds only roles that exist in the current config, and
 * `permissions` is everything those roles grant.
 */
export type User = Omit<
  UserRecord,
  "passwordHash" | "imageKey" | "twoFactorSecret" | "twoFactorLastStep" | "twoFactorEnabledAt"
> & {
  hasPassword: boolean;
  permissions: string[];
  /** True while suspended (bannedUntil not yet reached). */
  banned: boolean;
  twoFactorEnabled: boolean;
};

export interface SessionRecord {
  /** Public id, safe to show and to use for revoking. Not the token. */
  id: string;
  /** SHA-256 of the session token. The token itself is never stored. */
  tokenHash: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
  lastActiveAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
}

export type Session = Omit<SessionRecord, "tokenHash">;

export type VerificationPurpose =
  | "email-verification"
  | "password-reset"
  | "add-password"
  /** Sent to the NEW address when changing email. */
  | "change-email"
  /** Sent to the current address to confirm a sensitive action. */
  | "confirm-change-email"
  | "confirm-delete-account"
  | "confirm-two-factor"
  /** Signing in with an emailed code instead of a password. */
  | "sign-in";

/** A team, shop or company inside your app. */
export interface OrganizationRecord {
  id: string;
  /** Unique, URL-safe name: "rahim-electronics". */
  slug: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemberRecord {
  organizationId: string;
  userId: string;
  /** The member's role inside this organization only. */
  role: string;
  createdAt: Date;
}

export interface InvitationRecord {
  id: string;
  organizationId: string;
  /** Only the account with this (verified) email can accept. */
  email: string;
  role: string;
  invitedBy: string | null;
  createdAt: Date;
  expiresAt: Date;
}

/** A sign-in method from an outside provider (for example Google) linked to a user. */
export interface OAuthAccountRecord {
  provider: string;
  /** The provider's stable user id (Google: `sub`). */
  providerAccountId: string;
  userId: string;
  /** Email the provider reported when the account was linked. */
  email: string | null;
  createdAt: Date;
}

export interface VerificationRecord {
  id: string;
  userId: string;
  purpose: VerificationPurpose;
  /** Address the code was sent to. */
  email: string;
  /** HMAC of the code, bound to id and purpose. */
  codeHash: string;
  attempts: number;
  createdAt: Date;
  expiresAt: Date;
}

/* ------------------------------------------------------------------ */
/* Database adapter                                                    */
/* ------------------------------------------------------------------ */

export interface NewUser {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  passwordHash: string | null;
}

export interface ListUsersQuery {
  role?: string;
  /** Case-insensitive match on email or name. */
  search?: string;
  includeUnverified: boolean;
  limit: number;
  /** Return users created before this point (newest first). */
  cursor?: { createdAt: Date; id: string };
}

export type UserPatch = Partial<
  Pick<
    UserRecord,
    | "email" | "emailVerified" | "name" | "image" | "imageKey" | "passwordHash"
    | "bannedAt" | "banReason" | "bannedUntil" | "twoFactorSecret" | "twoFactorEnabledAt" | "twoFactorLastStep"
  >
>;

export interface RateLimitHit {
  /** Requests counted in the current window, including this one. */
  count: number;
  /** When the current window ends. */
  resetAt: Date;
}

/**
 * Everything RusAuth needs from a database. Implement this to support any
 * database; @rusauth/core ships a Postgres and an in-memory implementation.
 *
 * Atomicity rules an implementation MUST follow:
 * - createUser fails with a UniqueViolation when the email exists.
 * - consumeVerificationAttempt increments and returns in one atomic step,
 *   and only while attempts < maxAttempts.
 * - deleteVerification returns true for exactly one concurrent caller.
 * - deleteUser also removes the user's sessions, codes, roles and linked
 *   OAuth accounts.
 */
export interface DatabaseAdapter {
  transaction<T>(fn: (db: DatabaseAdapter) => Promise<T>): Promise<T>;

  findUserById(id: string): Promise<UserRecord | null>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  createUser(user: NewUser): Promise<UserRecord>;
  updateUser(id: string, patch: UserPatch): Promise<UserRecord | null>;
  deleteUser(id: string): Promise<boolean>;

  createSession(session: SessionRecord): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  listUserSessions(userId: string): Promise<SessionRecord[]>;
  updateSession(
    id: string,
    patch: Partial<Pick<SessionRecord, "expiresAt" | "lastActiveAt">>,
  ): Promise<void>;
  deleteSession(id: string, userId?: string): Promise<boolean>;
  /** Deletes all of a user's sessions except `exceptId`. Returns the count. */
  deleteUserSessions(userId: string, exceptId?: string): Promise<number>;

  /** Replaces any existing verification for the same user and purpose. */
  createVerification(record: VerificationRecord): Promise<void>;
  findVerification(id: string): Promise<VerificationRecord | null>;
  findLatestVerification(
    userId: string,
    purpose: VerificationPurpose,
  ): Promise<VerificationRecord | null>;
  /**
   * Atomically adds one attempt if attempts < maxAttempts. Returns the record
   * after the increment, or null when it does not exist or is exhausted.
   */
  consumeVerificationAttempt(
    id: string,
    maxAttempts: number,
  ): Promise<VerificationRecord | null>;
  deleteVerification(id: string): Promise<boolean>;
  deleteUserVerifications(
    userId: string,
    purpose?: VerificationPurpose,
  ): Promise<void>;

  /** Gives a role. Returns false if the user already had it. */
  addUserRole(userId: string, role: string, grantedBy: string | null): Promise<boolean>;
  /**
   * Takes a role away. With `keepAtLeastOne`, refuses (returns "last-holder")
   * when this user is the only one left with the role. Must be safe when two
   * removals run at the same time: one of them has to see "last-holder".
   */
  removeUserRole(
    userId: string,
    role: string,
    options: { keepAtLeastOne: boolean },
  ): Promise<"removed" | "not-found" | "last-holder">;
  /** Newest first, ordered by (createdAt, id) descending. */
  listUsers(query: ListUsersQuery): Promise<UserRecord[]>;

  /**
   * Records a used TOTP step. Must be atomic: returns true only when `step`
   * is greater than the stored one, so one code cannot be used twice.
   */
  advanceTwoFactorStep(userId: string, step: number): Promise<boolean>;
  /** Replaces all backup code hashes of a user (empty list removes them). */
  replaceBackupCodes(userId: string, codeHashes: string[]): Promise<void>;
  /** Removes one backup code; true for exactly one concurrent caller. */
  consumeBackupCode(userId: string, codeHash: string): Promise<boolean>;
  countBackupCodes(userId: string): Promise<number>;

  /** Fails with a UniqueViolation when the slug is taken. */
  createOrganization(org: OrganizationRecord): Promise<void>;
  findOrganization(id: string): Promise<OrganizationRecord | null>;
  findOrganizationBySlug(slug: string): Promise<OrganizationRecord | null>;
  /** Fails with a UniqueViolation when the new slug is taken. */
  updateOrganization(id: string, patch: { name?: string; slug?: string }): Promise<OrganizationRecord | null>;
  /** Also removes its members and invitations. */
  deleteOrganization(id: string): Promise<boolean>;

  /** Returns false when the user is already a member. */
  addMember(member: MemberRecord): Promise<boolean>;
  findMember(organizationId: string, userId: string): Promise<MemberRecord | null>;
  listMembers(organizationId: string): Promise<MemberRecord[]>;
  listUserMemberships(userId: string): Promise<{ member: MemberRecord; organization: OrganizationRecord }[]>;
  /**
   * Changes a member's role, or removes the member with role null. Must be
   * atomic: when the member holds one of `protectedRoles` and would be the
   * last member holding any of them, nothing changes and "last-owner" is
   * returned, even when two changes run at once.
   */
  setMemberRole(
    organizationId: string,
    userId: string,
    role: string | null,
    options: { protectedRoles: string[] },
  ): Promise<"done" | "not-found" | "last-owner">;

  /** Replaces an earlier invitation for the same organization and email. */
  createInvitation(invitation: InvitationRecord): Promise<void>;
  findInvitation(id: string): Promise<InvitationRecord | null>;
  listInvitations(organizationId: string): Promise<InvitationRecord[]>;
  listInvitationsByEmail(email: string): Promise<InvitationRecord[]>;
  /** True for exactly one concurrent caller. */
  deleteInvitation(id: string): Promise<boolean>;

  findOAuthAccount(provider: string, providerAccountId: string): Promise<OAuthAccountRecord | null>;
  /** Fails with a UniqueViolation when this provider account is already linked. */
  createOAuthAccount(record: OAuthAccountRecord): Promise<void>;
  listUserOAuthAccounts(userId: string): Promise<OAuthAccountRecord[]>;

  /** Fixed-window counter: counts this hit and returns the window state. */
  hitRateLimit(key: string, windowMs: number): Promise<RateLimitHit>;

  /**
   * Removes expired sessions, verifications and rate-limit windows, and
   * unverified users created before `unverifiedUsersCreatedBefore`.
   */
  deleteExpired(options: {
    now: Date;
    unverifiedUsersCreatedBefore: Date;
  }): Promise<{ users: number; sessions: number; verifications: number }>;
}

export class UniqueViolationError extends Error {
  constructor(message = "Unique constraint violated") {
    super(message);
    this.name = "UniqueViolationError";
  }
}

/* ------------------------------------------------------------------ */
/* File storage (profile images)                                       */
/* ------------------------------------------------------------------ */

/** Image formats RusAuth can accept. "jpg" covers .jpg and .jpeg. */
export type ImageFormat = "png" | "jpg" | "webp" | "gif" | "avif";

/** What the browser needs to upload a file straight to the storage service. */
export interface UploadTicket {
  /** POST a multipart form here. */
  url: string;
  method: "POST";
  /** Put these in the form first, exactly as given. */
  fields: Record<string, string>;
  /** Then the file, under this field name. */
  fileField: string;
  /** If set, also send the file's type (e.g. "image/png") under this field name. */
  contentTypeField?: string;
}

/** What the storage service itself says about a stored file. */
export interface StoredFile {
  /** Public https URL to show. */
  url: string;
  /** Real format, detected by the service from the file contents. */
  format: string;
  bytes: number;
  width?: number;
  height?: number;
}

/**
 * Where profile images live. @rusauth/core ships cloudinaryStorage() and
 * memoryStorage(); implement this for S3, R2 or anything else.
 */
export interface StorageAdapter {
  /**
   * Signs a direct upload of one file to `key`. The service must refuse
   * formats outside `formats` and the signature must stop working by
   * `expiresAt` (or sooner).
   */
  createUpload(input: {
    key: string;
    formats: ImageFormat[];
    /** Largest allowed file; services that can enforce it at upload should. */
    maxBytes: number;
    now: Date;
    expiresAt: Date;
  }): Promise<UploadTicket>;
  /** Looks the file up at the service. Null when it does not exist. */
  inspect(key: string): Promise<StoredFile | null>;
  /** Deletes the file. Succeeds when it is already gone. */
  delete(key: string): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Email adapter                                                       */
/* ------------------------------------------------------------------ */

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailAdapter {
  send(message: EmailMessage): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Password hashing                                                    */
/* ------------------------------------------------------------------ */

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
  /** True when the hash uses old parameters and should be re-hashed. */
  needsRehash?(hash: string): boolean;
}

/* ------------------------------------------------------------------ */
/* Request context                                                     */
/* ------------------------------------------------------------------ */

/** Information about the caller, used for rate limiting and session lists. */
export interface RequestContext {
  ipAddress?: string | null;
  userAgent?: string | null;
}
