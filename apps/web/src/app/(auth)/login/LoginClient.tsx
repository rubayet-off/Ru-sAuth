"use client";

import { Mail } from "@mynaui/icons-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { IconField, PasswordField } from "@/components/FormFields";
import { linkClass, primaryButtonClass } from "@/components/formStyles";
import GoogleButton from "@/components/GoogleButton";
import OrDivider from "@/components/OrDivider";
import { useOAuthError } from "@/components/useOAuthError";
import { authClient } from "@/lib/client";
import { clearFlow, saveFlow } from "@/lib/flow";
import { errorMessage } from "@/lib/messages";
import { EMAIL_MAX_LENGTH, isValidEmail, normalizeEmail } from "@/lib/validation";
import { useToastStore } from "@/toast/toastStore";

export default function LoginClient({ googleEnabled, signUpEnabled }: { googleEnabled: boolean; signUpEnabled: boolean }) {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);
  const [isPending, setIsPending] = useState(false);

  useOAuthError();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending) return;

    const form = new FormData(event.currentTarget);
    const email = normalizeEmail(String(form.get("email") ?? ""));
    const password = String(form.get("password") ?? "");

    if (!email || !password) return addToast("Please enter your email and password.", "error");
    if (!isValidEmail(email)) return addToast("Please enter a valid email address.", "error");

    setIsPending(true);

    try {
      const result = await authClient().signIn({ email, password });

      if (!result.ok) {
        // Right password, email not confirmed yet: a code was sent.
        const verification = result.error.details?.verification as { verificationId?: string } | undefined;

        if (result.error.code === "EMAIL_NOT_VERIFIED" && verification?.verificationId) {
          saveFlow({ purpose: "signup", verificationId: verification.verificationId, email });
          addToast("Please verify your email. We sent you a code.", "success");
          router.push("/verify");
          return;
        }

        addToast(errorMessage(result.error), "error");
        return;
      }

      clearFlow();
      addToast("Logged in successfully.", "success");
      router.replace("/demo");
      router.refresh();
    } finally {
      setIsPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <p className="text-sm text-[#787878]">Enter your email and password to log in.</p>

      <div className="flex flex-col gap-4">
        <IconField
          icon={Mail}
          type="email"
          name="email"
          placeholder="Enter email"
          autoComplete="email"
          maxLength={EMAIL_MAX_LENGTH}
          required
        />

        <div className="flex flex-col gap-2">
          <PasswordField name="password" placeholder="Enter password" autoComplete="current-password" required />

          <Link href="/forgot-password" className={`mt-2 self-center ${linkClass}`}>
            Forgot password?
          </Link>
        </div>
      </div>

      <button type="submit" disabled={isPending} className={primaryButtonClass}>
        <span className="leading-none">{isPending ? "Authenticating..." : "Login"}</span>
      </button>

      {googleEnabled && (
        <>
          <OrDivider />
          <GoogleButton disabled={isPending} />
        </>
      )}

      {signUpEnabled && (
        <p className="mt-2 text-center text-sm text-[#787878]">
          Don&apos;t have an account?{" "}
          <Link href="/signup" className={linkClass}>
            Sign up
          </Link>
        </p>
      )}
    </form>
  );
}
