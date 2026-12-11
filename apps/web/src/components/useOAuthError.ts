"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect } from "react";

import { useToastStore } from "@/toast/toastStore";

const MESSAGES: Record<string, string> = {
  OAUTH_CANCELLED: "Google sign-in was cancelled.",
  OAUTH_EMAIL_NOT_VERIFIED: "Google has not verified this email address.",
  OAUTH_FAILED: "Google sign-in failed. Please try again.",
  EMAIL_IN_USE: "An account with this email already exists.",
  SIGN_UP_DISABLED: "There is no account for this Google email, and sign-up is closed.",
  RATE_LIMITED: "Too many attempts. Please try again later.",
};

/** Shows a toast for ?error=CODE after a failed Google sign-in, then cleans the URL. */
export function useOAuthError() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const addToast = useToastStore((state) => state.addToast);

  useEffect(() => {
    const code = params.get("error");
    if (!code) return;

    addToast(MESSAGES[code] ?? "Sign-in failed. Please try again.", "error");
    router.replace(pathname);
  }, [params, router, pathname, addToast]);
}
