"use client";

import { useEffect, useRef } from "react";
import type { MoveAnalysis } from "@/lib/bff";
import { fmtEval, matchesFilter, REVIEW_FILTERS, type ReviewFilter } from "@/lib/review";
import { ClassificationIcon } from "./MoveClassification";

interface MoveListProps {
  sans: string[];
  movesByPly: Map<number, MoveAnalysis>;
  selected: number;
  onSelect: (ply: number) => void;
  filter: ReviewFilter;
  onFilter: (f: ReviewFilter) => void;
  analyzed: boolean;
}

function MoveCell({
  ply,
  san,
  move,
  active,
  dimmed,
  onSelect,
}: {
  ply: number;
  san: string;
  move?: MoveAnalysis;
  active: boolean;
  dimmed: boolean;
  onSelect: (ply: number) => void;
}) {
  const evalText = move ? fmtEval(move.eval_after_cp, move.mate_after) : null;
  return (
    <button
      type="button"
      data-ply={ply}
      onClick={() => onSelect(ply)}
      aria-current={active ? "step" : undefined}
      className={`flex min-w-0 items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#81B64C] ${
        active
          ? "bg-[#81B64C]/25 text-white ring-1 ring-inset ring-[#81B64C]/70"
          : "text-[#E9E7E2] hover:bg-[#35342E]"
      } ${dimmed ? "opacity-40" : ""}`}
    >
      <span className="truncate font-mono text-[13px] font-semibold">{san}</span>
      {move?.classification && <ClassificationIcon classification={move.classification} size={15} />}
      {evalText && <span className="ml-auto flex-none font-mono text-[10.5px] text-[#A39F97]">{evalText}</span>}
    </button>
  );
}

/** Interactive move list with classification icons, evals and review filters. */
export default function MoveList({ sans, movesByPly, selected, onSelect, filter, onFilter, analyzed }: MoveListProps) {
  const listRef = useRef<HTMLOListElement>(null);

  // Keep the selected move visible while navigating (keyboard / graph / autoplay).
  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-ply="${selected}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selected, filter]);

  const total = sans.length;
  const pairs: { n: number; w: number; b?: number }[] = [];
  for (let i = 1; i <= total; i += 2) {
    pairs.push({ n: (i + 1) / 2, w: i, b: i + 1 <= total ? i + 1 : undefined });
  }
  const visible =
    filter === "all"
      ? pairs
      : pairs.filter(
          (row) =>
            matchesFilter(movesByPly.get(row.w)?.classification, filter) ||
            (row.b != null && matchesFilter(movesByPly.get(row.b)?.classification, filter))
        );

  return (
    <div className="flex min-h-0 flex-col rounded-[12px] border border-[#3A3935] bg-[#2A2926]">
      <div className="flex flex-wrap gap-1 border-b border-[#3A3935] p-2" role="tablist" aria-label="Move filters">
        {REVIEW_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            onClick={() => onFilter(f.id)}
            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
              filter === f.id ? "bg-[#81B64C] text-[#1E1D1A]" : "bg-[#35342E] text-[#A39F97] hover:text-[#E9E7E2]"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>
      <ol
        ref={listRef}
        className="grid max-h-[300px] content-start grid-cols-[2.4rem_1fr_1fr] gap-x-1 gap-y-0.5 overflow-y-auto p-2 lg:max-h-[340px]"
        aria-label="Moves"
      >
        {visible.length === 0 && (
          <li className="col-span-3 px-2 py-3 text-sm text-[#A39F97]">
            {analyzed ? "No moves match this filter." : "Analysis has not run yet."}
          </li>
        )}
        {visible.map((row) => (
          <li key={row.n} className="contents">
            <span className="py-1.5 pl-1 font-mono text-[12px] text-[#7C786F]">{row.n}.</span>
            <MoveCell
              ply={row.w}
              san={sans[row.w - 1]}
              move={movesByPly.get(row.w)}
              active={selected === row.w}
              dimmed={filter !== "all" && !matchesFilter(movesByPly.get(row.w)?.classification, filter)}
              onSelect={onSelect}
            />
            {row.b != null ? (
              <MoveCell
                ply={row.b}
                san={sans[row.b - 1]}
                move={movesByPly.get(row.b)}
                active={selected === row.b}
                dimmed={filter !== "all" && !matchesFilter(movesByPly.get(row.b)?.classification, filter)}
                onSelect={onSelect}
              />
            ) : (
              <span />
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}