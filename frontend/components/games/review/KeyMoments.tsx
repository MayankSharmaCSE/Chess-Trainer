"use client";

import { useEffect, useRef } from "react";
import { MOMENT_FILTERS, type KeyMoment, type MomentCategory } from "@/lib/analysisTree";
import { classMeta } from "@/lib/review";
import { ClassificationIcon } from "./MoveClassification";

/**
 * Compact critical-position list for the workspace sidebar. Rows carry only
 * engine facts (move number, side, SAN, classification, eval change) — no
 * prose. Clicking a row jumps the board to the DECISION position (the FEN
 * before the move), where the engine panel shows what should have been played.
 */
export default function KeyMoments({
  moments,
  filter,
  onFilter,
  selectedPly,
  onSelect,
}: {
  moments: KeyMoment[];
  filter: MomentCategory | "all";
  onFilter: (f: MomentCategory | "all") => void;
  /** Current game ply on the board; a moment is active at ply-1 (its decision). */
  selectedPly: number;
  onSelect: (ply: number) => void;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  const visible = filter === "all" ? moments : moments.filter((m) => m.categories.includes(filter));

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-moment="${selectedPly + 1}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selectedPly, filter]);

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex flex-wrap gap-1 border-b border-[#3A3935] p-2" role="tablist" aria-label="Key moment filters">
        {MOMENT_FILTERS.map((f) => {
          const count = f.id === "all" ? moments.length : moments.filter((m) => m.categories.includes(f.id as MomentCategory)).length;
          return (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              onClick={() => onFilter(f.id)}
              className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold transition-colors ${
                filter === f.id ? "bg-[#81B64C] text-[#1E1D1A]" : "bg-[#35342E] text-[#A39F97] hover:text-[#E9E7E2]"
              }`}
            >
              {f.label}
              <span className="ml-1 opacity-70">{count}</span>
            </button>
          );
        })}
      </div>
      <ol ref={listRef} className="max-h-[420px] space-y-0.5 overflow-y-auto p-2" aria-label="Key moments">
        {visible.length === 0 && (
          <li className="px-2 py-3 text-sm text-[#A39F97]">No positions match this filter.</li>
        )}
        {visible.map((m) => {
          const active = m.ply - 1 === selectedPly;
          const color = classMeta(m.classification)?.color;
          return (
            <li key={m.ply}>
              <button
                type="button"
                data-moment={m.ply}
                onClick={() => onSelect(m.ply)}
                aria-current={active ? "step" : undefined}
                title={m.reasons.length ? m.reasons.join(" · ") : undefined}
                className={`flex w-full items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-left transition-colors ${
                  active
                    ? "bg-[#81B64C]/25 text-white ring-1 ring-inset ring-[#81B64C]/70"
                    : "text-[#E9E7E2] hover:bg-[#35342E]"
                }`}
              >
                <span className="w-11 flex-none font-mono text-[11px] text-[#7C786F]">
                  {Math.ceil(m.ply / 2)}{m.side === "Black" ? "…" : "."}
                </span>
                <span className="w-14 flex-none truncate font-mono text-[13px] font-semibold">{m.san}</span>
                <ClassificationIcon classification={m.classification} size={15} />
                <span className="min-w-0 flex-1 truncate text-[10px]" style={{ color: color ?? "#A39F97" }}>
                  {m.categories.includes("tactical") && !m.classification ? "tactic" : ""}
                </span>
                <span className="flex-none font-mono text-[10.5px] text-[#A39F97]">
                  {m.evalBefore} → {m.evalAfter}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}