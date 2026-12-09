"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, FileUp, Hourglass, Rabbit, Search, Timer, Turtle, X, Zap } from "lucide-react";
import { api, ApiError, platformLabel, type GameSummary, type GamesPage } from "@/lib/bff";
import { useLibrary } from "@/components/shell/LibraryProvider";

const PAGE = 25;

type ResultFilter = "" | "win" | "loss" | "draw";
type TimeFilter = "" | "bullet" | "blitz" | "rapid" | "classical" | "daily";

interface Filters {
  q: string;
  result: ResultFilter;
  timeClass: TimeFilter;
  opening: string;
  dateFrom: string;
  dateTo: string;
  sort: "newest" | "oldest";
}

const EMPTY: Filters = { q: "", result: "", timeClass: "", opening: "", dateFrom: "", dateTo: "", sort: "newest" };

const TIME_CLASSES: { id: TimeFilter; label: string; icon: typeof Zap }[] = [
  { id: "bullet", label: "Bullet", icon: Zap },
  { id: "blitz", label: "Blitz", icon: Rabbit },
  { id: "rapid", label: "Rapid", icon: Timer },
  { id: "classical", label: "Classical", icon: Turtle },
  { id: "daily", label: "Daily", icon: Hourglass },
];

const FIELD =
  "h-9 rounded-[10px] border border-ct-border bg-ct-card px-3 text-sm text-ct-text hover:border-ct-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ct-gold";

function query(f: Filters, accountId: number | null, offset: number): string {
  const p = new URLSearchParams({ limit: String(PAGE), offset: String(offset), sort: f.sort });
  if (accountId != null) p.set("account_id", String(accountId));
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.result) p.set("result", f.result);
  if (f.timeClass) p.set("time_class", f.timeClass);
  if (f.opening) p.set("opening", f.opening);
  if (f.dateFrom) p.set("date_from", f.dateFrom);
  if (f.dateTo) p.set("date_to", f.dateTo);
  return `games?${p}`;
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return "Unknown date";
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * The game library: header with account info, filters, compact game rows.
 * Account scope and the Refresh Games button live in the app shell; a
 * refresh bumps `version`, and this list re-fetches without a page reload.
 */
