"use client";

import Link from "next/link";
import { platformLabel, resultLabel, type AnalysisOut, type GameDetail } from "@/lib/bff";
import OpeningTheoryStrip from "./OpeningTheoryStrip";

interface GameReviewHeaderProps {
  game: GameDetail;
  analysis: AnalysisOut | null;
  analysisState: "loading" | "ready" | "failed" | "unanalyzed";
  analyzing: boolean;
  onAnalyze: () => void;
  message: string | null;
}

/** Title, players, game meta and the engine-analysis status strip. */
export default function GameReviewHeader({
  game,
  analysis,
  analysisState,
  analyzing,
  onAnalyze,
  message,
}: GameReviewHeaderProps) {
  const rating = (r: number | null) => (r != null ? ` (${r})` : "");
  const pending = analysisState === "ready" && analysis?.status === "pending";
  const done = analysisState === "ready" && analysis?.status === "done";
  const failed = analysisState === "ready" && analysis?.status === "failed";

  // Real progress reported by the backend worker (stage + move counters).
  const stage = analysis?.progress_stage ?? "queued";
  const totalPlies = analysis?.total_plies ?? 0;
  const progressPly = Math.min(analysis?.progress_ply ?? 0, totalPlies);
  const stageText =
    stage === "loading_pgn" ? "Loading PGN..."
    : stage === "initializing" ? "Initializing Stockfish..."
    : stage === "analyzing" ? (totalPlies > 0 ? `Analyzing move ${Math.max(1, progressPly)}/${totalPlies}` : "Analyzing positions...")
    : stage === "saving" ? "Saving analysis..."
    : "Queued — waiting for the engine...";
  const pct = stage === "analyzing" && totalPlies > 0 ? Math.round((progressPly / totalPlies) * 100) : null;
  return (
    <header>
      <p className="text-xs text-[#A39F97]">
        <Link href="/games" className="underline underline-offset-2 hover:text-[#E9E7E2]">
          Game library
        </Link>
        {" / Game review"}
      </p>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-[clamp(1.5rem,2.8vw,2.1rem)] font-extrabold tracking-[-0.01em] text-[#F2F0EB]">
            Game Review
          </h1>
          <p className="mt-1 text-sm text-[#C9C5BC]">
            <span className="font-semibold text-[#E9E7E2]">{game.white_username ?? "?"}{rating(game.white_rating)}</span>
            {" vs "}
            <span className="font-semibold text-[#E9E7E2]">{game.black_username ?? "?"}{rating(game.black_rating)}</span>
            <span className="ml-2 rounded-[5px] bg-[#35342E] px-1.5 py-0.5 text-[11px] font-bold text-[#E9E7E2]">
              {resultLabel(game.user_result)}
            </span>
          </p>
          {game.platform === "upload" && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-sky-400/30 bg-sky-400/10 px-2 py-1 text-[11px] font-semibold text-sky-200">
              Manual PGN upload · analysed separately, not part of My Games
            </p>
          )}
          <p className="mt-1 text-xs text-[#A39F97]">
            {platformLabel(game.platform)}
            {game.played_at ? ` · ${new Date(game.played_at).toLocaleDateString()}` : ""}
            {game.time_control ? ` · ${game.time_control}` : ""}
            {game.rated ? " · Rated" : ""}
            {game.opening_name ? ` · ${game.opening_name}` : ""}
            {game.user_color
              ? game.platform === "upload"
                ? ` · Reviewed from ${game.user_color}'s side`
                : ` · You played ${game.user_color}`
              : ""}
          </p>
          {game.pgn && <OpeningTheoryStrip pgn={game.pgn} userColor={game.user_color} />}
        </div>

        <div className="min-w-[240px] flex-1 sm:max-w-md" aria-live="polite">
          {analysisState === "loading" && <p className="text-xs text-[#A39F97]">Checking analysis status...</p>}
          {(analysisState === "unanalyzed" || pending) && (
            <div className="rounded-[10px] border border-[#3A3935] bg-[#2A2926] p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-[#E9E7E2]">{pending ? stageText : "Starting Stockfish analysis..."}</p>
                {pct != null && <p className="font-mono text-[11px] font-semibold text-[#81B64C]">{pct}%</p>}
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#35342E]">
                {pct != null ? (
                  <div className="h-full rounded-full bg-[#81B64C] transition-all duration-500" style={{ width: `${pct}%` }} />
                ) : (
                  <div className="h-full w-1/3 animate-[reviewprogress_1.4s_ease-in-out_infinite] rounded-full bg-[#81B64C]" />
                )}
              </div>
              <p className="mt-1.5 text-[11px] text-[#A39F97]">
                Every move is checked in the background; this page updates automatically.
              </p>
            </div>
          )}
          {done && (
            <div className="flex items-center justify-between gap-3 rounded-[10px] border border-[#3A3935] bg-[#2A2926] p-3">
              <p className="text-xs text-[#C9C5BC]">
                <span className="font-semibold text-[#E9E7E2]">{analysis?.engine_version || analysis?.engine_name}</span>
                {analysis?.depth != null && ` · depth ${analysis.depth}`}
                {` · v${analysis?.version ?? 1}`}
              </p>
              <button
                type="button"
                disabled={analyzing}
                onClick={onAnalyze}
                className="flex-none rounded-[8px] border border-[#4A4840] px-2.5 py-1.5 text-xs font-semibold text-[#E9E7E2] transition-colors hover:border-[#81B64C] hover:text-[#81B64C] disabled:opacity-60"
              >
                {analyzing ? "Starting..." : "Re-analyze"}
              </button>
            </div>
          )}
          {failed && (
            <div className="flex items-center justify-between gap-3 rounded-[10px] border border-[#FA412D]/40 bg-[#2A2926] p-3">
              <p className="text-xs font-medium text-[#FA8A7A]" role="alert">
                Analysis failed: {analysis?.error ?? "unknown error."}
              </p>
              <button
                type="button"
                disabled={analyzing}
                onClick={onAnalyze}
                className="flex-none rounded-[8px] border border-[#4A4840] px-2.5 py-1.5 text-xs font-semibold text-[#E9E7E2] hover:border-[#81B64C] disabled:opacity-60"
              >
                Retry
              </button>
            </div>
          )}
          {analysisState === "failed" && (
            <p className="text-xs text-[#A39F97]">Could not load analysis status. Reload the page to retry.</p>
          )}
          {message && (
            <p className="mt-1.5 text-xs font-medium text-[#FA8A7A]" role="alert">{message}</p>
          )}
        </div>
      </div>
      <style>{`@keyframes reviewprogress { 0% { transform: translateX(-100%); } 100% { transform: translateX(320%); } }`}</style>
    </header>
  );
}