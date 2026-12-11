"use client";

import { useState } from "react";

/** The profile photo, or the first letter of the name when there is none. */
export default function Avatar({
  url,
  name,
  letterClassName,
}: {
  url: string | null;
  name: string;
  letterClassName: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const initial = name.trim().charAt(0).toUpperCase() || "?";

  if (url && url !== failedUrl) {
    return (
      // Photos come from Cloudinary or Google, already sized; no optimiser needed.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt={`${name}'s profile picture`}
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(url)}
        className="absolute inset-0 h-full w-full object-cover"
      />
    );
  }

  return (
    <span className={`absolute inset-0 flex items-center justify-center font-semibold ${letterClassName}`}>{initial}</span>
  );
}
