import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { createHash } from "node:crypto";

import type { RusAuthConfig } from "../src/auth.ts";
import { createHandler } from "../src/http/index.ts";
import { safeRedirectPath } from "../src/oauth.ts";
import { adapterKinds, closePool, PASSWORD, setup } from "./helpers.ts";

after(closePool);

const CLIENT_ID = "client-123.apps.googleusercontent.com";
const REDIRECT_URI = "https://app.example.com/api/auth/oauth/google/callback";

type Claims = Record<string, unknown>;

function idToken(claims: Claims): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256", typ: "JWT" })}.${part(claims)}.signature`;
}

/**
 * A stand-in for Google's token endpoint. It checks what Google checks
 * (client, redirect URI, PKCE verifier against the challenge) and returns an
 * ID token whose claims the test controls.
 */
function fakeGoogle(clock: { now: () => Date }) {
  const state = {
    /** PKCE challenge → nonce, for every authorization the user "approved". */
    approved: new Map<string, string>(),
    claims: {} as Claims,
    status: 200,
    calls: 0,
  };

  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    state.calls += 1;
    const form = new URLSearchParams(String(init?.body));

    const verifier = form.get("code_verifier") ?? "";
    const challenge = createHash("sha256").update(verifier).digest("base64url");

    if (
      form.get("client_id") !== CLIENT_ID ||
      form.get("client_secret") !== "secret" ||
      form.get("redirect_uri") !== REDIRECT_URI ||
      form.get("code") !== "good-code" ||
      !state.approved.has(challenge)
    ) {
      return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    }

    const claims = {
      iss: "https://accounts.google.com",
      aud: CLIENT_ID,
      sub: "google-user-1",
      email: "person@gmail.com",
      email_verified: true,
      name: "Google Person",
      picture: "https://lh3.googleusercontent.com/a/photo",
      nonce: state.approved.get(challenge),
      exp: Math.floor(clock.now().getTime() / 1000) + 3600,
      ...state.claims,
    };

    return new Response(JSON.stringify({ id_token: idToken(claims), access_token: "x" }), { status: state.status });
  }) as typeof globalThis.fetch;

  /** The user approves at Google: remember what Google was sent. */
  function approve(authorizationUrl: string | URL) {
    const url = new URL(authorizationUrl);
    state.approved.set(url.searchParams.get("code_challenge")!, url.searchParams.get("nonce")!);
    return url;
  }

  return { state, fetch, approve };
}

async function oauthSetup(kind: Parameters<typeof setup>[0], extra: Partial<RusAuthConfig> = {}) {
  // The clock is created inside setup, so the fake reads it lazily.
  let clockRef = { now: () => new Date() };
  const google = fakeGoogle({ now: () => clockRef.now() });

  const t = await setup(kind, {
    oauth: {
      google: { clientId: CLIENT_ID, clientSecret: "secret", redirectURI: REDIRECT_URI },
      fetch: google.fetch,
      ...extra.oauth,
    },
    ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== "oauth")),
  });
  clockRef = t.clock;

  /** Runs start → (user approves at Google) → finish. */
  async function signInWithGoogle(claims: Claims = {}, overrides: { redirectTo?: string; code?: string } = {}) {
    const started = t.api.startOAuth({ provider: "google", redirectTo: overrides.redirectTo ?? "/dashboard" });
    assert.ok(started.ok);

    const url = google.approve(started.data.url);
    google.state.claims = claims;

    return t.api.finishOAuth({
      provider: "google",
      code: overrides.code ?? "good-code",
      state: url.searchParams.get("state"),
      sealedState: started.data.state,
    });
  }

  return { ...t, google, signInWithGoogle };
}

