import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";

import { createAuth } from "@rusauth/core";
import { memoryAdapter } from "@rusauth/core/memory";
import { memoryEmail } from "@rusauth/core/email";
import { createHandler } from "@rusauth/core/http";
import { memoryStorage } from "@rusauth/core/storage";
import { scryptHasher } from "@rusauth/core";
import { permissionsAllow } from "@rusauth/core";
import { requirePermission, requireSession, toNodeHandler } from "@rusauth/express";

import { createAuthClient, hasPermission, hasRole } from "../src/index.ts";

const PASSWORD = "correct horse battery";

/** fetch with a cookie jar, like a browser tab. */
function browserFetch() {
  const jar = new Map<string, string>();

  const wrapped = async (input: string | URL | Request, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (jar.size > 0) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));

    const response = await fetch(input, { ...init, headers });

    for (const cookie of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = cookie.split(";");
      const [name = "", value = ""] = pair.split("=");
      if (attributes.some((a) => a.trim() === "Max-Age=0")) jar.delete(name);
      else jar.set(name, value);
    }

    return response;
  };

  return Object.assign(wrapped as typeof fetch, { jar });
}

let server: Server;
let baseURL: string;
let email: ReturnType<typeof memoryEmail>;
let auth: ReturnType<typeof createAuth>;
const storage = memoryStorage();

function lastCode(): string {
  return /\b(\d{6})\b/.exec(email.sent.at(-1)!.text)![1]!;
}

before(async () => {
  email = memoryEmail();
  auth = createAuth({
    secret: "e2e-secret-e2e-secret-e2e-secret-e2e-0001",
    database: memoryAdapter(),
    email: { adapter: email, appName: "E2E" },
    password: { hasher: scryptHasher({ logN: 10 }) },
    rateLimit: false,
    logger: { error: () => {} },
    image: { storage, maxBytes: 64 * 1024 },
  });

  const handler = createHandler(auth, { bearer: true });
  const authRoutes = toNodeHandler(handler);
  const protectedRoute = requireSession(handler);

  server = createServer((req, res) => {
    if (req.url?.startsWith("/api/auth")) return void authRoutes(req, res);

    if (req.url === "/api/me") {
      return void protectedRoute(req, res as never, () => {
        const locals = (res as unknown as { locals: { auth: { user: { email: string } } } }).locals;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ email: locals.auth.user.email }));
      });
    }

    if (req.url === "/api/admin-only") {
      return void requirePermission(handler, "users:read")(req, res as never, () => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ secret: "admin data" }));
      });
    }

    if (req.url === "/parsed/api/auth/sign-in") {
      // Simulates express.json() having consumed the body already.
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        Object.assign(req, { body: JSON.parse(raw), originalUrl: "/api/auth/sign-in" });
        void authRoutes(req, res);
      });
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

describe("client + Node adapter over real HTTP (cookie mode)", () => {
  test("full journey: sign up, verify, session, protected route, sign out", async () => {
    const fetcher = browserFetch();
    const client = createAuthClient({ baseURL: `${baseURL}/api/auth`, fetch: fetcher });

    const signUp = await client.signUp({ email: "e2e@example.com", password: PASSWORD, name: "E2E" });
    assert.ok(signUp.ok);
    assert.equal(typeof signUp.data.verification.expiresAt, "string");

    const verified = await client.verifyEmail({ verificationId: signUp.data.verification.verificationId, code: lastCode() });
    assert.ok(verified.ok);
    assert.equal(verified.data.session?.token, undefined, "cookie mode never exposes the token");
    assert.ok(fetcher.jar.has("rusauth.session"), "plain HTTP uses the non-__Host- name");

    const session = await client.getSession();
    assert.ok(session.ok);
    assert.equal(session.data.user.email, "e2e@example.com");

    const me = await fetcher(`${baseURL}/api/me`);
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), { email: "e2e@example.com" });

    assert.ok((await client.signOut()).ok);
    assert.equal(fetcher.jar.has("rusauth.session"), false);

    const denied = await fetcher(`${baseURL}/api/me`);
    assert.equal(denied.status, 401);

    const gone = await client.getSession();
    assert.ok(!gone.ok);
    assert.equal(gone.error.code, "UNAUTHORIZED");
    assert.equal(gone.error.status, 401);
    client.close();
  });

  test("EMAIL_NOT_VERIFIED carries the challenge for the code screen", async () => {
    const client = createAuthClient({ baseURL: `${baseURL}/api/auth`, fetch: browserFetch() });
    await client.signUp({ email: "late@example.com", password: PASSWORD });

    const result = await client.signIn({ email: "late@example.com", password: PASSWORD });
    assert.ok(!result.ok);
    assert.equal(result.error.code, "EMAIL_NOT_VERIFIED");
    const challenge = (result.error.details as { verification: { verificationId: string } }).verification;

    const verified = await client.verifyEmail({ verificationId: challenge.verificationId, code: lastCode() });
    assert.ok(verified.ok);
    client.close();
  });

  test("other tabs are told when the session changes", async () => {
    const tabA = createAuthClient({ baseURL: `${baseURL}/api/auth`, fetch: browserFetch() });
    const tabB = createAuthClient({ baseURL: `${baseURL}/api/auth`, fetch: browserFetch() });

    let notified = 0;
    tabB.subscribe(() => (notified += 1));

    const signUp = await tabA.signUp({ email: "tabs@example.com", password: PASSWORD });
    assert.ok(signUp.ok);
    await tabA.verifyEmail({ verificationId: signUp.data.verification.verificationId, code: lastCode() });

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(notified, 1);

    tabA.close();
    tabB.close();
  });

  test("a body already parsed by express.json() still works", async () => {
    const response = await fetch(`${baseURL}/parsed/api/auth/sign-in`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "e2e@example.com", password: PASSWORD }),
    });
    assert.equal(response.status, 200);
  });

  test("a huge body is cut off by the adapter", async () => {
    const response = await fetch(`${baseURL}/api/auth/sign-in`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "x".repeat(200_000), password: PASSWORD }),
    });
    assert.equal(response.status, 413);
  });

  test("the network being down gives NETWORK_ERROR, not an exception", async () => {
    const client = createAuthClient({ baseURL: "http://127.0.0.1:1/api/auth" });
    const result = await client.getSession();
    assert.ok(!result.ok);
    assert.equal(result.error.code, "NETWORK_ERROR");
    assert.equal(result.error.status, 0);
    client.close();
  });
});

