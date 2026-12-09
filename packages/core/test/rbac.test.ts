import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { createAuth } from "../src/auth.ts";
import { RusAuthConfigError } from "../src/errors.ts";
import { memoryAdapter } from "../src/adapters/memory.ts";
import { memoryEmail } from "../src/email/index.ts";
import { canManageRole, permissionsAllow } from "../src/rbac.ts";
import { adapterKinds, closePool, PASSWORD, SECRET, setup } from "./helpers.ts";

after(closePool);

/** A multi-vendor shop. */
const SHOP_ROLES = {
  customer: ["order:create", "review:create"],
  seller: ["product:*", "order:view-own"],
  // Can manage customers, but must not be able to create sellers or admins.
  moderator: ["users:read", "roles:assign", "review:delete", "order:create", "review:create"],
  admin: ["*"],
};

async function shop(kind: Parameters<typeof setup>[0]) {
  const t = await setup(kind, { roles: SHOP_ROLES, defaultRole: "customer" });

  async function member(email: string, ...roles: string[]) {
    const { user, token } = await t.signedUpUser(email);
    for (const role of roles) {
      const result = await t.auth.admin.assignRole(user.id, role);
      assert.ok(result.ok, `assign ${role}`);
    }
    t.clock.advance(1); // distinct createdAt for ordering tests
    return { id: user.id, token };
  }

  return { ...t, member };
}

