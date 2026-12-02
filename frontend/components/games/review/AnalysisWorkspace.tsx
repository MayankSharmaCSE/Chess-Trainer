"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Chess } from "chess.js";
import { evaluateFen, type DetailedCritical, type DetailedMove, type MoveAnalysis } from "@/lib/bff";
import { addChild, buildGameTree, gamePlyOf, nodeAt, onMainline, pathForPly } from "@/lib/analysisTree";
import { capturedFromFen, type ReplayData } from "@/lib/review";
import ChessBoard, { PlayerBar, type PlayerInfo } from "./ChessBoard";
import EvaluationBar from "./EvaluationBar";
import EnginePanel, { type EvalState } from "./EnginePanel";
import CoachPanel, { type StoredNote } from "./CoachPanel";
import CriticalPositions from "./CriticalPositions";

/** Compare FENs on placement/side/castling/en-passant (ignore move clocks). */
const sameFen = (a: string, b: string) => a.split(" ").slice(0, 4).join(" ") === b.split(" ").slice(0, 4).join(" ");

export interface WorkspacePlayer {
  name: string;
  rating: number | null;
}

/**
 * Full-page Detailed Analysis workspace.
 *
 * Board: the Review page's own <ChessBoard> + <EvaluationBar> inside the same
 * `1.85fr / 1fr` grid and page container, so it renders at the identical size
 * with identical colours, pieces, highlights and coordinates.
 * Sidebar: ONLY the existing critical positions (backend detailed build).
 * Engine: live Stockfish for whatever is on the board, variations included.
 *
 * The variation tree is rooted at the game start with the original mainline
 * preloaded as first children. User experiments append branches and never
 * touch the original game, which stays in `replay`/`moves`.
 */
