import type { Metadata } from "next";
import { redirect } from "next/navigation";

import type { User } from "@rusauth/core";
import { authorizeServer } from "@rusauth/next";

import { auth, authHandler } from "@/lib/server/auth";
import { currentToken, lastLogin, toClientUser } from "@/lib/server/session";

import AdminDashboardClient, { type DashboardData } from "./AdminDashboardClient";

export const metadata: Metadata = { title: "Admin dashboard", robots: { index: false, follow: false } };

async function allVerifiedUsers() {
  const users: User[] = [];
  let cursor: string | undefined;

  // At most 1,000 users for the demo dashboard (10 pages of 100).
  for (let page = 0; page < 10; page += 1) {
    const result = await auth.admin.listUsers({ limit: 100, ...(cursor ? { cursor } : {}) });
    if (!result.ok) break;
    users.push(...result.data.users);
    if (!result.data.nextCursor) break;
    cursor = result.data.nextCursor;
  }

  return users;
}

export default async function AdminPage() {
  const access = await authorizeServer(authHandler, { role: "admin" });
  if (!access.ok) redirect(access.reason === "unauthenticated" ? "/login" : "/demo");

  const [users, sessions, lastLoginAt] = await Promise.all([
    allVerifiedUsers(),
    auth.api.listSessions(await currentToken()),
    lastLogin(),
  ]);

  const data: DashboardData = {
    admin: { ...toClientUser(access.user), lastLogin: lastLoginAt },
    sessions: sessions.ok
      ? sessions.data.sessions.map((s) => ({
          id: s.id,
          userAgent: s.userAgent,
          ipAddress: s.ipAddress,
          createdAt: s.createdAt.toISOString(),
          current: s.current,
        }))
      : [],
    users: users.map((u) => ({
      id: u.id,
      name: u.name?.trim() || "User",
      email: u.email,
      image: u.image,
      roles: u.roles,
      createdAt: u.createdAt.toISOString(),
    })),
  };

  return <AdminDashboardClient data={data} />;
}
