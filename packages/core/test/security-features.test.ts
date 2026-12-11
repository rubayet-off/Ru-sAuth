import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import type { AuthHooks } from "../src/auth.ts";
import { createHandler } from "../src/http/index.ts";
import { base32Decode, base32Encode, hotp, totpStep } from "../src/totp.ts";
import { adapterKinds, closePool, PASSWORD, setup } from "./helpers.ts";

after(closePool);

describe("TOTP (RFC 6238 test vectors)", () => {
  test("SHA-1 codes match the RFC", () => {
    const key = Buffer.from("12345678901234567890");
    const at = (seconds: number) => hotp(key, Math.floor(seconds / 30), 8);
    assert.equal(at(59), "94287082");
    assert.equal(at(1111111109), "07081804");
    assert.equal(at(1234567890), "89005924");
    assert.equal(at(2000000000), "69279037");
    assert.equal(at(20000000000), "65353130");
  });

  test("base32 round trip", () => {
    const bytes = Buffer.from("hello world, rusauth");
    assert.deepEqual(base32Decode(base32Encode(bytes)), bytes);
    assert.equal(base32Encode(Buffer.from("foobar")), "MZXW6YTBOI");
  });
});

for (const kind of adapterKinds()) {
  describe(`two-factor sign-in (${kind})`, () => {
    async function withTwoFactor() {
      const t = await setup(kind);
      const { user, token } = await t.signedUpUser("tf@example.com");

      const needsProof = await t.api.startTwoFactorSetup(token);
      assert.equal(!needsProof.ok && needsProof.error.code, "CONFIRMATION_REQUIRED");

      const started = await t.api.startTwoFactorSetup(token, { confirm: { password: PASSWORD } });
      assert.ok(started.ok);
      assert.match(started.data.otpauthUrl, /^otpauth:\/\/totp\/Test%20App%3Atf%40example\.com\?secret=[A-Z2-7]+&issuer=Test\+App/);

      const key = base32Decode(started.data.secret);
      const codeAt = (offsetSteps = 0) => hotp(key, totpStep(t.clock.now()) + offsetSteps);

      const wrong = await t.api.enableTwoFactor(token, { code: codeAt() === "000000" ? "111111" : "000000" });
      assert.equal(!wrong.ok && wrong.error.code, "INVALID_CODE");

      const enabled = await t.api.enableTwoFactor(token, { code: codeAt() });
      assert.ok(enabled.ok);
      assert.equal(enabled.data.backupCodes.length, 10);
      assert.match(enabled.data.backupCodes[0]!, /^[a-z2-9]{4}-[a-z2-9]{4}$/);

      return { t, user, token, codeAt, backupCodes: enabled.data.backupCodes };
    }

    test("setup, then sign-in needs the code; each code works once", async () => {
      const { t, token, codeAt } = await withTwoFactor();

      const status = await t.api.twoFactorStatus(token);
      assert.deepEqual(status.ok && status.data, { enabled: true, backupCodesRemaining: 10 });

      const first = await t.api.signIn({ email: "tf@example.com", password: PASSWORD });
      assert.equal(!first.ok && first.error.code, "TWO_FACTOR_REQUIRED");
      const ticket = !first.ok ? String(first.error.details?.ticket) : "";

      // The code used to enable is spent (replay), the next step's code works.
      const replay = await t.api.verifyTwoFactor({ ticket, code: codeAt() });
      assert.equal(!replay.ok && replay.error.code, "INVALID_CODE");

      t.clock.advance(30);
      const done = await t.api.verifyTwoFactor({ ticket, code: codeAt() });
      assert.ok(done.ok);
      assert.equal(done.data.user.twoFactorEnabled, true);
      assert.ok((await t.api.getSession(done.data.session.token)).ok);

      const again = await t.api.verifyTwoFactor({ ticket, code: codeAt() });
      assert.equal(!again.ok && again.error.code, "INVALID_CODE", "same code, same step");
    });

    test("backup codes work once; tickets expire; forged tickets fail", async () => {
      const { t, backupCodes } = await withTwoFactor();

      const signIn = async () => {
        const r = await t.api.signIn({ email: "tf@example.com", password: PASSWORD });
        return !r.ok ? String(r.error.details?.ticket) : "";
      };

      const ticket = await signIn();
      const used = await t.api.verifyTwoFactor({ ticket, backupCode: backupCodes[0]!.toUpperCase().replace("-", " ") });
      assert.ok(used.ok);
      assert.equal(used.data.usedBackupCode, true);

      const reused = await t.api.verifyTwoFactor({ ticket: await signIn(), backupCode: backupCodes[0] });
      assert.equal(!reused.ok && reused.error.code, "INVALID_CODE");

      const old = await signIn();
      t.clock.advance(301);
      const expired = await t.api.verifyTwoFactor({ ticket: old, backupCode: backupCodes[1] });
      assert.equal(!expired.ok && expired.error.code, "UNAUTHORIZED");

      const forged = await t.api.verifyTwoFactor({ ticket: "forged", backupCode: backupCodes[1] });
      assert.equal(!forged.ok && forged.error.code, "UNAUTHORIZED");
    });

    test("turning it off needs a code; new backup codes replace the old", async () => {
      const { t, token, codeAt, backupCodes } = await withTwoFactor();
      t.clock.advance(30);

      const fresh = await t.api.regenerateBackupCodes(token, { code: codeAt() });
      assert.ok(fresh.ok);
      const old = await t.api.disableTwoFactor(token, { backupCode: backupCodes[0] });
      assert.equal(!old.ok && old.error.code, "INVALID_CODE", "old backup codes stopped working");

      const off = await t.api.disableTwoFactor(token, { backupCode: fresh.data.backupCodes[0] });
      assert.ok(off.ok);
      assert.equal(off.data.user.twoFactorEnabled, false);
      assert.ok((await t.api.signIn({ email: "tf@example.com", password: PASSWORD })).ok);
    });

    test("an admin can turn it off for someone who lost their phone", async () => {
      const { t, user } = await withTwoFactor();
      assert.ok((await t.auth.admin.disableTwoFactor(user.id)).ok);
      assert.ok((await t.api.signIn({ email: "tf@example.com", password: PASSWORD })).ok);
    });
  });

  describe(`suspending users (${kind})`, () => {
    const ROLES = { customer: [], support: ["users:read", "users:ban", "sessions:revoke"], admin: ["*"] };

    async function shop() {
      const t = await setup(kind, { roles: ROLES, defaultRole: "customer" });
      const admin = await t.signedUpUser("admin@example.com");
      await t.auth.admin.assignRole(admin.user.id, "admin");
      const support = await t.signedUpUser("support@example.com");
      await t.auth.admin.assignRole(support.user.id, "support");
      const customer = await t.signedUpUser("customer@example.com");
      return { t, admin, support, customer };
    }

    test("a suspended user is signed out everywhere and cannot sign in", async () => {
      const { t, support, customer } = await shop();

      const banned = await t.api.banUser(support.token, { userId: customer.user.id, reason: "Spam" });
      assert.ok(banned.ok);
      assert.equal(banned.data.user.banned, true);
      assert.equal(banned.data.user.banReason, "Spam");

      assert.equal((await t.api.getSession(customer.token)).ok, false);
      const signIn = await t.api.signIn({ email: "customer@example.com", password: PASSWORD });
      assert.equal(!signIn.ok && signIn.error.code, "ACCOUNT_SUSPENDED");
      assert.deepEqual(!signIn.ok && signIn.error.details, { until: null, reason: "Spam" });

      const wrongPassword = await t.api.signIn({ email: "customer@example.com", password: "wrong password!" });
      assert.equal(!wrongPassword.ok && wrongPassword.error.code, "INVALID_CREDENTIALS", "no hint without the password");

      assert.equal((await t.api.createSession(customer.user.id)).ok, false);

      assert.ok((await t.api.unbanUser(support.token, { userId: customer.user.id })).ok);
      assert.ok((await t.api.signIn({ email: "customer@example.com", password: PASSWORD })).ok);
    });

    test("a temporary suspension ends by itself", async () => {
      const { t, customer } = await shop();
      const until = new Date(t.clock.now().getTime() + 3600_000);
      assert.ok((await t.auth.admin.banUser(customer.user.id, { until })).ok);

      const during = await t.api.signIn({ email: "customer@example.com", password: PASSWORD });
      assert.equal(!during.ok && during.error.details?.until, until.toISOString());

      t.clock.advance(3601);
      assert.ok((await t.api.signIn({ email: "customer@example.com", password: PASSWORD })).ok);

      const past = await t.auth.admin.banUser(customer.user.id, { until: new Date(t.clock.now().getTime() - 1) });
      assert.equal(!past.ok && past.error.code, "INVALID_INPUT");
    });

    test("rules: permission, no self, no stronger users, never the last admin", async () => {
      const { t, admin, support, customer } = await shop();

      const byCustomer = await t.api.banUser(customer.token, { userId: support.user.id });
      assert.equal(!byCustomer.ok && byCustomer.error.code, "PERMISSION_DENIED");

      const onAdmin = await t.api.banUser(support.token, { userId: admin.user.id });
      assert.equal(!onAdmin.ok && onAdmin.error.code, "PERMISSION_DENIED");

      const self = await t.api.banUser(support.token, { userId: support.user.id });
      assert.equal(!self.ok && self.error.code, "INVALID_INPUT");

      const lastAdmin = await t.auth.admin.banUser(admin.user.id);
      assert.equal(!lastAdmin.ok && lastAdmin.error.code, "LAST_ADMIN");
    });

    test("admins can see and end another user's sessions", async () => {
      const { t, support, customer } = await shop();
      await t.api.signIn({ email: "customer@example.com", password: PASSWORD });

      const list = await t.api.listUserSessions(support.token, { userId: customer.user.id });
      assert.equal(list.ok && list.data.sessions.length, 2);

      const revoked = await t.api.revokeUserSessions(support.token, { userId: customer.user.id });
      assert.deepEqual(revoked.ok && revoked.data, { revoked: 2 });
      assert.equal((await t.api.getSession(customer.token)).ok, false);

      const fresh = await t.api.signIn({ email: "customer@example.com", password: PASSWORD });
      assert.ok(fresh.ok);
      const denied = await t.api.revokeUserSessions(fresh.data.session.token, { userId: support.user.id });
      assert.equal(!denied.ok && denied.error.code, "PERMISSION_DENIED");
    });
  });

  describe(`hooks (${kind})`, () => {
    test("each hook runs at its moment; a failing hook does not break the action", async () => {
      const calls: string[] = [];
      const hooks: AuthHooks = {
        beforeSignUp: ({ email }) => (email.endsWith("@company.com") ? true : "Only company emails can sign up."),
        onUserCreated: (user, { method }) => void calls.push(`created:${user.email}:${method}`),
        onSignIn: (user, { method }) => {
          calls.push(`signin:${user.email}:${method}`);
          throw new Error("analytics is down");
        },
        onSignOut: () => void calls.push("signout"),
        onPasswordChange: (_user, { reason }) => void calls.push(`password:${reason}`),
        onEmailChange: (user, { oldEmail }) => void calls.push(`email:${oldEmail}->${user.email}`),
        onUserDeleted: ({ email }) => void calls.push(`deleted:${email}`),
      };
      const t = await setup(kind, { hooks, account: { changeEmail: { confirmWith: "none" }, deleteAccount: { confirmWith: "none" } } });

      const refused = await t.api.signUp({ email: "x@gmail.com", password: PASSWORD });
      assert.equal(!refused.ok && refused.error.code, "SIGN_UP_REJECTED");
      assert.equal(!refused.ok && refused.error.message, "Only company emails can sign up.");

      const { token } = await t.signedUpUser("me@company.com");
      assert.deepEqual(calls, ["created:me@company.com:password", "signin:me@company.com:password"]);

      await t.api.changePassword(token, { currentPassword: PASSWORD, newPassword: "another long password" });
      const change = await t.api.requestEmailChange(token, { newEmail: "new@company.com" });
      assert.ok(change.ok);
      await t.api.confirmEmailChange(token, { verificationId: change.data.verification.verificationId, code: t.lastCode() });
      await t.api.signOut(token);

      const again = await t.api.signIn({ email: "new@company.com", password: "another long password" });
      assert.ok(again.ok, "the throwing onSignIn hook did not block sign-in");
      await t.api.deleteAccount(again.data.session.token);

      assert.deepEqual(calls.slice(2), [
        "password:change",
        "email:me@company.com->new@company.com",
        "signout",
        "signin:new@company.com:password",
        "deleted:new@company.com",
      ]);
    });
  });
}

