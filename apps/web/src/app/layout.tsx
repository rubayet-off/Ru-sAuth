import type { Metadata } from "next";
import type { ReactNode } from "react";

import AuthSync from "@/components/AuthSync";
import Toast from "@/toast/Toast";

import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_URL ?? "http://localhost:3000"),
  title: { default: "Ru'sAuth", template: "%s - Ru'sAuth" },
  description:
    "Ru'sAuth: a secure, self-hosted authentication package for Next.js, React, Express, JavaScript and TypeScript.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">
        {children}
        <Toast />
        <AuthSync />
      </body>
    </html>
  );
}
