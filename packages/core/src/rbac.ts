import { RusAuthConfigError } from "./errors.ts";

/**
 * Permissions RusAuth itself checks. Give them to your admin role (or use "*").
 * - users:read    list and view users
 * - roles:assign  give and take roles (only roles whose permissions you have)
 * - users:delete  delete other users (only users whose permissions you have)
 */
export const BUILT_IN_PERMISSIONS = {
  usersRead: "users:read",
  rolesAssign: "roles:assign",
  usersDelete: "users:delete",
  usersBan: "users:ban",
  sessionsRevoke: "sessions:revoke",
  /** Act as an owner in every organization (marketplace staff). */
  organizationsManage: "organizations:manage",
} as const;

/** role name → permissions. "*" means everything; "product:*" means every product permission. */
export type RolesConfig = Record<string, readonly string[]>;

export const DEFAULT_ROLES: RolesConfig = {
  user: [],
  admin: ["*"],
};

const ROLE_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const PERMISSION = /^(\*|[a-z0-9_-]+(:[a-z0-9_-]+)*(:\*)?)$/;

export interface RoleModel {
  roles: ReadonlyMap<string, readonly string[]>;
  defaultRoles: string[];
  /** Roles that must always keep at least one holder ("*" or roles:assign). */
  protectedRoles: ReadonlySet<string>;
  isRole(name: unknown): name is string;
  /** Roles from the database that still exist in config, sorted. */
  activeRoles(stored: readonly string[]): string[];
  /** Every permission granted by these roles, sorted and unique. */
  permissionsOf(roles: readonly string[]): string[];
}

export function createRoleModel(config: RolesConfig | undefined, defaultRole: string | string[] | null | undefined): RoleModel {
  const source = config ?? DEFAULT_ROLES;
  const roles = new Map<string, readonly string[]>();

  for (const [name, permissions] of Object.entries(source)) {
    if (!ROLE_NAME.test(name)) {
      throw new RusAuthConfigError(
        `Role name "${name}" is invalid: use 1-32 lowercase letters, digits, "-" or "_", starting with a letter.`,
      );
    }
    if (!Array.isArray(permissions)) {
      throw new RusAuthConfigError(`Role "${name}" must list its permissions as an array of strings.`);
    }
    for (const permission of permissions) {
      if (typeof permission !== "string" || !PERMISSION.test(permission)) {
        throw new RusAuthConfigError(
          `Permission "${String(permission)}" in role "${name}" is invalid. Use forms like "product:create", "product:*" or "*".`,
        );
      }
    }
    roles.set(name, [...new Set(permissions)].sort());
  }

  const defaults =
    defaultRole === null
      ? []
      : defaultRole === undefined
        ? config === undefined
          ? ["user"]
          : []
        : Array.isArray(defaultRole)
          ? defaultRole
          : [defaultRole];

  for (const role of defaults) {
    if (!roles.has(role)) {
      throw new RusAuthConfigError(`defaultRole "${role}" is not one of the configured roles.`);
    }
  }

  const protectedRoles = new Set(
    [...roles].filter(([, perms]) => perms.includes("*") || perms.includes(BUILT_IN_PERMISSIONS.rolesAssign)).map(([name]) => name),
  );

  // Every new sign-up gets the default roles. A role that can manage roles
  // ("*" or roles:assign) there would make everyone who signs up an admin.
  for (const role of defaults) {
    if (protectedRoles.has(role)) {
      throw new RusAuthConfigError(
        `defaultRole "${role}" can manage roles ("*" or roles:assign), so everyone who signs up would become an admin. ` +
          "Use a normal role as the default and give admin roles with auth.admin.assignRole or auth.admin.createUser.",
      );
    }
  }

  return {
    roles,
    defaultRoles: [...new Set(defaults)],
    protectedRoles,
    isRole: (name): name is string => typeof name === "string" && roles.has(name),
    activeRoles: (stored) => [...new Set(stored.filter((role) => roles.has(role)))].sort(),
    permissionsOf: (list) => [...new Set(list.flatMap((role) => roles.get(role) ?? []))].sort(),
  };
}

/* ------------------------------------------------------------------ */
/* Checks (pure, also usable in the browser via @rusauth/client)       */
/* ------------------------------------------------------------------ */

/**
 * True when `permissions` grants `permission`:
 * - "*" grants everything,
 * - "product:*" grants "product:create", "product:image:upload" and "product:*",
 * - otherwise an exact match.
 */
export function permissionsAllow(permissions: readonly string[], permission: string): boolean {
  if (permissions.includes("*") || permissions.includes(permission)) return true;

  return permissions.some(
    (granted) => granted.endsWith(":*") && permission.startsWith(granted.slice(0, -1)),
  );
}

export function hasPermission(user: { permissions: readonly string[] } | null | undefined, permission: string): boolean {
  return !!user && permissionsAllow(user.permissions, permission);
}

/** True when the user has at least one of the roles. */
export function hasRole(user: { roles: readonly string[] } | null | undefined, role: string | readonly string[]): boolean {
  if (!user) return false;
  const wanted = typeof role === "string" ? [role] : role;
  return wanted.some((r) => user.roles.includes(r));
}

/**
 * Anti-escalation: an actor may only give or take a role whose every
 * permission the actor also has. A "moderator" with roles:assign therefore
 * cannot create admins.
 */
export function canManageRole(actorPermissions: readonly string[], rolePermissions: readonly string[]): boolean {
  return rolePermissions.every((permission) => permissionsAllow(actorPermissions, permission));
}
