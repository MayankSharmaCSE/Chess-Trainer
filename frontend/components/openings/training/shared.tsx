"use client";

import type { CourseCard, CourseStyle } from "@/lib/openings";

/* ------------------------------- mini board ------------------------------ */

const GLYPH: Record<string, string> = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const FILES = "abcdefgh";

/** Lightweight static board for library cards (no chess.js, no handlers). */
export function MiniBoard({ fen, orientation = "white", lastMove, className = "" }: {
  fen: string;
  orientation?: "white" | "black";
  lastMove?: [string, string] | null;
  className?: string;
}) {
  const rows = fen.split(" ")[0].split("/");
  const cells: { sq: string; piece: string | null; dark: boolean }[] = [];
  rows.forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) {
        for (let i = 0; i < Number(ch); i++, f++) cells.push({ sq: `${FILES[f]}${8 - r}`, piece: null, dark: (f + r) % 2 === 1 });
      } else {
        cells.push({ sq: `${FILES[f]}${8 - r}`, piece: ch, dark: (f + r) % 2 === 1 });
        f++;
      }
    }
  });
  const ordered = orientation === "white" ? cells : [...cells].reverse();
  return (
    <div className={`grid aspect-square grid-cols-8 grid-rows-8 overflow-hidden rounded-[4px] shadow-[0_3px_12px_rgba(0,0,0,0.4)] ${className}`}
      style={{ containerType: "inline-size" }} aria-hidden="true">
      {ordered.map(({ sq, piece, dark }) => {
        const last = lastMove && (lastMove[0] === sq || lastMove[1] === sq);
        const white = piece != null && piece === piece.toUpperCase();
        return (
          <div key={sq} className="relative flex items-center justify-center" style={{ backgroundColor: dark ? "#8CA395" : "#EEEED2" }}>
            {last && <span className="absolute inset-0" style={{ backgroundColor: "rgba(246,246,105,0.5)" }} />}
            {piece && (
              <span className="font-chesspieces relative leading-none text-[length:10.5cqw]"
                style={white
                  ? { color: "#FFFFFF", WebkitTextStroke: "0.03em #2B2926" }
                  : { color: "#2E2B28", WebkitTextStroke: "0.012em #6E6A64" }}>
                {GLYPH[piece.toLowerCase()]}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------ style scales ----------------------------- */

const SCALES: { key: keyof Pick<CourseStyle, "tactical" | "aggressive" | "bookworm">; left: string; right: string }[] = [
  { key: "tactical", left: "Positional", right: "Tactical" },
  { key: "aggressive", left: "Defensive", right: "Aggressive" },
  { key: "bookworm", left: "Easy", right: "Bookworm" },
];

export function StyleScales({ style, compact = false }: { style: CourseStyle; compact?: boolean }) {
  return (
    <div className={`flex flex-col ${compact ? "gap-1.5" : "gap-2.5"}`}>
      {SCALES.map(({ key, left, right }) => {
        const v = Math.max(0, Math.min(100, style[key]));
        return (
          <div key={key} className="flex flex-col gap-1" title={`${left} ↔ ${right}: ${v}/100`}>
            <div className="flex justify-between text-[10px] font-semibold uppercase tracking-wide">
              <span className={v < 45 ? "text-[#E9E7E2]" : "text-[#7C786F]"}>{left}</span>
              <span className={v > 55 ? "text-[#E9E7E2]" : "text-[#7C786F]"}>{right}</span>
            </div>
            <div className="relative h-1.5 rounded-full bg-gradient-to-r from-[#3E5C76] via-[#3A3935] to-[#9A4A3A]"
              role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={v} aria-label={`${left} to ${right}`}>
              <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#1E1D1A] bg-[#F2F0EB] shadow"
                style={{ left: `${v}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* --------------------------------- badges -------------------------------- */

export const DIFF_STYLE: Record<string, string> = {
  beginner: "bg-[#81B64C]/15 text-[#9CCB6A]",
  intermediate: "bg-[#F7C631]/15 text-[#F7C631]",
  advanced: "bg-[#FA412D]/15 text-[#FA8A7A]",
};

export function DifficultyPill({ level }: { level: string }) {
  const label = level === "beginner" ? "Beginner" : level === "intermediate" ? "Intermediate" : "Advanced";
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${DIFF_STYLE[level] ?? ""}`}>{label}</span>;
}

export function SideBadge({ side }: { side: "white" | "black" }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
      side === "white" ? "bg-[#F2F0EB] text-[#1E1D1A]" : "bg-[#141311] text-[#E9E7E2] ring-1 ring-[#4A4840]"}`}>
      <span className="font-chesspieces text-[12px] leading-none">{side === "white" ? "♔" : "♚"}</span>
      {side === "white" ? "White" : "Black"}
    </span>
  );
}

export function ProgressBar({ pct, className = "" }: { pct: number; className?: string }) {
  return (
    <div className={`h-1.5 overflow-hidden rounded-full bg-[#1A1917] ${className}`}>
      <div className="h-full rounded-full bg-[#81B64C] transition-[width]" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </div>
  );
}

/* ---------------------------- quick categories --------------------------- */

/** Opening families (server `category`, from the first moves), playing
 *  character (server `character`), gambits, level and personal lists. */
export const QUICK: { id: string; label: string; group: "category" | "style" | "level" | "mine"; test: (c: CourseCard) => boolean }[] = [
  { id: "open", label: "Open", group: "category", test: (c) => c.category === "open" },
  { id: "semi-open", label: "Semi-Open", group: "category", test: (c) => c.category === "semi-open" },
  { id: "closed", label: "Closed", group: "category", test: (c) => c.category === "closed" },
  { id: "indian", label: "Indian", group: "category", test: (c) => c.category === "indian" },
  { id: "flank", label: "Flank", group: "category", test: (c) => c.category === "flank" },
  { id: "gambit", label: "Gambits", group: "style", test: (c) => c.gambit },
  { id: "aggressive", label: "Aggressive", group: "style", test: (c) => c.character === "aggressive" },
  { id: "positional", label: "Positional", group: "style", test: (c) => c.character === "positional" },
  { id: "defensive", label: "Defensive", group: "style", test: (c) => c.character === "defensive" },
  { id: "tactical", label: "Tactical", group: "style", test: (c) => c.style.tactical >= 60 },
  { id: "beginner", label: "Beginner Friendly", group: "level", test: (c) => c.difficulty === "beginner" },
  { id: "intermediate", label: "Intermediate", group: "level", test: (c) => c.difficulty === "intermediate" },
  { id: "advanced", label: "Advanced", group: "level", test: (c) => c.difficulty === "advanced" },
  { id: "repertoire", label: "My Repertoire", group: "mine", test: (c) => c.in_repertoire },
  { id: "bookmarked", label: "Bookmarked", group: "mine", test: (c) => c.bookmarked },
];

/** Combine quick filters: a course has one category and one level, so tags
 *  within those groups are alternatives; style and "mine" tags must all match. */
export function matchesQuick(c: CourseCard, active: string[]): boolean {
  const sel = QUICK.filter((q) => active.includes(q.id));
  for (const group of ["category", "level"] as const) {
    const alts = sel.filter((q) => q.group === group);
    if (alts.length && !alts.some((q) => q.test(c))) return false;
  }
  return sel.filter((q) => q.group === "style" || q.group === "mine").every((q) => q.test(c));
}

export const ECO_VOLUMES = [
  { id: "A", label: "A · Flank openings" },
  { id: "B", label: "B · Semi-open games" },
  { id: "C", label: "C · Open games & French" },
  { id: "D", label: "D · Closed games" },
  { id: "E", label: "E · Indian defences" },
];
