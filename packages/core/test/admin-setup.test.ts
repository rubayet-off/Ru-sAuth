import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { memoryAdapter } from "../src/adapters/memory.ts";
import { createAuth } from "../src/auth.ts";
import { memoryEmail } from "../src/email/index.ts";
import { RusAuthConfigError } from "../src/errors.ts";
import { createHandler } from "../src/http/index.ts";
import { adapterKinds, closePool, PASSWORD, SECRET, setup } from "./helpers.ts";

after(closePool);

for (const kind of adapterKinds()) {
  describe(`admin.createUser (${kind})`, () => {
    test("creates a verified account with a password and roles, sending no email", async () => {
      const t = await setup(kind);
      const created = await t.auth.admin.createUser({ email: " Owner@Example.com ", password: PASSWORD, name: "Owner", roles: ["admin"] });

      assert.ok(created.ok);
      assert.equal(created.data.user.email, "owner@example.com");
      assert.equal(created.data.user.emailVerified, true);
      assert.equal(created.data.user.hasPassword, true);
      assert.deepEqual(created.data.user.roles, ["admin"]);
      assert.equal(t.email.sent.length, 0);

      const signedIn = await t.api.signIn({ email: "owner@example.com", password: PASSWORD });
      assert.ok(signedIn.ok, "can sign in at once");
      assert.ok((await t.api.authorize(signedIn.data.session.token, { role: "admin" })).ok);
    });

    test("without a password the person sets one through forgot password", async () => {
      const t = await setup(kind);
      const created = await t.auth.admin.createUser({ email: "staff@example.com" });
      assert.ok(created.ok);
      assert.equal(created.data.user.hasPassword, false);
      assert.deepEqual(created.data.user.roles, ["user"], "default role when none given");

      assert.equal((await t.api.signIn({ email: "staff@example.com", password: PASSWORD })).ok, false);

      const reset = await t.api.requestPasswordReset({ email: "staff@example.com" });
      assert.ok(reset.ok);
      const done = await t.api.resetPassword({
        verificationId: reset.data.verification.verificationId,
        code: t.lastCode(),
        newPassword: PASSWORD,
      });
      assert.ok(done.ok);
      assert.ok((await t.api.signIn({ email: "staff@example.com", password: PASSWORD })).ok);
    });

    test("an existing account is refused; an unverified sign-up is replaced", async () => {
      const t = await setup(kind);
      await t.signedUpUser("taken@example.com");
      const taken = await t.auth.admin.createUser({ email: "taken@example.com", password: PASSWORD });
      assert.equal(!taken.ok && taken.error.code, "EMAIL_IN_USE");

      const pending = await t.api.signUp({ email: "pending@example.com", password: "attacker password 1" });
      assert.ok(pending.ok);
      const created = await t.auth.admin.createUser({ email: "pending@example.com", password: PASSWORD });
      assert.ok(created.ok);
      assert.notEqual(created.data.user.id, pending.data.user.id);
      assert.equal((await t.api.signIn({ email: "pending@example.com", password: "attacker password 1" })).ok, false);
    });

    test("input is validated", async () => {
      const t = await setup(kind);
      const code = async (input: Parameters<typeof t.auth.admin.createUser>[0]) => {
        const r = await t.auth.admin.createUser(input);
        return r.ok ? "ok" : r.error.code;
      };
      assert.equal(await code({ email: "nope" }), "INVALID_EMAIL");
      assert.equal(await code({ email: "a@example.com", password: "short" }), "WEAK_PASSWORD");
      assert.equal(await code({ email: "a@example.com", roles: ["owner"] }), "INVALID_ROLE");
      assert.equal(await code({ email: "a@example.com", name: "x".repeat(101) }), "INVALID_INPUT");
      assert.equal(await code({ email: "a@example.com", roles: [] }), "ok");
    });
  });

  describe(`closed sign-up (${kind})`, () => {
    test("signUp is refused; admin-created accounts and password reset still work", async () => {
      const t = await setup(kind, { signUp: { enabled: false } });

      const refused = await t.api.signUp({ email: "x@example.com", password: PASSWORD });
      assert.equal(!refused.ok && refused.error.code, "SIGN_UP_DISABLED");
      assert.equal(t.email.sent.length, 0);

      assert.ok((await t.auth.admin.createUser({ email: "x@example.com", password: PASSWORD })).ok);
      assert.ok((await t.api.signIn({ email: "x@example.com", password: PASSWORD })).ok);
      assert.ok((await t.api.requestPasswordReset({ email: "x@example.com" })).ok);
      assert.equal(t.auth.options.signUpEnabled, false);
    });
  });
}

describe("closed sign-up over HTTP", () => {
  test("POST /sign-up answers 403 SIGN_UP_DISABLED", async () => {
    const t = await setup("memory", { signUp: { enabled: false } });
    const handler = createHandler(t.auth);
    const response = await handler.handle(
      new Request("https://app.example.com/api/auth/sign-up", {
        method: "POST",
        headers: { origin: "https://app.example.com", "content-type": "application/json" },
        body: JSON.stringify({ email: "x@example.com", password: PASSWORD }),
      }),
    );
    assert.equal(response.status, 403);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "SIGN_UP_DISABLED");
  });
});

describe("defaultRole guard", () => {
  const base = { secret: SECRET, database: memoryAdapter(), email: { adapter: memoryEmail(), appName: "X" } };

  test("a role that manages roles cannot be the default", () => {
    assert.throws(() => createAuth({ ...base, defaultRole: "admin" }), RusAuthConfigError);
    assert.throws(
      () => createAuth({ ...base, roles: { member: [], moderator: ["roles:assign"] }, defaultRole: ["member", "moderator"] }),
      RusAuthConfigError,
    );
    assert.throws(() => createAuth({ ...base, roles: { everyone: ["*"] }, defaultRole: "everyone" }), RusAuthConfigError);
  });

  test("normal roles are fine, even with powerful permissions you chose", () => {
    assert.doesNotThrow(() => createAuth({ ...base, defaultRole: "user" }));
    assert.doesNotThrow(() => createAuth({ ...base, roles: { customer: ["order:create"], admin: ["*"] }, defaultRole: "customer" }));
  });
});
