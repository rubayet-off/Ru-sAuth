import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";

import { createAuth } from "@rusauth/core";
import { memoryAdapter } from "@rusauth/core/memory";
import { memoryEmail } from "@rusauth/core/email";
import { createHandler } from "@rusauth/core/http";
import { scryptHasher } from "@rusauth/core";
import { requireSession, toNodeHandler } from "@rusauth/express";

import { createAuthClient } from "../src/index.ts";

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
