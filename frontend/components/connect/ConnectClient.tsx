"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api, platformLabel, type ConnectedAccount, ApiError } from "@/lib/bff";
import { useLibrary } from "@/components/shell/LibraryProvider";

interface SyncResult {
  imported: number;
  skipped: number;
  total: number;
  status?: string;
  failed?: number;
  relinked?: number;
}

type Platform = "chesscom" | "lichess";
const PLATFORMS: Platform[] = ["chesscom", "lichess"];

/** Account-specific sync badge: never claim success for a failed sync. */
function syncBadge(a: ConnectedAccount, syncingId: number | null) {
  if (syncingId === a.id) return { label: "Syncing…", cls: "bg-sky-500/15 text-sky-300 ring-sky-500/40" };
  if (a.status === "sync_failed") return { label: "Sync failed", cls: "bg-rose-500/15 text-rose-300 ring-rose-500/40" };
  if (!a.last_synced_at) return { label: "Not synced", cls: "bg-slate-800/60 text-slate-400 ring-slate-500/40" };
  if (a.game_count === 0) return { label: "No games available", cls: "bg-amber-500/15 text-amber-300 ring-amber-500/40" };
  return { label: "Synced", cls: "bg-emerald-500/15 text-emerald-400 ring-[#1F7A4D]/40" };
}

const INPUT_CLS =
  "w-full rounded-[10px] border border-slate-700 bg-[#222222] px-3.5 py-2.5 text-[15px] placeholder:text-slate-500 hover:border-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300";
const PRIMARY_CLS =
  "shrink-0 rounded-[10px] bg-emerald-500 px-5 py-2.5 text-[15px] font-bold text-slate-950 hover:bg-emerald-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 disabled:opacity-60";
const SECONDARY_CLS =
  "rounded-[10px] border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-100 hover:border-slate-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300 disabled:opacity-60";

/**
 * One card per platform: each logged-in user can connect ONE Chess.com and
 * ONE Lichess account. The list comes from GET /accounts, which the backend
 * scopes to the authenticated user, so every user sees only their own links.
 */
