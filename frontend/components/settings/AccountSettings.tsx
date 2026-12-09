"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { KeyRound, Link2, LogOut } from "lucide-react";
import { platformLabel } from "@/lib/bff";
import AvatarUploader from "@/components/shell/AvatarUploader";
import { useLibrary } from "@/components/shell/LibraryProvider";

function Card({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-[14px] border border-ct-border bg-ct-card p-4 sm:p-5">
      <h2 className="text-base font-bold">{title}</h2>
      {subtitle && <p className="mt-0.5 text-xs text-ct-muted">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function fmtDate(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

/** Account settings: picture, account details, connected platforms, security. */
export default function AccountSettings() {
  const router = useRouter();
  const { user, accounts, accountsLoaded } = useLibrary();

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-6 sm:px-6">
      <Card title="Profile picture">
        <AvatarUploader />
      </Card>

      <Card title="Account">
        <dl className="grid gap-4 text-sm sm:grid-cols-3">
          {[
            { label: "Username", value: user?.username },
            { label: "Email", value: user?.email },
            { label: "Member since", value: fmtDate(user?.created_at) },
          ].map((row) => (
            <div key={row.label} className="min-w-0">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-ct-muted">{row.label}</dt>
              <dd className="mt-0.5 truncate font-semibold">{row.value ?? "…"}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card title="Connected chess accounts" subtitle="One Chess.com and one Lichess account. Your game library comes from these.">
        {!accountsLoaded ? (
          <p className="text-sm text-ct-muted">Loading…</p>
        ) : accounts.length === 0 ? (
          <p className="text-sm text-ct-muted">No account connected yet.</p>
        ) : (
          <ul className="grid gap-2">
            {accounts.map((a) => (
              <li key={a.id} className="flex items-center gap-3 rounded-[10px] bg-ct-surface px-3 py-2 text-sm">
                <span className="font-semibold">{a.username}</span>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${a.platform === "lichess" ? "bg-white/10 text-white" : "bg-ct-success/15 text-ct-success"}`}>
                  {platformLabel(a.platform)}
                </span>
                <span className="ml-auto text-xs text-ct-muted">{a.game_count} games</span>
              </li>
            ))}
          </ul>
        )}
        <Link
          href="/connect"
          className="mt-3 inline-flex items-center gap-1.5 rounded-[10px] border border-ct-border px-3 py-2 text-xs font-semibold hover:border-ct-muted"
        >
          <Link2 size={14} /> Manage connected accounts
        </Link>
      </Card>

      <Card title="Security">
        <div className="flex flex-wrap gap-2">
          <Link
            href="/forgot-password"
            className="inline-flex items-center gap-1.5 rounded-[10px] border border-ct-border px-3 py-2 text-xs font-semibold hover:border-ct-muted"
          >
            <KeyRound size={14} /> Change password (email link)
          </Link>
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1.5 rounded-[10px] border border-ct-error/40 px-3 py-2 text-xs font-semibold text-ct-error hover:bg-ct-error/10"
          >
            <LogOut size={14} /> Logout
          </button>
        </div>
      </Card>
    </div>
  );
}
