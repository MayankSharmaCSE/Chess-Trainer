"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  api,
  platformLabel,
  resultLabel,
  type ConnectedAccount,
  type GameSummary,
  ApiError,
} from "@/lib/bff";

const RESULT_STYLE: Record<string, string> = {
  win: "bg-emerald-500/15 text-emerald-400 ring-[#1F7A4D]/40",
  loss: "bg-rose-500/15 text-rose-300 ring-[#C8372D]/40",
  draw: "bg-slate-800/60 text-slate-400 ring-slate-500/40",
};

const SELECTED_ACCOUNT_KEY = "chesslens.games.selectedAccountId";

function readStoredSelection(): number | null {
  try {
    const raw = localStorage.getItem(SELECTED_ACCOUNT_KEY);
    if (!raw || raw === "all") return null;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export default function GamesClient({
  initialAccountId = null,
}: {
  initialAccountId?: number | null;
}) {
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [resolved, setResolved] = useState(false);
  const [games, setGames] = useState<GameSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const reqSeq = useRef(0);

  // Resolve the selected account once: deep link (?account=id) wins over the
  // persisted choice; both must still refer to a connected account.
  useEffect(() => {
    api<ConnectedAccount[]>("accounts")
      .then((list) => {
        setAccounts(list);
        const wanted = initialAccountId ?? readStoredSelection();
        setSelected(wanted != null && list.some((a) => a.id === wanted) ? wanted : null);
      })
      .catch(() => setAccounts([]))
      .finally(() => setResolved(true));
  }, [initialAccountId]);

  // Re-fetch on every account switch; seq guard drops stale responses so a
  // slow reply for account B can never overwrite account A's list. The
  // "loading" flag is set in pick()/initial state, not in this effect body.
  useEffect(() => {
    if (!resolved) return;
    const seq = ++reqSeq.current;
    const qs = selected != null ? `games?limit=50&account_id=${selected}` : "games?limit=50";
    api<{ games: GameSummary[]; total: number }>(qs)
      .then((d) => {
        if (seq !== reqSeq.current) return;
        setGames(d.games);
        setTotal(d.total);
        setState("ready");
      })
      .catch((e) => {
        if (seq !== reqSeq.current) return;
        setError(e instanceof ApiError ? e.message : "Failed to load games.");
        setState("error");
      });
  }, [resolved, selected]);

  function pick(id: number | null) {
    setState("loading");
    setSelected(id);
    try {
      localStorage.setItem(SELECTED_ACCOUNT_KEY, id == null ? "all" : String(id));
    } catch {
      /* storage unavailable (private mode): selection just won't persist */
    }
  }

  const selector =
    accounts.length > 1 ? (
      <div className="mb-4 flex flex-wrap gap-2" role="radiogroup" aria-label="Chess account">
        <button
          type="button"
          role="radio"
          aria-checked={selected === null}
          onClick={() => pick(null)}
          className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300 ${
            selected === null
              ? "border-slate-500 bg-slate-700 text-white"
              : "border-slate-700 text-slate-300 hover:border-slate-500"
          }`}
        >
          All accounts
        </button>
        {accounts.map((a) => (
          <button
            key={a.id}
            type="button"
            role="radio"
            aria-checked={selected === a.id}
            onClick={() => pick(a.id)}
            className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300 ${
              selected === a.id
                ? "border-slate-500 bg-slate-700 text-white"
                : "border-slate-700 text-slate-300 hover:border-slate-500"
            }`}
          >
            {a.username}
            <span className="ml-1.5 font-normal text-slate-400">{platformLabel(a.platform)}</span>
          </button>
        ))}
      </div>
    ) : null;

  if (state === "loading") {
    return <p className="text-slate-400" aria-live="polite">Loading your games...</p>;
  }

  if (state === "error") {
    return (
      <p role="alert" className="text-sm font-medium text-rose-300">
        {error}{" "}
        <button type="button" onClick={() => window.location.reload()} className="underline underline-offset-2">
          Retry
        </button>
      </p>
    );
  }

  if (games.length === 0) {
    return (
      <>
        {selector}
        <div className="rounded-[12px] border border-slate-700 bg-[#111A2E] p-5">
          <p className="font-semibold">
            {selected != null ? "No games found for this account" : "No games found"}
          </p>
          <p className="mt-1 text-sm text-slate-400">
            <Link href="/connect" className="font-semibold text-slate-100 underline underline-offset-2">
              {selected != null ? "Sync this account" : "Connect an account"}
            </Link>{" "}
            and sync your games first.
          </p>
        </div>
      </>
    );
  }

  const selectedAccount = accounts.find((a) => a.id === selected);
  const scopeLabel = selectedAccount
    ? `${selectedAccount.username} (${platformLabel(selectedAccount.platform)})`
    : "all connected accounts";

  return (
    <>
      {selector}
      <p className="mb-4 text-sm text-slate-400">
        Showing {games.length} of {total} synchronized games for {scopeLabel}.
      </p>
      <ul className="grid gap-3">
        {games.map((g) => (
          <li key={g.id}>
            <Link
              href={`/games/${g.id}`}
              className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-slate-700 bg-[#111A2E] p-4 hover:border-slate-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-300"
            >
              <div className="min-w-0">
                <p className="truncate font-semibold">
                  vs {g.opponent ?? "Unknown opponent"}
                  <span className="ml-2 font-normal text-slate-400">
                    ({g.user_color === "white" ? "White" : g.user_color === "black" ? "Black" : "?"})
                  </span>
                </p>
                <p className="mt-0.5 text-sm text-slate-400">
                  {g.played_at ? new Date(g.played_at).toLocaleDateString() : "Unknown date"}
                  {" · "}{platformLabel(g.platform)}
                  {g.time_control ? ` · ${g.time_control}` : ""}
                  {g.opening_name ? ` · ${g.opening_name}` : ""}
                </p>
              </div>
              <span
                className={`rounded-full px-2.5 py-1 text-[11px] font-bold tracking-wide ring-1 ${RESULT_STYLE[g.user_result ?? ""] ?? RESULT_STYLE.draw}`}
              >
                {resultLabel(g.user_result)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
