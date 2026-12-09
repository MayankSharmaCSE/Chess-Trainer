"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Link2, X } from "lucide-react";
import AvatarUploader from "./AvatarUploader";
import { useLibrary } from "./LibraryProvider";

/** Edit Profile: the one dialog, opened from the header menu or the profile page. */
export default function EditProfileDialog() {
  const { user, editProfileOpen, setEditProfileOpen } = useLibrary();
  const close = () => setEditProfileOpen(false);

  useEffect(() => {
    if (!editProfileOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setEditProfileOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editProfileOpen, setEditProfileOpen]);

  if (!editProfileOpen || !user) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <button type="button" className="absolute inset-0 cursor-default bg-black/70 backdrop-blur-sm" onClick={close} aria-label="Close edit profile" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-profile-title"
        className="relative w-full max-w-md rounded-[16px] border border-ct-border bg-ct-card p-5 shadow-2xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="edit-profile-title" className="font-display text-lg font-extrabold">Edit profile</h2>
            <p className="mt-0.5 text-xs text-ct-muted">Your picture is shown on your profile and in the header.</p>
          </div>
          <button
            type="button"
            onClick={close}
            autoFocus
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-ct-border text-ct-muted hover:bg-ct-surface hover:text-ct-text"
          >
            <X size={15} />
          </button>
        </div>

        <div className="mt-5">
          <AvatarUploader />
        </div>

        <dl className="mt-5 grid gap-3 border-t border-ct-border pt-4 text-sm">
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-wider text-ct-muted">Username</dt>
            <dd className="mt-0.5 font-semibold">{user.username}</dd>
          </div>
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-wider text-ct-muted">Email</dt>
            <dd className="mt-0.5 font-semibold">{user.email}</dd>
          </div>
        </dl>
        <p className="mt-2 text-[11px] text-ct-muted">Username and email can&apos;t be changed yet.</p>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Link
            href="/connect"
            onClick={close}
            className="inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-ct-border px-3 py-2 text-xs font-semibold hover:border-ct-muted"
          >
            <Link2 size={14} /> Manage connected accounts
          </Link>
          <button
            type="button"
            onClick={close}
            className="rounded-[10px] bg-ct-gold px-4 py-2 text-xs font-bold text-ct-bg hover:bg-ct-gold-hover"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
