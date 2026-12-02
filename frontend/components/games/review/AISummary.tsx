"use client";

import { useEffect, useState } from "react";
import { api, type AiGameSummary, type MomentRef } from "@/lib/bff";

function MomentCard({
  title, moment, text, onSelect,
}: {
  title: string;
  moment: MomentRef | null;
  text: string;
  onSelect: (ply: number) => void;
}) {
  return (
    <div className="rounded-[10px] border border-[#3A3935] bg-[#26251F] p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[#7C786F]">{title}</p>
        {moment && (
          <button
            type="button"
            onClick={() => onSelect(moment.ply)}
            className="flex-none rounded-[6px] bg-[#35342E] px-2 py-0.5 font-mono text-[11px] font-bold text-[#81B64C] transition-colors hover:bg-[#81B64C] hover:text-[#141311]"
            title={`Jump to move ${Math.ceil(moment.ply / 2)}`}
          >
            {Math.ceil(moment.ply / 2)}.{moment.ply % 2 === 0 ? ".." : ""} {moment.san}
          </button>
        )}
      </div>
      <p className="mt-1.5 text-sm leading-relaxed text-[#E9E7E2]">{text}</p>
    </div>
  );
}

function SummaryInner({ gameId, retry, onRetry, onSelect }: { gameId: string; retry: number; onRetry: () => void; onSelect: (ply: number) => void }) {
  const [data, setData] = useState<AiGameSummary | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let live = true;
    const url = `games/${gameId}/summary${retry > 0 ? "?refresh=true" : ""}`;
    api<AiGameSummary>(url)
      .then((s) => {
        if (!live) return;
        setData(s);
        setState("ready");
      })
      .catch(() => {
        if (live) setState("error");
      });
    return () => {
      live = false;
    };
  }, [gameId, retry]);

  return (
    <section aria-label="AI game summary" className="mt-4 rounded-[14px] border border-[#3A3935] bg-[#2A2926] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg font-extrabold text-[#F2F0EB]">AI game summary</h2>
        {data && (
          <p className="text-[11px] text-[#7C786F]">
            {data.source === "llm" ? "AI coach · grounded in the engine analysis" : "Engine-grounded summary"} · analysis v{data.analysis_version}
          </p>
        )}
      </div>

      {state === "loading" && (
        <div className="mt-3 space-y-2" aria-label="Loading summary">
          <div className="h-3 w-11/12 animate-pulse rounded bg-[#3A3935]" />
          <div className="h-3 w-4/5 animate-pulse rounded bg-[#3A3935]" />
        </div>
      )}
      {state === "error" && (
        <p className="mt-3 text-sm text-[#A39F97]">Could not load the AI summary for this game.</p>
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

          <p className="mt-3 text-sm leading-relaxed text-[#E9E7E2]">{data.sections.overall}</p>

          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <MomentCard title="White's biggest mistake" moment={data.highlights.white_worst} text={data.sections.biggest_mistake_white} onSelect={onSelect} />
            <MomentCard title="Black's biggest mistake" moment={data.highlights.black_worst} text={data.sections.biggest_mistake_black} onSelect={onSelect} />
            <MomentCard title="Best tactical opportunity" moment={data.highlights.best_tactic} text={data.sections.best_tactic} onSelect={onSelect} />
            <MomentCard title="Critical moment" moment={data.highlights.critical} text={data.sections.critical_moment} onSelect={onSelect} />
          </div>

          <div className="mt-4 grid gap-3 lg:grid-cols-3">
            {([
              ["Opening", data.sections.opening],
              ["Middlegame", data.sections.middlegame],
              ["Endgame", data.sections.endgame],
            ] as const).map(([name, text]) => (
              <div key={name} className="rounded-[10px] bg-[#26251F] px-3 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[#7C786F]">{name}</p>
                <p className="mt-1 text-sm leading-relaxed text-[#C9C5BC]">{text}</p>
              </div>
            ))}
          </div>

          <div className="mt-4 rounded-[10px] border border-[#81B64C]/30 bg-[#81B64C]/10 p-3">
            <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[#81B64C]">Three lessons from this game</p>
            <ol className="mt-2 space-y-1.5">
              {data.sections.lessons.map((lesson, i) => (
                <li key={i} className="flex gap-2 text-sm leading-relaxed text-[#E9E7E2]">
                  <span className="flex-none font-mono font-bold text-[#81B64C]">{i + 1}.</span>
                  {lesson}
                </li>
              ))}
            </ol>
          </div>

          <p className="mt-3 text-sm leading-relaxed text-[#C9C5BC]">
            <span className="font-semibold text-[#E9E7E2]">Where to improve: </span>
            {data.sections.improvements}
          </p>
        </>
      )}
    </section>
  );
}

/** AI post-game summary; remounted by the parent on every new analysis version. */
export default function AISummary({ gameId, onSelect }: { gameId: string; onSelect: (ply: number) => void }) {
  const [retry, setRetry] = useState(0);
  return (
    <SummaryInner
      key={`${gameId}:${retry}`}
      gameId={gameId}
      retry={retry}
      onRetry={() => setRetry((r) => r + 1)}
      onSelect={onSelect}
    />
  );
}