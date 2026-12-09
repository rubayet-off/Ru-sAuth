import { randomToken, safeEqualHex, seal, sha256, sha256Base64Url, unseal, type KeyRing } from "./crypto.ts";
import { fail, ok, RusAuthConfigError, type Result } from "./errors.ts";
import { normalizeEmail, isValidEmail } from "./validation.ts";

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

export interface GoogleProviderConfig {
  clientId: string;
  clientSecret: string;
  /**
   * The callback URL registered in Google Cloud, e.g.
   * "https://myapp.com/api/auth/oauth/google/callback".
   */
  redirectURI: string;
  /** Extra scopes. "openid email profile" are always requested. */
  scopes?: string[];
  /** For example "select_account" to always show the account picker. */
  prompt?: "none" | "consent" | "select_account";
}

export interface OAuthConfig {
  google?: GoogleProviderConfig;
  /**
   * When someone signs in with Google for the first time and an account with
   * the same, already verified email exists, link Google to it. Only done
   * when Google says the email is verified. Default true.
   */
  linkByEmail?: boolean;
  /** Seconds the sign-in may take at the provider. Default 600. */
  stateMaxAge?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

export type OAuthProviderId = "google";

/** What the provider told us about the person, after all checks passed. */
export interface OAuthProfile {
  provider: OAuthProviderId;
  providerAccountId: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  image: string | null;
}

interface StatePayload {
  /** provider */
  p: OAuthProviderId;
  /** state, compared with the one Google sends back */
  s: string;
  /** PKCE code verifier */
  v: string;
  /** OIDC nonce */
  n: string;
  /** where to go after sign-in (a same-site path) */
  r: string;
  /** expiry, ms since epoch */
  e: number;
}

const GOOGLE = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  issuers: ["https://accounts.google.com", "accounts.google.com"],
};

/**
 * Accepts only a path on this site ("/dashboard?tab=1"), so a crafted link
 * cannot send the user to another site after sign-in (open redirect).
 */
export function safeRedirectPath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return fallback;
  return value;
}

function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split(".");
  if (parts.length !== 3 || !parts[1]) return null;

  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Engine                                                              */
/* ------------------------------------------------------------------ */

