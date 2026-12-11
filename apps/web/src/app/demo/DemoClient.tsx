"use client";

import { Camera, Database, Eye, Logout, User as UserIcon } from "@mynaui/icons-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { hasRole } from "@rusauth/client";

import Avatar from "@/components/Avatar";
import ImageModal from "@/components/ImageModal";
import { authClient } from "@/lib/client";
import { errorMessage } from "@/lib/messages";
import type { ClientUserData } from "@/lib/server/session";
import { useToastStore } from "@/toast/toastStore";

export default function DemoClient({ user, photosEnabled }: { user: ClientUserData | null; photosEnabled: boolean }) {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);
  const [showPhoto, setShowPhoto] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const displayName = user?.name?.trim() || "User";
  const image = user?.image ?? null;

  async function handleLogout() {
    if (isLoggingOut) return;
    setIsLoggingOut(true);

    const result = await authClient().signOut();
    setIsLoggingOut(false);

    if (!result.ok) return addToast(errorMessage(result.error), "error");

    setShowPhoto(false);
    addToast("You have been logged out.", "success");
    router.replace("/demo");
    router.refresh();
  }

  return (
    <>
      <div className="relative flex w-full max-w-2xl flex-col items-center justify-center gap-3 overflow-hidden text-center md:gap-6">
        <div className="relative z-10 flex flex-col items-center gap-2">
          <div className="text-2xl font-bold tracking-tight sm:text-3xl md:text-4xl">
            Welcome to{" "}
            <span className="text-[#BA5B55]">
              Ru&apos;s<span className="text-[#EAEAEA]">Auth</span>
            </span>
          </div>
          <p className="text-sm text-[#787878] sm:text-base">A secured authentication system.</p>
        </div>

        {user ? (
          <>
            <div className="relative z-10 flex flex-col items-center gap-3">
              <div className="flex flex-col items-center gap-2.5">
                <button
                  type="button"
                  aria-label={image ? "View profile image" : "Add profile image"}
                  onClick={() => setShowPhoto(true)}
                  className="group relative flex h-40 w-40 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border-4 border-[#1C1D22] bg-[#0E0F12] shadow-lg sm:h-50 sm:w-50 md:h-60 md:w-60"
                >
                  <Avatar url={image} name={displayName} letterClassName="text-8xl text-[#BA5B55] sm:text-9xl" />
                  <span
                    className={`absolute inset-0 flex flex-col items-center justify-center ${
                      image ? "bg-[#0E0F12]/60" : "bg-[#0E0F12]"
                    } opacity-0 transition-opacity duration-300 group-hover:opacity-100 group-focus-visible:opacity-100`}
                  >
                    {image ? <Eye size={30} stroke={1.5} /> : <Camera size={30} stroke={1.5} />}
                    <span className="mt-1 text-lg font-medium">{image ? "View Image" : "Add Image"}</span>
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowPhoto(true)}
                  className="flex cursor-pointer items-center justify-center gap-1.5 border-2 border-[#2A2C32] bg-[#0E0F12] px-5 py-2.5 text-xs font-medium transition-colors hover:border-[#BA5B55] hover:text-[#BA5B55]"
                >
                  {image ? <Eye size={18} stroke={2} /> : <Camera size={18} stroke={2} />}
                  <span className="mt-px leading-none">{image ? "View Image" : "Add Image"}</span>
                </button>
              </div>

              <div className="mt-2 flex flex-col gap-3">
                <p className="text-sm leading-none text-[#787878] sm:text-base">Welcome back,</p>
                <p className="text-xl font-semibold leading-none sm:text-2xl">{displayName}</p>
              </div>
            </div>

            <div className="relative z-10 flex w-full flex-col gap-3 sm:flex-row">
              <Link
                href="/profile"
                className="flex flex-1 cursor-pointer items-center justify-center gap-2 border border-[#BA5B55] bg-[#BA5B55]/20 py-3 text-sm font-medium transition-colors hover:bg-transparent sm:py-3.5"
              >
                <UserIcon size={20} stroke={1.5} />
                <span className="leading-none">Profile</span>
              </Link>

              {hasRole(user, "admin") && (
                <Link
                  href="/admin"
                  className="flex flex-1 cursor-pointer items-center justify-center gap-2 border border-[#FCB33B] bg-[#FCB33B]/10 py-3 text-sm font-medium transition-colors hover:bg-transparent sm:py-3.5"
                >
                  <Database size={20} stroke={1.5} />
                  <span className="leading-none">Admin</span>
                </Link>
              )}

              <button
                type="button"
                onClick={handleLogout}
                disabled={isLoggingOut}
                className="flex flex-1 cursor-pointer items-center justify-center gap-2 border border-[#691919] bg-[#691919]/20 py-3 text-sm font-medium transition-colors hover:bg-transparent disabled:cursor-not-allowed disabled:opacity-60 sm:py-3.5"
              >
                <Logout size={20} stroke={1.5} />
                <span className="leading-none">{isLoggingOut ? "Logging out..." : "Logout"}</span>
              </button>
            </div>
          </>
        ) : (
          <Link
            href="/login"
            className="group relative z-10 mt-3 flex w-full cursor-pointer items-center justify-center gap-2 border border-[#BA5B55] bg-[#BA5B55]/20 py-3.5 text-base font-medium transition-colors hover:bg-transparent sm:w-2/3"
          >
            <UserIcon size={22} stroke={1.5} />
            <span className="leading-none">Login | Signup</span>
          </Link>
        )}
      </div>

      {user && showPhoto && (
        <ImageModal
          imageSrc={image}
          username={displayName}
          photosEnabled={photosEnabled}
          onClose={() => setShowPhoto(false)}
        />
      )}
    </>
  );
}
