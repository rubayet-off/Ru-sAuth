import type { Metadata } from "next";

import Navbar from "@/components/Navbar";
import { requireUser, toClientUser } from "@/lib/server/session";

import EditInformation from "./EditInformation";

export const metadata: Metadata = { title: "Edit information" };

export default async function EditProfilePage() {
  const user = await requireUser();

  return (
    <main className="relative flex h-dvh w-full flex-col overflow-hidden">
      <div className="relative z-10 flex h-full w-full flex-col overflow-hidden">
        <Navbar />

        <div className="hide-scrollbar flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto p-4 md:p-6 lg:p-8">
          <div className="flex w-full max-w-2xl flex-col gap-6 pb-12">
            <EditInformation user={toClientUser(user)} />
          </div>
        </div>
      </div>
    </main>
  );
}
