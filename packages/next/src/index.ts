import { headers } from "next/headers";

import type { AccessRule, Membership, Session, User } from "@rusauth/core";
import type { RusAuthHandler } from "@rusauth/core/http";

/**
 * Route exports for `app/api/auth/[...rusauth]/route.ts`:
 *
 * ```ts
 * export const { GET, POST, OPTIONS } = toNextHandler(handler);
 * ```
 */
export function toNextHandler(handler: RusAuthHandler) {
  const handle = (request: Request) => handler.handle(request);
  return { GET: handle, POST: handle, OPTIONS: handle };
}

/**
 * The signed-in user and session in Server Components, Server Actions and
 * Route Handlers. Returns null when not signed in.
 *
 * Server Components cannot set cookies, so this never refreshes the cookie;
 * the client's regular `/session` call does that.
 */
export async function getServerSession(
  handler: RusAuthHandler,
): Promise<{ user: User; session: Session } | null> {
  const result = await handler.getSession(await requestHeaders());
  return result.ok ? result.data : null;
}

export type ServerAccess =
  | { ok: true; user: User; session: Session }
  | { ok: false; reason: "unauthenticated" | "forbidden" };

/**
 * Session + role/permission check for Server Components, Server Actions and
 * Route Handlers.
 *
 * ```tsx
 * const access = await authorizeServer(authHandler, { role: "seller" });
 * if (!access.ok) redirect(access.reason === "unauthenticated" ? "/login" : "/403");
 * ```
 */
export async function authorizeServer(handler: RusAuthHandler, rule: AccessRule): Promise<ServerAccess> {
  const result = await handler.authorize(await requestHeaders(), rule);

  if (result.ok) return { ok: true, user: result.data.user, session: result.data.session };
  return { ok: false, reason: result.error.code === "UNAUTHORIZED" ? "unauthenticated" : "forbidden" };
}

async function requestHeaders(): Promise<Headers> {
  const incoming = await headers();
  const copy = new Headers();
  incoming.forEach((value, name) => copy.append(name, value));
  return copy;
}

/**
 * Organization check for Server Components, Server Actions and Route
 * Handlers: is the signed-in user a member allowed to do `permission`?
 */
export async function authorizeOrganizationServer(
  handler: RusAuthHandler,
  rule: { organizationId: string; permission?: string | string[]; role?: string | string[] },
): Promise<
  | { ok: true; user: User; session: Session; membership: Membership }
  | { ok: false; reason: "unauthenticated" | "forbidden" | "not-found" }
> {
  const result = await handler.authorizeOrganization(await requestHeaders(), rule);
  if (result.ok) return { ok: true as const, ...result.data };
  const reason =
    result.error.code === "UNAUTHORIZED" ? "unauthenticated" : result.error.code === "PERMISSION_DENIED" ? "forbidden" : "not-found";
  return { ok: false as const, reason: reason as "unauthenticated" | "forbidden" | "not-found" };
}

export { hasPermission, hasRole } from "@rusauth/core";
