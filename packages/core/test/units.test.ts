import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { memoryAdapter } from "../src/adapters/memory.ts";
import { createAuth } from "../src/auth.ts";
import { createKeyRing, randomOtp } from "../src/crypto.ts";
import { defaultCodeTemplate, memoryEmail } from "../src/email/index.ts";
import { RusAuthConfigError } from "../src/errors.ts";
import { checkPassword, createPasswordService, scryptHasher } from "../src/password.ts";
import { isValidEmail, maskEmail } from "../src/validation.ts";
import { makeClock, PASSWORD, SECRET, setup } from "./helpers.ts";

describe("configuration", () => {
  test("refuses a missing or short secret", () => {
    assert.throws(() => createKeyRing(""), RusAuthConfigError);
    assert.throws(() => createKeyRing("too-short"), RusAuthConfigError);
    assert.doesNotThrow(() => createKeyRing(SECRET));
  });

  test("refuses a missing database or email adapter", () => {
    assert.throws(
      () => createAuth({ secret: SECRET, database: undefined as never, email: { adapter: memoryEmail(), appName: "x" } }),
      RusAuthConfigError,
    );
    assert.throws(
      () => createAuth({ secret: SECRET, database: memoryAdapter(), email: { adapter: undefined as never, appName: "x" } }),
      RusAuthConfigError,
    );
  });
});

describe("crypto", () => {
  test("keys differ per purpose and per secret", () => {
    const ring = createKeyRing(SECRET);
    assert.notDeepEqual(ring.current("otp"), ring.current("rate-limit"));
    assert.notDeepEqual(createKeyRing(`${SECRET}x`).current("otp"), ring.current("otp"));
  });

  test("OTP digits are roughly uniform", () => {
    const counts = new Array(10).fill(0) as number[];
    for (let i = 0; i < 2000; i += 1) for (const d of randomOtp(6)) counts[Number(d)]! += 1;
    for (const c of counts) assert.ok(c > 1000 && c < 1400, `digit count ${c}`);
  });

  test("codes issued before a secret rotation still verify", async () => {
    const OLD = SECRET;
    const NEW = "rotated-secret-rotated-secret-rotated-0002";
    const clock = makeClock();
    const db = memoryAdapter({ now: clock.now });
    const email = memoryEmail();
    const base = {
      database: db,
      email: { adapter: email, appName: "T" },
      password: { hasher: scryptHasher({ logN: 10 }) },
      rateLimit: false as const,
      now: clock.now,
    };

    const before = createAuth({ ...base, secret: OLD });
    const signUp = await before.api.signUp({ email: "k@example.com", password: PASSWORD });
    assert.ok(signUp.ok);
    const code = /\b(\d{6})\b/.exec(email.sent.at(-1)!.text)![1]!;

    const afterRotation = createAuth({ ...base, secret: [NEW, OLD] });
    const verified = await afterRotation.api.verifyEmail({ verificationId: signUp.data.verification.verificationId, code });
    assert.ok(verified.ok);
  });
});

describe("passwords", () => {
  test("scrypt hashes verify, use unique salts, and reject the wrong password", async () => {
    const hasher = scryptHasher({ logN: 10 });
    const a = await hasher.hash(PASSWORD);
    const b = await hasher.hash(PASSWORD);
    assert.notEqual(a, b);
    assert.ok(await hasher.verify(a, PASSWORD));
    assert.equal(await hasher.verify(a, "wrong"), false);
    assert.equal(await hasher.verify("garbage", PASSWORD), false);
  });

  test("weaker parameters are flagged for re-hashing", async () => {
    const old = await scryptHasher({ logN: 10 }).hash(PASSWORD);
    assert.equal(scryptHasher({ logN: 11 }).needsRehash!(old), true);
    assert.equal(scryptHasher({ logN: 10 }).needsRehash!(old), false);
  });

  test("tampered cost parameters are refused (no CPU exhaustion)", async () => {
    const hasher = scryptHasher({ logN: 10 });
    const hash = await hasher.hash(PASSWORD);
    const tampered = hash.replace("ln=10", "ln=30");
    assert.equal(await hasher.verify(tampered, PASSWORD), false);
  });

  test("a legacy hash (e.g. bcrypt from the old app) verifies once and is re-hashed", async () => {
    const clock = makeClock();
    const db = memoryAdapter({ now: clock.now });
    const auth = createAuth({
      secret: SECRET,
      database: db,
      email: { adapter: memoryEmail(), appName: "T" },
      password: {
        hasher: scryptHasher({ logN: 10 }),
        legacyVerify: async (hash, password) => hash === `$2b$legacy$${password}`,
      },
      rateLimit: false,
      now: clock.now,
    });

    await db.createUser({ id: "old", email: "old@example.com", emailVerified: true, name: null, passwordHash: `$2b$legacy$${PASSWORD}` });

    assert.ok((await auth.api.signIn({ email: "old@example.com", password: PASSWORD })).ok);
    const migrated = await db.findUserById("old");
    assert.ok(migrated?.passwordHash?.startsWith("$scrypt$"));
    assert.ok((await auth.api.signIn({ email: "old@example.com", password: PASSWORD })).ok);
  });

  test("unknown users still cost one hash (timing)", async () => {
    let calls = 0;
    const inner = scryptHasher({ logN: 10 });
    const counting = { ...inner, verify: async (h: string, p: string) => { calls += 1; return inner.verify(h, p); } };
    const service = createPasswordService(counting);
    const result = await service.verify(null, PASSWORD);
    assert.equal(result.valid, false);
    assert.equal(calls, 1);
  });
});