for (const kind of adapterKinds()) {
  describe(`oauth: google (${kind})`, () => {
    test("the authorization URL uses PKCE S256, state and nonce; state is sealed", async () => {
      const t = await oauthSetup(kind);
      const started = t.api.startOAuth({ provider: "google", redirectTo: "/after" });
      assert.ok(started.ok);

      const url = new URL(started.data.url);
      assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
      assert.equal(url.searchParams.get("client_id"), CLIENT_ID);
      assert.equal(url.searchParams.get("redirect_uri"), REDIRECT_URI);
      assert.equal(url.searchParams.get("response_type"), "code");
      assert.equal(url.searchParams.get("scope"), "openid email profile");
      assert.equal(url.searchParams.get("code_challenge_method"), "S256");
      assert.match(url.searchParams.get("code_challenge")!, /^[A-Za-z0-9_-]{43}$/);
      assert.match(url.searchParams.get("state")!, /^[A-Za-z0-9_-]{43}$/);
      assert.ok(url.searchParams.get("nonce"));

      // The sealed value reveals neither the state nor the verifier.
      assert.equal(started.data.state.includes(url.searchParams.get("state")!), false);
      assert.equal(Buffer.from(started.data.state, "base64url").toString("latin1").includes("/after"), false);

      const unknown = t.api.startOAuth({ provider: "github" });
      assert.equal(!unknown.ok && unknown.error.code, "INVALID_INPUT");
    });

    test("first sign-in creates a verified user without a password, with the default role", async () => {
      const t = await oauthSetup(kind);
      const result = await t.signInWithGoogle();
      assert.ok(result.ok);

      const { user, session } = result.data;
      assert.equal(result.data.isNewUser, true);
      assert.equal(result.data.redirectTo, "/dashboard");
      assert.equal(user.email, "person@gmail.com");
      assert.equal(user.emailVerified, true);
      assert.equal(user.hasPassword, false);
      assert.equal(user.name, "Google Person");
      assert.equal(user.image, "https://lh3.googleusercontent.com/a/photo");
      assert.deepEqual(user.roles, ["user"]);
      assert.ok((await t.api.getSession(session.token)).ok);

      const again = await t.signInWithGoogle();
      assert.ok(again.ok);
      assert.equal(again.data.isNewUser, false);
      assert.equal(again.data.user.id, user.id);

      const accounts = await t.api.listAccounts(session.token);
      assert.ok(accounts.ok);
      assert.deepEqual(accounts.data.accounts.map((a) => a.provider), ["google"]);
      assert.equal(accounts.data.hasPassword, false);

      // Without a password, only the email code can confirm sensitive actions.
      const change = await t.api.requestEmailChange(session.token, { newEmail: "other@example.com" });
      assert.deepEqual(!change.ok && change.error.details, { methods: ["email-code"] });
    });

    test("links to an existing verified account with the same email", async () => {
      const t = await oauthSetup(kind);
      const existing = await t.signedUpUser("person@gmail.com");

      const result = await t.signInWithGoogle();
      assert.ok(result.ok);
      assert.equal(result.data.user.id, existing.user.id);
      assert.equal(result.data.isNewUser, false);
      assert.equal(result.data.user.hasPassword, true);
      assert.ok((await t.api.signIn({ email: "person@gmail.com", password: PASSWORD })).ok, "password still works");
    });

    test("with linkByEmail: false an existing account is not linked", async () => {
      const t = await oauthSetup(kind, { oauth: { linkByEmail: false } });
      await t.signedUpUser("person@gmail.com");

      const result = await t.signInWithGoogle();
      assert.equal(!result.ok && result.error.code, "EMAIL_IN_USE");
    });

    test("an email Google has not verified is never used", async () => {
      const t = await oauthSetup(kind);
      await t.signedUpUser("person@gmail.com");

      const result = await t.signInWithGoogle({ email_verified: false });
      assert.equal(!result.ok && result.error.code, "OAUTH_EMAIL_NOT_VERIFIED");
    });

    test("with sign-up closed, Google signs in existing accounts but creates none", async () => {
      const t = await oauthSetup(kind, { signUp: { enabled: false } });

      const stranger = await t.signInWithGoogle();
      assert.equal(!stranger.ok && stranger.error.code, "SIGN_UP_DISABLED");
      assert.equal(await t.db.findUserByEmail("person@gmail.com"), null);

      assert.ok((await t.auth.admin.createUser({ email: "person@gmail.com" })).ok);
      const member = await t.signInWithGoogle();
      assert.ok(member.ok);
      assert.equal(member.data.isNewUser, false);
    });

    test("pre-hijacking: an unverified sign-up with that email is replaced", async () => {
      const t = await oauthSetup(kind);
      const attacker = await t.api.signUp({ email: "person@gmail.com", password: "attacker chose this" });
      assert.ok(attacker.ok);

      const result = await t.signInWithGoogle();
      assert.ok(result.ok);
      assert.notEqual(result.data.user.id, attacker.data.user.id);
      assert.equal(result.data.user.hasPassword, false);
      assert.equal((await t.api.signIn({ email: "person@gmail.com", password: "attacker chose this" })).ok, false);
    });

    test("state, nonce, audience, issuer, expiry and PKCE are all enforced", async () => {
      const t = await oauthSetup(kind);

      const started = t.api.startOAuth({ provider: "google" });
      assert.ok(started.ok);
      const url = t.google.approve(started.data.url);
      const state = url.searchParams.get("state");

      const finish = (input: Record<string, unknown>) =>
        t.api.finishOAuth({ provider: "google", code: "good-code", state, sealedState: started.data.state, ...input });

      const reason = (r: Awaited<ReturnType<typeof finish>>) => (!r.ok ? `${r.error.code}:${String(r.error.details?.reason ?? "")}` : "ok");

      assert.equal(reason(await finish({ state: "forged" })), "OAUTH_FAILED:state");
      assert.equal(reason(await finish({ sealedState: undefined })), "OAUTH_FAILED:state");
      assert.equal(reason(await finish({ sealedState: started.data.state.slice(0, -2) + "AA" })), "OAUTH_FAILED:state");
      assert.equal(reason(await finish({ code: "bad-code" })), "OAUTH_FAILED:token");
      assert.equal(reason(await finish({ error: "access_denied" })), "OAUTH_CANCELLED:");

      // A state from another start (its own PKCE verifier) does not pass Google's check.
      const other = t.api.startOAuth({ provider: "google" });
      assert.ok(other.ok);
      assert.equal(
        reason(await finish({ state: new URL(other.data.url).searchParams.get("state"), sealedState: other.data.state })),
        "OAUTH_FAILED:token",
      );

      for (const claims of [
        { aud: "someone-else" },
        { iss: "https://evil.example.com" },
        { nonce: "replayed" },
        { exp: Math.floor(t.clock.now().getTime() / 1000) - 1 },
        { aud: [CLIENT_ID, "other"], azp: "other" },
      ]) {
        t.google.state.claims = claims;
        assert.equal(reason(await finish({})), "OAUTH_FAILED:id_token", JSON.stringify(claims));
      }

      t.google.state.claims = {};
      assert.equal(reason(await finish({})), "ok");

      t.clock.advance(601);
      assert.equal(reason(await finish({})), "OAUTH_FAILED:state", "state older than 10 minutes");
    });

    test("only same-site paths are used after sign-in", async () => {
      const t = await oauthSetup(kind);
      for (const evil of ["https://evil.com", "//evil.com", "/\\evil.com", "javascript:alert(1)", "/ok\nSet-Cookie:x"]) {
        const result = await t.signInWithGoogle({}, { redirectTo: evil });
        assert.ok(result.ok);
        assert.equal(result.data.redirectTo, "/", evil);
      }
      assert.equal(safeRedirectPath("/orders?id=7#top"), "/orders?id=7#top");
    });

    test("deleting the user removes the Google link too", async () => {
      const t = await oauthSetup(kind, { account: { deleteAccount: { confirmWith: "none" } } });
      const first = await t.signInWithGoogle();
      assert.ok(first.ok);
      assert.ok((await t.api.deleteAccount(first.data.session.token)).ok);
      assert.equal(await t.db.findOAuthAccount("google", "google-user-1"), null);

      const again = await t.signInWithGoogle();
      assert.ok(again.ok);
      assert.equal(again.data.isNewUser, true);
    });

    if (kind === "postgres") {
      test("two first sign-ins at the same moment end in one user", async () => {
        const t = await oauthSetup(kind);
        const results = await Promise.all([t.signInWithGoogle(), t.signInWithGoogle()]);
        assert.ok(results.every((r) => r.ok));
        const ids = new Set(results.map((r) => r.ok && r.data.user.id));
        assert.equal(ids.size, 1);
      });
    }
  });
}

