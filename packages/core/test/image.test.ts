import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { createAuth, type ImageConfig } from "../src/auth.ts";
import { memoryAdapter } from "../src/adapters/memory.ts";
import { memoryEmail } from "../src/email/index.ts";
import { RusAuthConfigError } from "../src/errors.ts";
import { createHandler } from "../src/http/index.ts";
import { cloudinarySignature, cloudinaryStorage, memoryStorage } from "../src/storage/index.ts";
import { adapterKinds, closePool, SECRET, setup } from "./helpers.ts";

after(closePool);

async function imageSetup(kind: Parameters<typeof setup>[0], image: Partial<ImageConfig> = {}, extra = {}) {
  const storage = memoryStorage();
  const t = await setup(kind, { image: { storage, ...image }, ...extra });

  /** Ticket → "browser uploads" the file → setImage. */
  async function upload(token: string, file: { format: string; bytes: number } = { format: "png", bytes: 50_000 }) {
    const ticket = await t.api.createImageUpload(token);
    assert.ok(ticket.ok);
    const key = storage.tickets.at(-1)!.key;
    storage.put(key, file);
    return { key, uploadId: ticket.data.uploadId, result: await t.api.setImage(token, { uploadId: ticket.data.uploadId }) };
  }

  return { ...t, storage, upload };
}

