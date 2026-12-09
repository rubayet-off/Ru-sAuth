import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { createAuth } from "../src/auth.ts";
import { RusAuthConfigError } from "../src/errors.ts";
import { memoryAdapter } from "../src/adapters/memory.ts";
import { memoryEmail } from "../src/email/index.ts";
import { adapterKinds, closePool, PASSWORD, SECRET, setup, wrongCode } from "./helpers.ts";

after(closePool);

type Kind = Parameters<typeof setup>[0];

for (const kind of adapterKinds()) {
  describe(`account: profile (${kind})`, () => {
    test("name can be changed, cleared and is validated", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser();

      const renamed = await t.api.updateProfile(token, { name: "  Rowshan   Rubayet " });
      assert.ok(renamed.ok);
      assert.equal(renamed.data.user.name, "Rowshan Rubayet");

      const untouched = await t.api.updateProfile(token, {});
      assert.ok(untouched.ok);
      assert.equal(untouched.data.user.name, "Rowshan Rubayet");

      const bad = await t.api.updateProfile(token, { name: "x".repeat(101) });
      assert.equal(!bad.ok && bad.error.code, "INVALID_INPUT");

      const cleared = await t.api.updateProfile(token, { name: "" });
      assert.ok(cleared.ok);
      assert.equal(cleared.data.user.name, null);

      const anonymous = await t.api.updateProfile("nope", { name: "A" });
      assert.equal(!anonymous.ok && anonymous.error.code, "UNAUTHORIZED");
    });
  });

  describe(`account: change email (${kind})`, () => {
    test("by default a confirmation is required, and the response says which kinds work", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser();

      const result = await t.api.requestEmailChange(token, { newEmail: "new@example.com" });
      assert.equal(!result.ok && result.error.code, "CONFIRMATION_REQUIRED");
      assert.deepEqual(!result.ok && result.error.details, { methods: ["password", "email-code"] });

      const wrong = await t.api.requestEmailChange(token, { newEmail: "new@example.com", confirm: { password: "nope nope nope" } });
      assert.equal(!wrong.ok && wrong.error.code, "INVALID_CREDENTIALS");
    });

    test("full flow with the password: new address proven, old address told, other devices signed out", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser("old@example.com");
      const other = await t.api.signIn({ email: "old@example.com", password: PASSWORD });
      assert.ok(other.ok);

      const requested = await t.api.requestEmailChange(token, {
        newEmail: " New@Example.com ",
        confirm: { password: PASSWORD },
      });
      assert.ok(requested.ok);
      assert.equal(t.email.sent.at(-1)!.to, "new@example.com");

      // Not changed until the new address is proven.
      const before = await t.api.getSession(token);
      assert.equal(before.ok && before.data.user.email, "old@example.com");

      const wrong = await t.api.confirmEmailChange(token, {
        verificationId: requested.data.verification.verificationId,
        code: wrongCode(t.lastCode()),
      });
      assert.equal(!wrong.ok && wrong.error.code, "INVALID_CODE");

      const code = t.lastCode();
      const confirmed = await t.api.confirmEmailChange(token, {
        verificationId: requested.data.verification.verificationId,
        code,
      });
      assert.ok(confirmed.ok);
      assert.equal(confirmed.data.user.email, "new@example.com");
      assert.equal(confirmed.data.user.emailVerified, true);
      assert.equal(confirmed.data.revokedSessions, 1);

      const notice = t.email.sent.at(-1)!;
      assert.equal(notice.to, "old@example.com");
      assert.match(notice.text, /ne•+@example\.com/);
      assert.equal(notice.text.includes("new@example.com"), false, "the full new address is not revealed");

      assert.equal((await t.api.getSession(other.data.session.token)).ok, false);
      assert.equal((await t.api.signIn({ email: "old@example.com", password: PASSWORD })).ok, false);
      assert.ok((await t.api.signIn({ email: "new@example.com", password: PASSWORD })).ok);

      const reused = await t.api.confirmEmailChange(token, {
        verificationId: requested.data.verification.verificationId,
        code,
      });
      assert.equal(reused.ok, false);
    });

    test("confirming with an email code; the code only works for the action it was sent for", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser("me@example.com");

      const deleteCode = await t.api.requestConfirmationCode(token, { action: "delete-account" });
      assert.ok(deleteCode.ok);
      assert.match(t.email.sent.at(-1)!.subject, /deleting your account/);

      const misuse = await t.api.requestEmailChange(token, {
        newEmail: "new@example.com",
        confirm: { verificationId: deleteCode.data.verification.verificationId, code: t.lastCode() },
      });
      assert.equal(!misuse.ok && misuse.error.code, "INVALID_CODE");

      const code = await t.api.requestConfirmationCode(token, { action: "change-email" });
      assert.ok(code.ok);
      assert.equal(t.email.sent.at(-1)!.to, "me@example.com");

      const requested = await t.api.requestEmailChange(token, {
        newEmail: "new@example.com",
        confirm: { verificationId: code.data.verification.verificationId, code: t.lastCode() },
      });
      assert.ok(requested.ok);

      const confirmed = await t.api.confirmEmailChange(token, {
        verificationId: requested.data.verification.verificationId,
        code: t.lastCode(),
        revokeOtherSessions: false,
      });
      assert.ok(confirmed.ok);
      assert.equal(confirmed.data.revokedSessions, 0);
    });

    test('confirmWith "none" and ["email-code"] change the flow', async () => {
      const open = await setup(kind, { account: { changeEmail: { confirmWith: "none", notifyOldEmail: false } } });
      const a = await open.signedUpUser("a@example.com");
      const sentBefore = open.email.sent.length;
      const requested = await open.api.requestEmailChange(a.token, { newEmail: "a2@example.com" });
      assert.ok(requested.ok);
      const confirmed = await open.api.confirmEmailChange(a.token, {
        verificationId: requested.data.verification.verificationId,
        code: open.lastCode(),
      });
      assert.ok(confirmed.ok);
      assert.equal(open.email.sent.length, sentBefore + 1, "no notice to the old address");

      const codeOnly = await setup(kind, { account: { changeEmail: { confirmWith: ["email-code"] } } });
      const b = await codeOnly.signedUpUser("b@example.com");
      const withPassword = await codeOnly.api.requestEmailChange(b.token, {
        newEmail: "b2@example.com",
        confirm: { password: PASSWORD },
      });
      assert.equal(!withPassword.ok && withPassword.error.code, "CONFIRMATION_REQUIRED");
      assert.deepEqual(!withPassword.ok && withPassword.error.details, { methods: ["email-code"] });

      const disabled = await codeOnly.api.requestConfirmationCode(b.token, { action: "delete-account" });
      assert.ok(disabled.ok, "delete-account still accepts email codes by default");
    });

    test("an address owned by another account looks the same but gets no code", async () => {
      const t = await setup(kind);
      await t.signedUpUser("taken@example.com");
      const { token } = await t.signedUpUser("me@example.com");
      const sentBefore = t.email.sent.length;

      const result = await t.api.requestEmailChange(token, {
        newEmail: "taken@example.com",
        confirm: { password: PASSWORD },
      });
      assert.ok(result.ok);
      assert.equal(t.email.sent.length, sentBefore, "nothing is sent");

      const guess = await t.api.confirmEmailChange(token, {
        verificationId: result.data.verification.verificationId,
        code: "123456",
      });
      assert.equal(!guess.ok && guess.error.code, "INVALID_CODE");
    });

    test("an unverified sign-up holding the address is replaced once the inbox is proven", async () => {
      const t = await setup(kind);
      const pending = await t.api.signUp({ email: "pending@example.com", password: "attacker password 1" });
      assert.ok(pending.ok);
      const { token } = await t.signedUpUser("me@example.com");

      const requested = await t.api.requestEmailChange(token, { newEmail: "pending@example.com", confirm: { password: PASSWORD } });
      assert.ok(requested.ok);
      const confirmed = await t.api.confirmEmailChange(token, {
        verificationId: requested.data.verification.verificationId,
        code: t.lastCode(),
      });
      assert.ok(confirmed.ok);
      assert.equal(await t.db.findUserById(pending.data.user.id), null);
      assert.equal((await t.api.signIn({ email: "pending@example.com", password: "attacker password 1" })).ok, false);
    });

    test("codes are bound to the user, and a second address gets its own code", async () => {
      const t = await setup(kind);
      const alice = await t.signedUpUser("alice@example.com");
      const bob = await t.signedUpUser("bob@example.com");

      const first = await t.api.requestEmailChange(alice.token, { newEmail: "a1@example.com", confirm: { password: PASSWORD } });
      assert.ok(first.ok);
      const second = await t.api.requestEmailChange(alice.token, { newEmail: "a2@example.com", confirm: { password: PASSWORD } });
      assert.ok(second.ok);
      assert.notEqual(second.data.verification.verificationId, first.data.verification.verificationId);
      assert.equal(t.email.sent.at(-1)!.to, "a2@example.com");

      const stolen = await t.api.confirmEmailChange(bob.token, {
        verificationId: second.data.verification.verificationId,
        code: t.lastCode(),
      });
      assert.equal(!stolen.ok && stolen.error.code, "INVALID_CODE");

      const ok = await t.api.confirmEmailChange(alice.token, {
        verificationId: second.data.verification.verificationId,
        code: t.lastCode(),
      });
      assert.ok(ok.ok);
      assert.equal(ok.data.user.email, "a2@example.com");
    });

    test("same address and invalid addresses are refused", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser("me@example.com");

      const same = await t.api.requestEmailChange(token, { newEmail: "ME@example.com", confirm: { password: PASSWORD } });
      assert.equal(!same.ok && same.error.code, "INVALID_INPUT");
      const invalid = await t.api.requestEmailChange(token, { newEmail: "not-an-email", confirm: { password: PASSWORD } });
      assert.equal(!invalid.ok && invalid.error.code, "INVALID_EMAIL");
    });
  });

  describe(`account: delete (${kind})`, () => {
    test("needs confirmation, then removes the user and everything linked", async () => {
      const seen: string[] = [];
      const withHook = await setup(kind, {
        account: { beforeDelete: (user) => void seen.push(user.email) },
      });

      const { user, token } = await withHook.signedUpUser("gone@example.com");

      const unconfirmed = await withHook.api.deleteAccount(token);
      assert.equal(!unconfirmed.ok && unconfirmed.error.code, "CONFIRMATION_REQUIRED");

      const deleted = await withHook.api.deleteAccount(token, { confirm: { password: PASSWORD } });
      assert.ok(deleted.ok);
      assert.deepEqual(seen, ["gone@example.com"]);
      assert.equal(await withHook.db.findUserById(user.id), null);
      assert.equal((await withHook.api.getSession(token)).ok, false);
      assert.equal((await withHook.api.signIn({ email: "gone@example.com", password: PASSWORD })).ok, false);

      // The email can be used again.
      assert.ok((await withHook.api.signUp({ email: "gone@example.com", password: PASSWORD })).ok);
    });

    test("with an email code", async () => {
      const t = await setup(kind, { account: { deleteAccount: { confirmWith: ["email-code"] } } });
      const { token } = await t.signedUpUser();
      const code = await t.api.requestConfirmationCode(token, { action: "delete-account" });
      assert.ok(code.ok);
      const deleted = await t.api.deleteAccount(token, {
        confirm: { verificationId: code.data.verification.verificationId, code: t.lastCode() },
      });
      assert.ok(deleted.ok);
    });

    test("if beforeDelete fails, nothing is deleted", async () => {
      const t = await setup(kind, {
        account: {
          deleteAccount: { confirmWith: "none" },
          beforeDelete: () => {
            throw new Error("photo service is down");
          },
        },
      });
      const { user, token } = await t.signedUpUser();
      const result = await t.api.deleteAccount(token);
      assert.equal(!result.ok && result.error.code, "INTERNAL_ERROR");
      assert.ok(await t.db.findUserById(user.id));
      assert.ok((await t.api.getSession(token)).ok);
    });

    test("the last admin cannot delete themselves; with two admins one can", async () => {
      const t = await setup(kind, { account: { deleteAccount: { confirmWith: "none" } } });
      const first = await t.signedUpUser("admin1@example.com");
      await t.auth.admin.assignRole(first.user.id, "admin");

      const refused = await t.api.deleteAccount(first.token);
      assert.equal(!refused.ok && refused.error.code, "LAST_ADMIN");
      assert.ok(await t.db.findUserById(first.user.id));

      const second = await t.signedUpUser("admin2@example.com");
      await t.auth.admin.assignRole(second.user.id, "admin");
      assert.ok((await t.api.deleteAccount(first.token)).ok);
      assert.equal(!(await t.api.deleteAccount(second.token)).ok, true);
    });

    if (kind === "postgres") {
      test("two admins deleting themselves at the same moment: one is kept", async () => {
        const t = await setup(kind, { account: { deleteAccount: { confirmWith: "none" } } });
        const a = await t.signedUpUser("a@example.com");
        const b = await t.signedUpUser("b@example.com");
        await t.auth.admin.assignRole(a.user.id, "admin");
        await t.auth.admin.assignRole(b.user.id, "admin");

        const results = await Promise.all([t.api.deleteAccount(a.token), t.api.deleteAccount(b.token)]);
        assert.equal(results.filter((r) => r.ok).length, 1);
        assert.equal(results.filter((r) => !r.ok && r.error.code === "LAST_ADMIN").length, 1);

        const admins = await t.auth.admin.listUsers({ role: "admin" });
        assert.equal(admins.ok && admins.data.users.length, 1);
      });
    }
  });

  describe(`account: admins deleting users (${kind})`, () => {
    const ROLES = {
      customer: [],
      seller: ["product:*"],
      support: ["users:read", "users:delete"],
      admin: ["*"],
    };

    async function shop(k: Kind) {
      const t = await setup(k, { roles: ROLES, defaultRole: "customer" });
      async function member(email: string, role?: string) {
        const m = await t.signedUpUser(email);
        if (role) assert.ok((await t.auth.admin.assignRole(m.user.id, role)).ok);
        return m;
      }
      return { ...t, member };
    }

    test("needs users:delete and cannot reach users with more permissions", async () => {
      const t = await shop(kind);
      const admin = await t.member("admin@example.com", "admin");
      const support = await t.member("support@example.com", "support");
      const seller = await t.member("seller@example.com", "seller");
      const customer = await t.member("customer@example.com");

      const noPermission = await t.api.deleteUser(customer.token, { userId: seller.user.id });
      assert.equal(!noPermission.ok && noPermission.error.code, "PERMISSION_DENIED");

      const tooStrong = await t.api.deleteUser(support.token, { userId: seller.user.id });
      assert.equal(!tooStrong.ok && tooStrong.error.code, "PERMISSION_DENIED", "support lacks product:*");

      const adminTarget = await t.api.deleteUser(support.token, { userId: admin.user.id });
      assert.equal(!adminTarget.ok && adminTarget.error.code, "PERMISSION_DENIED");

      assert.ok((await t.api.deleteUser(support.token, { userId: customer.user.id })).ok);
      assert.equal(await t.db.findUserById(customer.user.id), null);

      assert.ok((await t.api.deleteUser(admin.token, { userId: seller.user.id })).ok);

      const self = await t.api.deleteUser(admin.token, { userId: admin.user.id });
      assert.equal(!self.ok && self.error.code, "INVALID_INPUT");

      const missing = await t.api.deleteUser(admin.token, { userId: "no-such-user" });
      assert.equal(!missing.ok && missing.error.code, "USER_NOT_FOUND");
    });

    test("trusted admin.deleteUser keeps the last admin unless told otherwise", async () => {
      const t = await shop(kind);
      const admin = await t.member("admin@example.com", "admin");

      const refused = await t.auth.admin.deleteUser(admin.user.id);
      assert.equal(!refused.ok && refused.error.code, "LAST_ADMIN");
      assert.ok((await t.auth.admin.deleteUser(admin.user.id, { allowDeletingLastAdmin: true })).ok);
    });
  });
}

describe("account: configuration", () => {
  test("invalid confirmWith values are refused at startup", () => {
    const base = {
      secret: SECRET,
      database: memoryAdapter(),
      email: { adapter: memoryEmail(), appName: "X" },
    };
    assert.throws(() => createAuth({ ...base, account: { changeEmail: { confirmWith: [] } } }), RusAuthConfigError);
    assert.throws(
      () => createAuth({ ...base, account: { deleteAccount: { confirmWith: ["sms" as "password"] } } }),
      RusAuthConfigError,
    );
    assert.doesNotThrow(() => createAuth({ ...base, account: { deleteAccount: { confirmWith: "none" } } }));
  });
});
