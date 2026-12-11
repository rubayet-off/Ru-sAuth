"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { authClient } from "@/lib/client";

/**
 * Keeps every tab in step: signing in or out in one tab refreshes the others.
 * Also refreshes the session cookie's expiry once per page load.
 */
export default function AuthSync() {
  const router = useRouter();

  useEffect(() => {
    const client = authClient();
    void client.getSession();
    return client.subscribe(() => router.refresh());
  }, [router]);

  return null;
}