describe("validation and email", () => {
  test("email validation", () => {
    for (const ok of ["a@b.co", "first.last+tag@example.co.uk"]) assert.ok(isValidEmail(ok), ok);
    for (const bad of ["", "a@b", "a b@c.co", "@b.co", "a@@b.co", `${"a".repeat(250)}@b.co`, "a@b.co\n"]) {
      assert.equal(isValidEmail(bad), false, JSON.stringify(bad));
    }
  });

  test("maskEmail hides most of the local part", () => {
    assert.equal(maskEmail("rubayet@example.com"), "ru•••••@example.com");
    assert.equal(maskEmail("a@example.com"), "a•@example.com");
  });

  test("the default template escapes the app name", () => {
    const mail = defaultCodeTemplate({
      appName: `<script>alert(1)</script>`,
      code: "123456",
      purpose: "email-verification",
      expiresInMinutes: 10,
      to: "x@example.com",
    });
    assert.equal(mail.html.includes("<script>"), false);
    assert.ok(mail.html.includes("&lt;script&gt;"));
    assert.ok(mail.text.includes("123456"));
  });
});

describe("schema", () => {
  test("migrations/*.sql match the migrations in code", async () => {
    const { readFileSync } = await import("node:fs");
    const { MIGRATIONS } = await import("../src/adapters/postgres.ts");
    for (const m of MIGRATIONS) {
      const file = readFileSync(new URL(`../migrations/${String(m.version).padStart(4, "0")}_${m.name}.sql`, import.meta.url), "utf8");
      assert.ok(file.endsWith(m.sql.trimStart()), `migration ${m.version} file is out of date`);
    }
  });
});

describe("argon2id (runs when @node-rs/argon2 is installed)", () => {
  test("hash, verify and rehash check", async (t) => {
    try {
      await import("@node-rs/argon2" as string);
    } catch {
      t.skip("@node-rs/argon2 is not installed");
      return;
    }

    const { argon2idHasher } = await import("../src/password.ts");
    const hasher = argon2idHasher();
    const hash = await hasher.hash(PASSWORD);

    assert.ok(hash.startsWith("$argon2id$v=19$m=19456,t=2,p=1$"));
    assert.ok(await hasher.verify(hash, PASSWORD));
    assert.equal(await hasher.verify(hash, "wrong password"), false);
    assert.equal(hasher.needsRehash!(hash), false);
    assert.equal(argon2idHasher({ memoryCost: 65536 }).needsRehash!(hash), true);
  });
});

describe("portability", () => {
  test("server packages use no DOM-only types (they must type-check with @types/node alone)", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    // fileURLToPath handles Windows drive letters and spaces (%20) correctly.
    const roots = ["../src", "../test", "../../express/src", "../../express/test", "../../next/src"].map((p) =>
      fileURLToPath(new URL(p, import.meta.url)),
    );
    const banned = /\b(BodyInit|HeadersInit|RequestInfo|ResponseInit|BufferSource|ArrayBufferView)\b/;
    const offenders: string[] = [];

    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith(".ts") && !path.endsWith("units.test.ts") && banned.test(readFileSync(path, "utf8"))) {
          offenders.push(path);
        }
      }
    };
    roots.forEach(walk);

    assert.deepEqual(offenders, []);
  });
});

describe("password policy: required characters", () => {
  const policy = { minLength: 8, maxLength: 128, require: { letter: true, number: true, symbol: true } };
  const check = (password: string) => checkPassword(password, policy, { email: "a@example.com" });

  test("letter, number and symbol are each required", async () => {
    assert.deepEqual(await check("abcdefgh"), ["missing_number", "missing_symbol"]);
    assert.deepEqual(await check("12345678"), ["missing_letter", "missing_symbol"]);
    assert.deepEqual(await check("abcd1234"), ["missing_symbol"]);
    assert.deepEqual(await check("abc 1234"), ["missing_symbol"], "a space is not a symbol");
    assert.deepEqual(await check("abc@1234"), []);
    assert.deepEqual(await check("পাসওয়ার্ড1!"), [], "letters from any alphabet count");
    assert.deepEqual(await check("ab@12"), ["min_length:8"]);
  });

  test("upper and lower case can be required too", async () => {
    const strict = { ...policy, require: { lowercase: true, uppercase: true } };
    assert.deepEqual(await checkPassword("abcdefgh", strict, { email: "" }), ["missing_uppercase"]);
    assert.deepEqual(await checkPassword("ABCDEFGH", strict, { email: "" }), ["missing_lowercase"]);
    assert.deepEqual(await checkPassword("AbcdefgH", strict, { email: "" }), []);
  });

  test("sign-up reports which rules failed; too-short minimums are refused", async () => {
    const t = await setup("memory", { password: { hasher: scryptHasher({ logN: 10 }), policy } });
    const weak = await t.api.signUp({ email: "p@example.com", password: "abcdefgh" });
    assert.equal(!weak.ok && weak.error.code, "WEAK_PASSWORD");
    assert.deepEqual(!weak.ok && weak.error.details, { problems: ["missing_number", "missing_symbol"] });
    assert.ok((await t.api.signUp({ email: "p@example.com", password: "abcd#123" })).ok);

    assert.throws(
      () => createAuth({ secret: SECRET, database: memoryAdapter(), email: { adapter: memoryEmail(), appName: "X" }, password: { policy: { minLength: 6 } } }),
      RusAuthConfigError,
    );
  });
});
