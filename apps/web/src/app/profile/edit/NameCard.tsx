"use client";

import { User } from "@mynaui/icons-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { IconField } from "@/components/FormFields";
import { primaryButtonClass } from "@/components/formStyles";
import { authClient } from "@/lib/client";
import { errorMessage } from "@/lib/messages";
import type { ClientUserData } from "@/lib/server/session";
import { NAME_MAX_LENGTH } from "@/lib/validation";
import { useToastStore } from "@/toast/toastStore";

import Card from "./Card";

export default function NameCard({ user }: { user: ClientUserData }) {
  const router = useRouter();
  const addToast = useToastStore((state) => state.addToast);

  const [name, setName] = useState(user.name ?? "");
  const [isPending, setIsPending] = useState(false);

  const unchanged = name.trim() === (user.name ?? "");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending || unchanged) return;

    const trimmed = name.trim();
    if (!trimmed) return addToast("Username cannot be empty.", "error");

    setIsPending(true);
    const result = await authClient().updateProfile({ name: trimmed });
    setIsPending(false);

    if (!result.ok) return addToast(errorMessage(result.error), "error");

    setName(result.data.user.name ?? "");
    addToast("Username updated.", "success");
    router.refresh();
  }

  return (
    <Card title="Username" description="The name shown on your profile.">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <IconField
          icon={User}
          type="text"
          placeholder="Enter username"
          autoComplete="name"
          maxLength={NAME_MAX_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
        />

        <button type="submit" disabled={isPending || unchanged} className={primaryButtonClass}>
          <span className="leading-none">{isPending ? "Saving..." : "Save username"}</span>
        </button>
      </form>
    </Card>
  );
}
