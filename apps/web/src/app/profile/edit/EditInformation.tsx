"use client";

import Link from "next/link";

import { ArrowLeftIcon, PenIcon } from "@/components/icons";
import type { ClientUserData } from "@/lib/server/session";

import EmailCard from "./EmailCard";
import NameCard from "./NameCard";
import PasswordCard from "./PasswordCard";

export default function EditInformation({ user }: { user: ClientUserData }) {
  return (
    <>
      <section className="flex w-full flex-col gap-4 border border-[#2A2C32] bg-[#17181C] p-6 sm:p-8">
        <Link
          href="/profile"
          className="flex w-fit items-center gap-1.5 text-sm text-[#787878] transition-colors hover:text-[#BA5B55]"
        >
          <ArrowLeftIcon size={16} />
          <span className="leading-none">Back to profile</span>
        </Link>

        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center border border-[#BA5B55]/40 bg-[#BA5B55]/10 text-[#BA5B55]">
            <PenIcon size={18} stroke={1.8} />
          </span>
          <div>
            <h1 className="text-lg font-semibold">Edit Information</h1>
            <p className="mt-1 text-sm text-[#787878]">Update your name, email and password.</p>
          </div>
        </div>
      </section>

      <NameCard user={user} />
      <EmailCard user={user} />
      <PasswordCard user={user} />

      <p className="text-center text-sm text-[#787878]">
        Forgot your password?{" "}
        <Link href="/forgot-password" className="text-[#BA5B55] transition-colors hover:underline">
          Reset it with an email code
        </Link>
      </p>
    </>
  );
}