describe("client in bearer mode (mobile apps, scripts)", () => {
  test("stores the token, sends it, and forgets it on sign out", async () => {
    let stored: string | null = null;
    const client = createAuthClient({
      baseURL: `${baseURL}/api/auth`,
      mode: "bearer",
      tokenStorage: { get: () => stored, set: (t) => void (stored = t) },
    });

    const signUp = await client.signUp({ email: "mobile@example.com", password: PASSWORD });
    assert.ok(signUp.ok);
    const verified = await client.verifyEmail({ verificationId: signUp.data.verification.verificationId, code: lastCode() });
    assert.ok(verified.ok);
    assert.match(stored ?? "", /^[A-Za-z0-9_-]{43}$/);

    assert.ok((await client.getSession()).ok);
    assert.ok((await client.signOut()).ok);
    assert.equal(stored, null);
    client.close();
  });

  test("refuses to start without token storage", () => {
    assert.throws(() => createAuthClient({ mode: "bearer" }));
  });
});

describe("roles end to end", () => {
  test("a customer is refused, an admin gets through, and the client can manage roles", async () => {
    const fetcher = browserFetch();
    const client = createAuthClient({ baseURL: `${baseURL}/api/auth`, fetch: fetcher });

    const signUp = await client.signUp({ email: "rbac@example.com", password: PASSWORD });
    assert.ok(signUp.ok);
    const verified = await client.verifyEmail({ verificationId: signUp.data.verification.verificationId, code: lastCode() });
    assert.ok(verified.ok);

    assert.deepEqual(verified.data.user.roles, ["user"]);
    assert.equal(hasPermission(verified.data.user, "users:read"), false);

    const refused = await fetcher(`${baseURL}/api/admin-only`);
    assert.equal(refused.status, 403);
    assert.equal(((await refused.json()) as { error: { code: string } }).error.code, "PERMISSION_DENIED");

    const notAllowed = await client.admin.listUsers();
    assert.ok(!notAllowed.ok && notAllowed.error.code === "PERMISSION_DENIED");

    await auth.admin.assignRole(signUp.data.user.id, "admin");

    // Same session: the new role is live without signing in again.
    const me = await client.getSession();
    assert.ok(me.ok);
    assert.ok(hasRole(me.data.user, "admin"));
    assert.ok(hasPermission(me.data.user, "anything:at-all"));

    const allowed = await fetcher(`${baseURL}/api/admin-only`);
    assert.equal(allowed.status, 200);

    const page = await client.admin.listUsers({ search: "rbac", limit: 10 });
    assert.ok(page.ok);
    assert.equal(page.data.users[0]?.email, "rbac@example.com");

    const other = await auth.admin.findUserByEmail("e2e@example.com");
    assert.ok(other.ok);
    const promoted = await client.admin.assignRole({ userId: other.data.user.id, role: "admin" });
    assert.ok(promoted.ok);
    assert.deepEqual(promoted.data.user.roles, ["admin", "user"]);

    const demoted = await client.admin.removeRole({ userId: other.data.user.id, role: "admin" });
    assert.ok(demoted.ok);
    client.close();
  });

  test("the client's hasPermission matches the server's rules exactly", () => {
    const cases: [string[], string][] = [
      [["*"], "x:y"], [["product:*"], "product:create"], [["product:*"], "product:a:b"],
      [["product:*"], "productx:create"], [["product:*"], "*"], [["product:create"], "product:*"],
      [["order:create"], "order:create"], [[], "order:create"],
    ];
    for (const [permissions, wanted] of cases) {
      assert.equal(hasPermission({ permissions }, wanted), permissionsAllow(permissions, wanted), `${permissions} → ${wanted}`);
    }
  });
});

