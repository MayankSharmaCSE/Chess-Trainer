"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api, platformLabel, type ConnectedAccount, ApiError } from "@/lib/bff";

interface SyncResult {
  imported: number;
  skipped: number;
  total: number;
  status?: string;
  failed?: number;
  relinked?: number;
}

/** Account-specific sync badge: never claim success for a failed sync. */
function syncBadge(a: ConnectedAccount, syncingId: number | null) {
  if (syncingId === a.id) return { label: "Syncing…", cls: "bg-sky-500/15 text-sky-300 ring-sky-500/40" };
  if (a.status === "sync_failed") return { label: "Sync failed", cls: "bg-rose-500/15 text-rose-300 ring-rose-500/40" };
  if (!a.last_synced_at) return { label: "Not synced", cls: "bg-slate-800/60 text-slate-400 ring-slate-500/40" };
  if (a.game_count === 0) return { label: "No games available", cls: "bg-amber-500/15 text-amber-300 ring-amber-500/40" };
  return { label: "Synced", cls: "bg-emerald-500/15 text-emerald-400 ring-[#1F7A4D]/40" };
}

export default function ConnectClient() {
  const [platform, setPlatform] = useState<"chesscom" | "lichess">("chesscom");
  const [username, setUsername] = useState("");
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [syncingId, setSyncingId] = useState<number | null>(null);

  async function load() {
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

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    const name = username.trim();
    if (name.length < 2) {
      setStatus("Enter your platform username (at least 2 characters).");
      return;
    }
    setConnecting(true);
    setStatus(null);
    try {
      await api("accounts/connect", { method: "POST", body: { platform, username: name } });
      setUsername("");
      setStatus(`Connected ${name} on ${platformLabel(platform)}. Now sync your games.`);
      await load();
    } catch (e) {
      setStatus(e instanceof ApiError ? e.message : "Connection failed. Retry.");
    } finally {
      setConnecting(false);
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

  async function disconnect(id: number) {
    try {
      await api(`accounts/${id}`, { method: "DELETE" });
      setStatus("Account disconnected. Imported games are kept.");
      await load();
    } catch (e) {
      setStatus(e instanceof ApiError ? e.message : "Disconnect failed. Retry.");
    }
  }

  return (
    <div className="grid gap-6">
      <form
        onSubmit={connect}
        className="rounded-[18px] border border-slate-700 bg-[#111A2E] p-5 sm:p-6"
      >
        <h2 className="font-semibold">Connect a platform account</h2>
        <p className="mt-1 text-sm text-slate-400">
          Only your public username is needed — never your Chess.com or Lichess password.
        </p>
        <div className="mt-4 flex gap-2" role="radiogroup" aria-label="Platform">
          {(["chesscom", "lichess"] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={platform === p}
              onClick={() => setPlatform(p)}
              className={`rounded-[10px] border px-4 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300 ${
                platform === p
                  ? "border-slate-500 bg-slate-700 text-white"
                  : "border-slate-700 text-slate-100 hover:border-slate-500"
              }`}
            >
              {platformLabel(p)}
            </button>
          ))}
        </div>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <label htmlFor="platform-username" className="sr-only">
            {platformLabel(platform)} username
          </label>
          <input
            id="platform-username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={`${platformLabel(platform)} username`}
            autoComplete="username"
            className="w-full rounded-[10px] border border-slate-700 bg-[#111A2E] px-3.5 py-2.5 text-[15px] placeholder:text-slate-500 hover:border-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300"
          />
          <button
            type="submit"
            disabled={connecting}
            className="shrink-0 rounded-[10px] bg-emerald-500 px-5 py-2.5 text-[15px] font-bold text-slate-950 hover:bg-emerald-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 disabled:opacity-60"
          >
            {connecting ? "Checking..." : "Connect"}
          </button>
        </div>
      </form>

      <p role="status" aria-live="polite" className="min-h-[1.25rem] text-sm font-medium text-slate-300">
        {status}
      </p>

      {accounts.length === 0 ? (
        <div className="rounded-[12px] border border-slate-700 bg-[#111A2E] p-5">
          <p className="font-semibold">No accounts connected</p>
          <p className="mt-1 text-sm text-slate-400">
            Connect your Chess.com or Lichess username above to start syncing games.
          </p>
        </div>
      ) : (
        <ul className="grid gap-4">
          {accounts.map((a) => (
            <li key={a.id} className="rounded-[12px] border border-slate-700 bg-[#111A2E] p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-semibold">
                    {a.username} <span className="font-normal text-slate-400">· {platformLabel(a.platform)}</span>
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
                  <Link
                    href={`/games?account=${a.id}`}
                    className="rounded-[10px] border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-100 hover:border-slate-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300"
                  >
                    View games
                  </Link>
                  <button
                    type="button"
                    onClick={() => disconnect(a.id)}
                    className="rounded-[10px] px-3 py-2 text-sm font-semibold text-slate-400 hover:text-rose-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300"
                  >
                    Disconnect
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
