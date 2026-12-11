import type { Metadata } from "next";

import AuthCard from "@/components/AuthCard";

import NewPasswordClient from "./NewPasswordClient";

export const metadata: Metadata = { title: "New password" };

export default function NewPasswordPage() {
  return (
    <AuthCard>
      <NewPasswordClient />
    </AuthCard>
  );
}
