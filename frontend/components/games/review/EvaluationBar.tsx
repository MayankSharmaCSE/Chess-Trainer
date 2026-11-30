"use client";

import { evalValue, fmtEval } from "@/lib/review";

interface EvaluationBarProps {
  cp: number | null;
  mate: number | null;
  orientation: "white" | "black";
  /** Disambiguates mate-0 (who delivered it). */
  hint?: number;
}

/** Vertical eval bar: White's share grows from the bottom (top when flipped). */
export default function EvaluationBar({ cp, mate, orientation, hint = 1 }: EvaluationBarProps) {
  const value = evalValue(cp, mate, hint);
  // Logistic win-share so ±3.0 already looks nearly decisive, mates saturate.
  const share = 1 / (1 + Math.exp(-value / 280));
  const whitePct = Math.round(share * 1000) / 10;
  const text = fmtEval(cp, mate);
  const whiteAtBottom = orientation === "white";
  return (
    <div
      className="relative flex w-6 flex-none flex-col overflow-hidden rounded-[6px] bg-[#26251F] sm:w-7"
      role="img"
      aria-label={`Evaluation ${text}`}
    >
      <div
        className="absolute inset-x-0 bg-[#F2F0EB] transition-all duration-500 ease-out"
        style={{ height: `${whitePct}%`, [whiteAtBottom ? "bottom" : "top"]: 0 }}
      />
      <span
        className={`absolute inset-x-0 z-10 text-center font-mono text-[9px] font-bold leading-none sm:text-[10px] ${
          whiteAtBottom ? "bottom-1.5" : "top-1.5"
        } ${whitePct > 12 ? "text-[#1E1D1A]" : "text-[#E9E7E2]"}`}
      >
        {text}
      </span>
    </div>
  );
}