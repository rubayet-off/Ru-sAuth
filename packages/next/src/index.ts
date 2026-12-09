import { headers } from "next/headers";

import type { Session, User } from "@rusauth/core";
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
  const incoming = await headers();
  const requestHeaders = new Headers();
  incoming.forEach((value, name) => requestHeaders.append(name, value));

  const result = await handler.getSession(requestHeaders);

  return result.ok ? result.data : null;
}
