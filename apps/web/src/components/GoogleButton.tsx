"use client";

import Image from "next/image";

import google from "@/assets/google.png";
import { authClient } from "@/lib/client";

import { secondaryButtonClass } from "./formStyles";

/** Starts Google sign-in; after it, the browser comes back to the demo. */
export default function GoogleButton({ disabled }: { disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => authClient().signInWithOAuth("google", { redirectTo: "/demo" })}
      className={secondaryButtonClass}
    >
      <Image src={google} alt="" className="h-5 w-5" />
      <span className="leading-none">Continue with Google</span>
    </button>
  );
}
