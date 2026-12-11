import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { createAuth } from "../src/auth.ts";
import { memoryAdapter } from "../src/adapters/memory.ts";
import { memoryEmail } from "../src/email/index.ts";
import { RusAuthConfigError } from "../src/errors.ts";
import { createHandler } from "../src/http/index.ts";
import { adapterKinds, closePool, PASSWORD, SECRET, setup } from "./helpers.ts";

after(closePool);

/** A marketplace: sellers open shops; each shop has its own team. */
const CONFIG = {
  roles: { customer: [], seller: ["shop:create"], support: ["organizations:manage"], admin: ["*"] },
  defaultRole: "customer",
  organizations: {
    roles: {
      owner: ["*"],
      manager: ["organization:update", "members:invite", "members:remove", "members:roles", "product:*"],
      staff: ["product:create", "product:update"],
      viewer: ["order:view"],
    },
    formerOwnerRole: "manager",
    createPermission: "shop:create",
  },
};

for (const kind of adapterKinds()) {
  describe(`organizations (${kind})`, () => {
    async function market() {
      const t = await setup(kind, CONFIG);
      const person = async (email: string, role?: string) => {
        const m = await t.signedUpUser(email);
        if (role) assert.ok((await t.auth.admin.assignRole(m.user.id, role)).ok);
        return m;
      };
      const rahim = await person("rahim@example.com", "seller");
      const shop = await t.api.createOrganization(rahim.token, { name: "Rahim Electronics" });
      assert.ok(shop.ok);
      const shopId = shop.data.organization.id;

      /** Invites someone and has them accept. */
      const join = async (member: { token: string; user: { email: string } }, role: string, by = rahim.token) => {
        const invite = await t.api.inviteMember(by, { organizationId: shopId, email: member.user.email, role });
        assert.ok(invite.ok, `invite ${role}: ${!invite.ok ? invite.error.code : ""}`);
        const accepted = await t.api.acceptInvitation(member.token, { invitationId: invite.data.invitation.id });
        assert.ok(accepted.ok);
        return accepted.data;
      };
      return { t, person, rahim, shop: shop.data, shopId, join };
    }

    test("only sellers create shops; the creator owns it; slugs are unique", async () => {
      const { t, person, rahim, shop } = await market();
      assert.equal(shop.organization.slug, "rahim-electronics");
      assert.equal(shop.role, "owner");
      assert.deepEqual(shop.permissions, ["*"]);

      const customer = await person("c@example.com");
      const denied = await t.api.createOrganization(customer.token, { name: "Nope" });
      assert.equal(!denied.ok && denied.error.code, "PERMISSION_DENIED");

      const second = await t.api.createOrganization(rahim.token, { name: "Rahim Electronics" });
      assert.equal(second.ok && second.data.organization.slug, "rahim-electronics-2");

      const taken = await t.api.createOrganization(rahim.token, { name: "X", slug: "rahim-electronics" });
      assert.equal(!taken.ok && taken.error.code, "SLUG_IN_USE");
      const bad = await t.api.createOrganization(rahim.token, { name: "X", slug: "Not A Slug" });
      assert.equal(!bad.ok && bad.error.code, "INVALID_INPUT");

      const mine = await t.api.listOrganizations(rahim.token);
      assert.equal(mine.ok && mine.data.organizations.length, 2);
    });

    test("roles are per shop: staff in one shop, nothing in another", async () => {
      const { t, person, shopId, join } = await market();
      const karim = await person("karim@example.com", "seller");
      const karimShop = await t.api.createOrganization(karim.token, { name: "Karim Fashion" });
      assert.ok(karimShop.ok);

      const staff = await person("staff@example.com");
      const joined = await join(staff, "staff");
      assert.equal(joined.role, "staff");
      assert.match([...t.email.sent].reverse().find((m) => m.to === "staff@example.com")!.text, /Rahim Electronics/);

      const can = await t.api.authorizeOrganization(staff.token, { organizationId: shopId, permission: "product:create" });
      assert.ok(can.ok);
      const cannot = await t.api.authorizeOrganization(staff.token, { organizationId: shopId, permission: "product:delete" });
      assert.equal(!cannot.ok && cannot.error.code, "PERMISSION_DENIED");
      const elsewhere = await t.api.authorizeOrganization(staff.token, { organizationId: karimShop.data.organization.id, permission: "product:create" });
      assert.equal(!elsewhere.ok && elsewhere.error.code, "ORGANIZATION_NOT_FOUND", "not a member: looks like it does not exist");

      const members = await t.api.listMembers(staff.token, { organizationId: shopId });
      assert.deepEqual(members.ok && members.data.members.map((m) => m.role).sort(), ["owner", "staff"]);
    });

    test("invitations: only the invited (verified) email can accept, once, before expiry", async () => {
      const { t, person, rahim, shopId } = await market();
      const invited = await person("invited@example.com");
      const other = await person("other@example.com");

      const invite = await t.api.inviteMember(rahim.token, { organizationId: shopId, email: "Invited@Example.com", role: "viewer" });
      assert.ok(invite.ok);
      const id = invite.data.invitation.id;

      const mine = await t.api.listMyInvitations(invited.token);
      assert.equal(mine.ok && mine.data.invitations[0]?.organizationName, "Rahim Electronics");

      const stolen = await t.api.acceptInvitation(other.token, { invitationId: id });
      assert.equal(!stolen.ok && stolen.error.code, "INVITATION_NOT_FOUND");

      const results = await Promise.all([t.api.acceptInvitation(invited.token, { invitationId: id }), t.api.acceptInvitation(invited.token, { invitationId: id })]);
      assert.equal(results.filter((r) => r.ok).length, 1, "used once");

      const again = await t.api.inviteMember(rahim.token, { organizationId: shopId, email: "invited@example.com", role: "viewer" });
      assert.equal(!again.ok && again.error.code, "ALREADY_MEMBER");

      const late = await person("late@example.com");
      const lateInvite = await t.api.inviteMember(rahim.token, { organizationId: shopId, email: "late@example.com", role: "viewer" });
      assert.ok(lateInvite.ok);
      t.clock.advance(8 * 86_400);
      const expired = await t.api.acceptInvitation(late.token, { invitationId: lateInvite.data.invitation.id });
      assert.equal(!expired.ok && expired.error.code, "INVITATION_NOT_FOUND");
    });

    test("no escalation inside a shop", async () => {
      const { t, person, rahim, shopId, join } = await market();
      const manager = await person("manager@example.com");
      await join(manager, "manager");
      const staff = await person("staff@example.com");
      await join(staff, "staff", manager.token);

      const ownerInvite = await t.api.inviteMember(manager.token, { organizationId: shopId, email: "x@example.com", role: "owner" });
      assert.equal(!ownerInvite.ok && ownerInvite.error.code, "PERMISSION_DENIED", "managers cannot make owners");

      const byStaff = await t.api.inviteMember(staff.token, { organizationId: shopId, email: "y@example.com", role: "viewer" });
      assert.equal(!byStaff.ok && byStaff.error.code, "PERMISSION_DENIED");

      const demoteOwner = await t.api.changeMemberRole(manager.token, { organizationId: shopId, userId: rahim.user.id, role: "viewer" });
      assert.equal(!demoteOwner.ok && demoteOwner.error.code, "PERMISSION_DENIED");

      const promote = await t.api.changeMemberRole(manager.token, { organizationId: shopId, userId: staff.user.id, role: "manager" });
      assert.ok(promote.ok);

      const removeOwner = await t.api.removeMember(manager.token, { organizationId: shopId, userId: rahim.user.id });
      assert.equal(!removeOwner.ok && removeOwner.error.code, "PERMISSION_DENIED");
      assert.ok((await t.api.removeMember(manager.token, { organizationId: shopId, userId: staff.user.id })).ok);
    });

    test("a shop always keeps an owner; ownership can be transferred", async () => {
      const { t, person, rahim, shopId, join } = await market();
      const leave = await t.api.leaveOrganization(rahim.token, { organizationId: shopId });
      assert.equal(!leave.ok && leave.error.code, "LAST_OWNER");
      const demote = await t.api.changeMemberRole(rahim.token, { organizationId: shopId, userId: rahim.user.id, role: "manager" });
      assert.equal(!demote.ok && demote.error.code, "LAST_OWNER");

      const heir = await person("heir@example.com");
      await join(heir, "staff");
      const transferred = await t.api.transferOwnership(rahim.token, { organizationId: shopId, userId: heir.user.id });
      assert.ok(transferred.ok);

      const now = await t.api.getOrganization(rahim.token, { organizationId: shopId });
      assert.equal(now.ok && now.data.role, "manager");
      const heirView = await t.api.getOrganization(heir.token, { slug: "rahim-electronics" });
      assert.equal(heirView.ok && heirView.data.role, "owner");

      assert.ok((await t.api.leaveOrganization(rahim.token, { organizationId: shopId })).ok, "no longer the owner");
    });

    test("deleting a user: last owner of a team is refused; a solo shop goes with them", async () => {
      const { t, person, rahim, shopId, join } = await market();
      const solo = await t.api.createOrganization(rahim.token, { name: "Solo Shop" });
      assert.ok(solo.ok);
      const staff = await person("staff@example.com");
      await join(staff, "staff");

      const refused = await t.auth.admin.deleteUser(rahim.user.id);
      assert.equal(!refused.ok && refused.error.code, "LAST_OWNER");
      assert.deepEqual(!refused.ok && refused.error.details, { organizations: [shopId] });

      await t.auth.admin.organizations.setMemberRole(shopId, staff.user.id, "owner");
      assert.ok((await t.auth.admin.deleteUser(rahim.user.id)).ok);
      assert.equal(await t.db.findOrganization(solo.data.organization.id), null, "the solo shop is gone");
      assert.ok(await t.db.findOrganization(shopId), "the shared shop stays with its new owner");
    });

    test("marketplace staff with organizations:manage can act in any shop", async () => {
      const { t, person, shopId } = await market();
      const support = await person("support@example.com", "support");
      const view = await t.api.getOrganization(support.token, { organizationId: shopId });
      assert.ok(view.ok);
      assert.equal(view.data.role, null);
      assert.ok((await t.api.updateOrganization(support.token, { organizationId: shopId, name: "Renamed" })).ok);
    });

    if (kind === "postgres" || kind === "sqlite") {
      test("two owners demoting each other at the same moment: one owner stays", async () => {
        const { t, person, rahim, shopId } = await market();
        const second = await person("second@example.com");
        await t.auth.admin.organizations.addMember(shopId, second.user.id, "owner");

        const results = await Promise.all([
          t.api.changeMemberRole(rahim.token, { organizationId: shopId, userId: second.user.id, role: "staff" }),
          t.api.changeMemberRole(second.token, { organizationId: shopId, userId: rahim.user.id, role: "staff" }),
        ]);
        assert.equal(results.filter((r) => r.ok).length, 1);
        const members = await t.auth.admin.organizations.listMembers(shopId);
        assert.equal(members.ok && members.data.members.filter((m) => m.role === "owner").length, 1);
      });
    }
  });
}

