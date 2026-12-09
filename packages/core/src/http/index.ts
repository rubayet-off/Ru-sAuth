import type { AccessRule, RusAuth } from "../auth.ts";
import { fail, type AuthErrorBody, type Result } from "../errors.ts";
import type { IssuedSession } from "../sessions.ts";
import type { RequestContext } from "../types.ts";

/* ------------------------------------------------------------------ */
/* Options                                                             */
/* ------------------------------------------------------------------ */

export interface HandlerOptions {
  /** Path the handler is mounted at. Default "/api/auth". */
  basePath?: string;
  /**
   * The public origin of your app, e.g. "https://myapp.com". Needed when
   * the server sees a different URL than the browser (behind a proxy).
   */
  baseURL?: string;
  /**
   * Other origins allowed to call the API (a frontend on another domain).
   * They get CORS headers and pass the CSRF origin check.
   */
  trustedOrigins?: string[];
  cookie?: {
    /** Default "rusauth.session" ("__Host-" is added when secure). */
    name?: string;
    /** "auto" (default): secure when the request is HTTPS. */
    secure?: boolean | "auto";
    /** Default "lax". "none" is for cross-site frontends and forces Secure. */
    sameSite?: "lax" | "strict" | "none";
  };
  /**
   * Lets non-browser clients (mobile apps, scripts) receive the token in the
   * response body and send it as `Authorization: Bearer <token>`. Off by
   * default so browser sessions stay HttpOnly-cookie only.
   */
  bearer?: boolean;
  /**
   * Read the client IP from X-Forwarded-For / X-Real-IP. Default true, which
   * is right behind Vercel, Netlify, Render or a reverse proxy. Set false when
   * the server is reached directly, or pass `ipAddress` to handle().
   */
  trustProxyHeaders?: boolean;
  oauth?: {
    /**
     * Where the browser goes when a provider sign-in fails, with
     * `?error=CODE` added. A path on your site, e.g. "/login". Default "/".
     */
    errorRedirect?: string;
  };
  /** Largest accepted JSON body in bytes. Default 16 KiB. */
  maxBodyBytes?: number;
  logger?: { error: (message: string, error?: unknown) => void };
}

export interface HandleOptions {
  /** Client IP determined by the adapter (for example the socket address). */
  ipAddress?: string | null;
}

/** Header a client sends to ask for bearer mode (when enabled). */
export const SESSION_MODE_HEADER = "rusauth-session-mode";

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) return cookies;

  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;

    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();

    if (!cookies.has(name)) cookies.set(name, value);
  }

  return cookies;
}

function firstForwardedIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  const candidate = forwarded ? forwarded.split(",")[0]?.trim() : headers.get("x-real-ip")?.trim();

  return candidate && candidate.length <= 64 ? candidate : null;
}

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Handler                                                             */
/* ------------------------------------------------------------------ */

type Json = Record<string, unknown>;

interface RouteContext {
  request: Request;
  url: URL;
  body: Json;
  token: string | null;
  context: RequestContext;
  bearerMode: boolean;
}

interface RouteResult {
  result: Result<unknown>;
  status?: number;
  /** Issue this session (cookie, or token in body in bearer mode). */
  issue?: IssuedSession | null;
  /** Remove the session cookie. */
  clear?: boolean;
  /** Re-send the cookie with a fresh expiry. */
  refreshUntil?: Date;
  /** Answer with a 302 to this location instead of JSON. */
  redirect?: string;
  /** More Set-Cookie values (for example the OAuth state cookie). */
  cookies?: string[];
}

type Route = { method: "GET" | "POST"; run: (ctx: RouteContext) => Promise<RouteResult> };