for (const kind of adapterKinds()) {
  describe(`roles: defaults (${kind})`, () => {
    test("with no config, new users are 'user' and admin has everything", async () => {
      const t = await setup(kind);
      const { user, token } = await t.signedUpUser("d@example.com");
      assert.deepEqual(user.roles, ["user"]);
      assert.deepEqual(user.permissions, []);

      const promoted = await t.auth.admin.assignRole(user.id, "admin");
      assert.ok(promoted.ok);
      assert.deepEqual(promoted.data.user.roles, ["admin", "user"]);
      assert.deepEqual(promoted.data.user.permissions, ["*"]);

      const session = await t.api.getSession(token);
      assert.ok(session.ok);
      assert.deepEqual(session.data.user.roles, ["admin", "user"]);
    });
  });

  describe(`roles: multi-vendor shop (${kind})`, () => {
    test("sign-up gives the default role and its permissions", async () => {
      const t = await shop(kind);
      const { token } = await t.member("buyer@example.com");
      const session = await t.api.getSession(token);

      assert.ok(session.ok);
      assert.deepEqual(session.data.user.roles, ["customer"]);
      assert.deepEqual(session.data.user.permissions, ["order:create", "review:create"]);
    });

    test("authorize: allowed, denied and signed out", async () => {
      const t = await shop(kind);
      const { token } = await t.member("buyer@example.com");

      assert.ok((await t.api.authorize(token, { permission: "order:create" })).ok);

      const denied = await t.api.authorize(token, { permission: "product:create" });
      assert.ok(!denied.ok);
      assert.equal(denied.error.code, "PERMISSION_DENIED");
      assert.equal(denied.error.status, 403);

      const anyOf = await t.api.authorize(token, { role: ["seller", "customer"] });
      assert.ok(anyOf.ok);

      const allOf = await t.api.authorize(token, { permission: ["order:create", "product:create"] });
      assert.ok(!allOf.ok);

      const out = await t.api.authorize("not-a-session-token-at-all-0000000000000", { role: "customer" });
      assert.ok(!out.ok && out.error.code === "UNAUTHORIZED");
    });

    test("a new role takes effect immediately on existing sessions, and so does removing it", async () => {
      const t = await shop(kind);
      const owner = await t.member("owner@example.com", "admin");
      const vendor = await t.member("vendor@example.com");

      assert.ok(!(await t.api.authorize(vendor.token, { permission: "product:create" })).ok);

      const made = await t.api.assignRole(owner.token, { userId: vendor.id, role: "seller" });
      assert.ok(made.ok);
      assert.deepEqual(made.data.user.roles, ["customer", "seller"]);

      // Same session, no sign-in again: "product:*" covers product:create.
      assert.ok((await t.api.authorize(vendor.token, { permission: "product:create" })).ok);
      assert.ok((await t.api.authorize(vendor.token, { role: "seller" })).ok);

      const removed = await t.api.removeRole(owner.token, { userId: vendor.id, role: "seller" });
      assert.ok(removed.ok);
      assert.ok(!(await t.api.authorize(vendor.token, { permission: "product:create" })).ok);
    });

    test("customers cannot hand out roles", async () => {
      const t = await shop(kind);
      const buyer = await t.member("buyer@example.com");

      const attempt = await t.api.assignRole(buyer.token, { userId: buyer.id, role: "admin" });
      assert.ok(!attempt.ok && attempt.error.code === "PERMISSION_DENIED");
    });

    test("no escalation: a moderator can manage customers but not create sellers or admins", async () => {
      const t = await shop(kind);
      const owner = await t.member("owner@example.com", "admin");
      const mod = await t.member("mod@example.com", "moderator");
      const someone = await t.member("someone@example.com");

      const removeCustomer = await t.api.removeRole(mod.token, { userId: someone.id, role: "customer" });
      assert.ok(removeCustomer.ok);
      const giveBack = await t.api.assignRole(mod.token, { userId: someone.id, role: "customer" });
      assert.ok(giveBack.ok);

      for (const role of ["seller", "admin", "moderator"]) {
        const result = await t.api.assignRole(mod.token, { userId: someone.id, role });
        assert.ok(!result.ok, `moderator must not give ${role}`);
        assert.equal(result.error.code, "PERMISSION_DENIED");
      }

      const selfPromote = await t.api.assignRole(mod.token, { userId: mod.id, role: "admin" });
      assert.ok(!selfPromote.ok);

      const demoteOwner = await t.api.removeRole(mod.token, { userId: owner.id, role: "admin" });
      assert.ok(!demoteOwner.ok && demoteOwner.error.code === "PERMISSION_DENIED");
    });

    test("invalid role and unknown user", async () => {
      const t = await shop(kind);
      const owner = await t.member("owner@example.com", "admin");

      const badRole = await t.api.assignRole(owner.token, { userId: owner.id, role: "superuser" });
      assert.ok(!badRole.ok && badRole.error.code === "INVALID_ROLE");

      const nobody = await t.api.assignRole(owner.token, { userId: "no-such-user", role: "seller" });
      assert.ok(!nobody.ok && nobody.error.code === "USER_NOT_FOUND");
    });

    test("the last admin cannot lose the role", async () => {
      const t = await shop(kind);
      const owner = await t.member("owner@example.com", "admin");

      const alone = await t.api.removeRole(owner.token, { userId: owner.id, role: "admin" });
      assert.ok(!alone.ok);
      assert.equal(alone.error.code, "LAST_ADMIN");

      const second = await t.member("second@example.com", "admin");
      const now = await t.api.removeRole(second.token, { userId: owner.id, role: "admin" });
      assert.ok(now.ok);

      // Trusted server code can override deliberately.
      const forced = await t.auth.admin.removeRole(second.id, "admin", { allowRemovingLastHolder: true });
      assert.ok(forced.ok);
    });

    test("two admins removing each other at once leaves one admin", async () => {
      const t = await shop(kind);
      const a = await t.member("a@example.com", "admin");
      const b = await t.member("b@example.com", "admin");

      const [ab, ba] = await Promise.all([
        t.api.removeRole(a.token, { userId: b.id, role: "admin" }),
        t.api.removeRole(b.token, { userId: a.id, role: "admin" }),
      ]);

      const admins = await t.auth.admin.listUsers({ role: "admin" });
      assert.ok(admins.ok);
      assert.equal(admins.data.users.length, 1, `exactly one admin left (results: ${ab.ok}, ${ba.ok})`);
    });

    test("roles removed from the config stop counting", async () => {
      const t = await shop(kind);
      const vendor = await t.member("vendor@example.com", "seller");

      const smaller = createAuth({
        secret: SECRET,
        database: t.db,
        email: { adapter: memoryEmail(), appName: "x" },
        roles: { customer: ["order:create"], admin: ["*"] },
        defaultRole: "customer",
        now: t.clock.now,
      });

      const session = await smaller.api.getSession(vendor.token);
      assert.ok(session.ok);
      assert.deepEqual(session.data.user.roles, ["customer"]);
      assert.ok(!(await smaller.api.authorize(vendor.token, { permission: "product:create" })).ok);
    });
  });

  describe(`roles: user list (${kind})`, () => {
    test("needs users:read", async () => {
      const t = await shop(kind);
      const buyer = await t.member("buyer@example.com");
      const result = await t.api.listUsers(buyer.token);
      assert.ok(!result.ok && result.error.code === "PERMISSION_DENIED");
    });

    test("pages newest first, filters by role and search (wildcards are literal)", async () => {
      const t = await shop(kind);
      const owner = await t.member("owner@example.com", "admin");
      await t.member("s1@example.com", "seller");
      await t.member("s2@example.com", "seller");
      await t.member("c1@example.com");

      const page1 = await t.api.listUsers(owner.token, { limit: 2 });
      assert.ok(page1.ok);
      assert.deepEqual(page1.data.users.map((u) => u.email), ["c1@example.com", "s2@example.com"]);
      assert.ok(page1.data.nextCursor);

      const page2 = await t.api.listUsers(owner.token, { limit: 2, cursor: page1.data.nextCursor });
      assert.ok(page2.ok);
      assert.deepEqual(page2.data.users.map((u) => u.email), ["s1@example.com", "owner@example.com"]);
      assert.equal(page2.data.nextCursor, null);

      const sellers = await t.api.listUsers(owner.token, { role: "seller" });
      assert.ok(sellers.ok);
      assert.deepEqual(sellers.data.users.map((u) => u.email).sort(), ["s1@example.com", "s2@example.com"]);

      const search = await t.api.listUsers(owner.token, { search: "S1@" });
      assert.ok(search.ok);
      assert.deepEqual(search.data.users.map((u) => u.email), ["s1@example.com"]);

      const wildcard = await t.api.listUsers(owner.token, { search: "%" });
      assert.ok(wildcard.ok);
      assert.equal(wildcard.data.users.length, 0, "% is searched literally");

      const bad = await t.api.listUsers(owner.token, { cursor: "not a cursor!" });
      assert.ok(!bad.ok && bad.error.code === "INVALID_INPUT");

      const badRole = await t.api.listUsers(owner.token, { role: "nope" });
      assert.ok(!badRole.ok && badRole.error.code === "INVALID_ROLE");
    });

    test("unverified sign-ups are hidden unless asked for", async () => {
      const t = await shop(kind);
      const owner = await t.member("owner@example.com", "admin");
      await t.api.signUp({ email: "pending@example.com", password: PASSWORD });

      const visible = await t.api.listUsers(owner.token);
      assert.ok(visible.ok);
      assert.equal(visible.data.users.some((u) => u.email === "pending@example.com"), false);

      const all = await t.api.listUsers(owner.token, { includeUnverified: true });
      assert.ok(all.ok);
      assert.ok(all.data.users.some((u) => u.email === "pending@example.com"));

      const one = await t.api.getUser(owner.token, { userId: owner.id });
      assert.ok(one.ok && one.data.user.email === "owner@example.com");
    });
  });
}

