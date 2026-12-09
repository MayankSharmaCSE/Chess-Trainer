"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Chess } from "chess.js";
import { api, ApiError, type AnalysisOut, type GameDetail, type MoveAnalysis } from "@/lib/bff";
import {
  ACCURACY_MODELS,
  buildGraphPoints,
  buildReplay,
  buildStats,
  capturedFromFen,
  type AccuracyModel,
  type ReviewFilter,
} from "@/lib/review";
import GameReviewHeader from "./GameReviewHeader";
import ChessBoard, { PlayerBar, type PlayerInfo } from "./ChessBoard";
import EvaluationBar from "./EvaluationBar";
import AnalysisNavigation from "./AnalysisNavigation";
import MoveList from "./MoveList";
import MoveExplanation from "./MoveExplanation";
import EvaluationGraph from "./EvaluationGraph";
import GameStatistics from "./GameStatistics";
import SummaryTabs from "./SummaryTabs";

const ANALYSIS_DEPTH = 15;
const ACCURACY_MODEL_KEY = "chesslens.accuracyModel";
const ACCURACY_MODEL_EVENT = "chesslens:accuracy-model";

// The player's accuracy-method choice lives in localStorage (remembered across
// games and tabs); "lichess" on the server and until a choice is made.
function subscribeAccModel(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(ACCURACY_MODEL_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(ACCURACY_MODEL_EVENT, onChange);
  };
}

function readAccModel(): AccuracyModel {
  return window.localStorage.getItem(ACCURACY_MODEL_KEY) === "chesscom" ? "chesscom" : "lichess";
}

function chooseAccModel(m: AccuracyModel) {
  window.localStorage.setItem(ACCURACY_MODEL_KEY, m);
  window.dispatchEvent(new Event(ACCURACY_MODEL_EVENT));
}

