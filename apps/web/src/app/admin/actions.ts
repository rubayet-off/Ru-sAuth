"use server";

import { authorizeServer } from "@rusauth/next";

import { auth, authHandler } from "@/lib/server/auth";

/**
 * "Data Cron": removes expired sessions and codes, and sign-ups that were
 * never verified. Server Actions are protected against cross-site requests
 * by Next.js, and this one also checks the admin role itself.
 */
export async function runCleanup(): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const access = await authorizeServer(authHandler, { role: "admin" });
  if (!access.ok) return { ok: false, message: "Only an admin can run the clean-up." };

  const removed = await auth.api.cleanup();

  return {
    ok: true,
    message: `Clean-up complete: ${removed.users} stale sign-up${removed.users === 1 ? "" : "s"}, ${removed.sessions} expired session${removed.sessions === 1 ? "" : "s"} and ${removed.verifications} old code${removed.verifications === 1 ? "" : "s"} removed.`,
  };
}
