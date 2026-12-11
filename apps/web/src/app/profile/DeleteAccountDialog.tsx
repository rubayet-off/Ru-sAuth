"use client";

import { Password } from "@mynaui/icons-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { IconField, PasswordField } from "@/components/FormFields";
import { linkClass } from "@/components/formStyles";
import { authClient } from "@/lib/client";
import { errorMessage } from "@/lib/messages";
import type { ClientUserData } from "@/lib/server/session";
import { OTP_LENGTH, digitsOnly, isValidOtp } from "@/lib/validation";
import { useToastStore } from "@/toast/toastStore";

/**
 * Asks "are you sure?" and then for proof: the password, or a code sent to
 * the account's email (the only choice for Google-only accounts).
 */
export default function DeleteAccountDialog({ user, onClose }: { user: ClientUserData; onClose: () => void }) {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);

  const [method, setMethod] = useState<"password" | "code">(user.hasPassword ? "password" : "code");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [verificationId, setVerificationId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"sending" | "deleting" | null>(null);

  async function sendCode() {
    setBusy("sending");
    const result = await authClient().requestConfirmationCode({ action: "delete-account" });
    setBusy(null);

    if (!result.ok) return addToast(errorMessage(result.error), "error");
    setVerificationId(result.data.verification.verificationId);
    addToast(`We sent a code to ${user.email}.`, "success");
  }

  async function handleDelete() {
    if (busy) return;

    let confirm: { password: string } | { verificationId: string; code: string };

    if (method === "password") {
      if (!password) return addToast("Please enter your password.", "error");
      confirm = { password };
    } else {
      if (!verificationId) return addToast("Send the code to your email first.", "error");
      if (!isValidOtp(code)) return addToast("Enter the six-digit code.", "error");
      confirm = { verificationId, code };
    }

    setBusy("deleting");
    const result = await authClient().deleteAccount({ confirm });
    setBusy(null);

    if (!result.ok) {
      const message =
        result.error.code === "LAST_ADMIN"
          ? "You are the last admin. Make someone else an admin first."
          : errorMessage(result.error);
      return addToast(message, "error");
    }

    addToast("Your account has been deleted.", "success");
    router.replace("/demo");
    router.refresh();
  }

  const disabled = busy !== null;

  return (
    <div
      className="fixed inset-0 z-110 flex items-center justify-center bg-[#0E0F12]/93 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !disabled) onClose();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-account-title"
        className="flex w-full max-w-sm flex-col items-center border border-[#2A2C32] bg-[#17181C] p-6 shadow-2xl"
      >
        <h2 id="delete-account-title" className="text-lg font-semibold">
          Delete Account
        </h2>

        <p className="mt-3 text-center text-sm leading-relaxed text-[#787878]">
          This permanently deletes your account, photo and sessions. To be sure it&apos;s you,{" "}
          {method === "password" ? "enter your password." : "enter the code we email you."}
        </p>

        <div className="mt-5 flex w-full flex-col gap-3">
          {method === "password" ? (
            <PasswordField
              placeholder="Enter your password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={disabled}
            />
          ) : verificationId ? (
            <IconField
              icon={Password}
              inputClassName="tracking-wider"
              placeholder="Enter 6-digit code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={OTP_LENGTH}
              value={code}
              onChange={(event) => setCode(digitsOnly(event.target.value))}
              disabled={disabled}
            />
          ) : (
            <button
              type="button"
              onClick={sendCode}
              disabled={disabled}
              className="w-full cursor-pointer border border-[#2A2C32] bg-[#0E0F12] px-4 py-2.5 text-sm transition-colors hover:border-[#BA5B55] hover:text-[#BA5B55] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === "sending" ? "Sending..." : "Send code to my email"}
            </button>
          )}

          {user.hasPassword && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => setMethod(method === "password" ? "code" : "password")}
              className={`cursor-pointer self-center ${linkClass}`}
            >
              {method === "password" ? "Use an email code instead" : "Use my password instead"}
            </button>
          )}
        </div>

        <div className="mt-5 flex items-center justify-center gap-3">
          <button
            type="button"
            disabled={disabled}
            onClick={onClose}
            className="min-w-30 cursor-pointer border border-[#2A2C32] bg-[#0E0F12] px-4 py-2.5 text-sm text-[#787878] transition-colors hover:border-[#787878] hover:text-[#EAEAEA] disabled:cursor-not-allowed disabled:opacity-50"
          >
            No
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={handleDelete}
            className="flex min-w-30 cursor-pointer items-center justify-center border border-[#691919] bg-[#691919]/20 px-4 py-2.5 text-sm transition-colors hover:bg-transparent disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy === "deleting" ? "Deleting..." : "Yes, delete"}
          </button>
        </div>
      </div>
    </div>
  );
}
