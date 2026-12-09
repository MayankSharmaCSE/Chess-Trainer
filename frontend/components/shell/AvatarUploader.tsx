"use client";

import { useRef, useState } from "react";
import { Camera, Loader2, Trash2 } from "lucide-react";
import { api, ApiError } from "@/lib/bff";
import { Avatar } from "@/components/profile/ui";
import { useLibrary, type ShellUser } from "./LibraryProvider";

const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const SIZE = 256;

/** Centre-crop to a square and resize to 256px JPEG, entirely in the browser. */
async function toAvatarDataUrl(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("That file could not be read as an image."));
      el.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) throw new Error("That image is empty.");
    const canvas = document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Your browser cannot process images.");
    ctx.fillStyle = "#222222"; // transparent PNGs get the card colour, not black
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.drawImage(
      img,
      (img.naturalWidth - side) / 2,
      (img.naturalHeight - side) / 2,
      side,
      side,
      0,
      0,
      SIZE,
      SIZE,
    );
    return canvas.toDataURL("image/jpeg", 0.86);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Profile picture with upload / change / remove. Saves immediately. */
export default function AvatarUploader({ size = "xl" }: { size?: "lg" | "xl" }) {
  const { user, setUser, notify } = useLibrary();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      setError("Choose a PNG, JPEG, WebP or GIF image.");
      return;
    }
    if (file.size > MAX_SOURCE_BYTES) {
      setError("That image is larger than 10 MB.");
      return;
    }
    setBusy("upload");
    try {
      const image = await toAvatarDataUrl(file);
      const updated = await api<ShellUser>("auth/me/avatar", { method: "POST", body: { image } });
      setUser(updated);
      notify("success", "Profile picture updated.");
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setError(null);
    setBusy("remove");
    try {
      const updated = await api<ShellUser>("auth/me/avatar", { method: "DELETE" });
      setUser(updated);
      notify("info", "Profile picture removed.");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not remove the picture.");
    } finally {
      setBusy(null);
    }
  }

  const name = user?.username ?? "?";
  return (
    <div className="flex items-center gap-4">
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={busy !== null}
        aria-label={user?.avatar_url ? "Change profile picture" : "Upload a profile picture"}
        className="group relative rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ct-gold"
      >
        <Avatar name={name} src={user?.avatar_url} size={size} className={size === "lg" ? "!rounded-full" : ""} />
        <span className="absolute inset-0 grid place-items-center rounded-full bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          {busy === "upload" ? <Loader2 size={22} className="animate-spin" /> : <Camera size={22} />}
        </span>
      </button>
      <div className="min-w-0">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => input.current?.click()}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-[10px] bg-ct-gold px-3 py-1.5 text-xs font-bold text-ct-bg hover:bg-ct-gold-hover disabled:opacity-60"
          >
            {busy === "upload" ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
            {user?.avatar_url ? "Change picture" : "Upload picture"}
          </button>
          {user?.avatar_url && (
            <button
              type="button"
              onClick={remove}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-[10px] border border-ct-border px-3 py-1.5 text-xs font-semibold text-ct-muted hover:border-ct-error/50 hover:text-ct-error disabled:opacity-60"
            >
              <Trash2 size={14} /> Remove
            </button>
          )}
        </div>
        <p className="mt-1.5 text-[11px] text-ct-muted">PNG, JPEG, WebP or GIF · cropped to a square.</p>
        {error && (
          <p role="alert" className="mt-1 text-xs text-ct-error">
            {error}
          </p>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="sr-only"
        tabIndex={-1}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void upload(f);
          e.target.value = "";
        }}
      />
    </div>
  );
}