for (const kind of adapterKinds()) {
  describe(`profile image (${kind})`, () => {
    test("upload, check with storage, set; the storage key is never exposed", async () => {
      const t = await imageSetup(kind);
      const { user, token } = await t.signedUpUser();

      const ticket = await t.api.createImageUpload(token);
      assert.ok(ticket.ok);
      assert.deepEqual(ticket.data.formats, ["png", "jpg"]);
      assert.equal(ticket.data.maxBytes, 5 * 1024 * 1024);
      assert.deepEqual(t.storage.tickets[0]!.formats, ["png", "jpg"], "storage is told to refuse other formats");
      assert.match(t.storage.tickets[0]!.key, new RegExp(`^rusauth/avatars/${user.id}/[A-Za-z0-9_-]{16}$`));

      t.storage.put(t.storage.tickets[0]!.key, { format: "png", bytes: 1234 });
      const set = await t.api.setImage(token, { uploadId: ticket.data.uploadId });
      assert.ok(set.ok);
      assert.match(set.data.user.image!, /^https:\/\/files\.example\.com\/rusauth\/avatars\//);
      assert.equal("imageKey" in set.data.user, false);

      const again = await t.api.setImage(token, { uploadId: ticket.data.uploadId });
      assert.ok(again.ok, "confirming twice is harmless");
    });

    test("jpeg counts as jpg; other formats and large files are refused and deleted", async () => {
      const t = await imageSetup(kind, { maxBytes: 100_000 });
      const { token } = await t.signedUpUser();

      assert.ok((await t.upload(token, { format: "jpeg", bytes: 2000 })).result.ok);

      const webp = await t.upload(token, { format: "webp", bytes: 2000 });
      assert.equal(!webp.result.ok && webp.result.error.code, "INVALID_IMAGE");
      assert.equal(!webp.result.ok && webp.result.error.details?.reason, "format");
      assert.equal(t.storage.files.has(webp.key), false);

      const big = await t.upload(token, { format: "png", bytes: 100_001 });
      assert.equal(!big.result.ok && big.result.error.details?.reason, "size");
      assert.equal(t.storage.files.has(big.key), false);
    });

    test("a missing file, someone else's upload, a tampered or expired id are refused", async () => {
      const t = await imageSetup(kind);
      const alice = await t.signedUpUser("alice@example.com");
      const bob = await t.signedUpUser("bob@example.com");

      const ticket = await t.api.createImageUpload(alice.token);
      assert.ok(ticket.ok);
      const reason = async (token: string, uploadId: unknown) => {
        const r = await t.api.setImage(token, { uploadId });
        return !r.ok ? `${r.error.code}:${String(r.error.details?.reason)}` : "ok";
      };

      assert.equal(await reason(alice.token, ticket.data.uploadId), "INVALID_IMAGE:missing");
      t.storage.put(t.storage.tickets[0]!.key, { format: "png", bytes: 10 });

      assert.equal(await reason(bob.token, ticket.data.uploadId), "INVALID_IMAGE:invalid");
      assert.equal(await reason(alice.token, ticket.data.uploadId.slice(0, -2) + "AA"), "INVALID_IMAGE:invalid");
      assert.equal(await reason(alice.token, 42), "INVALID_IMAGE:invalid");

      t.clock.advance(901);
      assert.equal(await reason(alice.token, ticket.data.uploadId), "INVALID_IMAGE:expired");
    });

    test("a new image deletes the old one; remove deletes it too", async () => {
      const t = await imageSetup(kind);
      const { token } = await t.signedUpUser();

      const first = await t.upload(token);
      const second = await t.upload(token);
      assert.ok(second.result.ok);
      assert.equal(t.storage.files.has(first.key), false);
      assert.equal(t.storage.files.has(second.key), true);

      const removed = await t.api.removeImage(token);
      assert.ok(removed.ok);
      assert.equal(removed.data.user.image, null);
      assert.equal(t.storage.files.size, 0);
    });

    test("deleting the account deletes the photo first; if that fails, the account stays", async () => {
      const t = await imageSetup(kind, {}, { account: { deleteAccount: { confirmWith: "none" } } });
      const { user, token } = await t.signedUpUser();
      const { key } = await t.upload(token);

      t.storage.failNext();
      const failed = await t.api.deleteAccount(token);
      assert.equal(!failed.ok && failed.error.code, "STORAGE_ERROR");
      assert.ok(await t.db.findUserById(user.id));
      assert.ok(t.storage.files.has(key));

      assert.ok((await t.api.deleteAccount(token)).ok);
      assert.equal(t.storage.files.has(key), false);
      assert.equal(await t.db.findUserById(user.id), null);
    });

    test("storage outages give STORAGE_ERROR and change nothing", async () => {
      const t = await imageSetup(kind);
      const { token } = await t.signedUpUser();

      t.storage.failNext();
      const ticket = await t.api.createImageUpload(token);
      assert.equal(!ticket.ok && ticket.error.code, "STORAGE_ERROR");

      const next = await t.api.createImageUpload(token);
      assert.ok(next.ok);
      t.storage.put(t.storage.tickets.at(-1)!.key, { format: "png", bytes: 10 });
      t.storage.failNext();
      const set = await t.api.setImage(token, { uploadId: next.data.uploadId });
      assert.equal(!set.ok && set.error.code, "STORAGE_ERROR");
      const session = await t.api.getSession(token);
      assert.equal(session.ok && session.data.user.image, null);
    });

    test("an outside URL set by trusted code replaces a stored image", async () => {
      const t = await imageSetup(kind);
      const { user, token } = await t.signedUpUser();
      const { key } = await t.upload(token);

      const updated = await t.auth.admin.updateUser(user.id, { image: "https://example.com/me.png" });
      assert.ok(updated.ok);
      assert.equal(updated.data.user.image, "https://example.com/me.png");
      assert.equal(t.storage.files.has(key), false);
    });

    test("without image config the calls say so", async () => {
      const t = await setup(kind);
      const { token } = await t.signedUpUser();
      const result = await t.api.createImageUpload(token);
      assert.equal(!result.ok && result.error.code, "INVALID_INPUT");
      assert.ok((await t.api.removeImage(token)).ok);
    });
  });
}

describe("profile image: configuration and HTTP", () => {
  const base = { secret: SECRET, database: memoryAdapter(), email: { adapter: memoryEmail(), appName: "X" } };

  test("bad config is refused at startup", () => {
    const storage = memoryStorage();
    assert.throws(() => createAuth({ ...base, image: { storage, formats: [] } }), RusAuthConfigError);
    assert.throws(() => createAuth({ ...base, image: { storage, formats: ["exe" as "png"] } }), RusAuthConfigError);
    assert.throws(() => createAuth({ ...base, image: { storage, maxBytes: 10 } }), RusAuthConfigError);
    assert.throws(() => createAuth({ ...base, image: { storage, folder: "../x" } }), RusAuthConfigError);
  });

  test("routes: ticket, set, remove", async () => {
    const t = await imageSetup("memory");
    const handler = createHandler(t.auth);
    const { token } = await t.signedUpUser();
    const post = async (path: string, body: unknown = {}) => {
      const response = await handler.handle(
        new Request(`https://app.example.com/api/auth${path}`, {
          method: "POST",
          headers: {
            origin: "https://app.example.com",
            "content-type": "application/json",
            cookie: `__Host-rusauth.session=${token}`,
          },
          body: JSON.stringify(body),
        }),
      );
      return { status: response.status, json: (await response.json()) as { data?: any; error?: any } };
    };

    const ticket = await post("/account/image/upload");
    assert.equal(ticket.status, 200);
    assert.equal(ticket.json.data.upload.fileField, "file");

    t.storage.put(t.storage.tickets.at(-1)!.key, { format: "png", bytes: 10 });
    const set = await post("/account/image", { uploadId: ticket.json.data.uploadId });
    assert.equal(set.status, 200);
    assert.ok(set.json.data.user.image);

    const removed = await post("/account/image/remove");
    assert.equal(removed.json.data.user.image, null);
  });
});

describe("cloudinary storage", () => {
  test("signature matches Cloudinary's documented example", () => {
    assert.equal(
      cloudinarySignature(
        { eager: "w_400,h_300,c_pad|w_260,h_200,c_crop", public_id: "sample_image", timestamp: "1315060510", api_key: "x", file: "y" },
        "abcd",
      ),
      "bfd09f95f331f558cbd1320e67aa8d488770583e",
    );
  });

  test("upload ticket is signed, limited to the formats, never contains the secret", async () => {
    const storage = cloudinaryStorage({ cloudName: "demo", apiKey: "key123", apiSecret: "shh-secret", transformation: "c_limit,w_1024" });
    const ticket = await storage.createUpload({
      key: "rusauth/avatars/u1/abc",
      formats: ["png", "jpg"],
      maxBytes: 1_000_000,
      now: new Date("2026-01-01T00:00:00Z"),
      expiresAt: new Date("2026-01-01T00:15:00Z"),
    });

    assert.equal(ticket.url, "https://api.cloudinary.com/v1_1/demo/image/upload");
    assert.equal(ticket.fields.allowed_formats, "png,jpg");
    assert.equal(ticket.fields.public_id, "rusauth/avatars/u1/abc");
    assert.equal(ticket.fields.overwrite, "false");
    assert.equal(ticket.fields.timestamp, "1767225600");
    assert.equal(ticket.fields.api_key, "key123");
    const { signature, api_key: _k, ...signed } = ticket.fields;
    assert.equal(signature, cloudinarySignature(signed, "shh-secret"));
    assert.equal(JSON.stringify(ticket).includes("shh-secret"), false);
  });

  test("inspect and delete call the right endpoints", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const replies: Response[] = [
      new Response(JSON.stringify({ secure_url: "https://res.cloudinary.com/demo/a.png", format: "png", bytes: 99, width: 10, height: 20 })),
      new Response("{}", { status: 404 }),
      new Response(JSON.stringify({ result: "ok" })),
      new Response(JSON.stringify({ result: "not found" })),
      new Response(JSON.stringify({ result: "error" })),
    ];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), ...(init ? { init } : {}) });
      return replies.shift()!;
    }) as typeof fetch;

    const storage = cloudinaryStorage({ cloudName: "demo", apiKey: "k", apiSecret: "s", fetch: fakeFetch });

    assert.deepEqual(await storage.inspect("rusauth/avatars/u1/a b"), {
      url: "https://res.cloudinary.com/demo/a.png",
      format: "png",
      bytes: 99,
      width: 10,
      height: 20,
    });
    assert.equal(calls[0]!.url, "https://api.cloudinary.com/v1_1/demo/resources/image/upload/rusauth/avatars/u1/a%20b");
    assert.equal(new Headers(calls[0]!.init?.headers).get("authorization"), `Basic ${Buffer.from("k:s").toString("base64")}`);

    assert.equal(await storage.inspect("missing"), null);

    await storage.delete("rusauth/avatars/u1/a");
    const form = new URLSearchParams(String(calls[2]!.init?.body));
    assert.equal(calls[2]!.url, "https://api.cloudinary.com/v1_1/demo/image/destroy");
    assert.equal(form.get("public_id"), "rusauth/avatars/u1/a");
    assert.equal(form.get("invalidate"), "true");
    assert.equal(
      form.get("signature"),
      cloudinarySignature({ public_id: form.get("public_id")!, timestamp: form.get("timestamp")!, invalidate: "true" }, "s"),
    );

    await storage.delete("already-gone");
    await assert.rejects(storage.delete("x"));
  });
});
