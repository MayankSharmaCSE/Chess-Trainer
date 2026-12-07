"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { openingsApi, type OpeningBrief } from "@/lib/openings";

/* ------------------------------ board view ------------------------------ */

/** What the active tab wants the shared board to show. */
export interface BoardView {
  fen: string;
  lastMove?: [string, string] | null;
  interactive?: boolean;
  /** Either side may move (explorer); otherwise only `playerColor`. */
  freeMovement?: boolean;
  playerColor?: "white" | "black";
  onMove?: (from: string, to: string) => void;
  highlight?: string[];
  /** Step navigation through a line: index = plies shown, max = line length. */
  nav?: { index: number; max: number; go: (i: number) => void };
  onReset?: () => void;
  /** Ask the board to face this colour (practice as Black, traps). */
  orientation?: "white" | "black";
  caption?: ReactNode;
  busy?: boolean;
}

/* --------------------------------- icons -------------------------------- */

export function Icon({ d, size = 16, className = "" }: { d: string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {d.split("|").map((p, i) => <path key={i} d={p} />)}
    </svg>
  );
}

export const I = {
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z|M21 21l-4.3-4.3",
  chevron: "M6 9l6 6 6-6",
  right: "M9 18l6-6-6-6",
  first: "M11 17l-5-5 5-5|M18 17l-5-5 5-5",
  prev: "M15 18l-6-6 6-6",
  next: "M9 18l6-6-6-6",
  last: "M13 17l5-5-5-5|M6 17l5-5-5-5",
  flip: "M3 12a9 9 0 0 1 15-6.7L21 8|M21 3v5h-5|M21 12a9 9 0 0 1-15 6.7L3 16|M3 21v-5h5",
  reset: "M3 3v5h5|M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8",
  book: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20|M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z",
  star: "M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z",
  plus: "M12 5v14|M5 12h14",
  trash: "M3 6h18|M8 6V4h8v2|M19 6l-1 14H6L5 6",
  check: "M20 6 9 17l-5-5",
  x: "M18 6 6 18|M6 6l12 12",
  bulb: "M9 18h6|M10 22h4|M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.4 1 2.3h6c0-.9.4-1.8 1-2.3A7 7 0 0 0 12 2z",
  cpu: "M9 2v2|M15 2v2|M9 20v2|M15 20v2|M2 9h2|M2 15h2|M20 9h2|M20 15h2|M6 6h12v12H6z|M10 10h4v4h-4z",
  target: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z|M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z|M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  play: "M6 4l14 8-14 8z",
};

/* ------------------------------ primitives ------------------------------ */

export const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#3A3935] px-3 py-1.5 text-xs font-semibold text-[#E9E7E2] transition hover:bg-[#4A4840] disabled:opacity-40 disabled:hover:bg-[#3A3935]";
export const btnPrimary =
  "inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#81B64C] px-3 py-1.5 text-xs font-bold text-[#141311] shadow-[0_2px_0_#5D8A32] transition hover:bg-[#8FC45A] active:translate-y-px disabled:opacity-50";
export const input =
  "w-full rounded-[6px] border border-[#3A3935] bg-[#1A1917] px-3 py-2 text-sm text-[#F2F0EB] placeholder:text-[#7C786F] focus:border-[#81B64C] focus:outline-none";

export function Eco({ code }: { code: string }) {
  return (
    <span className="inline-flex flex-none items-center rounded-[4px] bg-[#1A1917] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#C9C5BC]">
      {code}
    </span>
  );
}

export function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#A39F97]">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

export function Bullets({ items }: { items?: string[] }) {
  if (!items?.length) return null;
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((t, i) => (
        <li key={i} className="flex gap-2 text-[13px] leading-relaxed text-[#D9D6CF]">
          <span className="mt-[7px] h-1.5 w-1.5 flex-none rounded-full bg-[#81B64C]" />
          <span>{t}</span>
        </li>
      ))}
    </ul>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-[6px] bg-[#2F2D2A] px-3 py-3 text-center text-xs text-[#A39F97]">{children}</p>;
}

export function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null;
  return <p className="rounded-[6px] bg-[#FA412D]/12 px-3 py-2 text-xs font-semibold text-[#FA8A7A]">{message}</p>;
}

