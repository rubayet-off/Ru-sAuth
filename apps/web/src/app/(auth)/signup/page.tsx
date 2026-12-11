import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import AuthCard, { AuthCardFallback } from "@/components/AuthCard";
import Link from "next/link";

import { linkClass } from "@/components/formStyles";
import { features } from "@/lib/server/auth";
import { currentUser } from "@/lib/server/session";

import SignupClient from "./SignupClient";

export const metadata: Metadata = { title: "Sign up" };

export default async function SignupPage() {
  if (await currentUser()) redirect("/demo");

  if (!features.signUp) {
    return (
      <AuthCard>
        <div className="flex flex-col gap-4">
          <p className="text-sm font-medium">Sign-up is closed.</p>
          <p className="text-sm text-[#787878]">New accounts are created by an administrator.</p>
          <Link href="/login" className={`mt-2 self-center ${linkClass}`}>
            Back to login
          </Link>
        </div>
      </AuthCard>
    );
  }

  return (
    <Suspense fallback={<AuthCardFallback />}>
      <AuthCard>
        <SignupClient googleEnabled={features.google} />
      </AuthCard>
    </Suspense>
  );
}