export default function AnalysisWorkspace({
  replay,
  moves,
  critical,
  detailedMoves,
  initialOrientation,
  white,
  black,
  sidebarStatus,
  criticalEmptyText,
}: {
  replay: ReplayData;
  moves: MoveAnalysis[];
  critical: DetailedCritical[];
  detailedMoves: DetailedMove[];
  initialOrientation: "white" | "black";
  white: WorkspacePlayer;
  black: WorkspacePlayer;
  /** Build status / actions for the critical-position data (rendered in the sidebar). */
  sidebarStatus?: ReactNode;
  /** Shown when there are no critical positions to list. */
  criticalEmptyText: string;
}) {
  const total = replay.sans.length;

  // Locate a critical card's decision position (FEN before the move) in the game.
  function plyForCritical(card: DetailedCritical): number {
    const expected = card.ply - 1;
    if (replay.fens[expected] && sameFen(replay.fens[expected], card.fen)) return expected;
    const found = replay.fens.findIndex((f) => sameFen(f, card.fen));
    return found >= 0 ? found : Math.max(0, Math.min(total, expected));
  }

  const [tree, setTree] = useState(() => buildGameTree(replay));
  // Open on the first critical position when one exists.
  const [anchor, setAnchor] = useState<DetailedCritical | null>(() => critical[0] ?? null);
  const [path, setPath] = useState<number[]>(() => (critical[0] ? pathForPly(plyForCritical(critical[0])) : []));
  const [orientation, setOrientation] = useState<"white" | "black">(initialOrientation);
  const [depth, setDepth] = useState(14);
  const [evals, setEvals] = useState<Record<string, EvalState>>({});
  const [retryNonce, setRetryNonce] = useState(0);
  const [redoStack, setRedoStack] = useState<number[][]>([]);
  const seen = useRef<Set<string>>(new Set());
  const reqSeq = useRef(0);

  const current = useMemo(() => nodeAt(tree, path), [tree, path]);
  const gamePly = gamePlyOf(path);
  const mainline = onMainline(path);
  const movesByPly = useMemo(() => new Map(moves.map((m) => [m.ply, m] as const)), [moves]);
  const detailedByPly = useMemo(() => new Map(detailedMoves.map((m) => [m.ply, m] as const)), [detailedMoves]);
  const position = useMemo(() => new Chess(current.fen), [current.fen]);

  // ---- live Stockfish on the CURRENT board position: one request per
  // fen|depth, stale responses discarded, the board never blocks on it.
  useEffect(() => {
    const fen = current.fen;
    const key = `${fen}|${depth}|${retryNonce}`;
    if (seen.current.has(key)) return;
    seen.current.add(key);
    const seq = ++reqSeq.current;
    queueMicrotask(() => {
      setEvals((e) => ({ ...e, [fen]: { status: "loading" } }));
      evaluateFen(fen, depth, 3)
        .then((data) => {
          if (seq !== reqSeq.current) return;
          setEvals((e) => ({ ...e, [fen]: { status: "ready", data } }));
        })
        .catch((err) => {
          if (seq !== reqSeq.current) return;
          setEvals((e) => ({ ...e, [fen]: { status: "error", message: err?.message ?? "Engine unavailable." } }));
        });
    });
  }, [current.fen, depth, retryNonce]);

  const curEval = evals[current.fen];
  const evalData = curEval?.status === "ready" ? curEval.data : undefined;

  // Eval bar: live engine value when ready; stored game eval as instant fallback on the mainline.
  const stored = mainline ? movesByPly.get(gamePly) : undefined;
  const first = moves[0];
  const atStart = mainline && gamePly === 0;
  const barCp = evalData ? evalData.evaluation?.cp ?? null : atStart ? first?.eval_before_cp ?? null : stored?.eval_after_cp ?? null;
  const barMate = evalData ? evalData.evaluation?.mate ?? null : atStart ? first?.mate_before ?? null : stored?.mate_after ?? null;
  const barHint = evalData?.evaluation?.mate === 0
    ? (evalData.evaluation.side === "black" ? -1 : 1)
    : atStart ? 1 : stored?.mate_before ?? stored?.eval_before_cp ?? (position.turn() === "w" ? -1 : 1);

  /* ------------------------------------------------ navigation ------------- */

  function seek(ply: number) {
    setPath(pathForPly(Math.max(0, Math.min(total, ply))));
    setRedoStack([]);
  }

  function selectCritical(card: DetailedCritical) {
    setAnchor(card);
    seek(plyForCritical(card));
  }

  // Step into a move: reuse an existing branch with the same FEN (so playing
  // the game move forward never duplicates it), otherwise append a new one.
  function stepTo(fen: string, san: string, mv: [string, string]) {
    const idx = current.children.findIndex((ch) => ch.fen === fen);
    if (idx >= 0) {
      setPath((p) => [...p, idx]);
    } else {
      const i = current.children.length;
      setTree((t) => addChild(t, path, { fen, san, mv, children: [] }));
      setPath((p) => [...p, i]);
    }
    setRedoStack([]);
  }

  function onBoardMove(from: string, to: string) {
    try {
      const c = new Chess(current.fen);
      let m;
      try {
        m = c.move({ from, to });
      } catch {
        m = c.move({ from, to, promotion: "q" });
      }
      stepTo(c.fen(), m.san, [from, to]);
    } catch {
      /* illegal move — board state never changes */
    }
  }

  function playCandidate(uci: string, san: string | null) {
    if (!uci) return;
    try {
      const c = new Chess(current.fen);
      const m = c.move(uci);
      stepTo(c.fen(), san ?? m.san, [uci.slice(0, 2), uci.slice(2, 4)]);
    } catch {
      /* candidate not replayable here — no-op */
    }
  }

  function undo() {
    if (path.length === 0) return;
    setRedoStack((s) => [...s, path]);
    setPath((p) => p.slice(0, -1));
  }
  function goForward(idx = 0) {
    if (!current.children[idx]) return;
    setPath((p) => [...p, idx]);
    setRedoStack([]);
  }
  function redo() {
    const future = redoStack[redoStack.length - 1];
    if (!future || future.length <= path.length) return;
    if (!path.every((v, i) => future[i] === v)) return;
    setRedoStack((s) => s.slice(0, -1));
    setPath(future);
  }
  // Back to the selected critical position (or the game position the
  // current variation branched from when nothing is selected).
  const resetPly = anchor ? plyForCritical(anchor) : gamePly;
  function resetPosition() {
    seek(resetPly);
  }
  function clearVariations() {
    setTree(buildGameTree(replay));
    seek(resetPly);
  }

  // Keyboard: ← undo / → redo-or-forward. Handlers read the latest render.
  const keys = useRef({ undo, redo, goForward, canRedo: false });
  useEffect(() => {
    keys.current = { undo, redo, goForward, canRedo: redoStack.length > 0 };
  });
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        keys.current.undo();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (keys.current.canRedo) keys.current.redo();
        else keys.current.goForward(0);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ------------------------------------------------ derived display -------- */

  // SANs of the experimental branch after it left the original game.
  const variationSans = useMemo(() => {
    if (mainline) return [];
    const out: string[] = [];
    let n = nodeAt(tree, path.slice(0, gamePly));
    for (const i of path.slice(gamePly)) {
      n = n.children[i];
      if (n.san) out.push(n.san);
    }
    return out;
  }, [tree, path, gamePly, mainline]);

  // Stored prose for the coach panel — never regenerated on navigation.
  const notes = useMemo(() => {
    const out: StoredNote[] = [];
    const card = critical.find((c) => sameFen(c.fen, current.fen));
    if (card) {
      const body = [
        card.why_matters,
        card.best_continuation ? `Best continuation: ${card.best_continuation}` : "",
        card.comparison ? `Alternatives: ${card.comparison}` : "",
      ].filter(Boolean).join(" ");
      out.push({
        title: `Critical position · ${card.move_no}${card.side === "Black" ? "…" : "."} ${card.san}`,
        body,
        source: card.source,
      });
    }
    if (mainline && gamePly > 0 && !card) {
      const dm = detailedByPly.get(gamePly);
      if (dm) {
        out.push({
          title: `After ${dm.move_no}${dm.side === "Black" ? "…" : "."} ${dm.san}`,
          body: dm.explanation,
          lesson: dm.coach?.lesson ?? null,
          source: dm.source,
        });
      }
    }
    return out;
  }, [critical, current.fen, mainline, gamePly, detailedByPly]);

  const captured = capturedFromFen(current.fen);
  const whitePlayer: PlayerInfo = { ...white, color: "white", clock: null, captured: captured.byWhite, advantage: captured.advantage };
  const blackPlayer: PlayerInfo = { ...black, color: "black", clock: null, captured: captured.byBlack, advantage: -captured.advantage };
  const topPlayer = orientation === "white" ? blackPlayer : whitePlayer;
  const bottomPlayer = orientation === "white" ? whitePlayer : blackPlayer;

  const toMove = position.turn() === "w" ? "White" : "Black";
  const boardLabel = mainline
    ? gamePly === 0
      ? "Starting position."
      : `Position after ${replay.sans[gamePly - 1]}.`
    : `Variation position after ${variationSans[variationSans.length - 1] ?? "the game move"}.`;

  const navBtn =
    "rounded-[6px] bg-[#35342E] px-3 py-1.5 text-xs font-semibold text-[#E9E7E2] transition-colors hover:bg-[#4A4840] disabled:opacity-40 disabled:hover:bg-[#35342E]";
  const ghostBtn =
    "rounded-[6px] border border-[#4A4840] px-3 py-1.5 text-xs font-semibold text-[#C9C5BC] transition-colors disabled:opacity-40";

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
      {/* CENTRE: same column, bar and board as the Review page => same rendered size */}
      <section aria-label="Analysis board" className="min-w-0">
        <PlayerBar player={topPlayer} />
        <div className="flex gap-2 sm:gap-3">
          <EvaluationBar cp={barCp} mate={barMate} orientation={orientation} hint={barHint} />
          <div className="min-w-0 flex-1">
            <ChessBoard
              fen={current.fen}
              lastMove={current.mv}
              orientation={orientation}
              classification={mainline ? movesByPly.get(gamePly)?.classification : null}
              bestUci={evalData?.candidates?.[0]?.uci ?? null}
              label={boardLabel}
              interactive
              onMove={onBoardMove}
            />
          </div>
        </div>
        <PlayerBar player={bottomPlayer} />

        {/* workspace toolbar */}
        <div className="mt-1 flex flex-wrap items-center gap-1.5 rounded-[10px] border border-[#3A3935] bg-[#22211C] p-2">
          <button type="button" className={navBtn} onClick={undo} disabled={path.length === 0} title="Undo (←)" aria-label="Undo move">
            ↶ Undo
          </button>
          <button type="button" className={navBtn} onClick={redo} disabled={redoStack.length === 0} title="Redo (→)" aria-label="Redo move">
            ↷ Redo
          </button>
          <button
            type="button"
            className={navBtn}
            onClick={() => goForward(0)}
            disabled={current.children.length === 0}
            title="Step forward along the current line"
            aria-label="Forward one move"
          >
            ▶
          </button>
          <button type="button" className={navBtn} onClick={() => setOrientation((o) => (o === "white" ? "black" : "white"))} title="Flip the board" aria-label="Flip board">
            ⇅ Flip
          </button>
          <button
            type="button"
            className={`${ghostBtn} hover:border-[#F7C631]`}
            onClick={resetPosition}
            disabled={path.length === resetPly && mainline}
            title={anchor ? "Back to the selected critical position" : "Back to the original game position"}
          >
            Reset position
          </button>
          {!mainline && (
            <button
              type="button"
              className={`${ghostBtn} hover:border-[#FA8A7A]`}
              onClick={clearVariations}
              title="Discard all experimental branches (the original game is never modified)"
            >
              Clear variations
            </button>
          )}
          <span
            className={`ml-auto rounded-[4px] px-2 py-1 text-[10px] font-bold uppercase tracking-wide ${
              mainline ? "bg-[#81B64C]/15 text-[#81B64C]" : "bg-[#F7C631]/15 text-[#F7C631]"
            }`}
          >
            {mainline ? "Game position" : "Your variation"} · {toMove} to move
          </span>
        </div>

        {/* branch switcher + active variation line */}
        {current.children.length > 1 && (
          <div className="mt-2 flex flex-wrap items-center gap-1 text-[11px] text-[#7C786F]">
            Continue:
            {current.children.map((ch, i) => (
              <button
                key={`${ch.fen}-${i}`}
                type="button"
                onClick={() => goForward(i)}
                className={`rounded-[6px] bg-[#35342E] px-2 py-0.5 font-mono text-[11px] font-bold transition-colors ${
                  i === 0 && mainline ? "text-[#81B64C] hover:bg-[#81B64C] hover:text-[#141311]" : "text-[#F7C631] hover:bg-[#F7C631] hover:text-[#141311]"
                }`}
                title={i === 0 && mainline ? "Original game move" : "Experimental branch"}
              >
                {ch.san ?? `branch ${i + 1}`}
              </button>
            ))}
          </div>
        )}
        {variationSans.length > 0 && (
          <p className="mt-2 truncate font-mono text-[11px] text-[#F7C631]" aria-live="polite" title={variationSans.join(" ")}>
            Variation from move {Math.ceil((gamePly + 1) / 2)}: {variationSans.join(" ")}
          </p>
        )}

        {/* engine + coach under the board */}
        <div className="mt-3 space-y-3">
          <EnginePanel
            state={curEval}
            depth={depth}
            onDeeper={() => setDepth((d) => Math.min(18, d + 4))}
            onRetry={() => setRetryNonce((n) => n + 1)}
            onPlayCandidate={playCandidate}
          />
          <CoachPanel fen={current.fen} depth={depth} notes={notes} />
        </div>
      </section>

      {/* RIGHT SIDEBAR: the existing critical positions only */}
      <aside aria-label="Critical positions" className="min-w-0 lg:sticky lg:top-4 lg:self-start">
        <div className="flex flex-col overflow-hidden rounded-[12px] border border-[#3A3935] bg-[#2A2926] lg:max-h-[calc(100vh-2rem)]">
          <div className="flex items-center justify-between border-b border-[#3A3935] px-3 py-2.5">
            <h2 className="text-sm font-bold text-[#F2F0EB]">Critical positions</h2>
            <span className="rounded-full bg-[#35342E] px-2 py-0.5 font-mono text-[11px] text-[#A39F97]">{critical.length}</span>
          </div>
          {sidebarStatus && <div className="border-b border-[#3A3935] p-2">{sidebarStatus}</div>}
          {critical.length > 0 ? (
            <CriticalPositions critical={critical} activePly={anchor?.ply ?? null} onSelect={selectCritical} />
          ) : (
            <p className="px-3 py-4 text-xs leading-relaxed text-[#A39F97]">{criticalEmptyText}</p>
          )}
          <p className="border-t border-[#3A3935] px-3 py-2 text-[10px] leading-relaxed text-[#7C786F]">
            Click a position to load it (before the move was played). Drag pieces to explore — the original
            game is never modified.
          </p>
        </div>
      </aside>
    </div>
  );
}
