import { createAuthClient, type AuthClient } from "@rusauth/client";

let client: AuthClient | null = null;

/**
 * The browser's RusAuth client (cookie mode). Created on first use, so it
 * is never built during server rendering. Call it in event handlers and
 * effects only.
 */
export function authClient(): AuthClient {
  client ??= createAuthClient({ baseURL: "/api/auth" });
  return client;
}