export default function GameLibrary({ initialAccountId = null }: { initialAccountId?: number | null }) {
  const { accounts, accountsLoaded, selectedId, select, version, refresh, refreshing } = useLibrary();
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [search, setSearch] = useState("");
  const [games, setGames] = useState<GameSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [openings, setOpenings] = useState<string[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const appliedDeepLink = useRef(false);

  // Deep link (?account=id from the Connect page) selects that account once.
  useEffect(() => {
    if (appliedDeepLink.current || !accountsLoaded) return;
    appliedDeepLink.current = true;
    if (initialAccountId != null && accounts.some((a) => a.id === initialAccountId)) select(initialAccountId);
  }, [accounts, accountsLoaded, initialAccountId, select]);

  // Debounce the opponent search.
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.q === search ? f : { ...f, q: search })), 300);
    return () => clearTimeout(t);
  }, [search]);

  // (Re)load the first page whenever scope, filters or the library version change.
  useEffect(() => {
    if (!accountsLoaded) return;
    const mine = ++seq.current;
    api<GamesPage>(query(filters, selectedId, 0))
      .then((d) => {
        if (mine !== seq.current) return;
        setGames(d.games);
        setTotal(d.total);
        setOpenings(d.openings ?? []);
        setState("ready");
      })
      .catch((e) => {
        if (mine !== seq.current) return;
        setError(e instanceof ApiError ? e.message : "Failed to load games.");
        setState("error");
      });
  }, [accountsLoaded, filters, selectedId, version]);

  async function loadMore() {
    const mine = seq.current;
    setLoadingMore(true);
    try {
      const d = await api<GamesPage>(query(filters, selectedId, games.length));
      if (mine === seq.current) setGames((g) => [...g, ...d.games]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load more games.");
    } finally {
      setLoadingMore(false);
    }
  }

  function update(patch: Partial<Filters>) {
    setFilters((f) => ({ ...f, ...patch }));
  }

  const scoped = selectedId != null ? accounts.filter((a) => a.id === selectedId) : accounts;
  const lastFetched = useMemo(() => {
    const times = scoped.map((a) => a.last_synced_at).filter((t): t is string => !!t);
    return times.length ? times.sort().at(-1)! : null;
  }, [scoped]);
  const filtered = JSON.stringify({ ...filters, sort: "newest" }) !== JSON.stringify({ ...EMPTY }) || search !== "";

  return (
    <div className="grid gap-4">
      {/* Library header: whose games, how many, when last fetched */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-[14px] border border-ct-border bg-ct-card p-4 sm:p-5">
        <div className="min-w-0">
          {scoped.length === 0 && accountsLoaded ? (
            <p className="text-sm text-ct-muted">No chess account connected.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {scoped.map((a) => (
                <span key={a.id} className="inline-flex items-center gap-2 rounded-full bg-ct-surface px-3 py-1 text-sm">
                  <span className="font-semibold">{a.username}</span>
                  <ProviderBadge platform={a.platform} />
                </span>
              ))}
            </div>
          )}
          <p className="mt-2 text-sm text-ct-muted">
            <span className="font-semibold text-ct-text">{state === "ready" ? total : "…"}</span>{" "}
            {filtered ? "matching games" : "games"}
            {" · "}
            {lastFetched ? `last fetched ${fmtDateTime(lastFetched)}` : "never fetched"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/upload"
            title="Analyse any PGN file. Uploaded games are not added to My Games."
            className="inline-flex items-center gap-1.5 rounded-[10px] border border-ct-border px-4 py-2 text-sm font-semibold text-ct-muted transition-colors hover:border-ct-muted hover:text-ct-text"
          >
            <FileUp size={15} /> Upload PGN
          </Link>
          {scoped.length === 0 && accountsLoaded ? (
            <Link href="/connect" className="rounded-[10px] bg-ct-gold px-4 py-2 text-sm font-bold text-ct-bg hover:bg-ct-gold-hover">
              Connect an account
            </Link>
          ) : (
            <button
              type="button"
              onClick={refresh}
              disabled={refreshing}
              className="rounded-[10px] border border-ct-gold/60 px-4 py-2 text-sm font-semibold text-ct-gold transition-colors hover:bg-ct-gold/10 disabled:opacity-60"
            >
              {refreshing ? "Fetching new games…" : "Fetch new games"}
            </button>
          )}
        </div>
      </section>

      {/* Search + filters */}
      <section aria-label="Filter games" className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-[200px] flex-1">
            <span className="sr-only">Search by opponent</span>
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ct-muted" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search opponent…"
              className={`${FIELD} w-full pl-9`}
            />
          </label>
          <label>
            <span className="sr-only">Result</span>
            <select value={filters.result} onChange={(e) => update({ result: e.target.value as ResultFilter })} className={FIELD}>
              <option value="">All results</option>
              <option value="win">Wins</option>
              <option value="loss">Losses</option>
              <option value="draw">Draws</option>
            </select>
          </label>
          <label>
            <span className="sr-only">Opening</span>
            <select value={filters.opening} onChange={(e) => update({ opening: e.target.value })} className={`${FIELD} max-w-[220px]`}>
              <option value="">All openings</option>
              {openings.map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </label>
          <label>
            <span className="sr-only">Sort</span>
            <select value={filters.sort} onChange={(e) => update({ sort: e.target.value as Filters["sort"] })} className={FIELD}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="radiogroup" aria-label="Time control" className="flex flex-wrap gap-1.5">
            {[{ id: "" as TimeFilter, label: "All", icon: null }, ...TIME_CLASSES].map(({ id, label, icon: Icon }) => {
              const on = filters.timeClass === id;
              return (
                <button
                  key={label}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => update({ timeClass: id })}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors ${
                    on ? "border-ct-gold bg-ct-gold text-ct-bg" : "border-ct-border text-ct-muted hover:border-ct-muted hover:text-ct-text"
                  }`}
                >
                  {Icon && <Icon size={13} />}
                  {label}
                </button>
              );
            })}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2 text-sm text-ct-muted">
            <label className="flex items-center gap-1.5">
              From
              <input type="date" value={filters.dateFrom} onChange={(e) => update({ dateFrom: e.target.value })} className={`${FIELD} [color-scheme:dark]`} />
            </label>
            <label className="flex items-center gap-1.5">
              To
              <input type="date" value={filters.dateTo} onChange={(e) => update({ dateTo: e.target.value })} className={`${FIELD} [color-scheme:dark]`} />
            </label>
            {filtered && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setFilters(EMPTY);
                }}
                className="inline-flex h-9 items-center gap-1 rounded-[10px] px-2.5 font-semibold text-ct-muted hover:text-ct-text"
              >
                <X size={14} /> Clear
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Games */}
      {state === "loading" ? (
        <ul className="grid gap-2" aria-busy="true" aria-label="Loading games">
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i} className="h-[68px] animate-pulse rounded-[12px] bg-ct-card" />
          ))}
        </ul>
      ) : state === "error" ? (
        <p role="alert" className="rounded-[12px] border border-ct-error/40 bg-ct-error/10 p-4 text-sm text-ct-error">
          {error}{" "}
          <button type="button" onClick={() => update({})} className="font-semibold underline underline-offset-2">
            Retry
          </button>
        </p>
      ) : games.length === 0 ? (
        <div className="rounded-[14px] border border-ct-border bg-ct-card p-8 text-center">
          {filtered ? (
            <>
              <p className="font-semibold">No games match these filters.</p>
              <p className="mt-1 text-sm text-ct-muted">Try a wider date range or clear the filters.</p>
            </>
          ) : scoped.length === 0 ? (
            <>
              <p className="font-semibold">Your library is empty.</p>
              <p className="mt-1 text-sm text-ct-muted">
                <Link href="/connect" className="font-semibold text-ct-gold hover:underline">Connect Chess.com or Lichess</Link>{" "}
                and your games will appear here.
              </p>
            </>
          ) : (
            <>
              <p className="font-semibold">No games yet.</p>
              <p className="mt-1 text-sm text-ct-muted">Press Refresh Games to fetch your latest games.</p>
            </>
          )}
        </div>
      ) : (
        <>
          <ul className="grid gap-2">
            {games.map((g) => (
              <li key={g.id}>
                <GameRow g={g} />
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between gap-3 text-sm text-ct-muted">
            <span>
              Showing {games.length} of {total}
            </span>
            {games.length < total && (
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="rounded-[10px] border border-ct-border px-4 py-2 font-semibold text-ct-text hover:border-ct-muted disabled:opacity-60"
              >
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function ProviderBadge({ platform }: { platform: string }) {
  const lichess = platform === "lichess";
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
        lichess ? "bg-white/10 text-white" : "bg-ct-success/15 text-ct-success"
      }`}
    >
      {platformLabel(platform)}
    </span>
  );
}

const RESULT: Record<string, { label: string; bar: string; badge: string }> = {
  win: { label: "Win", bar: "bg-ct-success", badge: "bg-ct-success/15 text-ct-success" },
  loss: { label: "Loss", bar: "bg-ct-error", badge: "bg-ct-error/15 text-ct-error" },
  draw: { label: "Draw", bar: "bg-ct-muted", badge: "bg-white/10 text-ct-muted" },
};

function quality(g: GameSummary): { label: string; tone: string } {
  if (g.analysis_status === "pending") return { label: "Analysing…", tone: "text-ct-gold" };
  if (g.analysis_status === "failed") return { label: "Analysis failed", tone: "text-ct-error" };
  if (g.accuracy == null) return { label: g.analysis_status === "done" ? "Analysed" : "Not analysed", tone: "text-ct-muted" };
  const a = g.accuracy;
  if (a >= 90) return { label: "Excellent", tone: "text-ct-success" };
  if (a >= 80) return { label: "Good", tone: "text-ct-gold" };
  if (a >= 65) return { label: "Fair", tone: "text-amber-400" };
  return { label: "Rough", tone: "text-ct-error" };
}

function GameRow({ g }: { g: GameSummary }) {
  const r = RESULT[g.user_result ?? ""] ?? RESULT.draw;
  const white = g.user_color === "white";
  const oppRating = white ? g.black_rating : g.white_rating;
  const tc = TIME_CLASSES.find((t) => t.id === g.time_class);
  const TcIcon = tc?.icon ?? Timer;
  const q = quality(g);
  const analysed = g.accuracy != null || g.analysis_status === "done";
  const me = white ? g.white_username : g.user_color === "black" ? g.black_username : null;

  return (
    <Link
      href={`/games/${g.id}`}
      className="group relative flex items-center gap-3 overflow-hidden rounded-[12px] border border-ct-border bg-ct-card py-2.5 pl-4 pr-3 transition-colors hover:border-ct-muted hover:bg-ct-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-ct-gold sm:gap-4"
    >
      <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${r.bar}`} />
      {/* colour played */}
      <span
        title={white ? "You played White" : g.user_color === "black" ? "You played Black" : "Colour unknown"}
        className={`h-5 w-5 shrink-0 rounded-[5px] ring-1 ring-ct-border ${white ? "bg-white" : g.user_color === "black" ? "bg-black" : "bg-ct-surface"}`}
      />
      {/* opponent + opening */}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">
          {g.opponent ?? "Unknown opponent"}
          {oppRating != null && <span className="ml-1.5 font-normal text-ct-muted">({oppRating})</span>}
        </p>
        <p className="truncate text-xs text-ct-muted">
          <span title={`Played by your connected ${platformLabel(g.platform)} account`} className="font-semibold text-ct-text/80">
            {me ?? "You"}
          </span>
          <span className={g.platform === "lichess" ? "text-white/70" : "text-ct-success"}> · {platformLabel(g.platform)}</span>
          {" · "}
          {g.opening_name ?? "Opening unknown"}
          <span className="sm:hidden"> · {fmtDateTime(g.played_at)}</span>
        </p>
      </div>
      {/* result */}
      <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${r.badge}`}>{r.label}</span>
      {/* time control + moves */}
      <span className="hidden w-[118px] shrink-0 items-center gap-1.5 text-xs text-ct-muted md:flex" title={g.time_control ?? undefined}>
        <TcIcon size={14} />
        {tc?.label ?? "—"}
        {g.move_count != null && <span>· {g.move_count} mv</span>}
      </span>
      {/* date */}
      <span className="hidden w-[150px] shrink-0 text-xs text-ct-muted sm:block">{fmtDateTime(g.played_at)}</span>
      {/* accuracy + quality */}
      <span className="hidden w-[96px] shrink-0 text-right lg:block">
        <span className="block text-sm font-bold">{g.accuracy != null ? `${g.accuracy.toFixed(1)}%` : "—"}</span>
        <span className={`block text-[11px] font-semibold ${q.tone}`}>
          {q.label}
          {analysed && (g.blunders ?? 0) > 0 && <span className="text-ct-error"> · {g.blunders}??</span>}
        </span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 rounded-[9px] bg-ct-gold px-3 py-1.5 text-xs font-bold text-ct-bg transition-colors group-hover:bg-ct-gold-hover">
        {analysed ? "Review" : "Analyze"}
        <ArrowRight size={13} className="hidden sm:block" />
      </span>
    </Link>
  );
}
