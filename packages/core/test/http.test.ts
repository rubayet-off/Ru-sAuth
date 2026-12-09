import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createHandler, type HandlerOptions } from "../src/http/index.ts";
import { PASSWORD, setup } from "./helpers.ts";

const ORIGIN = "https://app.example.com";

async function httpSetup(options: HandlerOptions = {}) {
  const t = await setup("memory");
  const handler = createHandler(t.auth, options);
  let cookie = "";

  async function call(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const init: RequestInit = {
      method,
      headers: {
        origin: ORIGIN,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    };

    const response = await handler.handle(new Request(`${ORIGIN}/api/auth${path}`, init), { ipAddress: "203.0.113.7" });
    const setCookie = response.headers.get("set-cookie");

    if (setCookie) {
      const [pair = ""] = setCookie.split(";");
      cookie = pair.endsWith("=") ? "" : pair;
    }

    const json = (await response.json()) as { data?: any; error?: any };
    return { response, json, setCookie };
  }

  async function signUpAndVerify(email = "h@example.com") {
    const signUp = await call("POST", "/sign-up", { email, password: PASSWORD, name: "H" });
    assert.equal(signUp.response.status, 201);
    return call("POST", "/verify-email", {
      verificationId: signUp.json.data.verification.verificationId,
      code: t.lastCode(),
    });
  }

  return { ...t, handler, call, signUpAndVerify, getCookie: () => cookie, setCookie: (c: string) => (cookie = c) };
}

describe("http handler: sessions and cookies", () => {
  test("verify sets an HttpOnly __Host- cookie on HTTPS and never returns the token", async () => {
    const h = await httpSetup();
    const verified = await h.signUpAndVerify();

    assert.equal(verified.response.status, 200);
    assert.match(verified.setCookie!, /^__Host-rusauth\.session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
    assert.equal(verified.json.data.session.token, undefined);
    assert.equal(JSON.stringify(verified.json).includes(h.getCookie().split("=")[1]!), false);
    assert.equal(verified.response.headers.get("cache-control"), "no-store");
  });

  test("session, list, sign out", async () => {
    const h = await httpSetup();
    await h.signUpAndVerify();

    const session = await h.call("GET", "/session");
    assert.equal(session.response.status, 200);
    assert.equal(session.json.data.user.email, "h@example.com");
    assert.ok(session.setCookie, "the cookie expiry is refreshed");

    const list = await h.call("GET", "/sessions");
    assert.equal(list.json.data.sessions.length, 1);
    assert.equal(list.json.data.sessions[0].current, true);
    assert.equal(list.json.data.sessions[0].ipAddress, "203.0.113.7");

    const out = await h.call("POST", "/sign-out", {});
    assert.match(out.setCookie!, /Max-Age=0/);

    const after = await h.call("GET", "/session");
    assert.equal(after.response.status, 401);
    assert.equal(after.json.error.code, "UNAUTHORIZED");
  });

  test("a stale cookie is cleared on 401", async () => {
    const h = await httpSetup();
    h.setCookie(`__Host-rusauth.session=${"x".repeat(43)}`);
    const result = await h.call("GET", "/session");
    assert.equal(result.response.status, 401);
    assert.match(result.setCookie!, /Max-Age=0/);
  });

  test("on HTTPS a cookie without the __Host- prefix is ignored", async () => {
    const h = await httpSetup();
    await h.signUpAndVerify();
    const token = h.getCookie().split("=")[1]!;

    h.setCookie(`rusauth.session=${token}`);
    const result = await h.call("GET", "/session");
    assert.equal(result.response.status, 401);
  });

  test("errors carry the code, status and Retry-After, never internals", async () => {
    const h = await httpSetup();
    const result = await h.call("POST", "/sign-in", { email: "nobody@example.com", password: PASSWORD });
    assert.equal(result.response.status, 401);
    assert.deepEqual(Object.keys(result.json.error).sort(), ["code", "message"]);

    const t = await setup("memory", { rateLimit: { signInPerEmail: { max: 1, windowSeconds: 60 } } });
    const handler = createHandler(t.auth);
    const send = () =>
      handler.handle(
        new Request(`${ORIGIN}/api/auth/sign-in`, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ email: "x@example.com", password: PASSWORD }),
        }),
      );
    await send();
    const limited = await send();
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
  });

  test("reset password clears this browser's cookie", async () => {
    const h = await httpSetup();
    await h.signUpAndVerify("r@example.com");
    const forgot = await h.call("POST", "/password/forgot", { email: "r@example.com" });
    const reset = await h.call("POST", "/password/reset", {
      verificationId: forgot.json.data.verification.verificationId,
      code: h.lastCode(),
      newPassword: "a brand new password",
    });
    assert.equal(reset.response.status, 200);
    assert.match(reset.setCookie!, /Max-Age=0/);
  });
});

