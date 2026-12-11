import type { Metadata } from "next";

import AuthCard from "@/components/AuthCard";

import ForgotClient from "./ForgotClient";

export const metadata: Metadata = { title: "Forgot password" };

export default function ForgotPasswordPage() {
  return (
    <AuthCard>
      <ForgotClient />
    </AuthCard>
  );
}
