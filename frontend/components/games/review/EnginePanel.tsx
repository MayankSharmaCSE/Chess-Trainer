"use client";

import type { PositionEval } from "@/lib/bff";
import { fmtEval } from "@/lib/review";

export interface EvalState {
  status: "loading" | "ready" | "error";
  data?: PositionEval;
  message?: string;
}

/**
 * Live Stockfish panel for the position currently on the analysis board.
 * Every move/eval/PV rendered here comes from POST /api/engine/evaluate
 * (real MultiPV output, cache-backed). Candidates are clickable: playing one
 * steps the board into that line and the next evaluation follows.
 */
/** Search progress for progressive deepening (quick pass, then target depth). */
export interface EngineProgress {
  /** Deepest finished depth shown, if any. */
  reached: number | null;
  target: number;
  /** A deeper search is running for this position. */
  searching: boolean;
}

export const MAX_ENGINE_DEPTH = 22;

export default function EnginePanel({
  state,
  depth,
  onDeeper,
  onRetry,
  onPlayCandidate,
  progress,
  enabled = true,
  onToggle,
}: {
  state: EvalState | undefined;
  depth: number;
  onDeeper: () => void;
  onRetry: () => void;
  onPlayCandidate: (uci: string, san: string | null) => void;
  progress?: EngineProgress;
  /** Live analysis on/off (workspace). */
  enabled?: boolean;
  onToggle?: () => void;
}) {
  const data = state?.data;
  const searching = progress ? progress.searching : state?.status === "loading";
  const pct = progress && progress.reached ? Math.round((progress.reached / progress.target) * 100) : 0;
  return (
    <div className="rounded-[10px] border border-[#3A3935] bg-[#22211C] p-3" aria-busy={state?.status === "loading"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[#7C786F]">
          Stockfish · depth {data?.depth ?? progress?.reached ?? depth}
          {progress && progress.target !== (data?.depth ?? progress.reached) ? ` / ${progress.target}` : ""} · MultiPV{" "}
          {data?.multipv ?? 3}
        </p>
        <div className="flex items-center gap-2">
          {onToggle && (
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              onClick={onToggle}
              title={enabled ? "Pause live analysis" : "Resume live analysis"}
              className={`rounded-[6px] border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                enabled ? "border-[#81B64C]/60 text-[#81B64C] hover:bg-[#81B64C]/10" : "border-[#4A4840] text-[#A39F97] hover:border-[#81B64C]"
              }`}
            >
              Engine {enabled ? "on" : "off"}
            </button>
          )}
          {enabled && depth < MAX_ENGINE_DEPTH && (
            <button
              type="button"
              onClick={onDeeper}
              className="rounded-[6px] border border-[#4A4840] px-2 py-0.5 text-[11px] font-semibold text-[#C9C5BC] hover:border-[#81B64C]"
            >
              Deeper (+4)
            </button>
          )}
          {enabled && searching && (
            <span className="rounded-[4px] bg-[#F7C631]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#F7C631]">
              {data ? `deepening to ${progress?.target ?? depth}…` : "calculating…"}
            </span>
          )}
          {data?.cached && state?.status === "ready" && (
            <span className="rounded-[4px] bg-[#81B64C]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#81B64C]">cached</span>
          )}
        </div>
      </div>

      {enabled && progress && (
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-[#3A3935]" aria-hidden="true">
          <div
            className={`h-full rounded-full transition-all duration-500 ${searching ? "bg-[#F7C631]" : "bg-[#81B64C]"}`}
            style={{ width: `${searching && !progress.reached ? 8 : pct}%` }}
          />
        </div>
      )}

      {!enabled && (
        <p className="mt-2 text-xs text-[#A39F97]">
          Live analysis is paused. Moves still work; turn the engine on to evaluate the position on the board.
        </p>
      )}

      {enabled && state?.status === "loading" && !data && (
        <div className="mt-2 space-y-1.5" aria-label="Engine is calculating">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-4 w-full animate-pulse rounded bg-[#3A3935]" style={{ opacity: 1 - i * 0.25 }} />
          ))}
          <p className="text-[11px] text-[#7C786F]">Stockfish is calculating — the board stays playable.</p>
        </div>
      )}
      {enabled && state?.status === "error" && (
        <div className="mt-2 flex items-center justify-between gap-3">
          <p className="text-xs text-[#FA8A7A]">{state.message}</p>
          <button
            type="button"
            onClick={onRetry}
            className="flex-none rounded-[6px] border border-[#4A4840] px-2 py-1 text-[11px] font-semibold text-[#E9E7E2] hover:border-[#81B64C]"
          >
            Retry
          </button>
        </div>
      )}
      {enabled && data?.game_over && (
        <p className="mt-2 text-sm font-semibold text-[#F7C631]">{data.result_note} — no further engine evaluation.</p>
      )}
      {enabled && data && !data.game_over && (
        <ul className="mt-2 space-y-1.5">
          {data.candidates.slice(0, 3).map((c) => (
            <li key={`${c.rank}-${c.uci}`}>
              <button
                type="button"
                onClick={() => onPlayCandidate(c.uci ?? "", c.san)}
                className="group flex w-full items-center gap-2 rounded-[8px] bg-[#2A2926] px-2.5 py-1.5 text-left transition-colors hover:bg-[#35342E]"
                title={c.pv_sans.length ? `Play ${c.san} and explore this line` : undefined}
              >
                <span className="w-4 flex-none font-mono text-[11px] font-bold text-[#7C786F]">{c.rank}.</span>
                <span className="w-14 flex-none font-mono text-sm font-bold text-[#81B64C] group-hover:underline">
                  {c.san ?? c.uci ?? "?"}
                </span>
                <span className="w-14 flex-none font-mono text-xs text-[#C9C5BC]">
                  {fmtEval(c.cp ?? null, c.mate ?? null)}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#7C786F]">
                  {c.pv_sans.slice(0, 6).join(" ")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-[10px] leading-relaxed text-[#7C786F]">
        Moves and evaluations are computed by Stockfish for the position on the board. Click a candidate
        to explore its line — experiments never change the original game.
      </p>
    </div>
  );
}