export function createHandler(auth: RusAuth, options: HandlerOptions = {}) {
  const api = auth.api;
  const basePath = (options.basePath ?? "/api/auth").replace(/\/+$/, "");
  const cookieBase = options.cookie?.name ?? "rusauth.session";
  const sameSite = options.cookie?.sameSite ?? "lax";
  const maxBodyBytes = options.maxBodyBytes ?? 16 * 1024;
  const trustProxy = options.trustProxyHeaders ?? true;
  const logger = options.logger ?? { error: (m: string, e?: unknown) => console.error(`[rusauth] ${m}`, e) };

  const trusted = new Set(
    (options.trustedOrigins ?? []).map((o) => originOf(o)).filter((o): o is string => o !== null),
  );
  const publicOrigin = options.baseURL ? originOf(options.baseURL) : null;

  function isSecure(request: Request): boolean {
    const setting = options.cookie?.secure ?? "auto";
    if (sameSite === "none") return true;
    if (setting !== "auto") return setting;
    return new URL(request.url).protocol === "https:" || publicOrigin?.startsWith("https:") === true;
  }

  // Whether the deployment is known to be HTTPS without seeing a request.
  const knownSecure =
    sameSite === "none" ||
    options.cookie?.secure === true ||
    publicOrigin?.startsWith("https:") === true
      ? true
      : undefined;

  function cookieName(secure: boolean): string {
    // __Host- cookies must be Secure, Path=/ and have no Domain: they cannot
    // be set or overwritten by a subdomain.
    return secure ? `__Host-${cookieBase}` : cookieBase;
  }

  function serializeCookie(request: Request, value: string, maxAgeSeconds: number): string {
    const secure = isSecure(request);
    const parts = [
      `${cookieName(secure)}=${value}`,
      "Path=/",
      "HttpOnly",
      `SameSite=${sameSite.charAt(0).toUpperCase()}${sameSite.slice(1)}`,
      `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    ];
    if (secure) parts.push("Secure");
    return parts.join("; ");
  }

  /** Reads the session token from the cookie, or a bearer header when enabled. */
  function getToken(headers: Headers, secureHint?: boolean): string | null {
    if (options.bearer) {
      const authorization = headers.get("authorization");
      if (authorization?.toLowerCase().startsWith("bearer ")) {
        return authorization.slice(7).trim() || null;
      }
    }

    const cookies = parseCookies(headers.get("cookie"));

    // On HTTPS only the __Host- cookie counts, so a cookie planted without
    // the prefix (for example by a subdomain) is ignored.
    if (secureHint === true) return cookies.get(`__Host-${cookieBase}`) ?? null;

    return cookies.get(`__Host-${cookieBase}`) ?? cookies.get(cookieBase) ?? null;
  }

  /* OAuth state cookie: HttpOnly, short-lived, SameSite=Lax so it comes
     back on the provider's top-level redirect to the callback. */
  const OAUTH_COOKIE = "rusauth.oauth-state";

  function oauthCookie(request: Request, value: string, maxAgeSeconds: number): string {
    const secure = isSecure(request);
    const parts = [
      `${secure ? `__Host-${OAUTH_COOKIE}` : OAUTH_COOKIE}=${value}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    ];
    if (secure) parts.push("Secure");
    return parts.join("; ");
  }

  function readOAuthCookie(request: Request): string | null {
    const cookies = parseCookies(request.headers.get("cookie"));
    if (isSecure(request)) return cookies.get(`__Host-${OAUTH_COOKIE}`) ?? null;
    return cookies.get(`__Host-${OAUTH_COOKIE}`) ?? cookies.get(OAUTH_COOKIE) ?? null;
  }

  const errorRedirectBase = options.oauth?.errorRedirect ?? "/";

  function errorRedirect(code: string): string {
    return `${errorRedirectBase}${errorRedirectBase.includes("?") ? "&" : "?"}error=${encodeURIComponent(code)}`;
  }

  function corsHeaders(request: Request): Record<string, string> {
    const origin = request.headers.get("origin");
    if (!origin || !trusted.has(origin)) return {};

    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      Vary: "Origin",
    };
  }

  /**
   * CSRF defence for state-changing requests: the browser-supplied Origin
   * (or Sec-Fetch-Site) must be this site or a trusted origin, and the body
   * must be JSON, which a cross-site HTML form cannot send.
   */
  function passesOriginCheck(request: Request): boolean {
    const origin = request.headers.get("origin");
    const own = new URL(request.url).origin;

    if (origin) {
      return origin === own || origin === publicOrigin || trusted.has(origin);
    }

    const site = request.headers.get("sec-fetch-site");
    return !site || site === "same-origin" || site === "none";
  }

  function respond(
    request: Request,
    status: number,
    payload: unknown,
    extra: { cookie?: string; retryAfter?: number } = {},
  ): Response {
    const headers = new Headers({
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...corsHeaders(request),
    });

    if (extra.cookie) headers.append("Set-Cookie", extra.cookie);
    if (extra.retryAfter !== undefined) headers.set("Retry-After", String(extra.retryAfter));

    return new Response(JSON.stringify(payload), { status, headers });
  }

  function errorResponse(request: Request, error: AuthErrorBody, cookie?: string): Response {
    const { status, ...body } = error;
    return respond(request, status, { error: body }, {
      ...(cookie ? { cookie } : {}),
      ...(error.retryAfter !== undefined ? { retryAfter: error.retryAfter } : {}),
    });
  }

  function failure(request: Request, code: Parameters<typeof fail>[0]): Response {
    const result = fail(code);
    return errorResponse(request, (result as { ok: false; error: AuthErrorBody }).error);
  }

  /* --------------------------- Routes ------------------------------ */

  const unauthorized = (): RouteResult => ({ result: fail("UNAUTHORIZED"), clear: true });

  const signedIn = (result: Result<{ user: unknown; session: IssuedSession | null }>): RouteResult =>
    result.ok
      ? { result: { ok: true, data: { user: result.data.user } }, issue: result.data.session }
      : { result };

  const routes: Record<string, Route> = {
    "/sign-up": {
      method: "POST",
      run: async ({ body, context }) => ({
        result: await api.signUp({ email: body.email, password: body.password, name: body.name }, context),
        status: 201,
      }),
    },
    "/verify-email": {
      method: "POST",
      run: async ({ body, context }) =>
        signedIn(await api.verifyEmail({ verificationId: body.verificationId, code: body.code }, context)),
    },
    "/resend-code": {
      method: "POST",
      run: async ({ body, context }) => ({
        result: await api.resendCode({ verificationId: body.verificationId }, context),
      }),
    },
    "/sign-in": {
      method: "POST",
      run: async ({ body, context }) =>
        signedIn(await api.signIn({ email: body.email, password: body.password }, context)),
    },
    "/sign-out": {
      method: "POST",
      run: async ({ token }) => ({ result: await api.signOut(token), clear: true }),
    },
    "/session": {
      method: "GET",
      run: async ({ token }) => {
        const result = await api.getSession(token);
        if (!result.ok) return unauthorized();
        return { result, refreshUntil: result.data.session.expiresAt };
      },
    },
    "/sessions": {
      method: "GET",
      run: async ({ token }) => {
        const result = await api.listSessions(token);
        return result.ok ? { result } : unauthorized();
      },
    },
    "/sessions/revoke": {
      method: "POST",
      run: async ({ token, body }) => {
        const result = await api.revokeSession(token, { sessionId: body.sessionId });
        if (!result.ok && result.error.code === "UNAUTHORIZED") return unauthorized();
        return { result, clear: result.ok && result.data.current };
      },
    },
    "/sessions/revoke-others": {
      method: "POST",
      run: async ({ token }) => {
        const result = await api.revokeOtherSessions(token);
        return result.ok ? { result } : unauthorized();
      },
    },
    "/password/forgot": {
      method: "POST",
      run: async ({ body, context }) => ({
        result: await api.requestPasswordReset({ email: body.email }, context),
      }),
    },
    "/password/check-code": {
      method: "POST",
      run: async ({ body, context }) => ({
        result: await api.checkPasswordResetCode({ verificationId: body.verificationId, code: body.code }, context),
      }),
    },
    "/password/reset": {
      method: "POST",
      run: async ({ body, context }) => {
        const result = await api.resetPassword(
          { verificationId: body.verificationId, code: body.code, newPassword: body.newPassword },
          context,
        );
        // Every session was ended, including this browser's.
        return { result, clear: result.ok };
      },
    },
    "/password/change": {
      method: "POST",
      run: async ({ token, body }) => {
        const result = await api.changePassword(token, {
          currentPassword: body.currentPassword,
          newPassword: body.newPassword,
          revokeOtherSessions: body.revokeOtherSessions !== false,
        });
        if (!result.ok && result.error.code === "UNAUTHORIZED") return unauthorized();
        return { result };
      },
    },
    "/password/add/request": {
      method: "POST",
      run: async ({ token, context }) => {
        const result = await api.requestAddPassword(token, context);
        if (!result.ok && result.error.code === "UNAUTHORIZED") return unauthorized();
        return { result };
      },
    },
    "/admin/users": {
      method: "GET",
      run: async ({ token, url }) => {
        const q = url.searchParams;
        return {
          result: await api.listUsers(token, {
            role: q.get("role") ?? undefined,
            search: q.get("search") ?? undefined,
            includeUnverified: q.get("includeUnverified") === "true",
            limit: q.get("limit") ?? undefined,
            cursor: q.get("cursor") ?? undefined,
          }),
        };
      },
    },
    "/admin/user": {
      method: "GET",
      run: async ({ token, url }) => ({
        result: await api.getUser(token, { userId: url.searchParams.get("userId") }),
      }),
    },
    "/admin/roles/assign": {
      method: "POST",
      run: async ({ token, body }) => ({
        result: await api.assignRole(token, { userId: body.userId, role: body.role }),
      }),
    },
    "/admin/roles/remove": {
      method: "POST",
      run: async ({ token, body }) => ({
        result: await api.removeRole(token, { userId: body.userId, role: body.role }),
      }),
    },
    "/account/update": {
      method: "POST",
      run: async ({ token, body }) => ({
        result: await api.updateProfile(token, "name" in body ? { name: body.name } : {}),
      }),
    },
    "/account/accounts": {
      method: "GET",
      run: async ({ token }) => ({ result: await api.listAccounts(token) }),
    },
    "/account/confirm-code": {
      method: "POST",
      run: async ({ token, body, context }) => ({
        result: await api.requestConfirmationCode(token, { action: body.action }, context),
      }),
    },
    "/account/email/change": {
      method: "POST",
      run: async ({ token, body, context }) => ({
        result: await api.requestEmailChange(token, { newEmail: body.newEmail, confirm: body.confirm }, context),
      }),
    },
    "/account/email/confirm": {
      method: "POST",
      run: async ({ token, body, context }) => ({
        result: await api.confirmEmailChange(
          token,
          {
            verificationId: body.verificationId,
            code: body.code,
            ...(typeof body.revokeOtherSessions === "boolean" ? { revokeOtherSessions: body.revokeOtherSessions } : {}),
          },
          context,
        ),
      }),
    },
    "/account/delete": {
      method: "POST",
      run: async ({ token, body, context }) => {
        const result = await api.deleteAccount(token, { confirm: body.confirm }, context);
        return { result, clear: result.ok };
      },
    },
    "/account/image/upload": {
      method: "POST",
      run: async ({ token }) => ({ result: await api.createImageUpload(token) }),
    },
    "/account/image": {
      method: "POST",
      run: async ({ token, body }) => ({ result: await api.setImage(token, { uploadId: body.uploadId }) }),
    },
    "/account/image/remove": {
      method: "POST",
      run: async ({ token }) => ({ result: await api.removeImage(token) }),
    },
    "/admin/users/delete": {
      method: "POST",
      run: async ({ token, body }) => ({
        result: await api.deleteUser(token, { userId: body.userId }),
      }),
    },
    "/password/add": {
      method: "POST",
      run: async ({ token, body, context }) => {
        const result = await api.addPassword(
          token,
          { verificationId: body.verificationId, code: body.code, newPassword: body.newPassword },
          context,
        );
        if (!result.ok && result.error.code === "UNAUTHORIZED") return unauthorized();
        return { result };
      },
    },
  };

  for (const provider of auth.options.oauthProviders) {
    routes[`/oauth/${provider}`] = {
      method: "GET",
      run: async ({ request, url }) => {
        const started = api.startOAuth({ provider, redirectTo: url.searchParams.get("redirectTo") ?? undefined });
        if (!started.ok) return { result: started, redirect: errorRedirect(started.error.code) };

        return {
          result: { ok: true, data: {} },
          redirect: started.data.url,
          cookies: [oauthCookie(request, started.data.state, auth.options.oauthStateMaxAge)],
        };
      },
    };

    routes[`/oauth/${provider}/callback`] = {
      method: "GET",
      run: async ({ request, url, context }) => {
        const q = url.searchParams;
        const result = await api.finishOAuth(
          {
            provider,
            code: q.get("code"),
            state: q.get("state"),
            sealedState: readOAuthCookie(request),
            ...(q.has("error") ? { error: q.get("error") } : {}),
          },
          context,
        );
        // The state is single-use: always remove it.
        const cookies = [oauthCookie(request, "", 0)];

        if (!result.ok) return { result, redirect: errorRedirect(result.error.code), cookies };

        return {
          result: { ok: true, data: {} },
          issue: result.data.session,
          redirect: result.data.redirectTo,
          cookies,
        };
      },
    };
  }

  async function readBody(request: Request): Promise<Json | "too-large" | "invalid"> {
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > maxBodyBytes) return "too-large";

    // Read in chunks and stop at the limit, so a body without a
    // Content-Length (chunked) cannot exhaust memory.
    const chunks: Uint8Array[] = [];
    let total = 0;

    if (request.body) {
      const reader = request.body.getReader();

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;

        total += value.byteLength;
        if (total > maxBodyBytes) {
          await reader.cancel().catch(() => {});
          return "too-large";
        }
        chunks.push(value);
      }
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return "invalid";
    }

    if (text.trim() === "") return {};

    try {
      const value: unknown = JSON.parse(text);
      return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : "invalid";
    } catch {
      return "invalid";
    }
  }

  /* --------------------------- handle ------------------------------ */

  async function handle(request: Request, handleOptions: HandleOptions = {}): Promise<Response> {
    try {
      const url = new URL(request.url);

      if (!url.pathname.startsWith(`${basePath}/`) && url.pathname !== basePath) {
        return failure(request, "NOT_FOUND");
      }

      const path = url.pathname.slice(basePath.length).replace(/\/+$/, "") || "/";

      if (request.method === "OPTIONS") {
        const headers = new Headers(corsHeaders(request));
        if (headers.has("Access-Control-Allow-Origin")) {
          headers.set("Access-Control-Allow-Methods", "GET, POST");
          headers.set("Access-Control-Allow-Headers", `Content-Type, Authorization, ${SESSION_MODE_HEADER}`);
          headers.set("Access-Control-Max-Age", "600");
        }
        return new Response(null, { status: 204, headers });
      }

      const route = routes[path];
      if (!route || route.method !== request.method) return failure(request, "NOT_FOUND");

      let body: Json = {};

      if (route.method === "POST") {
        if (!passesOriginCheck(request)) return failure(request, "FORBIDDEN");

        const contentType = request.headers.get("content-type") ?? "";
        if (!contentType.toLowerCase().startsWith("application/json")) {
          return failure(request, "INVALID_INPUT");
        }

        const parsed = await readBody(request);
        if (parsed === "too-large") return failure(request, "PAYLOAD_TOO_LARGE");
        if (parsed === "invalid") return failure(request, "INVALID_INPUT");
        body = parsed;
      }

      const secure = isSecure(request);
      const bearerMode =
        options.bearer === true && request.headers.get(SESSION_MODE_HEADER)?.toLowerCase() === "bearer";

      const context: RequestContext = {
        ipAddress: handleOptions.ipAddress ?? (trustProxy ? firstForwardedIp(request.headers) : null),
        userAgent: request.headers.get("user-agent"),
      };

      const token = getToken(request.headers, secure);
      const outcome = await route.run({ request, url, body, token, context, bearerMode });

      // Any route that finds the session gone also removes the stale cookie.
      if (!outcome.result.ok && outcome.result.error.code === "UNAUTHORIZED") outcome.clear = true;

      // Cookies are only touched for browser (cookie) clients.
      let cookie: string | undefined;

      if (outcome.redirect !== undefined) {
        const headers = new Headers({ Location: outcome.redirect, "Cache-Control": "no-store" });
        // A browser redirect always uses the cookie, never bearer mode.
        if (outcome.issue) {
          const seconds = (outcome.issue.session.expiresAt.getTime() - Date.now()) / 1000;
          headers.append("Set-Cookie", serializeCookie(request, outcome.issue.token, seconds));
        }
        for (const value of outcome.cookies ?? []) headers.append("Set-Cookie", value);
        return new Response(null, { status: 302, headers });
      }

      if (!bearerMode) {
        if (outcome.issue) {
          const seconds = (outcome.issue.session.expiresAt.getTime() - Date.now()) / 1000;
          cookie = serializeCookie(request, outcome.issue.token, seconds);
        } else if (outcome.clear && token) {
          cookie = serializeCookie(request, "", 0);
        } else if (outcome.refreshUntil && token) {
          cookie = serializeCookie(request, token, (outcome.refreshUntil.getTime() - Date.now()) / 1000);
        }
      }

      if (!outcome.result.ok) return errorResponse(request, outcome.result.error, cookie);

      const data =
        outcome.issue === undefined
          ? outcome.result.data
          : {
              ...(outcome.result.data as Json),
              session: outcome.issue
                ? {
                    ...outcome.issue.session,
                    // The raw token leaves the server only in bearer mode.
                    ...(bearerMode ? { token: outcome.issue.token } : {}),
                  }
                : null,
            };

      return respond(request, outcome.status ?? 200, { data }, cookie ? { cookie } : {});
    } catch (error) {
      logger.error("Unhandled error in the auth handler", error);
      return failure(request, "INTERNAL_ERROR");
    }
  }

  return {
    handle,
    basePath,
    /** The session token in a request's headers (cookie, or bearer when enabled). */
    getToken: (headers: Headers, secure?: boolean) => getToken(headers, secure),
    /**
     * Resolves the session for server-side code (pages, middleware, other
     * routes) from request headers. When the site is known to be HTTPS
     * (baseURL or cookie.secure), only the protected __Host- cookie counts.
     */
    getSession: (headers: Headers) => api.getSession(getToken(headers, knownSecure)),
    /**
     * Session + role/permission check for server-side code. Fails with
     * UNAUTHORIZED (not signed in) or PERMISSION_DENIED.
     */
    authorize: (headers: Headers, rule: AccessRule) => api.authorize(getToken(headers, knownSecure), rule),
  };
}

export type RusAuthHandler = ReturnType<typeof createHandler>;
