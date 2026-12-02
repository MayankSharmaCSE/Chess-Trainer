"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { api, ApiError, platformLabel, type AnalysisOut, type GameDetail } from "@/lib/bff";
import { buildReplay } from "@/lib/review";
import DetailedSummary from "./DetailedSummary";

/**
 * Dedicated Detailed Analysis page (/games/:id/analysis). Read-only loader:
 * it uses the game's stored Stockfish analysis and never starts or modifies
 * a run — that stays on the Game Review page.
 */
export default function DetailedAnalysisPage({ id }: { id: string }) {
  const [game, setGame] = useState<GameDetail | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [analysisMissing, setAnalysisMissing] = useState(false);

  useEffect(() => {
    let live = true;
    api<GameDetail>(`games/${id}`)
      .then((g) => live && setGame(g))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : "Failed to load game."));
    api<AnalysisOut>(`games/${id}/analysis`)
      .then((a) => live && setAnalysis(a))
      .catch(() => live && setAnalysisMissing(true));
    return () => {
      live = false;
    };
  }, [id]);

  const replay = useMemo(() => (game ? buildReplay(game.pgn) : null), [game]);
  const analyzed = analysis?.status === "done" && analysis.moves.length > 0;

  const header = (
    <header className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[#3A3935] pb-4">
      <div className="flex min-w-0 items-center gap-3">
        <Link
          href={`/games/${id}`}
          className="flex-none rounded-[6px] border border-[#4A4840] px-2.5 py-1 text-xs font-semibold text-[#C9C5BC] transition-colors hover:border-[#81B64C] hover:text-[#F2F0EB]"
        >
          ← Game review
        </Link>
        <div className="min-w-0">
          <h1 className="font-display text-lg font-extrabold leading-tight text-[#F2F0EB]">Detailed Analysis</h1>
          {game && (
            <p className="truncate text-xs text-[#A39F97]">
              {game.white_username ?? "White"} vs {game.black_username ?? "Black"}
              {game.opening_name ? ` · ${game.opening_name}` : ""}
              {` · ${platformLabel(game.platform)}`}
            </p>
          )}
        </div>
      </div>
      {analysis?.engine_name && (
        <span className="rounded-full bg-[#2A2926] px-3 py-1 text-[11px] font-semibold text-[#A39F97]">
          {analysis.engine_name} live engine
        </span>
      )}
    </header>
  );

  let body;
  if (error) {
    body = (
      <p role="alert" className="text-sm font-medium text-[#FA8A7A]">
        {error} <Link href="/games" className="underline underline-offset-2">Back to library</Link>
      </p>
    );
  } else if (!game || (!analysis && !analysisMissing)) {
    body = <p className="text-[#A39F97]" aria-live="polite">Loading analysis workspace…</p>;
  } else if (!replay) {
    body = <p className="text-sm text-[#A39F97]">Could not parse this game&apos;s PGN.</p>;
  } else if (!analyzed) {
    body = (
      <p className="text-sm text-[#A39F97]">
        This game hasn&apos;t finished its Stockfish analysis yet.{" "}
        <Link href={`/games/${id}`} className="font-semibold text-[#81B64C] underline-offset-2 hover:underline">
          Open the game review
        </Link>{" "}
        to run it, then come back.
      </p>
    );
  } else {
    body = (
      <DetailedSummary
        key={analysis!.version}
        gameId={id}
        game={game}
        replay={replay}
        moves={analysis!.moves}
        analyzed={analyzed}
        orientation={game.user_color === "black" ? "black" : "white"}
      />
    );
  }

  return (
    <>
      {header}
      {body}
    </>
  );
}
