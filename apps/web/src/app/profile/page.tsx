import type { Metadata } from "next";

import Navbar from "@/components/Navbar";
import { features } from "@/lib/server/auth";
import { lastLogin, requireUser, toClientUser } from "@/lib/server/session";

import ProfileOverview from "./ProfileOverview";
import SessionHistory from "./SessionHistory";

export const metadata: Metadata = { title: "Profile" };

export default async function ProfilePage() {
  const user = await requireUser();
  const lastLoginAt = await lastLogin();

  return (
    <main className="relative flex h-dvh w-full flex-col overflow-hidden">
      <div className="relative z-10 flex h-full w-full flex-col overflow-hidden">
        <Navbar />

        <div className="hide-scrollbar flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto p-4 md:p-6 lg:p-8">
          <div className="flex w-full max-w-2xl flex-col gap-6 pb-12">
            <ProfileOverview user={toClientUser(user)} lastLogin={lastLoginAt} photosEnabled={features.photos} />
            <SessionHistory />
          </div>
        </div>
      </div>
    </main>
  );
}