describe("two-factor over HTTP", () => {
  test("sign-in answers TWO_FACTOR_REQUIRED with a ticket; /two-factor/verify signs in", async () => {
    const t = await setup("memory");
    const { token } = await t.signedUpUser("h@example.com");
    const started = await t.api.startTwoFactorSetup(token, { confirm: { password: PASSWORD } });
    assert.ok(started.ok);
    const key = base32Decode(started.data.secret);
    assert.ok((await t.api.enableTwoFactor(token, { code: hotp(key, totpStep(t.clock.now())) })).ok);
    t.clock.advance(30);

    const handler = createHandler(t.auth);
    const post = (path: string, body: unknown) =>
      handler.handle(
        new Request(`https://app.example.com/api/auth${path}`, {
          method: "POST",
          headers: { origin: "https://app.example.com", "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    const signIn = await post("/sign-in", { email: "h@example.com", password: PASSWORD });
    assert.equal(signIn.status, 403);
    const json = (await signIn.json()) as { error: { code: string; details: { ticket: string } } };
    assert.equal(json.error.code, "TWO_FACTOR_REQUIRED");
    assert.equal(signIn.headers.get("set-cookie"), null, "no session yet");

    const verified = await post("/two-factor/verify", { ticket: json.error.details.ticket, code: hotp(key, totpStep(t.clock.now())) });
    assert.equal(verified.status, 200);
    assert.ok(verified.headers.getSetCookie().some((c) => c.startsWith("__Host-rusauth.session=")));
  });
});
