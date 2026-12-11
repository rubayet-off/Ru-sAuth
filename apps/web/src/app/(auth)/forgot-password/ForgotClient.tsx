"use client";

import { Mail } from "@mynaui/icons-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { IconField } from "@/components/FormFields";
import { linkClass, primaryButtonClass } from "@/components/formStyles";
import { authClient } from "@/lib/client";
import { saveFlow } from "@/lib/flow";
import { errorMessage } from "@/lib/messages";
import { EMAIL_MAX_LENGTH, isValidEmail, normalizeEmail } from "@/lib/validation";
import { useToastStore } from "@/toast/toastStore";

export default function ForgotClient() {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);
  const [isPending, setIsPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending) return;

    const email = normalizeEmail(String(new FormData(event.currentTarget).get("email") ?? ""));
    if (!email) return addToast("Please enter your email address.", "error");
    if (!isValidEmail(email)) return addToast("Please enter a valid email address.", "error");

    setIsPending(true);

    try {
      // The answer is the same whether or not an account exists.
      const result = await authClient().forgotPassword({ email });
      if (!result.ok) return addToast(errorMessage(result.error), "error");

      saveFlow({ purpose: "reset", verificationId: result.data.verification.verificationId, email });
      addToast("If an account exists for this email, a code is on its way.", "success");
      router.push("/verify");
    } finally {
      setIsPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">No worries, reset your password.</p>
        <p className="text-sm text-[#787878]">Enter your email to receive a password reset code.</p>
      </div>

      <IconField
        icon={Mail}
        type="email"
        name="email"
        placeholder="Enter email"
        autoComplete="email"
        maxLength={EMAIL_MAX_LENGTH}
        required
      />

      <button type="submit" disabled={isPending} className={`mt-2 ${primaryButtonClass}`}>
        <span className="leading-none">{isPending ? "Sending OTP..." : "Send OTP"}</span>
      </button>

      <div className="mt-2 flex justify-center">
        <Link href="/login" className={linkClass}>
          Back to login
        </Link>
      </div>
    </form>
  );
}