export function Spinner() {
  return <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-[#81B64C] border-t-transparent" />;
}

/* ------------------------------- move list ------------------------------ */

/** Numbered move list; plies 1..n, `current` = plies shown on the board. */
export function MoveList({
  sans, current, onSelect, markPly, bookPly,
}: {
  sans: string[];
  current: number;
  onSelect?: (ply: number) => void;
  markPly?: number | null;
  bookPly?: number | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector("[data-active=true]")?.scrollIntoView({ block: "nearest" });
  }, [current]);
  if (!sans.length) return <Empty>No moves yet. Play a move on the board or pick an opening.</Empty>;
  const rows = [];
  for (let i = 0; i < sans.length; i += 2) rows.push(i);
  const cell = (ply: number) => {
    const san = sans[ply - 1];
    if (!san) return <span />;
    const active = ply === current;
    const outOfBook = bookPly != null && ply > bookPly;
    return (
      <button type="button" data-active={active} onClick={() => onSelect?.(ply)}
        className={`truncate rounded-[4px] px-2 py-1 text-left font-mono text-[13px] transition ${
          active ? "bg-[#81B64C]/25 font-bold text-[#F2F0EB]" : "text-[#D9D6CF] hover:bg-[#3A3935]"
        } ${ply === markPly ? "text-[#FA8A7A] underline decoration-[#FA412D] decoration-2 underline-offset-4" : ""} ${
          outOfBook && ply !== markPly ? "italic text-[#A39F97]" : ""}`}>
        {san}
      </button>
    );
  };
  return (
    <div ref={ref} className="op-scroll grid max-h-[220px] grid-cols-[2.2rem_1fr_1fr] gap-x-1 gap-y-0.5 overflow-y-auto rounded-[6px] bg-[#1F1E1B] p-1.5">
      {rows.map((i) => (
        <div key={i} className="contents">
          <span className="py-1 pr-1 text-right font-mono text-xs text-[#7C786F]">{i / 2 + 1}.</span>
          {cell(i + 1)}
          {cell(i + 2)}
        </div>
      ))}
    </div>
  );
}

/* ----------------------------- opening picker ---------------------------- */

/** Debounced opening search with a result list. */
export function OpeningPicker({
  onPick, placeholder = "Search an opening, ECO code or moves…", autoFocus = false,
}: {
  onPick: (o: OpeningBrief) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<OpeningBrief[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    const term = q.trim();
    if (!term) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await openingsApi.search({ q: term, limit: 12 }, ctrl.signal);
        setResults(r.match ? [r.match, ...r.results.filter((x) => x.id !== r.match!.id)] : r.results);
      } catch {
        /* aborted or failed: keep previous results */
      } finally {
        setLoading(false);
      }
    }, 220);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);
  const shownResults = q.trim() ? results : [];
  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7C786F]"><Icon d={I.search} size={14} /></span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} autoFocus={autoFocus}
          className={`${input} pl-9`} aria-label="Search openings" />
        {loading && <span className="absolute right-3 top-1/2 -translate-y-1/2"><Spinner /></span>}
      </div>
      {shownResults.length > 0 && (
        <ul className="op-scroll max-h-[240px] overflow-y-auto rounded-[6px] border border-[#3A3935] bg-[#1F1E1B]">
          {shownResults.map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => { onPick(o); setQ(""); setResults([]); }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left transition hover:bg-[#3A3935]">
                <Eco code={o.eco} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-[#F2F0EB]">{o.name}</span>
                  <span className="block truncate font-mono text-[11px] text-[#A39F97]">{o.moves}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ColorToggle({ value, onChange }: { value: "white" | "black"; onChange: (c: "white" | "black") => void }) {
  return (
    <div className="inline-flex rounded-[6px] bg-[#1A1917] p-0.5" role="radiogroup" aria-label="Colour">
      {(["white", "black"] as const).map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} onClick={() => onChange(c)}
          className={`inline-flex items-center gap-1.5 rounded-[5px] px-3 py-1.5 text-xs font-bold transition ${
            value === c ? "bg-[#3A3935] text-[#F2F0EB]" : "text-[#A39F97] hover:text-[#F2F0EB]"}`}>
          <span className={`h-3 w-3 rounded-[3px] border ${c === "white" ? "border-[#C9C5BC] bg-[#F2F0EB]" : "border-[#6E6A64] bg-[#2E2B28]"}`} />
          {c === "white" ? "White" : "Black"}
        </button>
      ))}
    </div>
  );
}
