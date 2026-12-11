"use client";

import { Mail, User } from "@mynaui/icons-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { IconField, PasswordField } from "@/components/FormFields";
import { linkClass, primaryButtonClass } from "@/components/formStyles";
import GoogleButton from "@/components/GoogleButton";
import OrDivider from "@/components/OrDivider";
import { useOAuthError } from "@/components/useOAuthError";
import { authClient } from "@/lib/client";
import { saveFlow } from "@/lib/flow";
import { errorMessage } from "@/lib/messages";
import {
  EMAIL_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_RULE,
  isValidEmail,
  normalizeEmail,
  passwordError,
} from "@/lib/validation";
import { useToastStore } from "@/toast/toastStore";

export default function SignupClient({ googleEnabled }: { googleEnabled: boolean }) {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);
  const [isPending, setIsPending] = useState(false);

  useOAuthError();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending) return;

    const form = new FormData(event.currentTarget);
    const name = String(form.get("username") ?? "").trim();
    const email = normalizeEmail(String(form.get("email") ?? ""));
    const password = String(form.get("password") ?? "");

    if (!name || !email || !password) return addToast("Username, email and password are required.", "error");
    if (name.length > NAME_MAX_LENGTH) return addToast(`Username must be at most ${NAME_MAX_LENGTH} characters.`, "error");
    if (!isValidEmail(email)) return addToast("Please enter a valid email address.", "error");

    const weak = passwordError(password);
    if (weak) return addToast(weak, "error");

    setIsPending(true);

    try {
      const result = await authClient().signUp({ name, email, password });

      if (!result.ok) {
        addToast(errorMessage(result.error), "error");
        return;
      }

      saveFlow({ purpose: "signup", verificationId: result.data.verification.verificationId, email });
      addToast(
        result.data.emailSent ? "We sent a verification code to your email." : "We could not send the code. Please press Resend.",
        result.data.emailSent ? "success" : "error",
      );
      router.push("/verify");
    } finally {
      setIsPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <p className="text-sm text-[#787878]">Enter your information to register.</p>

      <IconField
        icon={User}
        type="text"
        name="username"
        placeholder="Enter username"
        autoComplete="name"
        maxLength={NAME_MAX_LENGTH}
        required
      />

      <IconField
        icon={Mail}
        type="email"
        name="email"
        placeholder="Enter email"
        autoComplete="email"
        maxLength={EMAIL_MAX_LENGTH}
        required
      />

      <PasswordField
        name="password"
        placeholder="Enter password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN_LENGTH}
        maxLength={PASSWORD_MAX_LENGTH}
        required
      />

      <p className="-mt-2 text-xs leading-relaxed text-[#787878]">Use {PASSWORD_RULE}.</p>

      <button type="submit" disabled={isPending} className={`mt-2 ${primaryButtonClass}`}>
        <span className="leading-none">{isPending ? "Creating account..." : "Sign up"}</span>
      </button>

      {googleEnabled && (
        <>
          <OrDivider className="mt-2" />
          <GoogleButton disabled={isPending} />
        </>
      )}

      <p className="mt-2 text-center text-sm text-[#787878]">
        Already have an account?{" "}
        <Link href="/login" className={linkClass}>
          Login
        </Link>
      </p>
    </form>
  );
}