export default function ConnectClient() {
  const { reloadAccounts } = useLibrary(); // keep the sidebar/header account list in step
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [drafts, setDrafts] = useState<Record<Platform, string>>({ chesscom: "", lichess: "" });
  const [replacing, setReplacing] = useState<Platform | null>(null);
  const [busy, setBusy] = useState<Platform | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<number | null>(null);

  async function load() {
    void reloadAccounts();
    try {
      setAccounts(await api<ConnectedAccount[]>("accounts"));
    } catch (e) {
      setStatus(e instanceof ApiError ? e.message : "Failed to load accounts.");
    }
  }

  useEffect(() => {
    api<ConnectedAccount[]>("accounts")
      .then(setAccounts)
      .catch((e) => setStatus(e instanceof ApiError ? e.message : "Failed to load accounts."));
  }, []);

  async function connect(platform: Platform, replace: boolean) {
    const name = drafts[platform].trim();
    if (name.length < 2) {
      setStatus(`Enter your ${platformLabel(platform)} username (at least 2 characters).`);
      return;
    }
    setBusy(platform);
    setStatus(null);
    try {
      await api("accounts/connect", { method: "POST", body: { platform, username: name, replace } });
      setDrafts((d) => ({ ...d, [platform]: "" }));
      setReplacing(null);
      setStatus(
        replace
          ? `Replaced your ${platformLabel(platform)} account with ${name}. Games from the old account are kept. Now sync.`
          : `Connected ${name} on ${platformLabel(platform)}. Now sync your games.`,
      );
      await load();
    } catch (e) {
      setStatus(e instanceof ApiError ? e.message : "Connection failed. Retry.");
    } finally {
      setBusy(null);
    }
  }

  async function sync(id: number) {
    setSyncingId(id);
    setStatus(null);
    try {
      const r = await api<SyncResult>(`accounts/${id}/sync?max_games=50`, { method: "POST" });
      const extra = [
        r.failed ? `${r.failed} failed` : null,
        r.relinked ? `${r.relinked} re-linked` : null,
      ].filter(Boolean).join(", ");
      if (r.status === "no_games") {
        setStatus("Sync finished: this account has no games on the platform yet.");
      } else if (r.status === "failed") {
        setStatus(`Sync problem: 0 games imported${extra ? ` (${extra})` : ""}. Nothing was saved — retry or check the account.`);
      } else if (r.status === "up_to_date") {
        setStatus(`Already up to date: ${r.skipped} games already saved${extra ? ` (${extra})` : ""}.`);
      } else {
        setStatus(`Sync complete: ${r.imported} new, ${r.skipped} duplicates skipped${extra ? ` (${extra})` : ""}.`);
      }
      await load();
    } catch (e) {
      setStatus(e instanceof ApiError ? e.message : "Sync failed. Retry.");
      await load(); // refresh so the "Sync failed" badge shows
    } finally {
      setSyncingId(null);
    }
  }

  async function disconnect(a: ConnectedAccount) {
    try {
      await api(`accounts/${a.id}`, { method: "DELETE" });
      setStatus(`${platformLabel(a.platform)} account ${a.username} disconnected. Imported games are kept.`);
      await load();
    } catch (e) {
      setStatus(e instanceof ApiError ? e.message : "Disconnect failed. Retry.");
    }
  }

  function usernameForm(platform: Platform, replace: boolean) {
    const label = platformLabel(platform);
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          connect(platform, replace);
        }}
        className="mt-4 flex flex-col gap-2 sm:flex-row"
      >
        <label htmlFor={`username-${platform}`} className="sr-only">
          {replace ? `New ${label} username` : `${label} username`}
        </label>
        <input
          id={`username-${platform}`}
          value={drafts[platform]}
          onChange={(e) => setDrafts((d) => ({ ...d, [platform]: e.target.value }))}
          placeholder={replace ? `New ${label} username` : `${label} username`}
          autoComplete="off"
          className={INPUT_CLS}
        />
        <button type="submit" disabled={busy !== null} className={PRIMARY_CLS}>
          {busy === platform ? "Checking..." : replace ? "Replace" : "Connect"}
        </button>
        {replace && (
          <button type="button" onClick={() => setReplacing(null)} className={SECONDARY_CLS}>
            Cancel
          </button>
        )}
      </form>
    );
  }

  return (
    <div className="grid gap-6">
      <p className="text-sm text-slate-400">
        Connect one Chess.com and one Lichess account. Only your public username is needed — never your
        Chess.com or Lichess password.
      </p>

      <p role="status" aria-live="polite" className="min-h-[1.25rem] text-sm font-medium text-slate-300">
        {status}
      </p>

      <ul className="grid gap-4">
        {PLATFORMS.map((platform) => {
          const a = accounts.find((x) => x.platform === platform);
          const label = platformLabel(platform);
          return (
            <li key={platform} className="rounded-[18px] border border-slate-700 bg-[#222222] p-5 sm:p-6">
              <h2 className="font-semibold">{label}</h2>
              {!a ? (
                <>
                  <p className="mt-1 text-sm text-slate-400">Not connected.</p>
                  {usernameForm(platform, false)}
                </>
              ) : (
                <>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-semibold">
                        {a.username}
                        <span className="ml-2 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold tracking-wide text-emerald-400 ring-1 ring-[#1F7A4D]/40">
                          Connected
                        </span>
                        <span
                          className={`ml-2 rounded-full px-2 py-0.5 text-[11px] font-bold tracking-wide ring-1 ${syncBadge(a, syncingId).cls}`}
                        >
                          {syncBadge(a, syncingId).label}
                        </span>
                      </p>
                      <p className="mt-0.5 text-sm text-slate-400">
                        {a.game_count} games saved
                        {a.last_synced_at ? ` · last synced ${new Date(a.last_synced_at).toLocaleString()}` : " · never synced"}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={syncingId !== null}
                        onClick={() => sync(a.id)}
                        className="rounded-[10px] bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 disabled:opacity-60"
                      >
                        {syncingId === a.id ? "Syncing games..." : "Sync now"}
                      </button>
                      <Link href={`/games?account=${a.id}`} className={SECONDARY_CLS}>
                        View games
                      </Link>
                      <button
                        type="button"
                        onClick={() => {
                          setReplacing(replacing === platform ? null : platform);
                          setDrafts((d) => ({ ...d, [platform]: "" }));
                        }}
                        aria-expanded={replacing === platform}
                        className={SECONDARY_CLS}
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        onClick={() => disconnect(a)}
                        className="rounded-[10px] px-3 py-2 text-sm font-semibold text-slate-400 hover:text-rose-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300"
                      >
                        Disconnect
                      </button>
                    </div>
                  </div>
                  {replacing === platform && (
                    <>
                      <p className="mt-4 text-sm text-slate-400">
                        Replace {a.username} with another {label} account. Games already imported stay in your
                        library.
                      </p>
                      {usernameForm(platform, true)}
                    </>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