export function createOAuthEngine(deps: {
  config: OAuthConfig | undefined;
  keys: KeyRing;
  now: () => Date;
  logError: (message: string, error: unknown) => void;
}) {
  const google = deps.config?.google;
  const maxAge = deps.config?.stateMaxAge ?? 600;
  const doFetch = deps.config?.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  if (google) {
    if (!google.clientId || !google.clientSecret) {
      throw new RusAuthConfigError("oauth.google needs clientId and clientSecret.");
    }
    try {
      new URL(google.redirectURI);
    } catch {
      throw new RusAuthConfigError("oauth.google.redirectURI must be a full URL.");
    }
  }

  const providers: OAuthProviderId[] = google ? ["google"] : [];

  function isProvider(value: unknown): value is OAuthProviderId {
    return typeof value === "string" && (providers as string[]).includes(value);
  }

  return {
    providers,
    isProvider,
    maxAge,

    /**
     * Builds the provider URL and a sealed state value. Keep `state` in an
     * HttpOnly cookie (the HTTP handler does this) and give it back to
     * `finish`. It holds the PKCE verifier, so it must never reach page JS.
     */
    start(input: { provider: unknown; redirectTo?: unknown }): Result<{ url: string; state: string; expiresAt: Date }> {
      if (!isProvider(input.provider) || !google) {
        return fail("INVALID_INPUT", { details: { field: "provider" } });
      }

      const payload: StatePayload = {
        p: input.provider,
        s: randomToken(32),
        v: randomToken(48),
        n: randomToken(16),
        r: safeRedirectPath(input.redirectTo),
        e: deps.now().getTime() + maxAge * 1000,
      };

      const url = new URL(GOOGLE.authorize);
      url.searchParams.set("client_id", google.clientId);
      url.searchParams.set("redirect_uri", google.redirectURI);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", [...new Set(["openid", "email", "profile", ...(google.scopes ?? [])])].join(" "));
      url.searchParams.set("state", payload.s);
      url.searchParams.set("code_challenge", sha256Base64Url(payload.v));
      url.searchParams.set("code_challenge_method", "S256");
      url.searchParams.set("nonce", payload.n);
      if (google.prompt) url.searchParams.set("prompt", google.prompt);

      return ok({
        url: url.toString(),
        state: seal(deps.keys.current("oauth"), JSON.stringify(payload)),
        expiresAt: new Date(payload.e),
      });
    },

    /** Reads the redirect path from a sealed state, for error redirects. */
    redirectOf(sealed: unknown): string | null {
      if (typeof sealed !== "string") return null;
      const raw = unseal(deps.keys.all("oauth"), sealed);
      if (!raw) return null;
      try {
        return safeRedirectPath((JSON.parse(raw) as StatePayload).r);
      } catch {
        return null;
      }
    },

    /**
     * Checks the callback against the sealed state, exchanges the code (with
     * the PKCE verifier) and returns the verified profile.
     */
    async finish(input: {
      provider: unknown;
      code: unknown;
      state: unknown;
      sealedState: unknown;
      error?: unknown;
    }): Promise<Result<{ profile: OAuthProfile; redirectTo: string }>> {
      if (!isProvider(input.provider) || !google) return fail("INVALID_INPUT", { details: { field: "provider" } });

      const raw = typeof input.sealedState === "string" ? unseal(deps.keys.all("oauth"), input.sealedState) : null;
      let payload: StatePayload | null = null;
      try {
        payload = raw ? (JSON.parse(raw) as StatePayload) : null;
      } catch {
        payload = null;
      }

      // State must exist, be ours, be fresh, be for this provider and match.
      if (
        !payload ||
        payload.p !== input.provider ||
        typeof payload.e !== "number" ||
        payload.e <= deps.now().getTime() ||
        typeof input.state !== "string" ||
        !safeEqualHex(sha256(input.state), sha256(payload.s))
      ) {
        return fail("OAUTH_FAILED", { details: { reason: "state" } });
      }

      if (input.error !== undefined && input.error !== null) {
        return input.error === "access_denied" ? fail("OAUTH_CANCELLED") : fail("OAUTH_FAILED", { details: { reason: "provider" } });
      }

      if (typeof input.code !== "string" || input.code.length === 0 || input.code.length > 2048) {
        return fail("OAUTH_FAILED", { details: { reason: "code" } });
      }

      let idToken: string;

      try {
        const response = await doFetch(GOOGLE.token, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
          body: new URLSearchParams({
            client_id: google.clientId,
            client_secret: google.clientSecret,
            code: input.code,
            code_verifier: payload.v,
            grant_type: "authorization_code",
            redirect_uri: google.redirectURI,
          }).toString(),
        });

        if (!response.ok) {
          deps.logError(`Google token exchange failed (HTTP ${response.status})`, undefined);
          return fail("OAUTH_FAILED", { details: { reason: "token" } });
        }

        const body = (await response.json()) as { id_token?: unknown };
        if (typeof body.id_token !== "string") return fail("OAUTH_FAILED", { details: { reason: "token" } });
        idToken = body.id_token;
      } catch (error) {
        deps.logError("Google token exchange failed", error);
        return fail("OAUTH_FAILED", { details: { reason: "token" } });
      }

      // The ID token came straight from Google's token endpoint over TLS, in
      // exchange for our client secret and PKCE verifier, so OIDC Core 3.1.3.7
      // allows TLS to stand in for the signature check. Every claim is still
      // checked: issuer, audience, expiry and the nonce we sent.
      const claims = decodeJwtPayload(idToken);
      const audience = claims?.aud;
      const audienceOk = Array.isArray(audience)
        ? audience.includes(google.clientId) && claims?.azp === google.clientId
        : audience === google.clientId;

      if (
        !claims ||
        !GOOGLE.issuers.includes(String(claims.iss)) ||
        !audienceOk ||
        typeof claims.exp !== "number" ||
        claims.exp * 1000 <= deps.now().getTime() ||
        claims.nonce !== payload.n ||
        typeof claims.sub !== "string" ||
        claims.sub.length === 0 ||
        claims.sub.length > 255
      ) {
        return fail("OAUTH_FAILED", { details: { reason: "id_token" } });
      }

      const email = normalizeEmail(claims.email);
      if (!isValidEmail(email)) return fail("OAUTH_FAILED", { details: { reason: "email" } });

      const picture = typeof claims.picture === "string" && /^https:\/\//.test(claims.picture) && claims.picture.length <= 2048
        ? claims.picture
        : null;
      const name = typeof claims.name === "string" ? claims.name.trim().replace(/\s+/g, " ").slice(0, 100) || null : null;

      return ok({
        profile: {
          provider: "google",
          providerAccountId: claims.sub,
          email,
          emailVerified: claims.email_verified === true || claims.email_verified === "true",
          name: name && !/[\u0000-\u001f\u007f]/.test(name) ? name : null,
          image: picture,
        },
        redirectTo: safeRedirectPath(payload.r),
      });
    },
  };
}

export type OAuthEngine = ReturnType<typeof createOAuthEngine>;