export default function GameReview({ id }: { id: string }) {
  const [game, setGame] = useState<GameDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisOut | null>(null);
  const [analysisState, setAnalysisState] = useState<"loading" | "ready" | "failed" | "unanalyzed">("loading");
  const [analysisMsg, setAnalysisMsg] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [ply, setPly] = useState(0);
  const [orientation, setOrientation] = useState<"white" | "black">("white");
  const [filter, setFilter] = useState<ReviewFilter>("all");
  // Which accuracy method the player wants to see; remembered across games.
  const accModel = useSyncExternalStore<AccuracyModel>(subscribeAccModel, readAccModel, () => "lichess");
  const [playing, setPlaying] = useState(false);
  // Variation explorer: step through the engine PV for one selected move.
  const [explorer, setExplorer] = useState<{ ply: number; step: number } | null>(null);
  const plyRef = useRef(0);
  // Monotonic request id: responses from superseded requests are discarded.
  const reqSeq = useRef(0);

  useEffect(() => {
    api<GameDetail>(`games/${id}`)
      .then((g) => {
        setGame(g);
        if (g.user_color === "black") setOrientation("black");
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load game."));
  }, [id]);

  // Load cached analysis; auto-start Stockfish when the game has never been analyzed.
  useEffect(() => {
    const seq = ++reqSeq.current;
    let live = true;
    const accept = (a: AnalysisOut) => {
      if (!live || seq !== reqSeq.current) return;
      setAnalysis(a);
      setAnalysisState("ready");
    };
    api<AnalysisOut>(`games/${id}/analysis`)
      .then(accept)
      .catch((e) => {
        if (!live || seq !== reqSeq.current) return;
        if (e instanceof ApiError && e.status === 404) {
          api<AnalysisOut>(`games/${id}/analyze?depth=${ANALYSIS_DEPTH}`, { method: "POST" })
            .then(accept)
            .catch((err) => {
              if (!live || seq !== reqSeq.current) return;
              setAnalysisState("failed");
              setAnalysisMsg(err instanceof ApiError ? err.message : "Could not start analysis.");
            });
        } else {
          setAnalysisState("failed");
        }
      });
    return () => {
      live = false;
    };
  }, [id]);

  // Poll while the engine is working. Older versions never overwrite newer
  // state (stale-response guard), and the interval dies on unmount/navigation.
  useEffect(() => {
    if (analysisState !== "ready" || !analysis || analysis.status !== "pending") return;
    const t = window.setInterval(() => {
      api<AnalysisOut>(`games/${id}/analysis`)
        .then((a) => setAnalysis((prev) => (prev && a.version < prev.version ? prev : a)))
        .catch(() => undefined);
    }, 1200);
    return () => window.clearInterval(t);
  }, [analysisState, analysis, id]);

  const replay = useMemo(() => (game ? buildReplay(game.pgn) : null), [game]);
  const total = replay?.sans.length ?? 0;

  useEffect(() => {
    plyRef.current = ply;
  }, [ply]);

  // Keyboard: Left/Right navigate, Space toggles autoplay.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setPlaying(false);
        setPly((p) => Math.max(0, p - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setPlaying(false);
        setPly((p) => Math.min(total, p + 1));
      } else if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        if (plyRef.current >= total) setPly(0);
        setPlaying((p) => !p);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [total]);

  // Autoplay: advance one ply per tick, stop at the end.
  useEffect(() => {
    if (!playing || total === 0) return;
    const t = window.setInterval(() => {
      if (plyRef.current >= total) {
        setPlaying(false);
        return;
      }
      setPly((p) => Math.min(total, p + 1));
    }, 900);
    return () => window.clearInterval(t);
  }, [playing, total]);

  const movesByPly = useMemo(
    () => new Map((analysis?.moves ?? []).map((m) => [m.ply, m] as const)),
    [analysis]
  );
  const analyzed = analysis?.status === "done" && (analysis?.moves?.length ?? 0) > 0;
  const stats = useMemo(
    () => (analyzed && game && analysis ? buildStats(analysis.moves, game, accModel) : null),
    [analyzed, game, analysis, accModel]
  );
  const accModelInfo = ACCURACY_MODELS.find((m) => m.id === accModel) ?? ACCURACY_MODELS[0];
  const graphPoints = useMemo(
    () => (analyzed && analysis ? buildGraphPoints(analysis.moves) : []),
    [analyzed, analysis]
  );

  const clamped = Math.max(0, Math.min(total, ply));
  const selected: MoveAnalysis | null = movesByPly.get(clamped) ?? null;

  // Engine principal variation for the selected move, replayed from the
  // position BEFORE the move so the user can explore the recommended line.
  const pvLine = useMemo(() => {
    if (!analyzed || !selected || !replay || clamped === 0 || !selected.pv_sans?.length) return null;
    try {
      const c = new Chess(replay.fens[clamped - 1]);
      const fens = [c.fen()];
      const ucis: string[] = [];
      const last: ([string, string] | null)[] = [null];
      for (const san of selected.pv_sans) {
        const m = c.move(san);
        fens.push(c.fen());
        ucis.push(m.from + m.to + (m.promotion ?? ""));
        last.push([m.from, m.to]);
      }
      return { fens, ucis, last };
    } catch {
      return null; // PV not replayable (should not happen with engine SANs)
    }
  }, [analyzed, selected, replay, clamped]);

  const exploring = pvLine != null && explorer?.ply === clamped;
  const pvStep = exploring && explorer ? Math.min(explorer.step, pvLine.ucis.length) : 0;

  function toggleExplore() {
    setExplorer((ex) => (ex && ex.ply === clamped ? null : { ply: clamped, step: 0 }));
  }
  function stepPv(delta: number) {
    setExplorer((ex) => {
      if (!ex || ex.ply !== clamped || !pvLine) return ex;
      return { ...ex, step: Math.max(0, Math.min(pvLine.ucis.length, ex.step + delta)) };
    });
  }

  async function startAnalysis() {
    // Client-side dedupe on top of the server's pending-job dedupe.
    if (analysis?.status === "pending" || analyzing) return;
    const seq = ++reqSeq.current;
    setAnalyzing(true);
    setAnalysisMsg(null);
    try {
      // force=true: the backend invalidates the old result and runs Stockfish
      // again; the pending response (moves=[]) clears every old verdict here.
      const a = await api<AnalysisOut>(`games/${id}/analyze?depth=${ANALYSIS_DEPTH}&force=true`, { method: "POST" });
      if (seq !== reqSeq.current) return;
      setAnalysis(a);
      setAnalysisState("ready");
      setExplorer(null);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      setAnalysisMsg(e instanceof ApiError ? e.message : "Could not start analysis.");
    } finally {
      setAnalyzing(false);
    }
  }

  if (error) {
    return (
      <p role="alert" className="text-sm font-medium text-[#FA8A7A]">
        {error}{" "}
        <Link href="/games" className="underline underline-offset-2">Back to library</Link>
      </p>
    );
  }
  if (!game) {
    return <p className="text-[#A39F97]" aria-live="polite">Loading game...</p>;
  }
  if (!replay) {
    return (
      <div className="rounded-[12px] border border-[#3A3935] bg-[#2A2926] p-5">
        <p className="font-semibold text-[#E9E7E2]">Could not parse this game&apos;s PGN.</p>
        <details className="mt-3">
          <summary className="cursor-pointer text-sm font-semibold text-[#C9C5BC]">Raw PGN</summary>
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-xs text-[#A39F97]">{game.pgn}</pre>
        </details>
      </div>
    );
  }

  const first = analysis?.moves?.[0];
  const curCp = clamped === 0 ? first?.eval_before_cp ?? null : selected?.eval_after_cp ?? null;
  const curMate = clamped === 0 ? first?.mate_before ?? null : selected?.mate_after ?? null;
  const curHint = clamped === 0 ? 1 : (selected?.mate_before ?? selected?.eval_before_cp ?? 1);
  const captured = capturedFromFen(replay.fens[clamped]);
  const clocks = replay.clocks[clamped];

  const whitePlayer: PlayerInfo = {
    name: game.white_username ?? "White",
    rating: game.white_rating,
    color: "white",
    clock: clocks.w,
    captured: captured.byWhite,
    advantage: captured.advantage,
  };
  const blackPlayer: PlayerInfo = {
    name: game.black_username ?? "Black",
    rating: game.black_rating,
    color: "black",
    clock: clocks.b,
    captured: captured.byBlack,
    advantage: -captured.advantage,
  };
  const topPlayer = orientation === "white" ? blackPlayer : whitePlayer;
  const bottomPlayer = orientation === "white" ? whitePlayer : blackPlayer;

  function seek(p: number) {
    setPlaying(false);
    setPly(Math.max(0, Math.min(total, p)));
  }
  function togglePlay() {
    if (!playing && plyRef.current >= total) setPly(0);
    setPlaying((p) => !p);
  }

  return (
    <div>
      <GameReviewHeader
        game={game}
        analysis={analysis}
        analysisState={analysisState}
        analyzing={analyzing}
        onAnalyze={startAnalysis}
        message={analysisMsg}
      />

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
        {/* LEFT: board, players, eval bar, navigation (~65%) */}
        <section aria-label="Board and navigation" className="min-w-0">
          <PlayerBar player={topPlayer} />
          <div className="flex gap-2 sm:gap-3">
            {analyzed && <EvaluationBar cp={curCp} mate={curMate} orientation={orientation} hint={curHint} />}
            <div className="min-w-0 flex-1">
              <ChessBoard
                fen={exploring && pvLine ? pvLine.fens[pvStep] : replay.fens[clamped]}
                lastMove={exploring && pvLine ? pvLine.last[pvStep] : replay.last[clamped]}
                orientation={orientation}
                classification={exploring ? null : selected?.classification}
                bestUci={exploring && pvLine ? pvLine.ucis[pvStep] ?? null : analyzed ? selected?.best_uci : null}
                playedUci={exploring ? null : selected?.played_uci}
                label={
                  exploring && pvLine
                    ? pvStep === 0
                      ? `Engine line: position before ${selected?.played_san}.`
                      : `Engine line after ${selected?.pv_sans?.[pvStep - 1]}.`
                    : clamped === 0
                      ? "Starting position."
                      : `Position after ${replay.sans[clamped - 1]}.`
                }
              />
            </div>
          </div>
          <PlayerBar player={bottomPlayer} />
          <AnalysisNavigation
            ply={clamped}
            total={total}
            playing={playing}
            onSeek={seek}
            onTogglePlay={togglePlay}
            orientation={orientation}
            onFlip={() => setOrientation((o) => (o === "white" ? "black" : "white"))}
          />
          <p className="mt-2 text-[11px] text-[#7C786F]">
            Move {Math.ceil(clamped / 2)} of {Math.ceil(total / 2)} · keyboard: ← → navigate, Space play/pause
          </p>
        </section>

        {/* RIGHT: review panel, move list, graph (~35%) */}
        <aside aria-label="Game review panel" className="flex min-w-0 flex-col gap-4">
          {stats && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#7C786F]">Accuracy method</p>
                <div role="radiogroup" aria-label="Accuracy method" className="flex rounded-full border border-[#3A3935] bg-[#21201D] p-0.5">
                  {ACCURACY_MODELS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={accModel === m.id}
                      title={m.hint}
                      onClick={() => chooseAccModel(m.id)}
                      className={`rounded-full px-3 py-1 text-[11px] font-semibold transition-colors ${
                        accModel === m.id ? "bg-[#81B64C] text-[#1E1D1A]" : "text-[#A39F97] hover:text-[#E9E7E2]"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[10px] leading-snug text-[#7C786F]">{accModelInfo.hint}</p>
            </div>
          )}
          {stats && (
            <div className="grid grid-cols-2 gap-2">
              {([
                { label: game.white_username ?? "White", s: stats.white },
                { label: game.black_username ?? "Black", s: stats.black },
              ]).map((p) => (
                <div key={p.label} className="rounded-[12px] border border-[#3A3935] bg-[#2A2926] px-3 py-2.5">
                  <p className="truncate text-[11px] text-[#A39F97]">{p.label}</p>
                  <p className="font-display text-xl font-extrabold text-[#F2F0EB]">
                    {p.s.accuracy != null ? p.s.accuracy.toFixed(1) : "—"}
                    <span className="text-xs font-bold text-[#A39F97]">% accuracy</span>
                  </p>
                  <p className="text-[10px] text-[#7C786F]" title="Average centipawn loss per move (Stockfish).">
                    ACPL {p.s.meanLoss != null ? Math.round(p.s.meanLoss) : "—"} cp
                  </p>
                </div>
              ))}
            </div>
          )}
          <MoveExplanation
            key={`${id}:${clamped}:${analysis?.version ?? 0}`}
            gameId={id}
            ply={clamped}
            move={analyzed ? selected : null}
            canExplore={pvLine != null}
            exploring={exploring}
            pvStep={pvStep}
            pvTotal={pvLine?.ucis.length ?? 0}
            onToggleExplore={toggleExplore}
            onPvStep={stepPv}
          />
          <MoveList
            sans={replay.sans}
            movesByPly={movesByPly}
            selected={clamped}
            onSelect={seek}
            filter={filter}
            onFilter={setFilter}
            analyzed={analyzed}
          />
        </aside>
      </div>

      {/* Full-width evaluation graph under the board/panel grid. */}
      {analyzed && graphPoints.length > 0 && (
        <div className="mt-5">
          <EvaluationGraph
            points={graphPoints}
            total={total}
            selected={clamped}
            onSelect={seek}
            whiteName={game.white_username ?? "White"}
            blackName={game.black_username ?? "Black"}
          />
        </div>
      )}

      {analyzed && stats && analysis && (
        <GameStatistics game={game} stats={stats} analysis={analysis} totalMoves={total} />
      )}

      {analyzed && analysis && (
        <SummaryTabs
          key={analysis.version}
          gameId={id}
          game={game}
          replay={replay}
          analysis={analysis}
          analyzed={analyzed}
          orientation={orientation}
          onSelect={seek}
        />
      )}
    </div>
  );
}