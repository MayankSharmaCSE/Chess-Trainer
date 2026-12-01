"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

interface User {
  id: number;
  username: string;
  email: string;
}

export default function DashboardClient() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/auth/me", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error ?? "Not authenticated.");
        setUser(data.user);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load profile."))
  }, []);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  if (error) {
    return (
      <p role="alert" className="text-sm font-medium text-rose-300">
        {error}{" "}
        <button type="button" onClick={() => window.location.reload()} className="underline underline-offset-2">
          Retry
        </button>
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-[15px] text-slate-400" aria-live="polite">
        {user ? (
          <>Signed in as <span className="font-semibold text-slate-100">{user.username}</span> ({user.email})</>
        ) : (
          "Loading your profile..."
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href="/profile"
          className="rounded-[10px] bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
        >
          View player profile
        </Link>
        <button
          type="button"
          onClick={logout}
          className="rounded-[10px] border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-100 hover:border-slate-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300"
        >
          Log out
        </button>
      </div>
    </div>
  );
}
