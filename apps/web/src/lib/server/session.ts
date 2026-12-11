import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getServerSession } from "@rusauth/next";

import { auth, authHandler } from "./auth";

export type ServerUser = NonNullable<Awaited<ReturnType<typeof getServerSession>>>["user"];

/** The signed-in user, or null. */
export async function currentUser() {
  const session = await getServerSession(authHandler);
  return session?.user ?? null;
}

/** The signed-in user; sends everyone else to the login page. */
export async function requireUser() {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}

/** The session token from this request's cookie (server-side only). */
export async function currentToken(): Promise<string | null> {
  const incoming = await headers();
  const copy = new Headers();
  incoming.forEach((value, name) => copy.append(name, value));

  const secure = (process.env.APP_URL ?? "").startsWith("https:") ? true : undefined;
  return authHandler.getToken(copy, secure);
}

/** When the user last signed in on any device (the newest session). */
export async function lastLogin(): Promise<string | null> {
  const token = await currentToken();
  const result = await auth.api.listSessions(token);
  if (!result.ok || result.data.sessions.length === 0) return null;

  const newest = Math.max(...result.data.sessions.map((s) => s.createdAt.getTime()));
  return new Date(newest).toISOString();
}

/** A plain, serialisable copy of the user for client components. */
export function toClientUser(user: ServerUser) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image,
    hasPassword: user.hasPassword,
    roles: user.roles,
    permissions: user.permissions,
    createdAt: user.createdAt.toISOString(),
  };
}

export type ClientUserData = ReturnType<typeof toClientUser>;