describe("organizations: configuration and HTTP", () => {
  const base = { secret: SECRET, database: memoryAdapter(), email: { adapter: memoryEmail(), appName: "X" } };

  test("off unless configured; bad role settings are refused", async () => {
    const t = await setup("memory");
    const { token } = await t.signedUpUser();
    const off = await t.api.createOrganization(token, { name: "A" });
    assert.equal(!off.ok && off.error.code, "NOT_FOUND");

    assert.throws(() => createAuth({ ...base, organizations: { roles: { boss: ["members:invite"] }, creatorRole: "boss" } }), RusAuthConfigError);
    assert.throws(() => createAuth({ ...base, organizations: { formerOwnerRole: "ghost" } }), RusAuthConfigError);
    assert.doesNotThrow(() => createAuth({ ...base, organizations: {} }));
  });

  test("create and list over HTTP", async () => {
    const t = await setup("memory", { organizations: {} });
    const { token } = await t.signedUpUser("h@example.com");
    const handler = createHandler(t.auth);
    const call = (method: string, path: string, body?: unknown) =>
      handler.handle(
        new Request(`https://app.example.com/api/auth${path}`, {
          method,
          headers: { origin: "https://app.example.com", "content-type": "application/json", cookie: `__Host-rusauth.session=${token}` },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      );

    const created = await call("POST", "/organizations/create", { name: "Team One" });
    assert.equal(created.status, 201);
    const list = (await (await call("GET", "/organizations")).json()) as { data: { organizations: { role: string }[] } };
    assert.equal(list.data.organizations[0]?.role, "owner");
    void PASSWORD;
  });
});
