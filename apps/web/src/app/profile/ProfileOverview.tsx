"use client";

import { Calendar, Camera, Clock4, Eye, Logout, Mail, Trash, User } from "@mynaui/icons-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

import Avatar from "@/components/Avatar";
import { PenIcon } from "@/components/icons";
import ImageModal from "@/components/ImageModal";
import { authClient } from "@/lib/client";
import { formatDate } from "@/lib/format";
import { errorMessage } from "@/lib/messages";
import type { ClientUserData } from "@/lib/server/session";
import { useToastStore } from "@/toast/toastStore";

import DeleteAccountDialog from "./DeleteAccountDialog";

function Detail({ label, value, icon }: { label: string; value: string; icon: ReactNode }) {
  return (
    <div className="flex min-w-0 items-stretch gap-3 border border-[#2A2C32] bg-[#0E0F12] p-3.5 sm:p-4">
      <div className="flex shrink-0 items-center justify-center self-stretch border border-[#2A2C32] bg-[#1C1D22] px-3 text-[#BA5B55]">
        {icon}
      </div>
      <div className="min-w-0 self-start">
        <p className="text-xs font-medium text-[#787878]">{label}</p>
        <p className="mt-1 wrap-break-word text-sm font-medium leading-5">{value}</p>
      </div>
    </div>
  );
}

export default function ProfileOverview({
  user,
  lastLogin,
  photosEnabled,
}: {
  user: ClientUserData;
  lastLogin: string | null;
  photosEnabled: boolean;
}) {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);

  const [showPhoto, setShowPhoto] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const username = user.name?.trim() || "User";

  async function handleLogout() {
    if (isLoggingOut) return;
    setIsLoggingOut(true);

    const result = await authClient().signOut();
    setIsLoggingOut(false);

    if (!result.ok) return addToast(errorMessage(result.error), "error");

    addToast("You have been logged out.", "success");
    router.replace("/demo");
    router.refresh();
  }

  return (
    <>
      <section className="relative flex w-full flex-col items-center gap-4 overflow-hidden border border-[#2A2C32] bg-[#17181C] p-6 sm:p-8">
        <div className="relative z-10 flex flex-col items-center gap-3">
          <button
            type="button"
            aria-label={user.image ? "View profile image" : "Add profile image"}
            onClick={() => setShowPhoto(true)}
            className="group relative h-50 w-50 shrink-0 cursor-pointer overflow-hidden rounded-full border-4 border-[#1C1D22] bg-[#0E0F12] sm:h-60 sm:w-60 md:h-72 md:w-72"
          >
            <Avatar url={user.image} name={username} letterClassName="text-8xl text-[#BA5B55] sm:text-9xl" />
            <div
              className={`absolute inset-0 flex flex-col items-center justify-center ${
                user.image ? "bg-[#0E0F12]/60" : "bg-[#0E0F12]"
              } opacity-0 transition-opacity duration-300 group-hover:opacity-100 group-focus-visible:opacity-100`}
            >
              {user.image ? <Eye size={30} stroke={1.5} /> : <Camera size={30} stroke={1.5} />}
              <span className="mt-1 text-lg font-medium">{user.image ? "View Image" : "Add Image"}</span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setShowPhoto(true)}
            className="flex cursor-pointer items-center justify-center gap-1.5 border-2 border-[#2A2C32] bg-[#0E0F12] px-5 py-2.5 text-xs font-medium transition-colors hover:border-[#BA5B55] hover:text-[#BA5B55]"
          >
            {user.image ? <Eye size={18} stroke={2} /> : <Camera size={18} stroke={2} />}
            <span className="mt-px leading-none">{user.image ? "View Image" : "Add Image"}</span>
          </button>
        </div>

        <h2 className="w-full border-b border-[#2A2C32] pb-4 text-center text-sm font-semibold leading-none text-[#787878]">
          User Details
        </h2>

        <div className="grid w-full grid-cols-1 gap-3 text-left sm:grid-cols-2">
          <Detail label="User Name" value={username} icon={<User size={20} stroke={1.5} />} />
          <Detail label="Email Address" value={user.email} icon={<Mail size={20} stroke={1.5} />} />
          <Detail label="Last Login" value={formatDate(lastLogin, true)} icon={<Clock4 size={20} stroke={1.5} />} />
          <Detail label="Account Created" value={formatDate(user.createdAt)} icon={<Calendar size={20} stroke={1.5} />} />
        </div>

        <div className="relative z-10 mt-2 flex w-full flex-col gap-3 sm:flex-row">
          <button
            type="button"
            disabled={isLoggingOut}
            onClick={handleLogout}
            className="flex flex-1 cursor-pointer items-center justify-center gap-2 border border-[#691919] bg-[#691919]/20 py-3 text-sm font-medium transition-colors hover:bg-transparent disabled:cursor-not-allowed disabled:opacity-50 sm:py-3.5"
          >
            <Logout size={20} stroke={1.5} />
            <span className="leading-none">{isLoggingOut ? "Logging out..." : "Logout"}</span>
          </button>
          <button
            type="button"
            disabled={isLoggingOut}
            onClick={() => setShowDeleteDialog(true)}
            className="flex flex-1 cursor-pointer items-center justify-center gap-2 border border-[#691919] bg-[#691919]/20 py-3 text-sm font-medium transition-colors hover:bg-transparent disabled:cursor-not-allowed disabled:opacity-50 sm:py-3.5"
          >
            <Trash size={20} stroke={1.5} />
            <span className="leading-none">Delete Account</span>
          </button>
        </div>

        <Link
          href="/profile/edit"
          className="mt-2 flex items-center justify-center gap-2 text-[#BA5B55] transition-colors hover:text-[#EAEAEA]"
        >
          <PenIcon size={18} stroke={1.8} />
          <span className="mb-px leading-none">Edit Information</span>
        </Link>
      </section>

      {showPhoto && (
        <ImageModal
          imageSrc={user.image}
          username={username}
          photosEnabled={photosEnabled}
          onClose={() => setShowPhoto(false)}
        />
      )}

      {showDeleteDialog && (
        <DeleteAccountDialog user={user} onClose={() => setShowDeleteDialog(false)} />
      )}
    </>
  );
}
