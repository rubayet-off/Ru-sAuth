import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { s3Storage, signS3Request, sniffImageFormat } from "../src/storage/index.ts";
import { adapterKinds, closePool, PASSWORD, setup } from "./helpers.ts";

after(closePool);

for (const kind of adapterKinds()) {
  describe(`email-code sign-in (${kind})`, () => {
    test("off unless enabled", async () => {
      const t = await setup(kind);
      const result = await t.api.requestSignInCode({ email: "a@example.com" });
      assert.equal(!result.ok && result.error.code, "NOT_FOUND");
    });

    test("an existing account signs in with the emailed code and link", async () => {
      const t = await setup(kind, {
        emailCodeSignIn: { enabled: true, link: ({ verificationId, code }) => `https://app.example.com/code?v=${verificationId}&c=${code}` },
      });
      const { user } = await t.signedUpUser("me@example.com");

      const requested = await t.api.requestSignInCode({ email: "ME@example.com" });
      assert.ok(requested.ok);
      const email = t.email.sent.at(-1)!;
      assert.equal(email.to, "me@example.com");
      assert.match(email.text, new RegExp(`https://app\\.example\\.com/code\\?v=${requested.data.verification.verificationId}&c=\\d{6}`));

      const signedIn = await t.api.signInWithCode({ verificationId: requested.data.verification.verificationId, code: t.lastCode() });
      assert.ok(signedIn.ok);
      assert.equal(signedIn.data.user.id, user.id);
      assert.equal(signedIn.data.isNewUser, false);
    });

    test("unknown emails get the same answer and no email, unless sign-up is allowed", async () => {
      const closed = await setup(kind, { emailCodeSignIn: { enabled: true } });
      const unknown = await closed.api.requestSignInCode({ email: "nobody@example.com" });
      assert.ok(unknown.ok);
      assert.equal(closed.email.sent.length, 0);

      const created: string[] = [];
      const open = await setup(kind, {
        emailCodeSignIn: { enabled: true, allowSignUp: true },
        hooks: { onUserCreated: (u, { method }) => void created.push(`${u.email}:${method}`) },
      });
      const requested = await open.api.requestSignInCode({ email: "new@example.com", name: "New" });
      assert.ok(requested.ok);
      const signedIn = await open.api.signInWithCode({ verificationId: requested.data.verification.verificationId, code: open.lastCode() });
      assert.ok(signedIn.ok);
      assert.equal(signedIn.data.isNewUser, true);
      assert.equal(signedIn.data.user.emailVerified, true);
      assert.equal(signedIn.data.user.hasPassword, false);
      assert.deepEqual(signedIn.data.user.roles, ["user"]);
      assert.deepEqual(created, ["new@example.com:email-code"]);
    });

    test("an unverified sign-up is never signed in as is: its planted password stops working", async () => {
      const t = await setup(kind, { emailCodeSignIn: { enabled: true, allowSignUp: true } });
      const planted = await t.api.signUp({ email: "victim@example.com", password: "attacker password 1" });
      assert.ok(planted.ok);

      const requested = await t.api.requestSignInCode({ email: "victim@example.com" });
      assert.ok(requested.ok);
      const signedIn = await t.api.signInWithCode({ verificationId: requested.data.verification.verificationId, code: t.lastCode() });
      assert.ok(signedIn.ok);
      assert.notEqual(signedIn.data.user.id, planted.data.user.id);
      assert.equal((await t.api.signIn({ email: "victim@example.com", password: "attacker password 1" })).ok, false);
    });

    test("suspended accounts and wrong codes are refused", async () => {
      const t = await setup(kind, { emailCodeSignIn: { enabled: true } });
      const { user } = await t.signedUpUser("b@example.com");
      await t.auth.admin.banUser(user.id, { reason: "x" });

      const requested = await t.api.requestSignInCode({ email: "b@example.com" });
      assert.ok(requested.ok);
      const code = t.lastCode();
      const wrong = await t.api.signInWithCode({ verificationId: requested.data.verification.verificationId, code: code === "000000" ? "111111" : "000000" });
      assert.equal(!wrong.ok && wrong.error.code, "INVALID_CODE");
      const banned = await t.api.signInWithCode({ verificationId: requested.data.verification.verificationId, code });
      assert.equal(!banned.ok && banned.error.code, "ACCOUNT_SUSPENDED");
      void PASSWORD;
    });
  });
}

