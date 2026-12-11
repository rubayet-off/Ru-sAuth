"use client";

import { Password, Refresh } from "@mynaui/icons-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { IconField } from "@/components/FormFields";
import { linkClass, primaryButtonClass, secondaryButtonClass } from "@/components/formStyles";
import { authClient } from "@/lib/client";
import { clearFlow, readFlow, saveFlow, saveResetCode, type CodeFlow } from "@/lib/flow";
import { errorMessage } from "@/lib/messages";
import { OTP_LENGTH, digitsOnly, isValidOtp } from "@/lib/validation";
import { useToastStore } from "@/toast/toastStore";

/** The code step for sign-up and for forgotten passwords. The email is shown only here. */
export default function VerifyClient() {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);

  const [flow, setFlow] = useState<CodeFlow | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [isResending, setIsResending] = useState(false);

  useEffect(() => {
    const saved = readFlow();
    if (!saved) {
      router.replace("/login");
      return;
    }
    setFlow(saved);
  }, [router]);

  if (!flow) return <p className="text-sm text-[#787878]">Loading...</p>;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!flow || isPending || isResending) return;

    const code = String(new FormData(event.currentTarget).get("otp") ?? "").trim();
    if (!isValidOtp(code)) return addToast("Enter the six-digit verification code.", "error");

    setIsPending(true);

    try {
      const client = authClient();

      if (flow.purpose === "reset") {
        // Checks the code without using it up; the next page uses it.
        const checked = await client.checkResetCode({ verificationId: flow.verificationId, code });
        if (!checked.ok) return addToast(errorMessage(checked.error), "error");

        saveResetCode({ verificationId: flow.verificationId, code });
        addToast("Code verified. Choose a new password.", "success");
        router.replace("/new-password");
        return;
      }

      const verified = await client.verifyEmail({ verificationId: flow.verificationId, code });
      if (!verified.ok) return addToast(errorMessage(verified.error), "error");

      clearFlow();
      addToast("Your email is verified. Welcome!", "success");
      router.replace(verified.data.session ? "/demo" : "/login");
      router.refresh();
    } finally {
      setIsPending(false);
    }
  }

  async function handleResend() {
    if (!flow || isPending || isResending) return;

    setIsResending(true);

    try {
      const result = await authClient().resendCode({ verificationId: flow.verificationId });
      if (!result.ok) return addToast(errorMessage(result.error), "error");

      // The new code has a new id; the old one no longer works.
      const next = { ...flow, verificationId: result.data.verification.verificationId };
      saveFlow(next);
      setFlow(next);
      addToast("A new code is on its way.", "success");
    } finally {
      setIsResending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <p className="text-sm leading-relaxed text-[#787878]">
        Verification code sent to <span className="break-all font-medium text-[#EAEAEA]">{flow.email}</span>. Check your
        inbox or spam folder.
      </p>

      <IconField
        icon={Password}
        inputClassName="tracking-wider"
        type="text"
        name="otp"
        placeholder="Enter 6-digit code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={OTP_LENGTH}
        required
        onInput={(event) => {
          event.currentTarget.value = digitsOnly(event.currentTarget.value);
        }}
      />

      <button type="submit" disabled={isPending || isResending} className={`mt-1 ${primaryButtonClass}`}>
        <span className="leading-none">{isPending ? "Verifying..." : "Verify OTP"}</span>
      </button>

      <button type="button" onClick={handleResend} disabled={isPending || isResending} className={secondaryButtonClass}>
        <Refresh size={16} stroke={1.5} />
        <span className="leading-none">{isResending ? "Resending..." : "Resend OTP"}</span>
      </button>

      <div className="mt-2 flex justify-center">
        <button
          type="button"
          onClick={() => {
            clearFlow();
            router.replace("/login");
          }}
          className={`cursor-pointer ${linkClass}`}
        >
          Back to login
        </button>
      </div>
    </form>
  );
}
