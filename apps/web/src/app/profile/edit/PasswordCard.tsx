"use client";

import { Password } from "@mynaui/icons-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { IconField, PasswordField } from "@/components/FormFields";
import { primaryButtonClass, secondaryButtonClass } from "@/components/formStyles";
import { authClient } from "@/lib/client";
import { errorMessage } from "@/lib/messages";
import type { ClientUserData } from "@/lib/server/session";
import { OTP_LENGTH, PASSWORD_RULE, digitsOnly, isValidOtp, passwordError } from "@/lib/validation";
import { useToastStore } from "@/toast/toastStore";

import Card from "./Card";

/**
 * With a password: change it (needs the current one).
 * Without one (Google sign-in): add one, confirmed by an emailed code.
 */
export default function PasswordCard({ user }: { user: ClientUserData }) {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);

  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmNext, setConfirmNext] = useState("");
  const [verificationId, setVerificationId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<null | "sending" | "saving">(null);

  function clear() {
    setCurrent("");
    setNext("");
    setConfirmNext("");
    setCode("");
    setVerificationId(null);
  }

  function newPasswordProblem(): string | null {
    if (!next || !confirmNext) return "Enter the new password twice.";
    const weak = passwordError(next);
    if (weak) return weak;
    if (next !== confirmNext) return "The new passwords do not match.";
    return null;
  }

  async function handleChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    if (!current) return addToast("Please enter your current password.", "error");
    const problem = newPasswordProblem();
    if (problem) return addToast(problem, "error");

    setBusy("saving");
    const result = await authClient().changePassword({ currentPassword: current, newPassword: next });
    setBusy(null);

    if (!result.ok) return addToast(errorMessage(result.error), "error");

    const others = result.data.revokedSessions;
    addToast(
      `Password changed.${others ? ` ${others} other device${others === 1 ? " was" : "s were"} signed out.` : ""}`,
      "success",
    );
    clear();
  }

  async function sendCode() {
    setBusy("sending");
    const result = await authClient().requestAddPassword();
    setBusy(null);

    if (!result.ok) return addToast(errorMessage(result.error), "error");
    setVerificationId(result.data.verification.verificationId);
    addToast(`We sent a code to ${user.email}.`, "success");
  }

  async function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !verificationId) return;

    if (!isValidOtp(code)) return addToast("Enter the six-digit code from your email.", "error");
    const problem = newPasswordProblem();
    if (problem) return addToast(problem, "error");

    setBusy("saving");
    const result = await authClient().addPassword({ verificationId, code, newPassword: next });
    setBusy(null);

    if (!result.ok) return addToast(errorMessage(result.error), "error");

    addToast("Password added. You can now log in with your email and password.", "success");
    clear();
    router.refresh();
  }

  const newFields = (
    <>
      <PasswordField
        placeholder="New password"
        autoComplete="new-password"
        value={next}
        onChange={(event) => setNext(event.target.value)}
        showLabel="Show new password"
        hideLabel="Hide new password"
        disabled={busy !== null}
      />
      <PasswordField
        placeholder="Confirm new password"
        autoComplete="new-password"
        value={confirmNext}
        onChange={(event) => setConfirmNext(event.target.value)}
        showLabel="Show confirmation password"
        hideLabel="Hide confirmation password"
        disabled={busy !== null}
      />
      <p className="-mt-2 text-xs leading-relaxed text-[#787878]">Use {PASSWORD_RULE}.</p>
    </>
  );

  if (user.hasPassword) {
    return (
      <Card title="Password" description="Your current password is needed to set a new one.">
        <form onSubmit={handleChange} className="flex flex-col gap-4">
          <PasswordField
            placeholder="Current password"
            autoComplete="current-password"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
            showLabel="Show current password"
            hideLabel="Hide current password"
            disabled={busy !== null}
          />

          {newFields}

          <button type="submit" disabled={busy !== null} className={primaryButtonClass}>
            <span className="leading-none">{busy === "saving" ? "Changing password..." : "Change password"}</span>
          </button>

          <p className="text-center text-xs leading-relaxed text-[#787878]">
            Note: Other devices are signed out after your password changes.
          </p>
        </form>
      </Card>
    );
  }

  return (
    <Card
      title="Password"
      description="You sign in with Google. Add a password to also sign in with your email."
    >
      {!verificationId ? (
        <button type="button" onClick={sendCode} disabled={busy !== null} className={secondaryButtonClass}>
          <span className="leading-none">{busy === "sending" ? "Sending..." : `Send a code to ${user.email}`}</span>
        </button>
      ) : (
        <form onSubmit={handleAdd} className="flex flex-col gap-4">
          <IconField
            icon={Password}
            inputClassName="tracking-wider"
            placeholder="Code from your email"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={OTP_LENGTH}
            value={code}
            onChange={(event) => setCode(digitsOnly(event.target.value))}
            disabled={busy !== null}
          />

          {newFields}

          <button type="submit" disabled={busy !== null} className={primaryButtonClass}>
            <span className="leading-none">{busy === "saving" ? "Adding password..." : "Add password"}</span>
          </button>
        </form>
      )}
    </Card>
  );
}
