"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  getDetailed,
  startDetailed,
  ApiError,
  type DetailedOut,
  type GameDetail,
  type MoveAnalysis,
} from "@/lib/bff";
import type { ReplayData } from "@/lib/review";
import { normalizeDetailed } from "@/lib/detailed";
import AnalysisWorkspace from "./AnalysisWorkspace";

/**
 * Data layer of the Detailed Analysis page.
 *
 * Owns the existing detailed-build lifecycle (202 -> poll, resume, dedupe)
 * that produces the game's critical positions, and hands them to the
 * full-page AnalysisWorkspace. The board and live engine work immediately;
 * build status/actions render inside the critical-positions sidebar. The
 * wire payload is PARTIAL while building — always read via normalizeDetailed().
 */

const STAGE_LABEL: Record<string, string> = {
  queued: "Queued",
  preparing: "Fetching game data",
  explaining: "Analyzing moves & writing explanations",
  candidates: "Identifying critical positions & comparing candidates",
  done: "Done",
  failed: "Failed",
};

export default function DetailedSummary({
  gameId,
  game,
  replay,
  moves,
  analyzed,
  orientation,
}: {
  gameId: string;
  game: GameDetail;
  replay: ReplayData;
  moves: MoveAnalysis[];
  analyzed: boolean;
  orientation: "white" | "black";
}) {
  const [row, setRow] = useState<DetailedOut | null>(null);
  const [phase, setPhase] = useState<"loading" | "none" | "ready" | "error">("loading");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const poll = useCallback(() => {
    stopPolling();
    pollRef.current = window.setInterval(async () => {
      try {
        const d = await getDetailed(gameId);
        setRow(d);
        if (d.status === "done" || d.status === "partial" || d.status === "failed") {
          stopPolling();
          setBusy(false);
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          // row disappeared (e.g. game deleted) — stop instead of polling forever
          stopPolling();
          setBusy(false);
          setPhase("none");
        }
        /* other transient poll errors: keep polling, state is server-side */
      }
    }, 1500);
  }, [gameId, stopPolling]);

  useEffect(() => {
    let live = true;
    getDetailed(gameId)
      .then((d) => {
        if (!live) return;
        setRow(d);
        setPhase("ready");
        if (d.status === "pending" || d.status === "building") {
          setBusy(true);
          poll();
        }
      })
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setPhase("none");
        else setPhase("error");
      });
    return () => {
      live = false;
      stopPolling();
    };
  }, [gameId, poll, stopPolling]);

  async function generate(force = false) {
    setBusy(true);
    setMsg(null);
    try {
      const d = await startDetailed(gameId, force);
      setRow(d);
      setPhase("ready");
      poll();
    } catch (e) {
      setBusy(false);
      setMsg(e instanceof ApiError ? e.message : "Could not start the detailed analysis.");
    }
  }

  if (!analyzed) {
    return (
      <p className="text-sm text-[#A39F97]">
        The analysis workspace builds on the Stockfish analysis — run it from the game review first.
      </p>
    );
  }
  if (phase === "loading") {
    return <p className="text-sm text-[#A39F97]" aria-live="polite">Loading critical positions…</p>;
  }

  // The wire payload is PARTIAL while building (moves/meta only) — normalize
  // it so no section ever reads an undefined nested property.
  const data = normalizeDetailed(row?.data);
  const critical = data?.critical ?? [];
  const detailedMoves = data?.moves ?? [];
  const building = row != null && (row.status === "pending" || row.status === "building");
  // Real percentages exist only while the backend counts plies ("explaining").
  const stage = row?.progress_stage ?? "queued";
  const countable = stage === "explaining" && row != null && row.total_plies > 0;
  const pct = countable ? Math.min(100, Math.round((row.progress_ply / row.total_plies) * 100)) : null;
  const generatedAt = data?.meta.generated_at ? new Date(data.meta.generated_at) : null;
  const showRebuild = generatedAt != null && !Number.isNaN(generatedAt.getTime()) && !building;

  const status = (
    <>
      {phase === "none" && (
        <div className="space-y-2 px-1 py-1">
          <p className="text-xs leading-relaxed text-[#A39F97]">
            Critical positions for this game haven&apos;t been generated yet. The board and live engine work now.
          </p>
          <button
            type="button"
            onClick={() => generate(false)}
            disabled={busy}
            className="w-full rounded-[6px] bg-[#81B64C] px-3 py-1.5 text-xs font-bold text-[#141311] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "Starting…" : "Find critical positions"}
          </button>
        </div>
      )}
      {phase === "error" && (
        <p className="px-1 text-xs text-[#FA8A7A]">Could not load critical positions. Refresh to try again.</p>
      )}
      {building && (
        <div role="status" className="px-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold text-[#81B64C]">
              {STAGE_LABEL[stage] ?? stage}
              {countable ? ` (move ${Math.ceil(row.progress_ply / 2)} of ${Math.ceil(row.total_plies / 2)})` : "…"}
            </p>
            {pct != null && <span className="font-mono text-[11px] text-[#A39F97]">{pct}%</span>}
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-[#3A3935]">
            {pct != null ? (
              <div className="h-full rounded bg-[#81B64C] transition-all duration-500" style={{ width: `${Math.max(pct, 4)}%` }} />
            ) : (
              <div className="h-full w-1/3 animate-pulse rounded bg-[#81B64C]/60" />
            )}
          </div>
        </div>
      )}
      {(row?.status === "failed" || row?.status === "partial") && (
        <div className="flex items-center justify-between gap-2 px-1">
          <p className="text-[11px] leading-relaxed text-[#F7C631]">{row.error ?? "The build did not finish."}</p>
          <button
            type="button"
            onClick={() => generate(false)}
            disabled={busy}
            className="flex-none rounded-[6px] border border-[#4A4840] px-2.5 py-1 text-[11px] font-semibold text-[#E9E7E2] hover:border-[#81B64C]"
          >
            {row.status === "partial" ? "Retry" : "Resume"}
          </button>
        </div>
      )}
      {msg && <p className="px-1 text-[11px] text-[#FA8A7A]">{msg}</p>}
      {showRebuild && (
        <div className="flex items-center justify-between gap-2 px-1">
          <p className="text-[10px] text-[#7C786F]" title={`Analysis v${row?.analysis_version}`}>
            Generated {generatedAt.toLocaleDateString()}
            {" · "}{data?.meta.llm_available ? "AI + engine" : "engine-cited"}
          </p>
          <button
            type="button"
            onClick={() => generate(true)}
            disabled={busy}
            className="flex-none text-[10px] font-semibold text-[#A39F97] underline-offset-2 hover:text-[#E9E7E2] hover:underline"
          >
            {busy ? "Rebuilding…" : "Rebuild"}
          </button>
        </div>
      )}
    </>
  );
  const hasStatus = phase === "none" || phase === "error" || building || row?.status === "failed" || row?.status === "partial" || !!msg || showRebuild;

  return (
    <AnalysisWorkspace
      replay={replay}
      moves={moves}
      critical={critical}
      detailedMoves={detailedMoves}
      initialOrientation={orientation}
      white={{ name: game.white_username ?? "White", rating: game.white_rating }}
      black={{ name: game.black_username ?? "Black", rating: game.black_rating }}
      sidebarStatus={hasStatus ? status : undefined}
      storageKey={`chess-trainer:analysis:${gameId}`}
      criticalEmptyText={
        building
          ? "Critical positions will appear here when the build reaches that stage."
          : phase === "none"
            ? "No critical positions yet."
            : "No critical positions were detected in this game."
      }
    />
  );
}