describe("http handler: CSRF and request hygiene", () => {
  test("cross-site POSTs are refused", async () => {
    const h = await httpSetup();

    const evil = await h.call("POST", "/sign-in", { email: "a@example.com", password: PASSWORD }, { origin: "https://evil.example" });
    assert.equal(evil.response.status, 403);
    assert.equal(evil.json.error.code, "FORBIDDEN");

    const nullOrigin = await h.call("POST", "/sign-in", { email: "a@example.com", password: PASSWORD }, { origin: "null" });
    assert.equal(nullOrigin.response.status, 403);
  });

  test("without Origin, Sec-Fetch-Site decides; neither header means a non-browser client", async () => {
    const t = await setup("memory");
    const handler = createHandler(t.auth);
    const post = (headers: Record<string, string>) =>
      handler.handle(
        new Request(`${ORIGIN}/api/auth/sign-in`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ email: "a@example.com", password: PASSWORD }),
        }),
      );

    assert.equal((await post({ "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await post({ "sec-fetch-site": "same-site" })).status, 403);
    assert.equal((await post({ "sec-fetch-site": "same-origin" })).status, 401);
    assert.equal((await post({})).status, 401);
  });

  test("POSTs must be JSON (an HTML form cannot send it cross-site)", async () => {
    const t = await setup("memory");
    const handler = createHandler(t.auth);
    const response = await handler.handle(
      new Request(`${ORIGIN}/api/auth/sign-in`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: "email=a%40example.com&password=x",
      }),
    );
    assert.equal(response.status, 400);
  });

  test("oversized, chunked and malformed bodies are rejected", async () => {
    const t = await setup("memory");
    const handler = createHandler(t.auth, { maxBodyBytes: 1024 });
    const post = (body: NonNullable<RequestInit["body"]>, extra: RequestInit = {}) =>
      handler.handle(
        new Request(`${ORIGIN}/api/auth/sign-in`, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body,
          ...extra,
        }),
      );

    assert.equal((await post(JSON.stringify({ email: "x".repeat(5000) }))).status, 413);

    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 10; i += 1) controller.enqueue(new TextEncoder().encode("x".repeat(500)));
        controller.close();
      },
    });
    assert.equal((await post(stream, { duplex: "half" } as RequestInit)).status, 413);

    assert.equal((await post("{not json")).status, 400);
    assert.equal((await post("[1,2,3]")).status, 400);
  });

  test("unknown routes and wrong methods are 404", async () => {
    const h = await httpSetup();
    assert.equal((await h.call("GET", "/nope")).response.status, 404);
    assert.equal((await h.call("GET", "/sign-in")).response.status, 404);
    const outside = await h.handler.handle(new Request(`${ORIGIN}/other/sign-in`));
    assert.equal(outside.status, 404);
  });

  test("unexpected errors become a generic 500", async () => {
    const t = await setup("memory");
    t.db.findUserByEmail = async () => {
      throw new Error("database password is hunter2");
    };
    const logged: unknown[] = [];
    const handler = createHandler(t.auth, { logger: { error: (_m, e) => logged.push(e) } });
    const response = await handler.handle(
      new Request(`${ORIGIN}/api/auth/sign-in`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ email: "a@example.com", password: PASSWORD }),
      }),
    );
    const text = await response.text();
    assert.equal(response.status, 500);
    assert.equal(text.includes("hunter2"), false);
    assert.equal(logged.length, 1);
  });
});

