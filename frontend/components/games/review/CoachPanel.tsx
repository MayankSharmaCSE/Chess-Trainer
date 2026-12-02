"use client";

import { useRef, useState } from "react";
import { explainPosition, type PositionExplanation } from "@/lib/bff";

/** Already-generated prose (detailed build) — shown without any new LLM call. */
export interface StoredNote {
  title: string;
  body: string;
  lesson?: string | null;
  source: string;
}

const SECTIONS: { key: keyof PositionExplanation; label: string }[] = [
  { key: "importance", label: "Why this position matters" },
  { key: "best_move", label: "Best move" },
  { key: "alternatives", label: "Alternatives" },
  { key: "threats", label: "Threats" },
  { key: "plan", label: "Plan" },
  { key: "opponent_reply", label: "Opponent's reply" },
];

interface ExplState {
  status: "loading" | "ready" | "error";
  data?: PositionExplanation;
  message?: string;
}

function SourceChip({ source }: { source: string }) {
  return source === "llm" ? (
    <span className="rounded-[4px] bg-[#5CA8F0]/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-[#5CA8F0]">
      AI coach
    </span>
  ) : (
    <span className="rounded-[4px] bg-[#81B64C]/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-[#81B64C]">
      Stockfish
    </span>
  );
}

/**
 * Secondary AI explanation panel. Explanations are ON DEMAND (button) and
 * grounded server-side in the actual FEN + Stockfish MultiPV evidence; the
 * prose is cached per FEN both server-side and here, so navigating back to a
 * position never re-spends a call. Stored notes from the detailed build are
 * shown as-is — the full game summary is never regenerated on navigation.
 */
export default function CoachPanel({ fen, depth, notes }: { fen: string; depth: number; notes: StoredNote[] }) {
  const [states, setStates] = useState<Record<string, ExplState>>({});
  const reqSeq = useRef(0);
  const state = states[fen];

  function request() {
    const seq = ++reqSeq.current;
    setStates((s) => ({ ...s, [fen]: { status: "loading" } }));
    explainPosition(fen, depth, 3)
      .then((data) => {
        if (seq !== reqSeq.current) return;
        setStates((s) => ({ ...s, [fen]: { status: "ready", data } }));
      })
      .catch((err) => {
        if (seq !== reqSeq.current) return;
        setStates((s) => ({ ...s, [fen]: { status: "error", message: err?.message ?? "Explanation unavailable." } }));
      });
  }

  return (
    <div className="rounded-[10px] border border-[#3A3935] bg-[#22211C] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[#7C786F]">AI coach · this position</p>
        {state?.status !== "loading" && (
          <button
            type="button"
            onClick={request}
            className="rounded-[6px] border border-[#5CA8F0]/50 px-2.5 py-1 text-[11px] font-bold text-[#5CA8F0] transition-colors hover:bg-[#5CA8F0] hover:text-[#141311]"
          >
            {state?.status === "ready" ? "Refresh explanation" : state?.status === "error" ? "Retry" : "Explain this position"}
          </button>
        )}
      </div>

      {/* stored prose from the detailed build (no new generation) */}
      {notes.map((n) => (
        <div key={n.title} className="mt-2 rounded-[8px] bg-[#2A2926] px-2.5 py-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-bold text-[#C9C5BC]">{n.title}</p>
            <SourceChip source={n.source} />
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[#E9E7E2]">{n.body}</p>
          {n.lesson && (
            <p className="mt-1.5 text-[11px] leading-relaxed text-[#C9C5BC]">
              <span className="font-semibold text-[#81B64C]">Lesson: </span>{n.lesson}
            </p>
          )}
        </div>
      ))}

      {state?.status === "loading" && (
        <div className="mt-2 space-y-1.5" aria-label="Writing explanation">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-3 w-full animate-pulse rounded bg-[#3A3935]" style={{ opacity: 1 - i * 0.25 }} />
          ))}
          <p className="text-[11px] text-[#7C786F]">Writing a grounded explanation from the engine evidence…</p>
        </div>
      )}
      {state?.status === "error" && <p className="mt-2 text-xs text-[#FA8A7A]">{state.message}</p>}
      {state?.status === "ready" && state.data && (
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center gap-2">
            <SourceChip source={state.data.source} />
            {state.data.cached && (
              <span className="rounded-[4px] bg-[#81B64C]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#81B64C]">cached</span>
            )}
          </div>
          {SECTIONS.map(({ key, label }) =>
            state.data![key] ? (
              <p key={key} className="text-xs leading-relaxed text-[#E9E7E2]">
                <span className="font-semibold text-[#5CA8F0]">{label}: </span>
                {state.data![key]}
              </p>
            ) : null
          )}
        </div>
      )}
      {!state && notes.length === 0 && (
        <p className="mt-2 text-[11px] leading-relaxed text-[#7C786F]">
          Ask for an explanation of the position on the board. The coach only sees the actual FEN and
          Stockfish&apos;s candidate moves — it cannot invent moves or evaluations.
        </p>
      )}
    </div>
  );
}