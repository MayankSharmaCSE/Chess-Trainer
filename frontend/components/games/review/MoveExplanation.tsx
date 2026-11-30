"use client";

import { useEffect, useState } from "react";
import { api, type MoveAnalysis, type MoveExplanation as ExplanationData } from "@/lib/bff";
import { fmtEval, NEGATIVE_CLASSES } from "@/lib/review";
import MoveClassification from "./MoveClassification";

interface CoachPanelProps {
  gameId: string;
  ply: number;
  move: MoveAnalysis;
  canExplore: boolean;
  exploring: boolean;
  pvStep: number;
  pvTotal: number;
  onToggleExplore: () => void;
  onPvStep: (delta: number) => void;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-3">
      <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[#7C786F]">{title}</p>
      <div className="mt-1 text-sm leading-relaxed text-[#E9E7E2]">{children}</div>
    </div>
  );
}

function ExplanationInner({
  gameId, ply, move, retry, onRetry,
  canExplore, exploring, pvStep, pvTotal, onToggleExplore, onPvStep,
}: CoachPanelProps & { retry: number; onRetry: () => void }) {
  const [data, setData] = useState<ExplanationData | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let live = true;
    // retry > 0 = the Retry button: bypass the server cache (?refresh=true).
    const url = `games/${gameId}/moves/${ply}/explanation${retry > 0 ? "?refresh=true" : ""}`;
    api<ExplanationData>(url)
      .then((e) => {
        if (!live) return;
        setData(e);
        setState("ready");
      })
      .catch(() => {
        if (live) setState("error");
      });
    return () => {
      live = false;
    };
  }, [gameId, ply, retry]);

  const side = ply % 2 === 1 ? "White" : "Black";
  const negative = NEGATIVE_CLASSES.has(move.classification ?? "");
  const coach = data?.coach ?? null;
  const bestDiffers = move.best_san != null && move.best_uci !== move.played_uci;

  return (
    <div className="rounded-[12px] border border-[#3A3935] bg-[#2A2926] p-4" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#81B64C]">AI Chess Coach</p>
        <MoveClassification classification={move.classification} />
        <p className="ml-auto font-mono text-xs text-[#A39F97]">
          {fmtEval(move.eval_before_cp, move.mate_before)} → {fmtEval(move.eval_after_cp, move.mate_after)}
        </p>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <p className="text-[#C9C5BC]">
          {side} played <span className="font-mono font-bold text-[#E9E7E2]">{move.played_san}</span>
        </p>
        {bestDiffers ? (
          <p className="text-[#C9C5BC]">
            Best: <span className="font-mono font-bold text-[#81B64C]">{move.best_san}</span>
          </p>
        ) : (
          move.best_san && <p className="text-xs text-[#7C786F]">Matches the engine&apos;s top choice</p>
        )}
      </div>

      {/* Variation explorer: switch the board between the played move and the
          engine's recommended continuation, step by step. */}
      {canExplore && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="flex overflow-hidden rounded-[8px] border border-[#4A4840]" role="group" aria-label="Variation view">
            <button
              type="button"
              onClick={() => exploring && onToggleExplore()}
              aria-pressed={!exploring}
              className={`px-2.5 py-1 text-xs font-semibold transition-colors ${!exploring ? "bg-[#81B64C] text-[#141311]" : "text-[#C9C5BC] hover:text-[#E9E7E2]"}`}
            >
              Played move
            </button>
            <button
              type="button"
              onClick={() => !exploring && onToggleExplore()}
              aria-pressed={exploring}
              className={`px-2.5 py-1 text-xs font-semibold transition-colors ${exploring ? "bg-[#81B64C] text-[#141311]" : "text-[#C9C5BC] hover:text-[#E9E7E2]"}`}
            >
              Engine line
            </button>
          </div>
          {exploring && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onPvStep(-1)}
                disabled={pvStep === 0}
                aria-label="Previous engine move"
                className="rounded-[6px] border border-[#4A4840] px-2 py-0.5 text-xs font-bold text-[#E9E7E2] hover:border-[#81B64C] disabled:opacity-40"
              >
                ←
              </button>
              <span className="font-mono text-[11px] text-[#A39F97]">
                {pvStep}/{pvTotal}
              </span>
              <button
                type="button"
                onClick={() => onPvStep(1)}
                disabled={pvStep >= pvTotal}
                aria-label="Next engine move"
                className="rounded-[6px] border border-[#4A4840] px-2 py-0.5 text-xs font-bold text-[#E9E7E2] hover:border-[#81B64C] disabled:opacity-40"
              >
                →
              </button>
              {move.pv_sans && (
                <span className="ml-1 hidden font-mono text-[11px] text-[#7C786F] sm:inline">{move.pv_sans.join(" ")}</span>
              )}
            </div>
          )}
        </div>
      )}

      {state === "loading" && (
        <div className="mt-3 space-y-2" aria-label="Loading explanation">
          <div className="h-3 w-11/12 animate-pulse rounded bg-[#3A3935]" />
          <div className="h-3 w-4/5 animate-pulse rounded bg-[#3A3935]" />
          <div className="h-3 w-3/5 animate-pulse rounded bg-[#3A3935]" />
        </div>
      )}
      {state === "error" && (
        <p className="mt-3 text-sm text-[#A39F97]">Could not load the explanation for this move.</p>
      )}
      {state === "ready" && data && (
        <>
          {!data.ai_available && (
            <div className="mt-3 flex items-start justify-between gap-3 rounded-[8px] border border-[#F7C631]/40 bg-[#F7C631]/10 px-3 py-2">
              <p className="text-xs leading-relaxed text-[#F7C631]" role="status">
                {data.ai_error ?? "AI explanations are temporarily unavailable. Engine analysis is still available."}
              </p>
              <button
                type="button"
                onClick={onRetry}
                className="flex-none rounded-[6px] border border-[#4A4840] px-2 py-1 text-[11px] font-semibold text-[#E9E7E2] hover:border-[#81B64C]"
              >
                Retry
              </button>
            </div>
          )}

          {coach ? (
            <>
              <Section title={negative ? "What went wrong?" : "What happened?"}>
                <p>{coach.what_happened}</p>
                {coach.why !== coach.what_happened && <p className="mt-1">{coach.why}</p>}
              </Section>
              <Section title="Opponent's reply">
                <p className="text-[#C9C5BC]">{coach.opponent_next}</p>
              </Section>
              <Section title={negative ? "Better move" : "The engine's idea"}>
                <p>{coach.better_move}</p>
              </Section>
              <div className="mt-3 rounded-[8px] border border-[#81B64C]/30 bg-[#81B64C]/10 px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[#81B64C]">Key lesson</p>
                <p className="mt-1 text-sm leading-relaxed text-[#E9E7E2]">{coach.lesson}</p>
              </div>
            </>
          ) : (
            <p className="mt-3 text-sm leading-relaxed text-[#E9E7E2]">{data.explanation}</p>
          )}
          <p className="mt-2 text-[11px] text-[#7C786F]">
            {data.source === "llm" ? "AI coach · grounded in Stockfish eval + best line" : "Grounded in Stockfish eval + best line"}
          </p>
        </>
      )}
    </div>
  );
}

/** AI review panel for the selected move (any move, either side). */
export default function MoveExplanation(props: Omit<CoachPanelProps, "move"> & { move: MoveAnalysis | null }) {
  const [retry, setRetry] = useState(0);
  const { move, ...rest } = props;
  if (!move) {
    return (
      <div className="rounded-[12px] border border-[#3A3935] bg-[#2A2926] p-4">
        <p className="text-sm text-[#A39F97]">
          Select a move to see its classification, the engine&apos;s recommendation and an explanation.
        </p>
      </div>
    );
  }
  // Key remount resets fetch state per move (and per retry) without
  // setState-in-effect.
  return (
    <ExplanationInner
      key={`${props.gameId}:${props.ply}:${retry}`}
      {...rest}
      move={move}
      retry={retry}
      onRetry={() => setRetry((r) => r + 1)}
    />
  );
}