describe("http handler: CORS and bearer mode", () => {
  test("trusted origins get CORS headers and preflight; others get none", async () => {
    const t = await setup("memory");
    const handler = createHandler(t.auth, { trustedOrigins: ["https://frontend.example"] });

    const preflight = await handler.handle(
      new Request(`${ORIGIN}/api/auth/sign-in`, { method: "OPTIONS", headers: { origin: "https://frontend.example" } }),
    );
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://frontend.example");
    assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");

    const other = await handler.handle(
      new Request(`${ORIGIN}/api/auth/sign-in`, { method: "OPTIONS", headers: { origin: "https://evil.example" } }),
    );
    assert.equal(other.headers.get("access-control-allow-origin"), null);
  });

  test("bearer mode is off by default: the header is ignored and no token is returned", async () => {
    const h = await httpSetup();
    const signUp = await h.call("POST", "/sign-up", { email: "b@example.com", password: PASSWORD }, { "rusauth-session-mode": "bearer" });
    const verified = await h.call(
      "POST",
      "/verify-email",
      { verificationId: signUp.json.data.verification.verificationId, code: h.lastCode() },
      { "rusauth-session-mode": "bearer" },
    );
    assert.equal(verified.json.data.session.token, undefined);
    assert.ok(verified.setCookie);
  });

  test("with bearer enabled, a mobile client gets the token and uses Authorization", async () => {
    const t = await setup("memory");
    const handler = createHandler(t.auth, { bearer: true });
    const mobile = (path: string, method: string, body?: unknown, token?: string) =>
      handler.handle(
        new Request(`${ORIGIN}/api/auth${path}`, {
          method,
          headers: {
            "content-type": "application/json",
            "rusauth-session-mode": "bearer",
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      );

    const signUp = await (await mobile("/sign-up", "POST", { email: "m@example.com", password: PASSWORD })).json() as any;
    const verifiedResponse = await mobile("/verify-email", "POST", {
      verificationId: signUp.data.verification.verificationId,
      code: t.lastCode(),
    });
    assert.equal(verifiedResponse.headers.get("set-cookie"), null);
    const verified = (await verifiedResponse.json()) as any;
    assert.match(verified.data.session.token, /^[A-Za-z0-9_-]{43}$/);

    const session = await mobile("/session", "GET", undefined, verified.data.session.token);
    assert.equal(session.status, 200);
  });
});

describe("http handler: server-side getSession", () => {
  test("reads the cookie from plain headers", async () => {
    const h = await httpSetup({ baseURL: ORIGIN });
    await h.signUpAndVerify();
    const result = await h.handler.getSession(new Headers({ cookie: h.getCookie() }));
    assert.ok(result.ok);

    const planted = await h.handler.getSession(new Headers({ cookie: `rusauth.session=${h.getCookie().split("=")[1]}` }));
    assert.ok(!planted.ok, "with an https baseURL, only __Host- counts");
  });
});

describe("http handler: roles", () => {
  test("/session includes roles and permissions; admin routes need permission", async () => {
    const h = await httpSetup();
    const verified = await h.signUpAndVerify("boss@example.com");
    const bossId = verified.json.data.user.id as string;

    const session = await h.call("GET", "/session");
    assert.deepEqual(session.json.data.user.roles, ["user"]);
    assert.deepEqual(session.json.data.user.permissions, []);

    const denied = await h.call("GET", "/admin/users");
    assert.equal(denied.response.status, 403);
    assert.equal(denied.json.error.code, "PERMISSION_DENIED");

    await h.auth.admin.assignRole(bossId, "admin");

    const list = await h.call("GET", "/admin/users?limit=5");
    assert.equal(list.response.status, 200);
    assert.equal(list.json.data.users[0].email, "boss@example.com");

    const one = await h.call("GET", `/admin/user?userId=${bossId}`);
    assert.equal(one.json.data.user.id, bossId);

    const bad = await h.call("POST", "/admin/roles/assign", { userId: bossId, role: "wizard" });
    assert.equal(bad.response.status, 400);
    assert.equal(bad.json.error.code, "INVALID_ROLE");

    const last = await h.call("POST", "/admin/roles/remove", { userId: bossId, role: "admin" });
    assert.equal(last.response.status, 409);
    assert.equal(last.json.error.code, "LAST_ADMIN");
  });

  test("admin routes without a session are 401 and clear a stale cookie", async () => {
    const h = await httpSetup();
    h.setCookie(`__Host-rusauth.session=${"y".repeat(43)}`);
    const result = await h.call("GET", "/admin/users");
    assert.equal(result.response.status, 401);
    assert.match(result.setCookie!, /Max-Age=0/);
  });
});

describe("http handler: account routes", () => {
  test("rename, email change and delete over HTTP", async () => {
    const h = await httpSetup();
    await h.signUpAndVerify("acct@example.com");

    const renamed = await h.call("POST", "/account/update", { name: "New Name" });
    assert.equal(renamed.json.data.user.name, "New Name");
    const untouched = await h.call("POST", "/account/update", {});
    assert.equal(untouched.json.data.user.name, "New Name", "a missing field is not cleared");

    const needs = await h.call("POST", "/account/email/change", { newEmail: "acct2@example.com" });
    assert.equal(needs.response.status, 403);
    assert.equal(needs.json.error.code, "CONFIRMATION_REQUIRED");

    const code = await h.call("POST", "/account/confirm-code", { action: "change-email" });
    assert.equal(code.response.status, 200);
    const requested = await h.call("POST", "/account/email/change", {
      newEmail: "acct2@example.com",
      confirm: { verificationId: code.json.data.verification.verificationId, code: h.lastCode() },
    });
    assert.equal(requested.response.status, 200);

    const changed = await h.call("POST", "/account/email/confirm", {
      verificationId: requested.json.data.verification.verificationId,
      code: h.lastCode(),
    });
    assert.equal(changed.json.data.user.email, "acct2@example.com");

    const accounts = await h.call("GET", "/account/accounts");
    assert.deepEqual(accounts.json.data, { accounts: [], hasPassword: true });

    const deleted = await h.call("POST", "/account/delete", { confirm: { password: PASSWORD } });
    assert.equal(deleted.response.status, 200);
    assert.match(deleted.setCookie!, /Max-Age=0/);
    assert.equal((await h.call("GET", "/session")).response.status, 401);
  });

  test("admin delete route needs users:delete", async () => {
    const h = await httpSetup();
    const victim = await h.signedUpUser("victim@example.com");
    await h.signUpAndVerify("plain@example.com");

    const denied = await h.call("POST", "/admin/users/delete", { userId: victim.user.id });
    assert.equal(denied.response.status, 403);

    const me = await h.call("GET", "/session");
    await h.auth.admin.assignRole(me.json.data.user.id, "admin");
    const done = await h.call("POST", "/admin/users/delete", { userId: victim.user.id });
    assert.equal(done.response.status, 200);
    assert.deepEqual(done.json.data, { deleted: true });
  });
});
