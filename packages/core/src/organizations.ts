import { randomId } from "./crypto.ts";
import { fail, ok, RusAuthConfigError, type Result } from "./errors.ts";
import { canManageRole, createRoleModel, permissionsAllow, type RolesConfig } from "./rbac.ts";
import {
  UniqueViolationError,
  type DatabaseAdapter,
  type InvitationRecord,
  type MemberRecord,
  type OrganizationRecord,
  type Session,
  type User,
  type UserRecord,
} from "./types.ts";
import { isValidEmail, normalizeEmail } from "./validation.ts";

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

/**
 * Organizations: shops, teams or companies inside your app. Each member has
 * a role inside each organization ("manager in Shop A, nothing in Shop B").
 */
export interface OrganizationsConfig {
  /**
   * Roles inside an organization. A role with "*" is an owner role: an
   * organization always keeps at least one owner. Default:
   * owner ["*"], admin ["organization:update", "members:invite",
   * "members:remove", "members:roles"], member [].
   * Add your own permissions too, e.g. staff: ["product:*", "order:view"].
   */
  roles?: RolesConfig;
  /** Role of whoever creates an organization. Must have "*". Default "owner". */
  creatorRole?: string;
  /** Role the old owner gets after transferOwnership. Default "admin" (or "member"). */
  formerOwnerRole?: string;
  /**
   * A site-wide permission needed to create organizations, e.g.
   * "shop:create" for sellers only. Default: any signed-in user.
   */
  createPermission?: string;
  /** Most organizations one user may own. Default unlimited. */
  maxOwnedPerUser?: number;
  /** Days an invitation stays valid. Default 7. */
  invitationExpiresInDays?: number;
  /** A link for the invitation email, e.g. to your "accept invitation" page. */
  inviteLink?: (input: { invitationId: string; organizationId: string; organizationName: string }) => string;
}

/** Permissions RusAuth itself checks inside an organization. */
export const ORGANIZATION_PERMISSIONS = {
  update: "organization:update",
  delete: "organization:delete",
  invite: "members:invite",
  remove: "members:remove",
  roles: "members:roles",
} as const;

/** Site-wide permission to act as an owner in every organization (marketplace staff). */
export const MANAGE_ALL_ORGANIZATIONS = "organizations:manage";

export const DEFAULT_ORGANIZATION_ROLES: RolesConfig = {
  owner: ["*"],
  admin: ["organization:update", "members:invite", "members:remove", "members:roles"],
  member: [],
};

export interface Membership {
  organization: OrganizationRecord;
  /** Null for site staff with organizations:manage who are not members. */
  role: string | null;
  permissions: string[];
}

