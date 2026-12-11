/**
 * @rusauth/client: call a RusAuth server from any frontend (React, Vue,
 * Svelte, plain JS) or from a mobile/desktop app. No dependencies.
 */

/* ------------------------------------------------------------------ */
/* Types (dates arrive as ISO strings over JSON)                       */
/* ------------------------------------------------------------------ */

export interface ClientUser {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  image: string | null;
  hasPassword: boolean;
  twoFactorEnabled: boolean;
  /** True while suspended; bannedUntil null means until lifted. */
  banned: boolean;
  bannedAt: string | null;
  banReason: string | null;
  bannedUntil: string | null;
  /** Role names, e.g. ["customer", "seller"]. */
  roles: string[];
  /** Everything those roles allow, e.g. ["order:create", "product:*"]. */
  permissions: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ClientSession {
  id: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  lastActiveAt: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface Challenge {
  verificationId: string;
  expiresAt: string;
  resendAvailableAt: string;
}

export interface ClientError {
  /** A server error code (see @rusauth/core), or NETWORK_ERROR / BAD_RESPONSE. */
  code: string;
  message: string;
  /** HTTP status; 0 when the server could not be reached. */
  status: number;
  retryAfter?: number;
  details?: Record<string, unknown>;
}

/** Proves it is really the user before a sensitive action (the server decides which kinds it accepts). */
export type Confirmation = { password: string } | { verificationId: string; code: string };

export type SensitiveAction = "change-email" | "delete-account";

export type ImageFormat = "png" | "jpg" | "webp" | "gif" | "avif";

/** A signed upload straight to the storage service (from createImageUpload). */
export interface ImageUploadTicket {
  uploadId: string;
  upload: { url: string; method: "POST"; fields: Record<string, string>; fileField: string; contentTypeField?: string };
  formats: ImageFormat[];
  maxBytes: number;
  expiresAt: string;
}

const MIME: Record<ImageFormat, string[]> = {
  png: ["image/png"],
  jpg: ["image/jpeg", "image/jpg", "image/pjpeg"],
  webp: ["image/webp"],
  gif: ["image/gif"],
  avif: ["image/avif"],
};

export interface ClientOrganization {
  id: string;
  slug: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

/** The signed-in user's place in one organization. */
export interface ClientMembership {
  organization: ClientOrganization;
  role: string | null;
  permissions: string[];
}

export interface ClientMember {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  role: string;
  joinedAt: string;
}

export interface ClientInvitation {
  id: string;
  organizationId: string;
  email: string;
  role: string;
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
  organizationName?: string;
}

export type ClientResult<T> = { ok: true; data: T } | { ok: false; error: ClientError };

/** Where a bearer-mode client keeps its token (e.g. SecureStore on mobile). */
export interface TokenStorage {
  get(): string | null | Promise<string | null>;
  set(token: string | null): void | Promise<void>;
}

export interface ClientOptions {
  /** Default "/api/auth". A full URL when the API is on another origin. */
  baseURL?: string;
  /**
   * "cookie" (default, browsers): the session lives in an HttpOnly cookie the
   * client never sees. "bearer" (apps, scripts): the token is kept in
   * `tokenStorage` and sent as Authorization. The server must allow bearer.
   */
  mode?: "cookie" | "bearer";
  tokenStorage?: TokenStorage;
  fetch?: typeof fetch;
  /** Extra headers on every request. */
  headers?: Record<string, string>;
}

/* ------------------------------------------------------------------ */
/* Role helpers (for showing or hiding UI; the server still decides)   */
/* ------------------------------------------------------------------ */

/** "*" allows everything; "product:*" allows every "product:..." permission. */
export function hasPermission(user: { permissions: readonly string[] } | null | undefined, permission: string): boolean {
  if (!user) return false;
  const granted = user.permissions;
  if (granted.includes("*") || granted.includes(permission)) return true;
  return granted.some((p) => p.endsWith(":*") && permission.startsWith(p.slice(0, -1)));
}

/** True when the user has at least one of the roles. */
export function hasRole(user: { roles: readonly string[] } | null | undefined, role: string | readonly string[]): boolean {
  if (!user) return false;
  const wanted = typeof role === "string" ? [role] : role;
  return wanted.some((r) => user.roles.includes(r));
}

/* ------------------------------------------------------------------ */
/* Client                                                              */
/* ------------------------------------------------------------------ */

const CHANNEL = "rusauth";

export function createAuthClient(options: ClientOptions = {}) {
  const baseURL = (options.baseURL ?? "/api/auth").replace(/\/+$/, "");
  const mode = options.mode ?? "cookie";
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  if (mode === "bearer" && !options.tokenStorage) {
    throw new Error("[rusauth] Bearer mode needs `tokenStorage`.");
  }

  /* ------------------------ change events ------------------------ */

  const listeners = new Set<() => void>();
  const channel =
    typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL) : null;

  channel?.addEventListener("message", () => {
    for (const listener of listeners) listener();
  });

  /** Tells this tab and every other tab that the session changed. */
  function emitChange() {
    for (const listener of listeners) listener();
    channel?.postMessage("session-changed");
  }

  /* --------------------------- request ---------------------------- */

  async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<ClientResult<T>> {
    const headers: Record<string, string> = { ...options.headers };

    if (method === "POST") headers["Content-Type"] = "application/json";

    if (mode === "bearer") {
      headers["RusAuth-Session-Mode"] = "bearer";
      const token = await options.tokenStorage!.get();
      if (token) headers.Authorization = `Bearer ${token}`;
    }

    let response: Response;

    try {
      response = await doFetch(`${baseURL}${path}`, {
        method,
        headers,
        credentials: mode === "cookie" ? "include" : "omit",
        cache: "no-store",
        ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
      });
    } catch {
      return {
        ok: false,
        error: { code: "NETWORK_ERROR", message: "Could not reach the server. Check your connection.", status: 0 },
      };
    }

    type Payload = { data?: T; error?: Omit<ClientError, "status"> };
    let payload: Payload | null;

    try {
      payload = (await response.json()) as Payload | null;
    } catch {
      payload = null;
    }

    if (response.ok && payload && "data" in payload) {
      return { ok: true, data: payload.data as T };
    }

    if (payload?.error?.code) {
      if (response.status === 401 && mode === "bearer") await options.tokenStorage!.set(null);
      return { ok: false, error: { ...payload.error, status: response.status } };
    }

    return {
      ok: false,
      error: { code: "BAD_RESPONSE", message: "Unexpected response from the server.", status: response.status },
    };
  }

  /** Stores the bearer token from a sign-in response and notifies tabs. */
  async function afterSignIn<T extends { session?: { token?: string } | null }>(
    result: ClientResult<T>,
  ): Promise<ClientResult<T>> {
    if (result.ok) {
      if (mode === "bearer" && result.data.session?.token) {
        await options.tokenStorage!.set(result.data.session.token);
      }
      if (result.data.session) emitChange();
    }
    return result;
  }

  async function afterSignOut<T>(result: ClientResult<T>): Promise<ClientResult<T>> {
    if (result.ok) {
      if (mode === "bearer") await options.tokenStorage!.set(null);
      emitChange();
    }
    return result;
  }

  type SignedIn = { user: ClientUser; session: (ClientSession & { token?: string }) | null };

  return {
    /** Creates an account and emails a code. Next: verifyEmail(). */
    signUp: (input: { email: string; password: string; name?: string }) =>
      request<{ user: ClientUser; verification: Challenge; emailSent: boolean }>("POST", "/sign-up", input),

    /** Confirms the email; signs in unless the server disabled it. */
    verifyEmail: async (input: { verificationId: string; code: string }) =>
      afterSignIn(await request<SignedIn>("POST", "/verify-email", input)),

    /** Sends a new code (60 s cooldown). Use the returned verificationId from now on. */
    resendCode: (input: { verificationId: string }) =>
      request<{ verification: Challenge }>("POST", "/resend-code", input),

    /**
     * Signs in. On `EMAIL_NOT_VERIFIED`, `error.details.verification` holds the
     * challenge for the code screen.
     */
    signIn: async (input: { email: string; password: string }) =>
      afterSignIn(await request<SignedIn>("POST", "/sign-in", input)),

    /** Emails a sign-in code (email-code sign-in must be on in the server config). */
    requestSignInCode: (input: { email: string; name?: string }) =>
      request<{ verification: Challenge }>("POST", "/sign-in/code/request", input),

    /** Signs in with the emailed code. May answer TWO_FACTOR_REQUIRED. */
    signInWithCode: async (input: { verificationId: string; code: string }) =>
      afterSignIn(await request<SignedIn & { isNewUser: boolean }>("POST", "/sign-in/code", input)),

    signOut: async () => afterSignOut(await request<{ signedOut: true }>("POST", "/sign-out")),

    /** The current user and session, or UNAUTHORIZED. Also refreshes the cookie. */
    getSession: () => request<{ user: ClientUser; session: ClientSession }>("GET", "/session"),

    listSessions: () =>
      request<{ sessions: (ClientSession & { current: boolean })[] }>("GET", "/sessions"),

    revokeSession: async (input: { sessionId: string }) => {
      const result = await request<{ revoked: true; current: boolean }>("POST", "/sessions/revoke", input);
      if (result.ok && result.data.current) return afterSignOut(result);
      return result;
    },

    revokeOtherSessions: () => request<{ revoked: number }>("POST", "/sessions/revoke-others"),

    /** Same answer whether or not the account exists. */
    forgotPassword: (input: { email: string }) =>
      request<{ verification: Challenge }>("POST", "/password/forgot", input),

    /** Checks a reset code without using it (for a separate "new password" page). */
    checkResetCode: (input: { verificationId: string; code: string }) =>
      request<{ valid: true }>("POST", "/password/check-code", input),

    /** Sets the new password. Signs out every device, including this one. */
    resetPassword: async (input: { verificationId: string; code: string; newPassword: string }) =>
      afterSignOut(await request<{ user: ClientUser }>("POST", "/password/reset", input)),

    changePassword: (input: { currentPassword: string; newPassword: string; revokeOtherSessions?: boolean }) =>
      request<{ revokedSessions: number }>("POST", "/password/change", input),

    /** For accounts without a password (e.g. Google sign-in): emails a code. */
    requestAddPassword: () =>
      request<{ verification: Challenge; emailSent: boolean }>("POST", "/password/add/request"),

    addPassword: (input: { verificationId: string; code: string; newPassword: string }) =>
      request<{ revokedSessions: number }>("POST", "/password/add", input),

    /* --------------------------- account --------------------------- */

    /** Changes profile fields. A field left out is not changed. */
    updateProfile: (input: { name?: string | null }) =>
      request<{ user: ClientUser }>("POST", "/account/update", input),

    /** Linked sign-in providers (e.g. Google) and whether a password is set. */
    listAccounts: () =>
      request<{ accounts: { provider: string; email: string | null; createdAt: string }[]; hasPassword: boolean }>(
        "GET",
        "/account/accounts",
      ),

    /**
     * Emails a code to the current address, to confirm "change-email" or
     * "delete-account". Pass it later as `confirm: { verificationId, code }`.
     */
    requestConfirmationCode: (input: { action: SensitiveAction }) =>
      request<{ verification: Challenge; emailSent: boolean }>("POST", "/account/confirm-code", input),

    /**
     * Step 1 of changing email: sends a code to the new address. If the server
     * needs confirmation, the error is CONFIRMATION_REQUIRED and
     * `error.details.methods` lists what it accepts.
     */
    requestEmailChange: (input: { newEmail: string; confirm?: Confirmation }) =>
      request<{ verification: Challenge; emailSent: boolean }>("POST", "/account/email/change", input),

    /** Step 2: the code sent to the new address. */
    confirmEmailChange: (input: { verificationId: string; code: string; revokeOtherSessions?: boolean }) =>
      request<{ user: ClientUser; revokedSessions: number }>("POST", "/account/email/confirm", input),

    /** Permanently deletes the signed-in account and signs out. */
    deleteAccount: async (input: { confirm?: Confirmation } = {}) =>
      afterSignOut(await request<{ deleted: true }>("POST", "/account/delete", input)),

    /* ------------------------- organizations ------------------------ */

    organizations: {
      list: () => request<{ organizations: ClientMembership[] }>("GET", "/organizations"),
      create: (input: { name: string; slug?: string }) => request<ClientMembership>("POST", "/organizations/create", input),
      get: (input: { organizationId?: string; slug?: string }) => {
        const params = new URLSearchParams(input as Record<string, string>);
        return request<ClientMembership>("GET", `/organization?${params.toString()}`);
      },
      update: (input: { organizationId: string; name?: string; slug?: string }) =>
        request<{ organization: ClientOrganization }>("POST", "/organizations/update", input),
      delete: (input: { organizationId: string }) => request<{ deleted: true }>("POST", "/organizations/delete", input),
      members: (input: { organizationId: string }) =>
        request<{ members: ClientMember[] }>("GET", `/organization/members?organizationId=${encodeURIComponent(input.organizationId)}`),
      invite: (input: { organizationId: string; email: string; role: string }) =>
        request<{ invitation: ClientInvitation }>("POST", "/organizations/invite", input),
      invitations: (input: { organizationId: string }) =>
        request<{ invitations: ClientInvitation[] }>(
          "GET",
          `/organization/invitations?organizationId=${encodeURIComponent(input.organizationId)}`,
        ),
      cancelInvitation: (input: { invitationId: string }) =>
        request<{ cancelled: true }>("POST", "/organizations/invitations/cancel", input),
      /** Invitations for the signed-in user's email. */
      myInvitations: () => request<{ invitations: ClientInvitation[] }>("GET", "/invitations"),
      accept: (input: { invitationId: string }) => request<ClientMembership>("POST", "/invitations/accept", input),
      decline: (input: { invitationId: string }) => request<{ declined: true }>("POST", "/invitations/decline", input),
      changeRole: (input: { organizationId: string; userId: string; role: string }) =>
        request<{ done: true }>("POST", "/organizations/members/role", input),
      removeMember: (input: { organizationId: string; userId: string }) =>
        request<{ done: true }>("POST", "/organizations/members/remove", input),
      leave: (input: { organizationId: string }) => request<{ done: true }>("POST", "/organizations/leave", input),
      transferOwnership: (input: { organizationId: string; userId: string }) =>
        request<{ done: true }>("POST", "/organizations/transfer", input),
    },

    /* ---------------------- two-factor sign-in ---------------------- */

    /**
     * Second step of sign-in when signIn() returned TWO_FACTOR_REQUIRED:
     * pass `error.details.ticket` with a code from the app (or a backup
     * code). After Google sign-in the ticket is in a cookie: leave it out.
     */
    verifyTwoFactor: async (input: { ticket?: string; code?: string; backupCode?: string }) =>
      afterSignIn(await request<SignedIn & { usedBackupCode: boolean }>("POST", "/two-factor/verify", input)),

    twoFactor: {
      status: () => request<{ enabled: boolean; backupCodesRemaining: number }>("GET", "/two-factor/status"),
      /** Returns the secret and an otpauth:// link to show as a QR code. */
      startSetup: (input: { confirm?: Confirmation } = {}) =>
        request<{ secret: string; otpauthUrl: string }>("POST", "/two-factor/setup", input),
      /** The first code from the app turns it on; returns backup codes to show once. */
      enable: (input: { code: string }) =>
        request<{ backupCodes: string[]; revokedSessions: number }>("POST", "/two-factor/enable", input),
      disable: (input: { code?: string; backupCode?: string }) =>
        request<{ user: ClientUser }>("POST", "/two-factor/disable", input),
      regenerateBackupCodes: (input: { code: string }) =>
        request<{ backupCodes: string[] }>("POST", "/two-factor/backup-codes", input),
    },

    /* ------------------------ profile image ------------------------- */

    /** Step 1: a signed ticket for uploading straight to storage. */
    createImageUpload: () => request<ImageUploadTicket>("POST", "/account/image/upload"),

    /** Step 3: the server checks the stored file and makes it the profile image. */
    setImage: (input: { uploadId: string }) => request<{ user: ClientUser }>("POST", "/account/image", input),

    removeImage: () => request<{ user: ClientUser }>("POST", "/account/image/remove"),

    /**
     * All three steps for a file from an <input type="file">: ticket, direct
     * upload, confirm. Checks type and size first for a quick message; the
     * server checks again with the storage service, which is what counts.
     * Errors: INVALID_IMAGE (details.reason "format" | "size" | ...),
     * UPLOAD_FAILED, NETWORK_ERROR, or any server code.
     */
    async uploadImage(file: Blob): Promise<ClientResult<{ user: ClientUser }>> {
      const ticket = await request<ImageUploadTicket>("POST", "/account/image/upload");
      if (!ticket.ok) return ticket;

      const { formats, maxBytes, upload, uploadId } = ticket.data;
      const invalid = (reason: string, message: string): ClientResult<never> => ({
        ok: false,
        error: { code: "INVALID_IMAGE", message, status: 400, details: { reason, formats, maxBytes } },
      });

      if (file.type && !formats.some((f) => MIME[f]?.includes(file.type))) {
        return invalid("format", `Please choose a ${formats.map((f) => f.toUpperCase()).join(", ")} image.`);
      }
      if (file.size > maxBytes) {
        return invalid("size", `The image must be ${Math.floor(maxBytes / 1024 / 1024) || 1} MB or smaller.`);
      }

      const form = new FormData();
      for (const [name, value] of Object.entries(upload.fields)) form.append(name, value);
      if (upload.contentTypeField) form.append(upload.contentTypeField, file.type || "application/octet-stream");
      form.append(upload.fileField, file);

      let response: Response;
      try {
        // Never send this site's cookies to the storage service.
        response = await doFetch(upload.url, { method: "POST", body: form, credentials: "omit" });
      } catch {
        return {
          ok: false,
          error: { code: "NETWORK_ERROR", message: "Could not reach the image service. Check your connection.", status: 0 },
        };
      }

      if (!response.ok) {
        return response.status >= 400 && response.status < 500
          ? invalid("rejected", "The image service refused this file.")
          : { ok: false, error: { code: "UPLOAD_FAILED", message: "The upload failed. Please try again.", status: response.status } };
      }

      return request<{ user: ClientUser }>("POST", "/account/image", { uploadId });
    },

    /* ---------------------------- OAuth ----------------------------- */

    /**
     * The link that starts "Sign in with Google". Use it as an <a href>, or
     * call signInWithOAuth() to go there. After sign-in the browser returns
     * to `redirectTo` (a path on your site). Browser (cookie) mode only.
     */
    oauthUrl: (provider: "google", input: { redirectTo?: string } = {}) =>
      `${baseURL}/oauth/${provider}${input.redirectTo ? `?redirectTo=${encodeURIComponent(input.redirectTo)}` : ""}`,

    /** Sends the browser to the provider. */
    signInWithOAuth(provider: "google", input: { redirectTo?: string } = {}) {
      if (typeof location === "undefined") throw new Error("[rusauth] signInWithOAuth needs a browser.");
      location.assign(
        `${baseURL}/oauth/${provider}${input.redirectTo ? `?redirectTo=${encodeURIComponent(input.redirectTo)}` : ""}`,
      );
    },

    /** Needs the matching permissions on the server ("users:read", "roles:assign", "users:delete"). */
    admin: {
      listUsers: (query: { role?: string; search?: string; includeUnverified?: boolean; limit?: number; cursor?: string } = {}) => {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(query)) {
          if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
        }
        const search = params.toString();
        return request<{ users: ClientUser[]; nextCursor: string | null }>("GET", `/admin/users${search ? `?${search}` : ""}`);
      },
      getUser: (input: { userId: string }) =>
        request<{ user: ClientUser }>("GET", `/admin/user?userId=${encodeURIComponent(input.userId)}`),
      assignRole: (input: { userId: string; role: string }) =>
        request<{ user: ClientUser }>("POST", "/admin/roles/assign", input),
      removeRole: (input: { userId: string; role: string }) =>
        request<{ user: ClientUser }>("POST", "/admin/roles/remove", input),
      deleteUser: (input: { userId: string }) => request<{ deleted: true }>("POST", "/admin/users/delete", input),
      /** Needs "users:ban". `until` (ISO date) makes it temporary. */
      banUser: (input: { userId: string; reason?: string; until?: string }) =>
        request<{ user: ClientUser }>("POST", "/admin/users/ban", input),
      unbanUser: (input: { userId: string }) => request<{ user: ClientUser }>("POST", "/admin/users/unban", input),
      /** Needs "users:read". */
      listUserSessions: (input: { userId: string }) =>
        request<{ sessions: (ClientSession & { current: boolean })[] }>(
          "GET",
          `/admin/user/sessions?userId=${encodeURIComponent(input.userId)}`,
        ),
      /** Needs "sessions:revoke". */
      revokeUserSessions: (input: { userId: string }) =>
        request<{ revoked: number }>("POST", "/admin/users/revoke-sessions", input),
    },

    /**
     * Runs `listener` whenever the session may have changed: sign in or out
     * in this tab or any other tab. Re-read the session in the listener.
     * Returns an unsubscribe function.
     */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Stops listening to other tabs (e.g. when unmounting an app). */
    close() {
      listeners.clear();
      channel?.close();
    },
  };
}

export type AuthClient = ReturnType<typeof createAuthClient>;
