import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { sha256 } from "../src/crypto.ts";
import { adapterKinds, closePool, PASSWORD, setup, wrongCode } from "./helpers.ts";

after(closePool);

for (const kind of adapterKinds()) {
  describe(`sign up and email verification (${kind})`, () => {
    test("sign up sends a code; verifying it signs the user in", async () => {
      const t = await setup(kind);
      const signUp = await t.api.signUp({ email: "  New@Example.COM ", password: PASSWORD, name: " Ada  Lovelace " });

      assert.ok(signUp.ok);
      assert.equal(signUp.data.user.email, "new@example.com");
      assert.equal(signUp.data.user.name, "Ada Lovelace");
      assert.equal(signUp.data.user.emailVerified, false);
      assert.equal(signUp.data.emailSent, true);
      assert.equal(t.email.sent.length, 1);
      assert.equal(t.email.sent[0]!.to, "new@example.com");
      assert.equal("passwordHash" in signUp.data.user, false);

      const verified = await t.api.verifyEmail({
        verificationId: signUp.data.verification.verificationId,
        code: t.lastCode(),
      });

      assert.ok(verified.ok);
      assert.equal(verified.data.user.emailVerified, true);
      assert.ok(verified.data.session);

      const session = await t.api.getSession(verified.data.session.token);
      assert.ok(session.ok);
      assert.equal(session.data.user.email, "new@example.com");
    });

    test("rejects invalid email, weak password and bad name", async () => {
      const t = await setup(kind);

      const badEmail = await t.api.signUp({ email: "not-an-email", password: PASSWORD });
      assert.equal(!badEmail.ok && badEmail.error.code, "INVALID_EMAIL");

      const weak = await t.api.signUp({ email: "a@example.com", password: "short" });
      assert.ok(!weak.ok);
      assert.equal(weak.error.code, "WEAK_PASSWORD");
      assert.deepEqual(weak.error.details, { problems: ["min_length:12"] });

      const sameAsEmail = await t.api.signUp({ email: "longaddress@example.com", password: "LongAddress@Example.com" });
      assert.ok(!sameAsEmail.ok && sameAsEmail.error.code === "WEAK_PASSWORD");

      const badName = await t.api.signUp({ email: "a@example.com", password: PASSWORD, name: "x".repeat(101) });
      assert.ok(!badName.ok && badName.error.code === "INVALID_INPUT");
      assert.equal(t.email.sent.length, 0);
    });

    test("an email that is already verified cannot sign up again", async () => {
      const t = await setup(kind);
      await t.signedUpUser("taken@example.com");

      const again = await t.api.signUp({ email: "TAKEN@example.com", password: PASSWORD });
      assert.ok(!again.ok);
      assert.equal(again.error.code, "EMAIL_IN_USE");
      assert.equal(again.error.status, 409);
    });

    test("re-registering an unverified email replaces it, and the old code stops working", async () => {
      const t = await setup(kind);

      const first = await t.api.signUp({ email: "pending@example.com", password: PASSWORD });
      assert.ok(first.ok);
      const firstCode = t.lastCode();

      const tooSoon = await t.api.signUp({ email: "pending@example.com", password: "another long password" });
      assert.ok(!tooSoon.ok);
      assert.equal(tooSoon.error.code, "RATE_LIMITED");
      assert.ok((tooSoon.error.retryAfter ?? 0) > 0);

      t.clock.advance(61);

      const second = await t.api.signUp({ email: "pending@example.com", password: "another long password" });
      assert.ok(second.ok);
      assert.notEqual(second.data.user.id, first.data.user.id);

      const oldCode = await t.api.verifyEmail({
        verificationId: first.data.verification.verificationId,
        code: firstCode,
      });
      assert.ok(!oldCode.ok);
      assert.equal(oldCode.error.code, "INVALID_CODE");

      const newCode = await t.api.verifyEmail({
        verificationId: second.data.verification.verificationId,
        code: t.lastCode(),
      });
      assert.ok(newCode.ok);

      const login = await t.api.signIn({ email: "pending@example.com", password: "another long password" });
      assert.ok(login.ok);
    });

    test("resend respects the cooldown and a new code replaces the old one", async () => {
      const t = await setup(kind);
      const signUp = await t.api.signUp({ email: "r@example.com", password: PASSWORD });
      assert.ok(signUp.ok);
      const firstCode = t.lastCode();

      const early = await t.api.resendCode({ verificationId: signUp.data.verification.verificationId });
      assert.ok(!early.ok && early.error.code === "RATE_LIMITED");

      t.clock.advance(60);

      const resent = await t.api.resendCode({ verificationId: signUp.data.verification.verificationId });
      assert.ok(resent.ok);
      assert.equal(t.email.sent.length, 2);

      if (firstCode !== t.lastCode()) {
        const old = await t.api.verifyEmail({ verificationId: resent.data.verification.verificationId, code: firstCode });
        assert.ok(!old.ok);
      }

      const ok = await t.api.verifyEmail({ verificationId: resent.data.verification.verificationId, code: t.lastCode() });
      assert.ok(ok.ok);
    });

    test("resending an unknown id returns a decoy, not an error", async () => {
      const t = await setup(kind);
      const result = await t.api.resendCode({ verificationId: "does-not-exist" });
      assert.ok(result.ok);
      assert.equal(typeof result.data.verification.verificationId, "string");
      assert.equal(t.email.sent.length, 0);
    });

    test("autoSignInAfterVerification: false verifies without a session", async () => {
      const t = await setup(kind, { signUp: { autoSignInAfterVerification: false } });
      const signUp = await t.api.signUp({ email: "n@example.com", password: PASSWORD });
      assert.ok(signUp.ok);
      const verified = await t.api.verifyEmail({ verificationId: signUp.data.verification.verificationId, code: t.lastCode() });
      assert.ok(verified.ok);
      assert.equal(verified.data.session, null);
    });
  });

  describe(`one-time codes (${kind})`, () => {
    test("wrong codes count down, then the code is destroyed", async () => {
      const t = await setup(kind);
      const signUp = await t.api.signUp({ email: "c@example.com", password: PASSWORD });
      assert.ok(signUp.ok);
      const id = signUp.data.verification.verificationId;
      const code = t.lastCode();

      for (let remaining = 4; remaining >= 1; remaining -= 1) {
        const wrong = await t.api.verifyEmail({ verificationId: id, code: wrongCode(code) });
        assert.ok(!wrong.ok);
        assert.equal(wrong.error.code, "INVALID_CODE");
        assert.deepEqual(wrong.error.details, { attemptsRemaining: remaining });
      }

      const fifth = await t.api.verifyEmail({ verificationId: id, code: wrongCode(code) });
      assert.ok(!fifth.ok && fifth.error.code === "TOO_MANY_ATTEMPTS");

      const correctTooLate = await t.api.verifyEmail({ verificationId: id, code });
      assert.ok(!correctTooLate.ok && correctTooLate.error.code === "TOO_MANY_ATTEMPTS", "still refused after the limit");
    });

    test("codes expire", async () => {
      const t = await setup(kind);
      const signUp = await t.api.signUp({ email: "e@example.com", password: PASSWORD });
      assert.ok(signUp.ok);
      t.clock.advance(601);

      const late = await t.api.verifyEmail({ verificationId: signUp.data.verification.verificationId, code: t.lastCode() });
      assert.ok(!late.ok && late.error.code === "INVALID_CODE");
    });

    test("a code only works for its own purpose", async () => {
      const t = await setup(kind);
      const signUp = await t.api.signUp({ email: "p@example.com", password: PASSWORD });
      assert.ok(signUp.ok);

      const misuse = await t.api.resetPassword({
        verificationId: signUp.data.verification.verificationId,
        code: t.lastCode(),
        newPassword: "a brand new password",
      });
      assert.ok(!misuse.ok && misuse.error.code === "INVALID_CODE");
    });

    test("malformed input is rejected without touching the database", async () => {
      const t = await setup(kind);
      for (const code of ["12345", "1234567", "abcdef", 123456, null]) {
        const result = await t.api.verifyEmail({ verificationId: "x", code });
        assert.ok(!result.ok && result.error.code === "INVALID_CODE");
      }
    });

    test("parallel correct submissions: exactly one wins", async () => {
      const t = await setup(kind);
      const signUp = await t.api.signUp({ email: "race@example.com", password: PASSWORD });
      assert.ok(signUp.ok);
      const code = t.lastCode();

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          t.api.verifyEmail({ verificationId: signUp.data.verification.verificationId, code }),
        ),
      );

      assert.equal(results.filter((r) => r.ok).length, 1);
    });

    test("parallel guesses cannot exceed the attempt limit", async () => {
      const t = await setup(kind);
      const signUp = await t.api.signUp({ email: "guess@example.com", password: PASSWORD });
      assert.ok(signUp.ok);
      const code = t.lastCode();

      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          t.api.verifyEmail({ verificationId: signUp.data.verification.verificationId, code: wrongCode(code) }),
        ),
      );

      const counted = results.filter((r) => !r.ok && r.error.code === "INVALID_CODE" && r.error.details);
      assert.ok(counted.length <= 4, `at most 4 counted wrong answers, got ${counted.length}`);
      assert.ok(results.every((r) => !r.ok));
    });
  });

  describe(`sign in (${kind})`, () => {
    test("wrong password, unknown email and malformed input all look the same", async () => {
      const t = await setup(kind);
      await t.signedUpUser("s@example.com");

      for (const input of [
        { email: "s@example.com", password: "wrong password here" },
        { email: "nobody@example.com", password: PASSWORD },
        { email: "s@example.com", password: "" },
        { email: 42, password: PASSWORD },
        { email: "s@example.com", password: "x".repeat(500) },
      ]) {
        const result = await t.api.signIn(input);
        assert.ok(!result.ok);
        assert.equal(result.error.code, "INVALID_CREDENTIALS");
        assert.equal(result.error.message, "Invalid email or password.");
      }
    });

    test("correct password signs in, case-insensitive email", async () => {
      const t = await setup(kind);
      await t.signedUpUser("s@example.com");

      const result = await t.api.signIn({ email: "S@EXAMPLE.com", password: PASSWORD }, { ipAddress: "1.2.3.4", userAgent: "UA" });
      assert.ok(result.ok);
      assert.equal(result.data.session.session.ipAddress, "1.2.3.4");
      assert.equal(result.data.session.session.userAgent, "UA");
    });

    test("unverified account with the right password gets EMAIL_NOT_VERIFIED and a code", async () => {
      const t = await setup(kind);
      await t.api.signUp({ email: "u@example.com", password: PASSWORD });
      t.clock.advance(61);
      const before = t.email.sent.length;

      const result = await t.api.signIn({ email: "u@example.com", password: PASSWORD });
      assert.ok(!result.ok);
      assert.equal(result.error.code, "EMAIL_NOT_VERIFIED");
      const challenge = (result.error.details as { verification: { verificationId: string } }).verification;
      assert.equal(t.email.sent.length, before + 1);

      const verified = await t.api.verifyEmail({ verificationId: challenge.verificationId, code: t.lastCode() });
      assert.ok(verified.ok);
    });

    test("unverified account with a wrong password reveals nothing", async () => {
      const t = await setup(kind);
      await t.api.signUp({ email: "u@example.com", password: PASSWORD });
      const result = await t.api.signIn({ email: "u@example.com", password: "wrong password here" });
      assert.ok(!result.ok && result.error.code === "INVALID_CREDENTIALS");
    });
  });

  describe(`sessions (${kind})`, () => {
    test("the token is never stored, only its hash", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser();
      const record = await t.db.findSessionByTokenHash(sha256(token));
      assert.ok(record);
      assert.notEqual(record.tokenHash, token);
      assert.equal(JSON.stringify(record).includes(token), false);
    });

    test("garbage tokens are rejected", async () => {
      const t = await setup(kind);
      for (const token of [undefined, null, "", "short", "x".repeat(200), "has spaces in it but is long enough!!!", 5]) {
        const result = await t.api.getSession(token);
        assert.ok(!result.ok && result.error.code === "UNAUTHORIZED");
      }
    });

    test("sliding expiry keeps active sessions alive; idle ones expire", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser();
      const first = await t.api.getSession(token);
      assert.ok(first.ok);
      const originalExpiry = first.data.session.expiresAt.getTime();

      t.clock.advance(2 * 24 * 3600);
      const later = await t.api.getSession(token);
      assert.ok(later.ok);
      assert.ok(later.data.session.expiresAt.getTime() > originalExpiry);

      t.clock.advance(10 * 24 * 3600 + 1);
      const expired = await t.api.getSession(token);
      assert.ok(!expired.ok && expired.error.code === "UNAUTHORIZED");
    });

    test("list, revoke one, revoke others", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser("m@example.com");
      const second = await t.api.signIn({ email: "m@example.com", password: PASSWORD });
      const third = await t.api.signIn({ email: "m@example.com", password: PASSWORD });
      assert.ok(second.ok && third.ok);

      const list = await t.api.listSessions(token);
      assert.ok(list.ok);
      assert.equal(list.data.sessions.length, 3);
      assert.equal(list.data.sessions.filter((s) => s.current).length, 1);

      const revoke = await t.api.revokeSession(token, { sessionId: second.data.session.session.id });
      assert.ok(revoke.ok);
      assert.ok(!(await t.api.getSession(second.data.session.token)).ok);

      const others = await t.api.revokeOtherSessions(token);
      assert.ok(others.ok);
      assert.equal(others.data.revoked, 1);
      assert.ok(!(await t.api.getSession(third.data.session.token)).ok);
      assert.ok((await t.api.getSession(token)).ok);
    });

    test("a user cannot revoke another user's session", async () => {
      const t = await setup(kind);
      const alice = await t.signedUpUser("alice@example.com");
      const bob = await t.signedUpUser("bob@example.com");
      const bobSession = await t.api.getSession(bob.token);
      assert.ok(bobSession.ok);

      const attempt = await t.api.revokeSession(alice.token, { sessionId: bobSession.data.session.id });
      assert.ok(!attempt.ok && attempt.error.code === "SESSION_NOT_FOUND");
      assert.ok((await t.api.getSession(bob.token)).ok);
    });

    test("sign out ends the session and can be called twice", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser();
      assert.ok((await t.api.signOut(token)).ok);
      assert.ok((await t.api.signOut(token)).ok);
      assert.ok(!(await t.api.getSession(token)).ok);
    });
  });

  describe(`forgot password (${kind})`, () => {
    test("unknown and known emails get the same response shape", async () => {
      const t = await setup(kind);
      await t.signedUpUser("known@example.com");

      const known = await t.api.requestPasswordReset({ email: "known@example.com" });
      const unknown = await t.api.requestPasswordReset({ email: "unknown@example.com" });
      assert.ok(known.ok && unknown.ok);
      assert.deepEqual(Object.keys(known.data.verification).sort(), Object.keys(unknown.data.verification).sort());
      assert.deepEqual(Object.keys(known.data), Object.keys(unknown.data));
    });

    test("reset sets the password, verifies the email and signs out everywhere", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser("f@example.com");

      const request = await t.api.requestPasswordReset({ email: "f@example.com" });
      assert.ok(request.ok);
      const code = t.lastCode();
      const id = request.data.verification.verificationId;

      const weak = await t.api.resetPassword({ verificationId: id, code, newPassword: "short" });
      assert.ok(!weak.ok && weak.error.code === "WEAK_PASSWORD");

      const check = await t.api.checkPasswordResetCode({ verificationId: id, code });
      assert.ok(check.ok);

      const reset = await t.api.resetPassword({ verificationId: id, code, newPassword: "a brand new password" });
      assert.ok(reset.ok);

      assert.ok(!(await t.api.getSession(token)).ok);
      assert.ok(!(await t.api.signIn({ email: "f@example.com", password: PASSWORD })).ok);
      assert.ok((await t.api.signIn({ email: "f@example.com", password: "a brand new password" })).ok);

      const replay = await t.api.resetPassword({ verificationId: id, code, newPassword: "yet another password" });
      assert.ok(!replay.ok && replay.error.code === "INVALID_CODE");
    });

    test("reset works for an unverified sign-up and verifies it", async () => {
      const t = await setup(kind);
      await t.api.signUp({ email: "late@example.com", password: PASSWORD });
      t.clock.advance(61);

      const request = await t.api.requestPasswordReset({ email: "late@example.com" });
      assert.ok(request.ok);
      const reset = await t.api.resetPassword({
        verificationId: request.data.verification.verificationId,
        code: t.lastCode(),
        newPassword: "a brand new password",
      });
      assert.ok(reset.ok);
      assert.equal(reset.data.user.emailVerified, true);
    });

    test("backgroundTask: the response does not wait for the email", async () => {
      const tasks: Promise<unknown>[] = [];
      const t = await setup(kind, { backgroundTask: (task) => tasks.push(task) });
      await t.signedUpUser("bg@example.com");

      const sentBefore = t.email.sent.length;
      const request = await t.api.requestPasswordReset({ email: "bg@example.com" });
      assert.ok(request.ok);
      assert.equal(tasks.length, 1);
      await Promise.all(tasks);
      assert.equal(t.email.sent.length, sentBefore + 1);
    });
  });

  describe(`change and add password (${kind})`, () => {
    test("change needs the current password and signs out other devices", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser("cp@example.com");
      const other = await t.api.signIn({ email: "cp@example.com", password: PASSWORD });
      assert.ok(other.ok);

      const wrong = await t.api.changePassword(token, { currentPassword: "nope nope nope", newPassword: "a brand new password" });
      assert.ok(!wrong.ok && wrong.error.code === "INVALID_CREDENTIALS");

      const changed = await t.api.changePassword(token, { currentPassword: PASSWORD, newPassword: "a brand new password" });
      assert.ok(changed.ok);
      assert.equal(changed.data.revokedSessions, 1);
      assert.ok((await t.api.getSession(token)).ok);
      assert.ok(!(await t.api.getSession(other.data.session.token)).ok);
    });

    test("add password needs an emailed code, and only for accounts without one", async () => {
      const t = await setup(kind);
      await t.db.createUser({ id: "oauth-user", email: "oauth@example.com", emailVerified: true, name: null, passwordHash: null });
      const issued = await t.api.createSession("oauth-user", {});
      assert.ok(issued.ok);
      const token = issued.data.session.token;

      const signInFirst = await t.api.signIn({ email: "oauth@example.com", password: PASSWORD });
      assert.ok(!signInFirst.ok && signInFirst.error.code === "INVALID_CREDENTIALS");

      const request = await t.api.requestAddPassword(token);
      assert.ok(request.ok);

      const added = await t.api.addPassword(token, {
        verificationId: request.data.verification.verificationId,
        code: t.lastCode(),
        newPassword: "a brand new password",
      });
      assert.ok(added.ok);

      assert.ok((await t.api.signIn({ email: "oauth@example.com", password: "a brand new password" })).ok);

      const again = await t.api.requestAddPassword(token);
      assert.ok(!again.ok && again.error.code === "PASSWORD_ALREADY_SET");
    });

    test("an add-password code cannot be used by another user", async () => {
      const t = await setup(kind);
      await t.db.createUser({ id: "a", email: "a@example.com", emailVerified: true, name: null, passwordHash: null });
      await t.db.createUser({ id: "b", email: "b@example.com", emailVerified: true, name: null, passwordHash: null });
      const sa = await t.api.createSession("a", {});
      const sb = await t.api.createSession("b", {});
      assert.ok(sa.ok && sb.ok);

      const request = await t.api.requestAddPassword(sa.data.session.token);
      assert.ok(request.ok);

      const stolen = await t.api.addPassword(sb.data.session.token, {
        verificationId: request.data.verification.verificationId,
        code: t.lastCode(),
        newPassword: "a brand new password",
      });
      assert.ok(!stolen.ok && stolen.error.code === "INVALID_CODE");
    });
  });

  describe(`rate limiting (${kind})`, () => {
    test("sign-in attempts per email are limited", async () => {
      const t = await setup(kind, { rateLimit: { signInPerEmail: { max: 3, windowSeconds: 60 } } });
      await t.signedUpUser("rl@example.com");

      for (let i = 0; i < 3; i += 1) {
        const r = await t.api.signIn({ email: "rl@example.com", password: "wrong password here" });
        assert.ok(!r.ok && r.error.code === "INVALID_CREDENTIALS");
      }

      const blocked = await t.api.signIn({ email: "rl@example.com", password: PASSWORD });
      assert.ok(!blocked.ok);
      assert.equal(blocked.error.code, "RATE_LIMITED");
      assert.equal(blocked.error.status, 429);
      assert.ok(blocked.error.retryAfter! > 0 && blocked.error.retryAfter! <= 60);

      t.clock.advance(61);
      assert.ok((await t.api.signIn({ email: "rl@example.com", password: PASSWORD })).ok);
    });
  });

  describe(`maintenance (${kind})`, () => {
    test("cleanup removes stale unverified sign-ups and expired sessions", async () => {
      const t = await setup(kind);
      await t.signedUpUser("keep@example.com");
      await t.api.signUp({ email: "stale@example.com", password: PASSWORD });

      t.clock.advance(11 * 24 * 3600);
      const removed = await t.api.cleanup();

      assert.equal(removed.users, 1);
      assert.equal(removed.sessions, 1);
      assert.equal(await t.db.findUserByEmail("stale@example.com"), null);
      assert.ok(await t.db.findUserByEmail("keep@example.com"));
    });
  });
}