export interface MemberView {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  role: string;
  joinedAt: Date;
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/;

export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

function normalizeOrgName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().replace(/\s+/g, " ");
  if (name.length === 0 || [...name].length > 100 || /[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

/* ------------------------------------------------------------------ */
/* Engine                                                              */
/* ------------------------------------------------------------------ */

export function createOrganizations(deps: {
  config: OrganizationsConfig | undefined;
  db: DatabaseAdapter;
  now: () => Date;
  toUser: (record: UserRecord) => User;
  /** Session + user for a token, or a failure. */
  signedIn: (token: unknown) => Promise<Result<{ user: User; session: Session }>>;
  limited: (hits: [rule: "sendCodePerEmail" | "sendCodePerIp", subject: string | null | undefined][]) => Promise<Result<never> | null>;
  sendInvite: (input: { to: string; organizationName: string; inviterName: string; role: string; link?: string }) => Promise<void>;
}) {
  const { config, db, now } = deps;
  const enabled = config !== undefined;

  const model = createRoleModel(config?.roles ?? DEFAULT_ORGANIZATION_ROLES, null);
  const ownerRoles = [...model.roles].filter(([, perms]) => perms.includes("*")).map(([name]) => name);
  const creatorRole = config?.creatorRole ?? "owner";
  const formerOwnerRole = config?.formerOwnerRole ?? (model.isRole("admin") ? "admin" : "member");
  const inviteDays = config?.invitationExpiresInDays ?? 7;

  if (enabled) {
    if (!model.isRole(creatorRole) || !ownerRoles.includes(creatorRole)) {
      throw new RusAuthConfigError(`organizations.creatorRole "${creatorRole}" must be a role with "*" (an owner role).`);
    }
    if (!model.isRole(formerOwnerRole)) {
      throw new RusAuthConfigError(`organizations.formerOwnerRole "${formerOwnerRole}" is not one of the organization roles.`);
    }
  }

  const disabled = () => fail<never>("NOT_FOUND", { message: "Organizations are not enabled." });
  const notFound = () => fail<never>("ORGANIZATION_NOT_FOUND");

  const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 64;

  /** What this user may do in this organization (null: not a member). */
  async function membershipOf(user: User, organizationId: unknown): Promise<Membership | null> {
    if (!isId(organizationId)) return null;
    const organization = await db.findOrganization(organizationId);
    if (!organization) return null;

    const member = await db.findMember(organization.id, user.id);
    const manager = permissionsAllow(user.permissions, MANAGE_ALL_ORGANIZATIONS);

    if (!member && !manager) return null;
    const permissions = manager ? ["*"] : model.permissionsOf(model.activeRoles([member!.role]));
    return { organization, role: member?.role ?? null, permissions };
  }

  /** Signed in, a member (or site staff), and allowed to do `permission`. */
  async function access(token: unknown, organizationId: unknown, permission?: string) {
    if (!enabled) return disabled();
    const session = await deps.signedIn(token);
    if (!session.ok) return session;

    const membership = await membershipOf(session.data.user, organizationId);
    // Non-members cannot tell a private organization from a missing one.
    if (!membership) return notFound();
    if (permission && !permissionsAllow(membership.permissions, permission)) return fail<never>("PERMISSION_DENIED");

    return ok({ ...session.data, membership });
  }

  /** May someone with these permissions give or take this role? */
  function canHandleRole(actorPermissions: string[], role: string): boolean {
    if (ownerRoles.includes(role) && !actorPermissions.includes("*")) return false;
    return canManageRole(actorPermissions, model.roles.get(role) ?? []);
  }

  async function uniqueSlug(base: string): Promise<string> {
    const root = SLUG.test(base) ? base : `org-${randomId().slice(0, 8).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
    if (!(await db.findOrganizationBySlug(root))) return root;
    for (let n = 2; n <= 5; n += 1) {
      const candidate = `${root.slice(0, 44)}-${n}`;
      if (!(await db.findOrganizationBySlug(candidate))) return candidate;
    }
    return `${root.slice(0, 38)}-${randomId().slice(0, 8).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
  }

  async function create(owner: User, input: { name: unknown; slug?: unknown }): Promise<Result<Membership>> {
    const name = normalizeOrgName(input.name);
    if (!name) return fail("INVALID_INPUT", { details: { field: "name" } });

    let slug: string;
    if (input.slug !== undefined && input.slug !== null && input.slug !== "") {
      if (typeof input.slug !== "string" || !SLUG.test(input.slug)) return fail("INVALID_INPUT", { details: { field: "slug" } });
      slug = input.slug;
    } else {
      slug = await uniqueSlug(slugify(name));
    }

    if (config?.maxOwnedPerUser !== undefined) {
      const owned = (await db.listUserMemberships(owner.id)).filter((m) => ownerRoles.includes(m.member.role)).length;
      if (owned >= config.maxOwnedPerUser) return fail("ORGANIZATION_LIMIT");
    }

    const time = now();
    const organization: OrganizationRecord = { id: randomId(), slug, name, createdAt: time, updatedAt: time };

    try {
      await db.transaction(async (tx) => {
        await tx.createOrganization(organization);
        await tx.addMember({ organizationId: organization.id, userId: owner.id, role: creatorRole, createdAt: time });
      });
    } catch (error) {
      if (error instanceof UniqueViolationError) return fail("SLUG_IN_USE");
      throw error;
    }

    return ok({ organization, role: creatorRole, permissions: model.permissionsOf([creatorRole]) });
  }

  async function memberViews(organizationId: string): Promise<MemberView[]> {
    const members = await db.listMembers(organizationId);
    const views: MemberView[] = [];
    for (const member of members) {
      const user = await db.findUserById(member.userId);
      if (user) {
        views.push({ userId: user.id, name: user.name, email: user.email, image: user.image, role: member.role, joinedAt: member.createdAt });
      }
    }
    return views;
  }

  function roleOutcome(outcome: "done" | "not-found" | "last-owner"): Result<{ done: true }> {
    if (outcome === "not-found") return fail("USER_NOT_FOUND", { message: "That user is not a member." });
    if (outcome === "last-owner") return fail("LAST_OWNER");
    return ok({ done: true });
  }

  const api = {
    /** Creates an organization; the creator becomes its owner. */
    async createOrganization(token: unknown, input: { name: unknown; slug?: unknown }): Promise<Result<Membership>> {
      if (!enabled) return disabled();
      const session = await deps.signedIn(token);
      if (!session.ok) return session;

      const user = session.data.user;
      if (config?.createPermission && !permissionsAllow(user.permissions, config.createPermission)) {
        return fail("PERMISSION_DENIED");
      }
      return create(user, input);
    },

    /** Every organization the user belongs to, with their role and permissions there. */
    async listOrganizations(token: unknown): Promise<Result<{ organizations: Membership[] }>> {
      if (!enabled) return disabled();
      const session = await deps.signedIn(token);
      if (!session.ok) return session;

      const memberships = await db.listUserMemberships(session.data.user.id);
      return ok({
        organizations: memberships.map(({ member, organization }) => ({
          organization,
          role: member.role,
          permissions: model.permissionsOf(model.activeRoles([member.role])),
        })),
      });
    },

    /** One organization (by id or slug) with the user's role. Members only. */
    async getOrganization(token: unknown, input: { organizationId?: unknown; slug?: unknown }): Promise<Result<Membership>> {
      if (!enabled) return disabled();
      let id = input.organizationId;
      if (id === undefined && typeof input.slug === "string" && SLUG.test(input.slug)) {
        id = (await db.findOrganizationBySlug(input.slug))?.id;
      }
      const result = await access(token, id);
      return result.ok ? ok(result.data.membership) : result;
    },

    /** Needs "organization:update". */
    async updateOrganization(
      token: unknown,
      input: { organizationId: unknown; name?: unknown; slug?: unknown },
    ): Promise<Result<{ organization: OrganizationRecord }>> {
      const result = await access(token, input.organizationId, ORGANIZATION_PERMISSIONS.update);
      if (!result.ok) return result;

      const patch: { name?: string; slug?: string } = {};
      if (input.name !== undefined) {
        const name = normalizeOrgName(input.name);
        if (!name) return fail("INVALID_INPUT", { details: { field: "name" } });
        patch.name = name;
      }
      if (input.slug !== undefined) {
        if (typeof input.slug !== "string" || !SLUG.test(input.slug)) return fail("INVALID_INPUT", { details: { field: "slug" } });
        patch.slug = input.slug;
      }

      try {
        const organization = await db.updateOrganization(result.data.membership.organization.id, patch);
        return organization ? ok({ organization }) : notFound();
      } catch (error) {
        if (error instanceof UniqueViolationError) return fail("SLUG_IN_USE");
        throw error;
      }
    },

    /** Deletes the organization, its memberships and invitations. Needs "organization:delete". */
    async deleteOrganization(token: unknown, input: { organizationId: unknown }): Promise<Result<{ deleted: true }>> {
      const result = await access(token, input.organizationId, ORGANIZATION_PERMISSIONS.delete);
      if (!result.ok) return result;
      await db.deleteOrganization(result.data.membership.organization.id);
      return ok({ deleted: true });
    },

    /** Everyone in the organization. Any member may see the list. */
    async listMembers(token: unknown, input: { organizationId: unknown }): Promise<Result<{ members: MemberView[] }>> {
      const result = await access(token, input.organizationId);
      if (!result.ok) return result;
      return ok({ members: await memberViews(result.data.membership.organization.id) });
    },

    /**
     * Invites by email. Only the account with that verified email can
     * accept. Needs "members:invite", and you can only offer roles whose
     * permissions you have (owner roles only by owners).
     */
    async inviteMember(
      token: unknown,
      input: { organizationId: unknown; email: unknown; role: unknown },
      context: { ipAddress?: string | null } = {},
    ): Promise<Result<{ invitation: InvitationRecord }>> {
      const result = await access(token, input.organizationId, ORGANIZATION_PERMISSIONS.invite);
      if (!result.ok) return result;
      const { membership, user } = result.data;

      const email = normalizeEmail(input.email);
      if (!isValidEmail(email)) return fail("INVALID_EMAIL");
      if (!model.isRole(input.role)) return fail("INVALID_ROLE");
      if (!canHandleRole(membership.permissions, input.role)) return fail("PERMISSION_DENIED");

      const existing = await db.findUserByEmail(email);
      if (existing && (await db.findMember(membership.organization.id, existing.id))) return fail("ALREADY_MEMBER");

      const blocked = await deps.limited([
        ["sendCodePerEmail", email],
        ["sendCodePerIp", context.ipAddress],
      ]);
      if (blocked) return blocked;

      const time = now();
      const invitation: InvitationRecord = {
        id: randomId(),
        organizationId: membership.organization.id,
        email,
        role: input.role,
        invitedBy: user.id,
        createdAt: time,
        expiresAt: new Date(time.getTime() + inviteDays * 86_400_000),
      };
      await db.createInvitation(invitation);

      await deps.sendInvite({
        to: email,
        organizationName: membership.organization.name,
        inviterName: user.name ?? user.email,
        role: invitation.role,
        ...(config?.inviteLink
          ? {
              link: config.inviteLink({
                invitationId: invitation.id,
                organizationId: invitation.organizationId,
                organizationName: membership.organization.name,
              }),
            }
          : {}),
      });

      return ok({ invitation });
    },

    /** Open invitations of an organization. Needs "members:invite". */
    async listInvitations(token: unknown, input: { organizationId: unknown }): Promise<Result<{ invitations: InvitationRecord[] }>> {
      const result = await access(token, input.organizationId, ORGANIZATION_PERMISSIONS.invite);
      if (!result.ok) return result;
      const current = now();
      const invitations = (await db.listInvitations(result.data.membership.organization.id)).filter((i) => i.expiresAt > current);
      return ok({ invitations });
    },

    /** Withdraws an invitation. Needs "members:invite" in its organization. */
    async cancelInvitation(token: unknown, input: { invitationId: unknown }): Promise<Result<{ cancelled: true }>> {
      if (!enabled) return disabled();
      const invitation = isId(input.invitationId) ? await db.findInvitation(input.invitationId) : null;
      if (!invitation) return fail("INVITATION_NOT_FOUND");
      const result = await access(token, invitation.organizationId, ORGANIZATION_PERMISSIONS.invite);
      if (!result.ok) return result.error.code === "ORGANIZATION_NOT_FOUND" ? fail("INVITATION_NOT_FOUND") : result;
      await db.deleteInvitation(invitation.id);
      return ok({ cancelled: true });
    },

    /** Invitations waiting for the signed-in user's (verified) email. */
    async listMyInvitations(
      token: unknown,
    ): Promise<Result<{ invitations: (InvitationRecord & { organizationName: string })[] }>> {
      if (!enabled) return disabled();
      const session = await deps.signedIn(token);
      if (!session.ok) return session;
      if (!session.data.user.emailVerified) return ok({ invitations: [] });

      const current = now();
      const invitations = [];
      for (const invitation of await db.listInvitationsByEmail(session.data.user.email)) {
        if (invitation.expiresAt <= current) continue;
        const organization = await db.findOrganization(invitation.organizationId);
        if (organization) invitations.push({ ...invitation, organizationName: organization.name });
      }
      return ok({ invitations });
    },

    /**
     * Joins the organization. Works only for the account whose verified
     * email the invitation was sent to; any other case is
     * INVITATION_NOT_FOUND, so invitations cannot be probed.
     */
    async acceptInvitation(token: unknown, input: { invitationId: unknown }): Promise<Result<Membership>> {
      if (!enabled) return disabled();
      const session = await deps.signedIn(token);
      if (!session.ok) return session;
      const user = session.data.user;

      const invitation = isId(input.invitationId) ? await db.findInvitation(input.invitationId) : null;
      if (!invitation || invitation.expiresAt <= now() || !user.emailVerified || invitation.email !== user.email) {
        return fail("INVITATION_NOT_FOUND");
      }

      // Only one of several parallel accepts proceeds.
      if (!(await db.deleteInvitation(invitation.id))) return fail("INVITATION_NOT_FOUND");

      const organization = await db.findOrganization(invitation.organizationId);
      if (!organization) return fail("INVITATION_NOT_FOUND");

      const role = model.isRole(invitation.role) ? invitation.role : formerOwnerRole;
      const added = await db.addMember({ organizationId: organization.id, userId: user.id, role, createdAt: now() });
      const current = added ? role : ((await db.findMember(organization.id, user.id))?.role ?? role);

      return ok({ organization, role: current, permissions: model.permissionsOf(model.activeRoles([current])) });
    },

    async declineInvitation(token: unknown, input: { invitationId: unknown }): Promise<Result<{ declined: true }>> {
      if (!enabled) return disabled();
      const session = await deps.signedIn(token);
      if (!session.ok) return session;

      const invitation = isId(input.invitationId) ? await db.findInvitation(input.invitationId) : null;
      if (!invitation || invitation.email !== session.data.user.email || !session.data.user.emailVerified) {
        return fail("INVITATION_NOT_FOUND");
      }
      await db.deleteInvitation(invitation.id);
      return ok({ declined: true });
    },

    /**
     * Gives a member another role. Needs "members:roles"; you must have every
     * permission of both their current and their new role; owner roles only
     * by owners; the last owner cannot be demoted (LAST_OWNER).
     */
    async changeMemberRole(
      token: unknown,
      input: { organizationId: unknown; userId: unknown; role: unknown },
    ): Promise<Result<{ done: true }>> {
      const result = await access(token, input.organizationId, ORGANIZATION_PERMISSIONS.roles);
      if (!result.ok) return result;
      const { membership } = result.data;

      if (!model.isRole(input.role)) return fail("INVALID_ROLE");
      const target = isId(input.userId) ? await db.findMember(membership.organization.id, input.userId) : null;
      if (!target) return fail("USER_NOT_FOUND", { message: "That user is not a member." });

      if (!canHandleRole(membership.permissions, target.role) || !canHandleRole(membership.permissions, input.role)) {
        return fail("PERMISSION_DENIED");
      }

      return roleOutcome(await db.setMemberRole(membership.organization.id, target.userId, input.role, { protectedRoles: ownerRoles }));
    },

    /** Removes another member. Needs "members:remove" and their role's permissions. */
    async removeMember(token: unknown, input: { organizationId: unknown; userId: unknown }): Promise<Result<{ done: true }>> {
      const result = await access(token, input.organizationId, ORGANIZATION_PERMISSIONS.remove);
      if (!result.ok) return result;
      const { membership, user } = result.data;

      if (input.userId === user.id) return fail("INVALID_INPUT", { message: "Use leaveOrganization to leave." });
      const target = isId(input.userId) ? await db.findMember(membership.organization.id, input.userId) : null;
      if (!target) return fail("USER_NOT_FOUND", { message: "That user is not a member." });
      if (!canHandleRole(membership.permissions, target.role)) return fail("PERMISSION_DENIED");

      return roleOutcome(await db.setMemberRole(membership.organization.id, target.userId, null, { protectedRoles: ownerRoles }));
    },

    /** Leaves an organization. The last owner must transfer ownership or delete it first. */
    async leaveOrganization(token: unknown, input: { organizationId: unknown }): Promise<Result<{ done: true }>> {
      const result = await access(token, input.organizationId);
      if (!result.ok) return result;
      return roleOutcome(
        await db.setMemberRole(result.data.membership.organization.id, result.data.user.id, null, { protectedRoles: ownerRoles }),
      );
    },

    /**
     * Makes another member the owner; you become `formerOwnerRole`. Only an
     * owner can do this.
     */
    async transferOwnership(token: unknown, input: { organizationId: unknown; userId: unknown }): Promise<Result<{ done: true }>> {
      const result = await access(token, input.organizationId);
      if (!result.ok) return result;
      const { membership, user } = result.data;

      if (!membership.role || !ownerRoles.includes(membership.role)) return fail("PERMISSION_DENIED");
      if (input.userId === user.id) return fail("INVALID_INPUT");
      const target = isId(input.userId) ? await db.findMember(membership.organization.id, input.userId) : null;
      if (!target) return fail("USER_NOT_FOUND", { message: "That user is not a member." });

      const orgId = membership.organization.id;
      return db.transaction(async (tx) => {
        // Promote first, so the organization is never without an owner.
        const promoted = await tx.setMemberRole(orgId, target.userId, creatorRole, { protectedRoles: ownerRoles });
        if (promoted !== "done") return roleOutcome(promoted);
        return roleOutcome(await tx.setMemberRole(orgId, user.id, formerOwnerRole, { protectedRoles: ownerRoles }));
      });
    },

    /**
     * Session + organization check for your own routes: is this user a
     * member allowed to do `permission` (and/or one of `role`)?
     *
     * ```ts
     * const access = await auth.api.authorizeOrganization(token, { organizationId, permission: "product:create" });
     * ```
     */
    async authorizeOrganization(
      token: unknown,
      rule: { organizationId: unknown; permission?: string | string[]; role?: string | string[] },
    ): Promise<Result<{ user: User; session: Session; membership: Membership }>> {
      const result = await access(token, rule.organizationId);
      if (!result.ok) return result;
      const { membership } = result.data;

      const permissions = rule.permission === undefined ? [] : typeof rule.permission === "string" ? [rule.permission] : rule.permission;
      const roles = rule.role === undefined ? [] : typeof rule.role === "string" ? [rule.role] : rule.role;

      const roleOk = roles.length === 0 || (membership.role !== null && roles.includes(membership.role)) || membership.permissions.includes("*");
      const permissionOk = permissions.every((p) => permissionsAllow(membership.permissions, p));
      return roleOk && permissionOk ? result : fail("PERMISSION_DENIED");
    },
  };

  /** Trusted operations (no session): seed scripts, imports, support tools. */
  const admin = {
    async createOrganization(input: { name: string; slug?: string; ownerId: string }): Promise<Result<Membership>> {
      if (!enabled) return disabled();
      const owner = await db.findUserById(input.ownerId);
      return owner ? create(deps.toUser(owner), input) : fail("USER_NOT_FOUND");
    },
    async addMember(organizationId: string, userId: string, role: string): Promise<Result<{ done: true }>> {
      if (!enabled) return disabled();
      if (!model.isRole(role)) return fail("INVALID_ROLE");
      if (!(await db.findOrganization(organizationId))) return notFound();
      if (await db.addMember({ organizationId, userId, role, createdAt: now() })) return ok({ done: true });
      return (await db.findUserById(userId)) ? fail("ALREADY_MEMBER") : fail("USER_NOT_FOUND");
    },
    async setMemberRole(organizationId: string, userId: string, role: string | null): Promise<Result<{ done: true }>> {
      if (!enabled) return disabled();
      if (role !== null && !model.isRole(role)) return fail("INVALID_ROLE");
      return roleOutcome(await db.setMemberRole(organizationId, userId, role, { protectedRoles: ownerRoles }));
    },
    async deleteOrganization(organizationId: string): Promise<Result<{ deleted: true }>> {
      if (!enabled) return disabled();
      return (await db.deleteOrganization(organizationId)) ? ok({ deleted: true }) : notFound();
    },
    async listMembers(organizationId: string): Promise<Result<{ members: MemberView[] }>> {
      if (!enabled) return disabled();
      return (await db.findOrganization(organizationId)) ? ok({ members: await memberViews(organizationId) }) : notFound();
    },
  };

  /**
   * Before a user is deleted: the last owner of an organization that still
   * has other members blocks the deletion (LAST_OWNER); organizations where
   * they are alone are deleted with them.
   */
  async function beforeUserDelete(userId: string): Promise<Result<{ organizationsToDelete: string[] }>> {
    if (!enabled) return ok({ organizationsToDelete: [] });
    const organizationsToDelete: string[] = [];
    const blocking: string[] = [];

    for (const { member, organization } of await db.listUserMemberships(userId)) {
      if (!ownerRoles.includes(member.role)) continue;
      const members = await db.listMembers(organization.id);
      const otherOwners = members.filter((m) => m.userId !== userId && ownerRoles.includes(m.role));
      if (otherOwners.length > 0) continue;
      if (members.length > 1) blocking.push(organization.id);
      else organizationsToDelete.push(organization.id);
    }

    if (blocking.length > 0) {
      return fail("LAST_OWNER", {
        message: "Transfer ownership of your organizations (or delete them) first.",
        details: { organizations: blocking },
      });
    }
    return ok({ organizationsToDelete });
  }

  return {
    enabled,
    api,
    admin,
    beforeUserDelete,
    roles: { names: [...model.roles.keys()], owners: ownerRoles, permissionsOf: (role: string) => [...(model.roles.get(role) ?? [])] },
  };
}

export type { InvitationRecord, MemberRecord, OrganizationRecord };
