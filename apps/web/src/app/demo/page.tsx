import type { Metadata } from "next";

import Navbar from "@/components/Navbar";
import { features } from "@/lib/server/auth";
import { currentUser, toClientUser } from "@/lib/server/session";

import DemoClient from "./DemoClient";

export const metadata: Metadata = { title: "Live demo" };

export default async function DemoPage() {
  const user = await currentUser();

  return (
    <main className="flex h-dvh w-full flex-col overflow-hidden">
      <div className="w-full shrink-0">
        <Navbar />
      </div>

      <div className="flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden p-2 sm:p-4 md:p-6 lg:p-8">
        <DemoClient user={user ? toClientUser(user) : null} photosEnabled={features.photos} />
      </div>
    </main>
  );
}
