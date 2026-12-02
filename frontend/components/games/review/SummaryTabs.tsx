"use client";

import Link from "next/link";
import type { AnalysisOut, GameDetail } from "@/lib/bff";
import type { ReplayData } from "@/lib/review";
import AISummary from "./AISummary";

/**
 * Summary section: the existing AI overview, plus an entry point to the
 * dedicated full-page Detailed Analysis workspace (/games/:id/analysis).
 * The overview keeps its original rendering untouched.
 */
export default function SummaryTabs({
  gameId,
  onSelect,
}: {
  gameId: string;
  game?: GameDetail;
  replay?: ReplayData;
  analysis?: AnalysisOut;
  analyzed?: boolean;
  orientation?: "white" | "black";
  onSelect: (ply: number) => void;
}) {
  return (
    <section aria-label="Game summary" className="mt-4">
      <div className="flex items-center gap-1 border-b border-[#3A3935]">
        <span className="-mb-px rounded-t-[8px] border border-b-0 border-[#3A3935] bg-[#2A2926] px-4 py-2 text-sm font-semibold text-[#F2F0EB]">
          Overview
        </span>
        <Link
          href={`/games/${gameId}/analysis`}
          className="-mb-px rounded-t-[8px] border border-b-0 border-transparent px-4 py-2 text-sm font-semibold text-[#7C786F] transition-colors hover:text-[#C9C5BC]"
        >
          Detailed Analysis
          <span className="ml-1.5 rounded-[4px] bg-[#81B64C]/15 px-1 py-0.5 align-middle text-[9px] font-bold uppercase tracking-wide text-[#81B64C]">
            new
          </span>
          <span aria-hidden="true" className="ml-1">↗</span>
        </Link>
      </div>
      <AISummary gameId={gameId} onSelect={onSelect} />
    </section>
  );
}
