import type { Metadata } from "next";

import AuthCard from "@/components/AuthCard";

import VerifyClient from "./VerifyClient";

export const metadata: Metadata = { title: "Verify" };

export default function VerifyPage() {
  return (
    <AuthCard>
      <VerifyClient />
    </AuthCard>
  );
}