describe("oauth: http handler", () => {
  async function httpOAuth() {
    const t = await oauthSetup("memory");
    const handler = createHandler(t.auth, { oauth: { errorRedirect: "/login" } });
    const get = (path: string, cookie = "") =>
      handler.handle(
        new Request(`https://app.example.com/api/auth${path}`, { headers: cookie ? { cookie } : {} }),
        { ipAddress: "203.0.113.9" },
      );
    return { ...t, get };
  }

  test("start redirects to Google with an HttpOnly Lax state cookie", async () => {
    const h = await httpOAuth();
    const response = await h.get("/oauth/google?redirectTo=%2Forders");

    assert.equal(response.status, 302);
    assert.match(response.headers.get("location")!, /^https:\/\/accounts\.google\.com\//);
    assert.match(
      response.headers.get("set-cookie")!,
      /^__Host-rusauth\.oauth-state=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/,
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  test("callback sets the session cookie, removes the state cookie and returns to the page", async () => {
    const h = await httpOAuth();
    const start = await h.get("/oauth/google?redirectTo=%2Forders");
    const stateCookie = start.headers.get("set-cookie")!.split(";")[0]!;
    const google = h.google.approve(start.headers.get("location")!);

    const callback = await h.get(`/oauth/google/callback?code=good-code&state=${google.searchParams.get("state")}`, stateCookie);
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get("location"), "/orders");

    const cookies = callback.headers.getSetCookie();
    const session = cookies.find((c) => c.startsWith("__Host-rusauth.session="))!;
    assert.match(session, /HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
    assert.ok(cookies.some((c) => /^__Host-rusauth\.oauth-state=; .*Max-Age=0/.test(c)));

    const me = await h.get("/session", session.split(";")[0]);
    assert.equal(me.status, 200);
    assert.equal(((await me.json()) as { data: { user: { email: string } } }).data.user.email, "person@gmail.com");
  });

  test("failures go to the error page with a code, without a session", async () => {
    const h = await httpOAuth();

    const noCookie = await h.get("/oauth/google/callback?code=good-code&state=x");
    assert.equal(noCookie.status, 302);
    assert.equal(noCookie.headers.get("location"), "/login?error=OAUTH_FAILED");
    assert.equal(noCookie.headers.getSetCookie().some((c) => c.startsWith("__Host-rusauth.session=")), false);

    const start = await h.get("/oauth/google");
    const stateCookie = start.headers.get("set-cookie")!.split(";")[0]!;
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const cancelled = await h.get(`/oauth/google/callback?error=access_denied&state=${state}`, stateCookie);
    assert.equal(cancelled.headers.get("location"), "/login?error=OAUTH_CANCELLED");
  });

  test("providers that are not configured have no routes", async () => {
    const t = await setup("memory");
    const handler = createHandler(t.auth);
    const response = await handler.handle(new Request("https://app.example.com/api/auth/oauth/google"));
    assert.equal(response.status, 404);
  });
});