describe("roles: configuration and rules", () => {
  const base = {
    secret: SECRET,
    database: memoryAdapter(),
    email: { adapter: memoryEmail(), appName: "x" },
  };

  test("invalid role names, permissions and default roles are refused", () => {
    assert.throws(() => createAuth({ ...base, roles: { Admin: ["*"] } }), RusAuthConfigError);
    assert.throws(() => createAuth({ ...base, roles: { admin: ["product create"] } }), RusAuthConfigError);
    assert.throws(() => createAuth({ ...base, roles: { admin: ["*"] }, defaultRole: "customer" }), RusAuthConfigError);
    assert.doesNotThrow(() => createAuth({ ...base, roles: SHOP_ROLES, defaultRole: "customer" }));
  });

  test("wildcards", () => {
    assert.ok(permissionsAllow(["*"], "anything:at-all"));
    assert.ok(permissionsAllow(["product:*"], "product:create"));
    assert.ok(permissionsAllow(["product:*"], "product:image:upload"));
    assert.ok(permissionsAllow(["product:*"], "product:*"));
    assert.equal(permissionsAllow(["product:*"], "productx:create"), false);
    assert.equal(permissionsAllow(["product:*"], "*"), false);
    assert.equal(permissionsAllow(["product:create"], "product:*"), false);
  });

  test("you can only manage roles you fully cover", () => {
    assert.ok(canManageRole(["*"], ["*"]));
    assert.ok(canManageRole(["product:*", "order:view-own"], SHOP_ROLES.seller));
    assert.equal(canManageRole(SHOP_ROLES.moderator, SHOP_ROLES.seller), false);
    assert.equal(canManageRole(SHOP_ROLES.moderator, SHOP_ROLES.admin), false);
    assert.ok(canManageRole(SHOP_ROLES.moderator, SHOP_ROLES.customer));
  });
});
