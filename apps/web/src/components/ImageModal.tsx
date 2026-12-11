"use client";

import { Camera, Check, Refresh, Trash } from "@mynaui/icons-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent } from "react";

import { authClient } from "@/lib/client";
import { errorMessage } from "@/lib/messages";

import Avatar from "./Avatar";
import ImageCropper, { type ImageCropperHandle } from "./ImageCropper";

// Same button styles as the other dialogs.
const baseButtonClass =
  "flex w-full min-w-0 flex-1 cursor-pointer items-center justify-center gap-2 border px-4 py-2.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60";
const primaryButtonClass = `${baseButtonClass} border-[#BA5B55] bg-[#BA5B55] text-[#EAEAEA] hover:bg-transparent hover:text-[#BA5B55]`;
const secondaryButtonClass = `${baseButtonClass} border-[#2A2C32] bg-[#0E0F12] text-[#787878] hover:border-[#787878] hover:text-[#EAEAEA]`;
const dangerButtonClass = `${baseButtonClass} border-[#691919] bg-[#691919]/20 hover:bg-transparent`;

// Only PNG, JPG and JPEG: both the type and the extension must match, so a
// renamed file of another type is refused. The server checks again with
// Cloudinary, which looks at the file itself.
const ALLOWED_TYPES = ["image/png", "image/jpeg"];
const ALLOWED_EXTENSIONS = /\.(png|jpe?g)$/i;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export default function ImageModal({
  imageSrc,
  username,
  photosEnabled,
  onClose,
}: {
  imageSrc: string | null;
  username: string;
  photosEnabled: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cropperRef = useRef<ImageCropperHandle>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [draftUrl, setDraftUrl] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (draftUrl) URL.revokeObjectURL(draftUrl);
    };
  }, [draftUrl]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !loading) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [loading, onClose]);

  function handleClose() {
    if (!loading) onClose();
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setError("");

    if (!ALLOWED_TYPES.includes(file.type) || !ALLOWED_EXTENSIONS.test(file.name)) {
      setError("Please select a PNG, JPG or JPEG image.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError("Image size must be 10 MB or less.");
      return;
    }

    setDraftUrl(URL.createObjectURL(file));
  }

  async function handleSave() {
    if (!draftUrl || loading) return;

    setError("");
    setLoading(true);

    try {
      const blob = await cropperRef.current?.getCroppedBlob();
      if (!blob) throw new Error("Could not crop the image.");

      // Ticket from our server → straight to Cloudinary → checked by our server.
      const result = await authClient().uploadImage(new File([blob], "profile.jpg", { type: "image/jpeg" }));

      if (!result.ok) {
        setError(errorMessage(result.error));
        setLoading(false);
        return;
      }

      setLoading(false);
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong while updating your image.");
      setLoading(false);
    }
  }

  async function handleRemoveImage() {
    if (!imageSrc || loading) return;

    setError("");
    setLoading(true);

    const result = await authClient().removeImage();

    setLoading(false);

    if (!result.ok) {
      setError(errorMessage(result.error));
      return;
    }

    router.refresh();
  }

  const isEditing = draftUrl !== null;

  return (
    <div
      className="fixed inset-0 z-110 flex items-start justify-center overflow-y-auto bg-[#0E0F12]/93 p-4 sm:items-center"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-image-title"
        className="my-auto max-h-[calc(100dvh-2rem)] w-full max-w-3xl overflow-y-auto overscroll-contain border border-[#2A2C32] bg-[#17181C] p-6 text-[#EAEAEA] shadow-2xl sm:p-8"
      >
        <div className="mb-6 text-center sm:mb-7">
          <h2 id="profile-image-title" className="text-lg font-semibold">
            {isEditing ? "Adjust your photo" : "Profile picture"}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-[#787878]">
            {isEditing
              ? "Drag and zoom to choose the part of the photo to show."
              : "Manage your Ru'sAuth profile image."}
          </p>
        </div>

        {isEditing ? (
          <div className="mx-auto mb-6 w-full max-w-2xl sm:mb-7">
            <ImageCropper ref={cropperRef} src={draftUrl} disabled={loading} />
          </div>
        ) : (
          <div className="mx-auto mb-6 flex w-full justify-center sm:mb-7">
            <div className="relative h-56 w-56 shrink-0 overflow-hidden rounded-full border border-[#2A2C32] bg-[#0E0F12] sm:h-72 sm:w-72 md:h-80 md:w-80">
              <Avatar url={imageSrc} name={username} letterClassName="text-8xl text-[#BA5B55] sm:text-9xl md:text-[10rem]" />
            </div>
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="mb-5 border border-[#691919] bg-[#691919]/20 px-3 py-2.5 text-center text-sm leading-relaxed text-rose-300"
          >
            {error}
          </p>
        )}

        {!photosEnabled && (
          <p className="mb-5 border border-[#2A2C32] bg-[#0E0F12] px-3 py-2.5 text-center text-sm text-[#787878]">
            Photo upload is not set up on this server yet.
          </p>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept=".png,.jpg,.jpeg,image/png,image/jpeg"
          onChange={handleFileChange}
          className="hidden"
          disabled={loading || !photosEnabled}
        />

        {isEditing ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
            <button type="button" onClick={handleSave} disabled={loading} className={primaryButtonClass}>
              <Check size={18} />
              {loading ? "Saving..." : "Save Image"}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={loading}
              className={secondaryButtonClass}
            >
              <Refresh size={18} />
              Choose another
            </button>
            <button
              type="button"
              onClick={() => {
                setDraftUrl(null);
                setError("");
              }}
              disabled={loading}
              className={secondaryButtonClass}
            >
              Cancel
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={loading || !photosEnabled}
              className={primaryButtonClass}
            >
              {imageSrc ? <Refresh size={18} /> : <Camera size={18} />}
              {imageSrc ? "Change Image" : "Add Image"}
            </button>

            {imageSrc && (
              <button type="button" onClick={handleRemoveImage} disabled={loading} className={dangerButtonClass}>
                <Trash size={18} />
                {loading ? "Removing..." : "Remove Image"}
              </button>
            )}

            <button type="button" onClick={handleClose} disabled={loading} className={secondaryButtonClass}>
              Cancel
            </button>
          </div>
        )}

        <p className="mt-5 text-center text-xs leading-relaxed text-[#787878]">PNG, JPG or JPEG · Maximum size 10 MB</p>
      </section>
    </div>
  );
}
