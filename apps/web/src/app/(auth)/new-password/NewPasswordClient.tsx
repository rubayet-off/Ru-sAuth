"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { PasswordField } from "@/components/FormFields";
import { primaryButtonClass } from "@/components/formStyles";
import { authClient } from "@/lib/client";
import { clearFlow, readResetCode } from "@/lib/flow";
import { errorMessage } from "@/lib/messages";
import { PASSWORD_MIN_LENGTH, PASSWORD_RULE, passwordError } from "@/lib/validation";
import { useToastStore } from "@/toast/toastStore";

export default function NewPasswordClient() {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);

  const [reset, setReset] = useState<{ verificationId: string; code: string } | null>(null);
  const [isPending, setIsPending] = useState(false);

  useEffect(() => {
    const saved = readResetCode();
    if (!saved) {
      router.replace("/forgot-password");
      return;
    }
    setReset(saved);
  }, [router]);

  if (!reset) return <p className="text-sm text-[#787878]">Loading...</p>;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reset || isPending) return;

    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get("newPassword") ?? "");
    const confirmPassword = String(form.get("confirmPassword") ?? "");

    if (!newPassword || !confirmPassword) return addToast("Both password fields are required.", "error");
    const weak = passwordError(newPassword);
    if (weak) return addToast(weak, "error");
    if (newPassword !== confirmPassword) return addToast("The passwords do not match.", "error");

    setIsPending(true);

    try {
      const result = await authClient().resetPassword({ ...reset, newPassword });

      if (!result.ok) {
        addToast(errorMessage(result.error), "error");
        // A used-up or expired code cannot be retried: start again.
        if (result.error.code === "INVALID_CODE" || result.error.code === "TOO_MANY_ATTEMPTS") {
          clearFlow();
          router.replace("/forgot-password");
        }
        return;
      }

      clearFlow();
      addToast("Password changed. Please log in with your new password.", "success");
      router.replace("/login");
      router.refresh();
    } finally {
      setIsPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <p className="text-sm text-[#787878]">Enter your new password here. Use {PASSWORD_RULE}.</p>

      <div className="flex flex-col gap-4">
        <PasswordField
          name="newPassword"
          placeholder="Enter new password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          showLabel="Show new password"
          hideLabel="Hide new password"
          required
        />
        <PasswordField
          name="confirmPassword"
          placeholder="Confirm new password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          showLabel="Show confirmation password"
          hideLabel="Hide confirmation password"
          required
        />
      </div>

      <button type="submit" disabled={isPending} className={`mt-2 ${primaryButtonClass}`}>
        <span className="leading-none">{isPending ? "Changing password..." : "Change password"}</span>
      </button>

      <p className="mt-1 text-center text-xs leading-relaxed text-[#787878]">
        Note: You will be logged out from all active sessions after changing your password.
      </p>
    </form>
  );
}
