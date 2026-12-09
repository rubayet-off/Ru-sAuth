import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";

import { createAuth, scryptHasher } from "@rusauth/core";
import { memoryEmail } from "@rusauth/core/email";
import { createHandler } from "@rusauth/core/http";
import { memoryAdapter } from "@rusauth/core/memory";

import { toNodeHandler } from "../src/index.ts";

async function serve(trustProxy: boolean) {
  const email = memoryEmail();
  const auth = createAuth({
    secret: "node-secret-node-secret-node-secret-0001",
    database: memoryAdapter(),
    email: { adapter: email, appName: "Node" },
    password: { hasher: scryptHasher({ logN: 10 }) },
    rateLimit: false,
  });
  const handler = toNodeHandler(createHandler(auth), { trustProxy });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth`;

  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.9" },
      body: JSON.stringify(body),
    });

  async function sessionIp(): Promise<string | null> {
    const signUp = (await (await post("/sign-up", { email: "ip@example.com", password: "a long enough password" })).json()) as any;
    const code = /\b(\d{6})\b/.exec(email.sent.at(-1)!.text)![1];
    const verified = await post("/verify-email", { verificationId: signUp.data.verification.verificationId, code });
    return ((await verified.json()) as any).data.session.ipAddress;
  }

  return {
    sessionIp,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

describe("Node adapter: client IP", () => {
  test("by default X-Forwarded-For is ignored (it can be faked)", async () => {
    const s = await serve(false);
    assert.equal(await s.sessionIp(), "127.0.0.1");
    s.close();
  });

  test("with trustProxy the forwarded address is used", async () => {
    const s = await serve(true);
    assert.equal(await s.sessionIp(), "198.51.100.9");
    s.close();
  });
});
