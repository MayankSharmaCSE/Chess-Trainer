"use client";

import { useEffect, useRef } from "react";
import type { DetailedCritical } from "@/lib/bff";
import { classMeta } from "@/lib/review";
import { ClassificationIcon } from "./MoveClassification";

/**
 * Right-sidebar list of the game's EXISTING critical positions — exactly the
 * cards produced by the backend detailed build (`detect_critical` + candidate
 * comparison), rendered compactly. No detection happens here and no move list
 * or PGN is shown: each row is one decision position the user can load.
 */
export default function CriticalPositions({
  critical,
  activePly,
  onSelect,
}: {
  critical: DetailedCritical[];
  /** `ply` of the selected critical position, or null when none is active. */
  activePly: number | null;
  onSelect: (card: DetailedCritical) => void;
}) {
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    if (activePly == null) return;
    listRef.current?.querySelector(`[data-critical="${activePly}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activePly]);

  return (
    <ol ref={listRef} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2" aria-label="Critical positions">
      {critical.map((c) => {
        const active = c.ply === activePly;
        const meta = classMeta(c.classification);
        const swingPawns = Math.abs(c.swing) / 100;
        return (
          <li key={c.ply}>
            <button
              type="button"
              data-critical={c.ply}
              onClick={() => onSelect(c)}
              aria-current={active ? "true" : undefined}
              className={`w-full rounded-[10px] border px-3 py-2.5 text-left transition-colors ${
                active
                  ? "border-[#81B64C]/80 bg-[#81B64C]/15"
                  : "border-[#3A3935] bg-[#26251F] hover:border-[#55524B] hover:bg-[#2E2D29]"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-[#7C786F]">
                  {c.move_no}{c.side === "Black" ? "…" : "."}
                </span>
                <span className="font-mono text-sm font-bold text-[#F2F0EB]">{c.san}</span>
                <ClassificationIcon classification={c.classification} size={16} />
                {meta && (
                  <span className="text-[11px] font-semibold" style={{ color: meta.color }}>
                    {meta.label}
                  </span>
                )}
                <span className="ml-auto flex-none text-[10px] font-semibold uppercase tracking-wide text-[#7C786F]">
                  {c.side}
                </span>
              </div>

              <div className="mt-1.5 flex items-center gap-2 font-mono text-[11px]">
                <span className="text-[#A39F97]">
                  {c.eval_before} → <span className="text-[#E9E7E2]">{c.eval_after}</span>
                </span>
                {swingPawns >= 0.1 && (
                  <span className="rounded-[4px] bg-[#35342E] px-1.5 py-0.5 text-[10px] text-[#C9C5BC]" title="Evaluation change (pawns)">
                    Δ {swingPawns >= 10 ? "mate" : swingPawns.toFixed(1)}
                  </span>
                )}
              </div>

              {c.reasons.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {c.reasons.map((r) => (
                    <span key={r} className="rounded-full bg-[#35342E] px-2 py-0.5 text-[10px] font-semibold text-[#C9C5BC]">
                      {r}
                    </span>
                  ))}
                </div>
              )}

              {c.why_matters && (
                <p className={`mt-1.5 text-[11.5px] leading-relaxed text-[#A39F97] ${active ? "" : "line-clamp-2"}`}>
                  {c.why_matters}
                </p>
              )}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
