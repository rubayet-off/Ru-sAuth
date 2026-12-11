"use client";

import { Mail, Password } from "@mynaui/icons-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import type { Confirmation } from "@rusauth/client";

import { IconField, PasswordField } from "@/components/FormFields";
import { linkClass, primaryButtonClass, secondaryButtonClass } from "@/components/formStyles";
import { authClient } from "@/lib/client";
import { errorMessage } from "@/lib/messages";
import type { ClientUserData } from "@/lib/server/session";
import { EMAIL_MAX_LENGTH, OTP_LENGTH, digitsOnly, isValidEmail, isValidOtp, normalizeEmail } from "@/lib/validation";
import { useToastStore } from "@/toast/toastStore";

import Card, { InfoBox } from "./Card";

type Step =
  | { name: "form" }
  | { name: "confirm-new"; newEmail: string; verificationId: string };

/**
 * Changing email, in two steps:
 * 1. prove it's you (password, or a code sent to your current email) and
 *    enter the new address: a code is sent there;
 * 2. enter that code: the email changes.
 */
export default function EmailCard({ user }: { user: ClientUserData }) {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);

  const [step, setStep] = useState<Step>({ name: "form" });
  const [method, setMethod] = useState<"password" | "code">(user.hasPassword ? "password" : "code");
  const [newEmail, setNewEmail] = useState("");
  const [password, setPassword] = useState("");
  const [proofId, setProofId] = useState<string | null>(null);
  const [proofCode, setProofCode] = useState("");
  const [newCode, setNewCode] = useState("");
  const [busy, setBusy] = useState<null | "proof" | "request" | "confirm">(null);

  function reset() {
    setStep({ name: "form" });
    setNewEmail("");
    setPassword("");
    setProofId(null);
    setProofCode("");
    setNewCode("");
  }

  async function sendProofCode() {
    setBusy("proof");
    const result = await authClient().requestConfirmationCode({ action: "change-email" });
    setBusy(null);

    if (!result.ok) return addToast(errorMessage(result.error), "error");
    setProofId(result.data.verification.verificationId);
    addToast(`We sent a code to ${user.email}.`, "success");
  }

  async function handleRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    const email = normalizeEmail(newEmail);
    if (!isValidEmail(email)) return addToast("Please enter a valid new email address.", "error");
    if (email === user.email) return addToast("That is already your email address.", "error");

    let confirm: Confirmation;
    if (method === "password") {
      if (!password) return addToast("Please enter your current password.", "error");
      confirm = { password };
    } else {
      if (!proofId) return addToast("Send the code to your current email first.", "error");
      if (!isValidOtp(proofCode)) return addToast("Enter the six-digit code from your current email.", "error");
      confirm = { verificationId: proofId, code: proofCode };
    }

    setBusy("request");
    const result = await authClient().requestEmailChange({ newEmail: email, confirm });
    setBusy(null);

    if (!result.ok) {
      // A used email code cannot be tried again.
      if (method === "code" && result.error.code !== "INVALID_CODE") setProofId(null);
      return addToast(errorMessage(result.error), "error");
    }

    setPassword("");
    setProofId(null);
    setProofCode("");
    setStep({ name: "confirm-new", newEmail: email, verificationId: result.data.verification.verificationId });
    addToast(`We sent a code to ${email}.`, "success");
  }

  async function handleConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || step.name !== "confirm-new") return;
    if (!isValidOtp(newCode)) return addToast("Enter the six-digit code from your new email.", "error");

    setBusy("confirm");
    const result = await authClient().confirmEmailChange({ verificationId: step.verificationId, code: newCode });
    setBusy(null);

    if (!result.ok) return addToast(errorMessage(result.error), "error");

    const others = result.data.revokedSessions;
    addToast(
      `Email changed to ${result.data.user.email}.${others ? ` ${others} other device${others === 1 ? " was" : "s were"} signed out.` : ""}`,
      "success",
    );
    reset();
    router.refresh();
  }

  const codeField = (value: string, onChange: (value: string) => void, placeholder: string) => (
    <IconField
      icon={Password}
      inputClassName="tracking-wider"
      placeholder={placeholder}
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={OTP_LENGTH}
      value={value}
      onChange={(event) => onChange(digitsOnly(event.target.value))}
      disabled={busy !== null}
    />
  );

  return (
    <Card title="Email Address" description="Changing it needs a check that it's you, then a code sent to the new address.">
      <InfoBox label="Current email" value={user.email} />

      {step.name === "form" ? (
        <form onSubmit={handleRequest} className="flex flex-col gap-4">
          <IconField
            icon={Mail}
            type="email"
            placeholder="Enter new email"
            autoComplete="email"
            maxLength={EMAIL_MAX_LENGTH}
            value={newEmail}
            onChange={(event) => setNewEmail(event.target.value)}
            disabled={busy !== null}
            required
          />

          <div className="flex flex-col gap-3 border border-[#2A2C32] bg-[#0E0F12] p-4">
            <p className="text-sm font-medium">Verify it&apos;s you</p>

            {method === "password" ? (
              <PasswordField
                placeholder="Enter current password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={busy !== null}
              />
            ) : proofId ? (
              codeField(proofCode, setProofCode, "Code from your current email")
            ) : (
              <button type="button" onClick={sendProofCode} disabled={busy !== null} className={secondaryButtonClass}>
                <span className="leading-none">
                  {busy === "proof" ? "Sending..." : `Send a code to ${user.email}`}
                </span>
              </button>
            )}

            {user.hasPassword && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setMethod(method === "password" ? "code" : "password")}
                className={`cursor-pointer self-start ${linkClass}`}
              >
                {method === "password" ? "Verify with an email code instead" : "Verify with my password instead"}
              </button>
            )}
          </div>

          <button type="submit" disabled={busy !== null} className={primaryButtonClass}>
            <span className="leading-none">{busy === "request" ? "Sending code..." : "Send code to new email"}</span>
          </button>
        </form>
      ) : (
        <form onSubmit={handleConfirm} className="flex flex-col gap-4">
          <p className="text-sm leading-relaxed text-[#787878]">
            Verification code sent to <span className="break-all font-medium text-[#EAEAEA]">{step.newEmail}</span>. Check
            your inbox or spam folder.
          </p>

          {codeField(newCode, setNewCode, "Enter 6-digit code")}

          <button type="submit" disabled={busy !== null} className={primaryButtonClass}>
            <span className="leading-none">{busy === "confirm" ? "Verifying..." : "Confirm new email"}</span>
          </button>
          <button type="button" onClick={reset} disabled={busy !== null} className={secondaryButtonClass}>
            <span className="leading-none">Cancel</span>
          </button>

          <p className="text-center text-xs leading-relaxed text-[#787878]">
            Note: Other devices are signed out after your email changes, and your old address gets a notice.
          </p>
        </form>
      )}
    </Card>
  );
}
