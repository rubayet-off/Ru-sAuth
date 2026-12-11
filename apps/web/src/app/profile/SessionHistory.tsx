"use client";

import { Clock4, Globe, Logout, Mobile, Monitor } from "@mynaui/icons-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import type { ClientSession } from "@rusauth/client";

import { authClient } from "@/lib/client";
import { describeDevice, formatDate } from "@/lib/format";
import { errorMessage } from "@/lib/messages";
import { useToastStore } from "@/toast/toastStore";

type Row = ClientSession & { current: boolean; revoked: boolean };

/** Every device signed in to this account; any of them can be signed out. */
export default function SessionHistory() {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);

  const [sessions, setSessions] = useState<Row[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isRevokingAll, setIsRevokingAll] = useState(false);

  const activeOthers = sessions.filter((s) => !s.current && !s.revoked).length;

  const load = useCallback(async () => {
    const result = await authClient().listSessions();

    if (!result.ok) {
      if (result.error.code === "UNAUTHORIZED") {
        router.replace("/login");
        router.refresh();
        return;
      }
      setLoadError(errorMessage(result.error));
    } else {
      setLoadError(null);
      setSessions(result.data.sessions.map((s) => ({ ...s, revoked: false })));
    }

    setIsLoading(false);
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRevoke(session: Row) {
    if (session.current || session.revoked || busyId || isRevokingAll) return;
    setBusyId(session.id);

    const result = await authClient().revokeSession({ sessionId: session.id });

    if (!result.ok) addToast(errorMessage(result.error), "error");
    else {
      setSessions((list) => list.map((s) => (s.id === session.id ? { ...s, revoked: true } : s)));
      addToast("Session revoked successfully.", "success");
    }

    setBusyId(null);
  }

  async function handleRevokeAll() {
    if (activeOthers === 0 || isRevokingAll || busyId) return;
    setIsRevokingAll(true);

    const result = await authClient().revokeOtherSessions();

    if (!result.ok) addToast(errorMessage(result.error), "error");
    else {
      setSessions((list) => list.map((s) => (s.current ? s : { ...s, revoked: true })));
      addToast(`Signed out ${result.data.revoked} other device${result.data.revoked === 1 ? "" : "s"}.`, "success");
    }

    setIsRevokingAll(false);
  }

  return (
    <section className="flex w-full flex-col gap-4 border border-[#2A2C32] bg-[#17181C] p-6 sm:p-8">
      <div className="flex flex-col items-center justify-center gap-4 border-b border-[#2A2C32] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="text-center sm:text-left">
          <h2 className="text-lg font-semibold">Session History</h2>
          <p className="mt-1 text-sm text-[#787878]">Manage devices signed in to your account.</p>
        </div>

        <button
          type="button"
          onClick={handleRevokeAll}
          disabled={isLoading || isRevokingAll || !!busyId || activeOthers === 0}
          className="flex w-full shrink-0 cursor-pointer items-center justify-center gap-2 border border-[#691919] bg-[#691919]/20 px-4 py-2.5 text-sm transition-colors hover:bg-transparent disabled:cursor-not-allowed disabled:border-[#2A2C32] disabled:bg-transparent disabled:text-[#555] sm:w-auto"
        >
          <Logout size={18} stroke={1.5} />
          <span className="leading-none">{isRevokingAll ? "Revoking..." : `Revoke all (${activeOthers})`}</span>
        </button>
      </div>

      {isLoading ? (
        <p className="py-8 text-center text-sm text-[#787878]">Loading session history...</p>
      ) : loadError ? (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <p className="text-sm text-rose-400">{loadError}</p>
          <button
            type="button"
            onClick={() => {
              setIsLoading(true);
              void load();
            }}
            className="cursor-pointer border border-[#2A2C32] px-4 py-2 text-sm text-[#787878] transition-colors hover:border-[#BA5B55] hover:text-[#EAEAEA]"
          >
            Try again
          </button>
        </div>
      ) : (
        <div className="mt-2 flex flex-col gap-3">
          {sessions.map((session) => {
            const { browser, device } = describeDevice(session.userAgent);

            return (
              <div
                key={session.id}
                className={`flex flex-col justify-between gap-3 border p-3 sm:flex-row sm:items-stretch sm:gap-4 sm:p-4 ${
                  session.current ? "border-[#BA5B55]/40 bg-[#BA5B55]/5" : "border-[#2A2C32] bg-[#0E0F12]"
                }`}
              >
                <div className="flex min-w-0 flex-1 items-stretch gap-3 sm:gap-4">
                  <div className="flex shrink-0 items-center justify-center self-stretch border border-[#2A2C32] bg-[#1C1D22] px-3 text-[#787878] sm:px-4">
                    {device === "mobile" ? <Mobile size={22} stroke={1.5} /> : <Monitor size={22} stroke={1.5} />}
                  </div>

                  <div className="flex min-w-0 flex-col justify-center py-0.5">
                    <h3 className="wrap-break-word text-sm font-semibold">
                      {browser} on {device === "mobile" ? "Mobile" : "Desktop"}
                    </h3>
                    <div className="mt-2 flex flex-col gap-1.5 text-xs text-[#787878] sm:gap-2">
                      <span className="flex items-center gap-1.5 break-all">
                        <Globe size={14} stroke={1.5} className="shrink-0" />
                        {session.ipAddress ?? "Unknown IP"}
                      </span>
                      <span className="flex items-center gap-1.5">
                        <Clock4 size={14} stroke={1.5} className="shrink-0" />
                        {formatDate(session.createdAt, true)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-2 flex w-full shrink-0 items-center justify-center sm:mt-0 sm:w-auto sm:justify-end">
                  {session.current ? (
                    <span className="w-full border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-center text-xs font-medium text-emerald-400 sm:w-auto">
                      Current Session
                    </span>
                  ) : session.revoked ? (
                    <span className="w-full cursor-not-allowed border border-[#2A2C32] px-3 py-2 text-center text-xs text-[#787878] sm:w-auto">
                      Revoked
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={isRevokingAll || busyId !== null}
                      onClick={() => void handleRevoke(session)}
                      className="flex w-full cursor-pointer items-center justify-center gap-1 border border-[#691919] bg-[#691919]/20 px-3 py-2 text-xs transition-colors hover:bg-transparent disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                    >
                      <Logout size={15} stroke={1.5} />
                      {busyId === session.id ? "Revoking..." : "Revoke"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