describe("account end to end", () => {
  test("rename, change email with an emailed code, then delete", async () => {
    const client = createAuthClient({ baseURL: `${baseURL}/api/auth`, fetch: browserFetch() });

    const signUp = await client.signUp({ email: "acct-e2e@example.com", password: PASSWORD });
    assert.ok(signUp.ok);
    assert.ok((await client.verifyEmail({ verificationId: signUp.data.verification.verificationId, code: lastCode() })).ok);

    const renamed = await client.updateProfile({ name: "Rubayet" });
    assert.ok(renamed.ok && renamed.data.user.name === "Rubayet");

    const needs = await client.requestEmailChange({ newEmail: "acct-e2e-2@example.com" });
    assert.ok(!needs.ok && needs.error.code === "CONFIRMATION_REQUIRED");
    assert.deepEqual(needs.error.details?.methods, ["password", "email-code"]);

    const code = await client.requestConfirmationCode({ action: "change-email" });
    assert.ok(code.ok);
    const requested = await client.requestEmailChange({
      newEmail: "acct-e2e-2@example.com",
      confirm: { verificationId: code.data.verification.verificationId, code: lastCode() },
    });
    assert.ok(requested.ok);
    const changed = await client.confirmEmailChange({ verificationId: requested.data.verification.verificationId, code: lastCode() });
    assert.ok(changed.ok && changed.data.user.email === "acct-e2e-2@example.com");

    let notified = 0;
    client.subscribe(() => (notified += 1));
    const deleted = await client.deleteAccount({ confirm: { password: PASSWORD } });
    assert.ok(deleted.ok);
    assert.equal(notified, 1);
    assert.ok(!(await client.getSession()).ok);
    client.close();
  });

  test("oauthUrl points at the handler route", () => {
    const client = createAuthClient({ baseURL: "https://api.example.com/api/auth/" });
    assert.equal(client.oauthUrl("google"), "https://api.example.com/api/auth/oauth/google");
    assert.equal(client.oauthUrl("google", { redirectTo: "/a?b=1" }), "https://api.example.com/api/auth/oauth/google?redirectTo=%2Fa%3Fb%3D1");
    client.close();
  });
});

describe("profile image end to end", () => {
  test("uploadImage: ticket, direct upload without cookies, confirm", async () => {
    const browser = browserFetch();
    const sentToStorage: { credentials?: RequestCredentials; hadCookie: boolean }[] = [];

    // The storage service: records the file the browser sends.
    const fetcher = (async (input: string | URL | Request, init: RequestInit = {}) => {
      if (String(input) === "https://files.example.com/upload") {
        const form = init.body as FormData;
        const file = form.get("file") as Blob;
        sentToStorage.push({ ...(init.credentials ? { credentials: init.credentials } : {}), hadCookie: new Headers(init.headers).has("cookie") });
        storage.put(String(form.get("key")), { format: file.type === "image/png" ? "png" : "other", bytes: file.size });
        return new Response("{}", { status: 200 });
      }
      return browser(input, init);
    }) as typeof fetch;

    const client = createAuthClient({ baseURL: `${baseURL}/api/auth`, fetch: fetcher });
    const signUp = await client.signUp({ email: "photo@example.com", password: PASSWORD });
    assert.ok(signUp.ok);
    assert.ok((await client.verifyEmail({ verificationId: signUp.data.verification.verificationId, code: lastCode() })).ok);

    const wrongType = await client.uploadImage(new Blob(["x"], { type: "image/webp" }));
    assert.ok(!wrongType.ok && wrongType.error.code === "INVALID_IMAGE" && wrongType.error.details?.reason === "format");

    const tooBig = await client.uploadImage(new Blob([new Uint8Array(65 * 1024)], { type: "image/png" }));
    assert.ok(!tooBig.ok && tooBig.error.details?.reason === "size");
    assert.equal(sentToStorage.length, 0, "refused files are never uploaded");

    const done = await client.uploadImage(new Blob([new Uint8Array(2048)], { type: "image/png" }));
    assert.ok(done.ok, JSON.stringify(done));
    assert.match(done.data.user.image!, /^https:\/\/files\.example\.com\//);
    assert.deepEqual(sentToStorage, [{ credentials: "omit", hadCookie: false }]);

    const removed = await client.removeImage();
    assert.ok(removed.ok && removed.data.user.image === null);
    client.close();
  });
});
