"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "./icons";
import { Skeleton } from "./ui";
import ProfileProvider, { useProfile } from "./ProfileProvider";
import ProfileHeader from "./ProfileHeader";

const TABS: { href: string; label: string; icon: IconName }[] = [
  { href: "/profile", label: "Overview", icon: "dashboard" },
  { href: "/profile/games", label: "Games", icon: "book" },
  { href: "/profile/stats", label: "Stats", icon: "chart" },
  { href: "/profile/posts", label: "Posts", icon: "comment" },
  { href: "/profile/friends", label: "Friends", icon: "users" },
  { href: "/profile/awards", label: "Awards", icon: "award" },
  { href: "/profile/clubs", label: "Clubs", icon: "shield" },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/profile") return pathname === "/profile";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function ProfileTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Profile sections" className="mt-4 overflow-x-auto border-b border-ct-border">
      <ul className="flex min-w-max items-center gap-1">
        {TABS.map((tab) => {
          const active = isActive(pathname, tab.href);
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-[13px] font-semibold transition ${
                  active
                    ? "border-ct-gold text-ct-text"
                    : "border-transparent text-ct-muted hover:border-ct-border hover:text-ct-text"
                }`}
              >
                <Icon name={tab.icon} size={14} className={active ? "text-ct-gold" : "text-slate-500"} />
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function ShellSkeleton() {
  return (
    <div aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading your profile…</span>
      <Skeleton className="h-44 w-full rounded-2xl" />
      <div className="mt-5 flex gap-2 border-b border-slate-800 pb-3">
        {Array.from({ length: 7 }).map((_, i) => (
          <Skeleton key={i} className="h-6 w-20" />
        ))}
      </div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-28 rounded-2xl" />
        ))}
      </div>
      <Skeleton className="mt-4 h-72 rounded-2xl" />
    </div>
  );
}

function SignInGate() {
  return (
    <div className="mx-auto max-w-md py-16">
      <div className="rounded-2xl border border-slate-800 bg-[#222222] p-8 text-center">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-xl border border-slate-700 bg-slate-900 text-slate-400">
          <Icon name="lock" size={20} />
        </span>
        <h1 className="mt-4 font-display text-xl font-extrabold text-white">Sign in to see your profile</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-400">
          Your ratings, games, accuracy and awards are tied to your ChessLens account and the platforms you connect.
        </p>
        <div className="mt-6 flex justify-center gap-2">
          <Link href="/login" className="rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400">
            Log in
          </Link>
          <Link href="/signup" className="rounded-xl border border-slate-700 bg-slate-800/70 px-5 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-slate-700">
            Create account
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorGate({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <div className="mx-auto max-w-md py-16">
      <div className="rounded-2xl border border-rose-500/30 bg-rose-950/20 p-6 text-center">
        <p className="font-display text-lg font-bold text-rose-200">Could not load your profile</p>
        <p className="mt-2 text-sm text-rose-300/80">
          {message ?? "The backend may be offline. Start it on port 8000 and retry."}
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-semibold text-slate-200 transition hover:bg-slate-700"
        >
          Retry
        </button>
      </div>
    </div>
  );
}

/**
 * Player profile content. The app shell (app/(app)/layout.tsx) provides the
 * one sidebar and the header, so this renders only the profile itself,
 * across the full content width.
 */
function ProfileFrame({ children }: { children: ReactNode }) {
  const { status, error, data, reload } = useProfile();
  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 pb-16 pt-5 font-body text-slate-100 sm:px-6 lg:px-8">
      {status === "loading" && <ShellSkeleton />}
      {status === "unauth" && <SignInGate />}
      {status === "error" && <ErrorGate message={error} onRetry={reload} />}
      {status === "ready" && data && (
        <>
          <ProfileHeader />
          <ProfileTabs />
          <div className="mt-5">{children}</div>
        </>
      )}
    </div>
  );
}

export default function ProfileShell({ children }: { children: ReactNode }) {
  return (
    <ProfileProvider>
      <ProfileFrame>{children}</ProfileFrame>
    </ProfileProvider>
  );
}
