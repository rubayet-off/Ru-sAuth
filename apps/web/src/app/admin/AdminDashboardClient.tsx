"use client";

import { Calendar, Clock4, Database, Globe, Logout, Mail, Mobile, Monitor, Trash, User } from "@mynaui/icons-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";

import Avatar from "@/components/Avatar";
import { UsersIcon } from "@/components/icons";
import Navbar from "@/components/Navbar";
import { authClient } from "@/lib/client";
import { describeDevice, formatDate } from "@/lib/format";
import { errorMessage } from "@/lib/messages";
import type { ClientUserData } from "@/lib/server/session";
import { useToastStore } from "@/toast/toastStore";

import { runCleanup } from "./actions";

export type DashboardData = {
  admin: ClientUserData & { lastLogin: string | null };
  sessions: { id: string; userAgent: string | null; ipAddress: string | null; createdAt: string; current: boolean }[];
  users: { id: string; name: string; email: string; image: string | null; roles: string[]; createdAt: string }[];
};

type Tab = "users" | "sessions";

const REFRESH_MS = 10_000;

function AdminDetail({ label, value, icon }: { label: string; value: string; icon: ReactNode }) {
  return (
    <div className="flex min-w-0 items-stretch gap-3 border border-[#2A2C32] bg-[#0E0F12] p-3.5 sm:p-4">
      <div className="flex min-h-9 w-9 shrink-0 items-center justify-center self-stretch border border-[#2A2C32] bg-[#1C1D22] text-[#BA5B55]">
        {icon}
      </div>
      <div className="min-w-0 flex-1 py-0.5">
        <p className="text-xs font-medium text-[#787878]">{label}</p>
        <p className="mt-1 wrap-break-word text-sm font-medium leading-5">{value}</p>
      </div>
    </div>
  );
}

function StatCard({ label, value, description }: { label: string; value: number; description: string }) {
  return (
    <div className="relative min-w-0 overflow-hidden border border-[#2A2C32] bg-[#17181C] p-5 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-[#787878]">{label}</p>
        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#BA5B55]" />
      </div>
      <p className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">{value.toLocaleString("en-US")}</p>
      <p className="mt-3 text-xs leading-relaxed text-[#787878]">{description}</p>
    </div>
  );
}

const tabClass = (active: boolean) =>
  `flex min-h-11 cursor-pointer items-center justify-center gap-2 border px-2 py-3 text-center text-xs font-medium transition-colors sm:px-4 sm:text-sm ${
    active ? "border-[#BA5B55] bg-[#BA5B55]/20" : "border-transparent text-[#787878] hover:bg-[#0E0F12] hover:text-[#EAEAEA]"
  }`;

const smallButton =
  "flex w-full cursor-pointer items-center justify-center gap-1 border px-3 py-2 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto";