describe("S3 storage", () => {
  test("SigV4 header signing matches AWS's documented GET example", () => {
    const headers = signS3Request({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      headers: { range: "bytes=0-9" },
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      now: new Date("2013-05-24T00:00:00Z"),
    });
    assert.equal(
      headers.authorization,
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  test("presigned POST locks the key, size and type; the secret never leaves", async () => {
    const storage = s3Storage({ bucket: "pics", region: "us-east-1", accessKeyId: "AKID", secretAccessKey: "very-secret" });
    const ticket = await storage.createUpload({
      key: "rusauth/avatars/u1/abc",
      formats: ["png", "jpg"],
      maxBytes: 5_000_000,
      now: new Date("2026-01-01T00:00:00Z"),
      expiresAt: new Date("2026-01-01T00:15:00Z"),
    });

    assert.equal(ticket.url, "https://pics.s3.us-east-1.amazonaws.com");
    assert.equal(ticket.contentTypeField, "Content-Type");
    const policy = JSON.parse(Buffer.from(ticket.fields.policy!, "base64").toString()) as { expiration: string; conditions: unknown[] };
    assert.equal(policy.expiration, "2026-01-01T00:15:00.000Z");
    assert.deepEqual(policy.conditions.slice(0, 4), [
      { bucket: "pics" },
      { key: "rusauth/avatars/u1/abc" },
      ["content-length-range", 1, 5_000_000],
      ["starts-with", "$Content-Type", "image/"],
    ]);
    assert.match(ticket.fields["x-amz-signature"]!, /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(ticket).includes("very-secret"), false);
  });

  test("inspect reads the real format from the first bytes; R2-style endpoints work", async () => {
    const calls: string[] = [];
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(url)} ${new Headers(init?.headers).get("range") ?? ""}`);
      if (String(url).endsWith("missing")) return new Response("", { status: 404 });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return new Response(png, { status: 206, headers: { "content-range": "bytes 0-9/48213" } });
    }) as typeof fetch;

    const storage = s3Storage({
      bucket: "pics",
      region: "auto",
      accessKeyId: "a",
      secretAccessKey: "s",
      endpoint: "https://acct.r2.cloudflarestorage.com",
      publicUrl: "https://cdn.example.com/",
      fetch: fakeFetch,
    });

    assert.deepEqual(await storage.inspect("rusauth/avatars/u1/x"), {
      url: "https://cdn.example.com/rusauth/avatars/u1/x",
      format: "png",
      bytes: 48213,
    });
    assert.equal(await storage.inspect("missing"), null);
    await storage.delete("rusauth/avatars/u1/x");
    assert.deepEqual(calls, [
      "GET https://acct.r2.cloudflarestorage.com/pics/rusauth/avatars/u1/x bytes=0-31",
      "GET https://acct.r2.cloudflarestorage.com/pics/missing bytes=0-31",
      "DELETE https://acct.r2.cloudflarestorage.com/pics/rusauth/avatars/u1/x ",
    ]);
  });

  test("format sniffing", () => {
    assert.equal(sniffImageFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "jpg");
    assert.equal(sniffImageFormat(new TextEncoder().encode("GIF89a....")), "gif");
    assert.equal(sniffImageFormat(new TextEncoder().encode("RIFF....WEBPVP8 ")), "webp");
    assert.equal(sniffImageFormat(new TextEncoder().encode("<svg onload=alert(1)>")), null);
  });
});
