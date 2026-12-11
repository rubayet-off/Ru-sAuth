import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import AuthCard, { AuthCardFallback } from "@/components/AuthCard";
import { features } from "@/lib/server/auth";
import { currentUser } from "@/lib/server/session";

import LoginClient from "./LoginClient";

export const metadata: Metadata = { title: "Login" };

export default async function LoginPage() {
  if (await currentUser()) redirect("/demo");

  return (
    <Suspense fallback={<AuthCardFallback />}>
      <AuthCard>
        <LoginClient googleEnabled={features.google} signUpEnabled={features.signUp} />
      </AuthCard>
    </Suspense>
  );
}