export default function AdminDashboardClient({ data }: { data: DashboardData }) {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);

  const [tab, setTab] = useState<Tab>("users");
  const [busy, setBusy] = useState<string | null>(null);
  const [revoked, setRevoked] = useState<Set<string>>(new Set());
  const [toDelete, setToDelete] = useState<DashboardData["users"][number] | null>(null);
  const [isCleaning, startCleanup] = useTransition();

  const { admin, sessions, users } = data;
  const adminCount = users.filter((u) => u.roles.includes("admin")).length;
  const activeSessions = sessions.filter((s) => !revoked.has(s.id)).length;
  const activeOthers = sessions.filter((s) => !s.current && !revoked.has(s.id)).length;

  // Keep the numbers fresh while the tab is visible.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [router]);

  async function act(key: string, run: () => Promise<{ ok: boolean; message?: string }>) {
    if (busy) return;
    setBusy(key);
    const outcome = await run();
    setBusy(null);
    if (outcome.message) addToast(outcome.message, outcome.ok ? "success" : "error");
    if (outcome.ok) router.refresh();
  }

  const handleLogout = () =>
    act("logout", async () => {
      const result = await authClient().signOut();
      if (!result.ok) return { ok: false, message: errorMessage(result.error) };
      router.replace("/demo");
      return { ok: true, message: "You have been logged out." };
    });

  const handleCleanup = () =>
    startCleanup(async () => {
      const result = await runCleanup();
      addToast(result.message, result.ok ? "success" : "error");
      if (result.ok) router.refresh();
    });

  const handleRevoke = (sessionId: string) =>
    act(`session:${sessionId}`, async () => {
      const result = await authClient().revokeSession({ sessionId });
      if (!result.ok) return { ok: false, message: errorMessage(result.error) };
      setRevoked((set) => new Set(set).add(sessionId));
      return { ok: true, message: "Session revoked successfully." };
    });

  const handleRevokeAll = () =>
    act("sessions:all", async () => {
      const result = await authClient().revokeOtherSessions();
      if (!result.ok) return { ok: false, message: errorMessage(result.error) };
      setRevoked(new Set(sessions.filter((s) => !s.current).map((s) => s.id)));
      return { ok: true, message: "Other sessions revoked." };
    });

  const handleToggleAdmin = (user: DashboardData["users"][number]) =>
    act(`role:${user.id}`, async () => {
      const client = authClient();
      const isAdmin = user.roles.includes("admin");
      const result = isAdmin
        ? await client.admin.removeRole({ userId: user.id, role: "admin" })
        : await client.admin.assignRole({ userId: user.id, role: "admin" });

      if (!result.ok) {
        const message =
          result.error.code === "LAST_ADMIN" ? "There must always be at least one admin." : errorMessage(result.error);
        return { ok: false, message };
      }
      return { ok: true, message: isAdmin ? `${user.name} is no longer an admin.` : `${user.name} is now an admin.` };
    });

  const handleDeleteUser = (user: DashboardData["users"][number]) =>
    act(`delete:${user.id}`, async () => {
      const result = await authClient().admin.deleteUser({ userId: user.id });
      setToDelete(null);
      if (!result.ok) return { ok: false, message: errorMessage(result.error) };
      return { ok: true, message: `${user.name} was deleted.` };
    });

  const locked = busy !== null || isCleaning;

  return (
    <div className="min-h-screen">
      <div className="fixed inset-x-0 top-0 z-50 bg-[#0E0F12]">
        <Navbar />
      </div>

      <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 pb-12 pt-24 sm:gap-8 sm:px-6 sm:pt-28 lg:px-8">
        <section className="flex flex-col gap-4 border border-[#2A2C32] bg-[#17181C] p-5">
          <div className="flex flex-col gap-2">
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Admin Dashboard</h1>
            <p className="max-w-2xl text-sm leading-6 text-[#787878] sm:text-base">
              Manage system accounts and roles, and review your own session activity.
            </p>
          </div>

          <div className="flex w-full flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={handleLogout}
              disabled={locked}
              className="flex w-full min-w-0 flex-1 cursor-pointer items-center justify-center gap-2 border border-[#691919] bg-[#691919]/20 px-4 py-2.5 text-sm transition-colors hover:bg-transparent disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Logout size={18} stroke={1.5} />
              <span className="leading-none">{busy === "logout" ? "Logging out..." : "Logout"}</span>
            </button>

            <button
              type="button"
              onClick={handleCleanup}
              disabled={locked}
              className="flex w-full min-w-0 flex-1 cursor-pointer items-center justify-center gap-2 border border-[#FCB33B] bg-[#FCB33B]/10 px-4 py-2.5 text-sm transition-colors hover:bg-transparent disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Database size={18} stroke={1.5} />
              <span className="leading-none">{isCleaning ? "Cleaning up..." : "Data Cron"}</span>
            </button>
          </div>
        </section>

        <section className="flex w-full flex-col gap-4 border border-[#2A2C32] bg-[#17181C] p-4 shadow-lg sm:gap-5 sm:p-6">
          <div className="flex flex-col gap-1 border-b border-[#2A2C32] pb-4">
            <h2 className="text-lg font-semibold">Admin Details</h2>
            <p className="text-sm text-[#787878]">Administrator account information.</p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <AdminDetail label="Admin Name" value={admin.name?.trim() || "Admin"} icon={<User size={19} stroke={1.5} />} />
            <AdminDetail label="Email Address" value={admin.email} icon={<Mail size={18} stroke={1.5} />} />
            <AdminDetail label="Last Login" value={formatDate(admin.lastLogin, true)} icon={<Clock4 size={18} stroke={1.5} />} />
            <AdminDetail label="Account Created" value={formatDate(admin.createdAt, true)} icon={<Calendar size={18} stroke={1.5} />} />
          </div>
        </section>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <StatCard label="System Users" value={users.length} description="Verified accounts currently in the system." />
          <StatCard label="Admins" value={adminCount} description="Accounts with the admin role." />
          <StatCard label="Your Active Sessions" value={activeSessions} description="Devices signed in to this admin account." />
        </section>

        <section className="min-w-0 overflow-hidden border border-[#2A2C32] bg-[#17181C]">
          <div className="border-b border-[#2A2C32] p-3 sm:p-4">
            <div role="tablist" aria-label="Admin dashboard sections" className="grid grid-cols-2 gap-2">
              <button type="button" role="tab" aria-selected={tab === "users"} onClick={() => setTab("users")} className={tabClass(tab === "users")}>
                <UsersIcon size={17} />
                <span>System Users ( {users.length} )</span>
              </button>
              <button type="button" role="tab" aria-selected={tab === "sessions"} onClick={() => setTab("sessions")} className={tabClass(tab === "sessions")}>
                <Monitor size={17} stroke={1.5} />
                <span>Session History</span>
              </button>
            </div>
          </div>

          {tab === "sessions" && (
            <div role="tabpanel" className="flex flex-col gap-4 p-4 sm:gap-5 sm:p-6">
              <div className="flex flex-col items-center justify-center gap-4 border-b border-[#2A2C32] pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-center sm:text-left">
                  <h2 className="text-lg font-semibold">Admin Session History</h2>
                  <p className="mt-1 text-sm text-[#787878]">Manage devices signed in to your administrator account.</p>
                </div>
                <button
                  type="button"
                  onClick={handleRevokeAll}
                  disabled={activeOthers === 0 || locked}
                  className="flex w-full shrink-0 cursor-pointer items-center justify-center gap-2 border border-[#691919] bg-[#691919]/20 px-4 py-2.5 text-sm transition-colors hover:bg-transparent disabled:cursor-not-allowed disabled:border-[#2A2C32] disabled:bg-transparent disabled:text-[#555] sm:w-auto"
                >
                  <Logout size={18} stroke={1.5} />
                  <span className="leading-none">Revoke all ({activeOthers})</span>
                </button>
              </div>

              <div className="flex flex-col gap-3">
                {sessions.map((session) => {
                  const { browser, device } = describeDevice(session.userAgent);
                  const DeviceIcon = device === "mobile" ? Mobile : Monitor;
                  const isRevoked = revoked.has(session.id);

                  return (
                    <article
                      key={session.id}
                      className={`flex min-w-0 flex-col justify-between gap-3 border p-3 sm:flex-row sm:items-stretch sm:gap-4 sm:p-4 ${
                        session.current ? "border-[#BA5B55]/40 bg-[#BA5B55]/5" : "border-[#2A2C32] bg-[#0E0F12]"
                      } ${isRevoked ? "opacity-75" : ""}`}
                    >
                      <div className="flex min-w-0 flex-1 items-stretch gap-3 sm:gap-4">
                        <div className="flex shrink-0 items-center justify-center self-stretch border border-[#2A2C32] bg-[#1C1D22] px-3 text-[#787878] sm:px-4">
                          <DeviceIcon size={22} stroke={1.5} />
                        </div>
                        <div className="flex min-w-0 flex-col justify-center py-0.5">
                          <h3 className="wrap-break-word text-sm font-semibold">
                            {browser} on {device === "mobile" ? "Mobile" : "Desktop"}
                          </h3>
                          <div className="mt-2 flex flex-col gap-1.5 text-xs text-[#787878] sm:gap-2">
                            <span className="flex items-start gap-1.5 break-all">
                              <Globe size={14} stroke={1.5} className="mt-0.5 shrink-0" />
                              <span>{session.ipAddress ?? "Unknown IP"}</span>
                            </span>
                            <span className="flex items-start gap-1.5">
                              <Clock4 size={14} stroke={1.5} className="mt-0.5 shrink-0" />
                              <span>{formatDate(session.createdAt, true)}</span>
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="mt-2 flex w-full shrink-0 items-center justify-center sm:mt-0 sm:w-auto sm:justify-end">
                        {session.current ? (
                          <span className="w-full border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-center text-xs font-medium text-emerald-400 sm:w-auto">
                            Current Session
                          </span>
                        ) : isRevoked ? (
                          <span className="w-full cursor-not-allowed border border-[#2A2C32] px-3 py-2 text-center text-xs text-[#787878] sm:w-auto">
                            Revoked
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleRevoke(session.id)}
                            disabled={locked}
                            className={`${smallButton} border-[#691919] bg-[#691919]/20 hover:bg-transparent`}
                          >
                            <Logout size={15} stroke={1.5} />
                            {busy === `session:${session.id}` ? "Revoking..." : "Revoke"}
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {tab === "users" && (
            <div role="tabpanel" className="flex min-w-0 flex-col gap-4 p-4 sm:gap-5 sm:p-6">
              <div className="flex flex-col gap-3 border-b border-[#2A2C32] pb-4 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <h2 className="text-lg font-semibold">System Users</h2>
                  <p className="mt-1 text-sm leading-6 text-[#787878]">
                    Every verified account. Give or take the admin role, or delete an account.
                  </p>
                </div>
                <div className="flex flex-wrap gap-3 text-xs">
                  <span className="flex items-center gap-1.5 text-[#787878]">
                    <span className="h-2 w-2 rounded-full bg-[#BA5B55]" />
                    Active: {users.length}
                  </span>
                </div>
              </div>

              <div className="flex flex-col gap-3">
                {users.length === 0 && <p className="py-6 text-center text-sm text-[#787878]">No users found.</p>}

                {users.map((user) => {
                  const isSelf = user.id === admin.id;
                  const isAdmin = user.roles.includes("admin");

                  return (
                    <article
                      key={user.id}
                      className="flex min-w-0 flex-col gap-4 border border-[#2A2C32] bg-[#0E0F12] p-3.5 transition-colors hover:border-[#BA5B55]/30 sm:p-4"
                    >
                      <div className="flex min-w-0 items-center gap-3 sm:gap-4">
                        <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-full border border-[#2A2C32] bg-[#17181C] sm:h-16 sm:w-16">
                          <Avatar url={user.image} name={user.name} letterClassName="text-lg text-[#BA5B55]" />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="wrap-break-word text-sm font-semibold leading-5 sm:text-base">{user.name}</h3>
                            {user.roles.map((role) => (
                              <span
                                key={role}
                                className={`border px-2 py-0.5 text-[11px] font-medium leading-none ${
                                  role === "admin"
                                    ? "border-[#FCB33B]/40 bg-[#FCB33B]/10 text-[#FCB33B]"
                                    : "border-[#2A2C32] bg-[#1C1D22] text-[#787878]"
                                }`}
                              >
                                {role}
                              </span>
                            ))}
                            {isSelf && <span className="text-[11px] text-[#787878]">(you)</span>}
                          </div>
                          <p className="mt-1 break-all text-xs leading-none text-[#787878] sm:text-sm">{user.email}</p>
                        </div>
                      </div>

                      <div className="flex flex-col gap-3 border-t border-[#2A2C32] pt-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex min-w-0 items-stretch gap-3">
                          <div className="flex shrink-0 items-center justify-center self-stretch border border-[#2A2C32] bg-[#1C1D22] px-3 text-[#BA5B55]">
                            <Calendar size={20} stroke={1.5} />
                          </div>
                          <div className="min-w-0 self-center">
                            <p className="text-xs font-medium text-[#787878]">Account Created</p>
                            <p className="mt-1 text-sm font-medium leading-5">{formatDate(user.createdAt, true)}</p>
                          </div>
                        </div>

                        <div className="flex flex-col gap-2 sm:flex-row">
                          <button
                            type="button"
                            onClick={() => handleToggleAdmin(user)}
                            disabled={locked}
                            className={`${smallButton} border-[#BA5B55] bg-[#BA5B55]/20 hover:bg-transparent`}
                          >
                            {busy === `role:${user.id}` ? "Saving..." : isAdmin ? "Remove admin" : "Make admin"}
                          </button>
                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() => setToDelete(user)}
                              disabled={locked}
                              className={`${smallButton} border-[#691919] bg-[#691919]/20 hover:bg-transparent`}
                            >
                              <Trash size={15} stroke={1.5} />
                              {busy === `delete:${user.id}` ? "Deleting..." : "Delete"}
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </main>

      {toDelete && (
        <div
          className="fixed inset-0 z-110 flex items-center justify-center bg-[#0E0F12]/93 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) setToDelete(null);
          }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-user-title"
            className="flex w-full max-w-sm flex-col items-center border border-[#2A2C32] bg-[#17181C] p-6 shadow-2xl"
          >
            <h2 id="delete-user-title" className="text-lg font-semibold">
              Delete User
            </h2>
            <p className="mt-3 text-center text-sm leading-relaxed text-[#787878]">
              Permanently delete <span className="font-semibold text-[#EAEAEA]">{toDelete.name}</span> (
              <span className="break-all">{toDelete.email}</span>), with their photo and sessions?
            </p>
            <div className="mt-5 flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setToDelete(null)}
                className="min-w-30 cursor-pointer border border-[#2A2C32] bg-[#0E0F12] px-4 py-2.5 text-sm text-[#787878] transition-colors hover:border-[#787878] hover:text-[#EAEAEA] disabled:cursor-not-allowed disabled:opacity-50"
              >
                No
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => handleDeleteUser(toDelete)}
                className="flex min-w-30 cursor-pointer items-center justify-center border border-[#691919] bg-[#691919]/20 px-4 py-2.5 text-sm transition-colors hover:bg-transparent disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === `delete:${toDelete.id}` ? "Deleting..." : "Yes, delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
