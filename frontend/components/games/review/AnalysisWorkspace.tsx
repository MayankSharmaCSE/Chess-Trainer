"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Chess } from "chess.js";
import { ApiError, evaluateFen, type DetailedCritical, type DetailedMove, type MoveAnalysis } from "@/lib/bff";
import {
  addChild,
  buildGameTree,
  countUserNodes,
  countVariations,
  gamePlyOf,
  insertAt,
  lineEnd,
  linePgn,
  nodeAt,
  onMainline,
  pathExists,
  pathForPly,
  removeAt,
  restoreTree,
  serializeTree,
  type SavedNode,
  type VNode,
} from "@/lib/analysisTree";
import { capturedFromFen, type ReplayData } from "@/lib/review";
import PromotionPicker, { type PromotionPiece } from "@/components/arena/PromotionPicker";
import ChessBoard, { PlayerBar, type PlayerInfo } from "./ChessBoard";
import EvaluationBar from "./EvaluationBar";
import EnginePanel, { MAX_ENGINE_DEPTH, type EvalState } from "./EnginePanel";
import CoachPanel, { type StoredNote } from "./CoachPanel";
import CriticalPositions from "./CriticalPositions";
import MoveTree from "./MoveTree";

/** Compare FENs on placement/side/castling/en-passant (ignore move clocks). */
const sameFen = (a: string, b: string) => a.split(" ").slice(0, 4).join(" ") === b.split(" ").slice(0, 4).join(" ");

/** Quick first pass, then the target depth (progressive deepening). */
const QUICK_DEPTH = 10;
const DEFAULT_DEPTH = 16;
/** Wait for the board to settle before spending the engine (arrow-key bursts). */
const SETTLE_MS = 160;
/** Client-side ceiling; the server answers 503 well before this when busy. */
const REQUEST_TIMEOUT_MS = 90_000;
const STORAGE_VERSION = 1;

export interface WorkspacePlayer {
  name: string;
  rating: number | null;
}

interface RedoEntry {
  parentPath: number[];
  index: number;
  node: VNode;
}

interface SavedWorkspace {
  v: number;
  tree: SavedNode[];
  path: number[];
}

const evalKey = (fen: string, depth: number) => `${fen}|${depth}`;

/**
 * Full-page interactive analysis workspace.
 *
 * Board: the Review page's own <ChessBoard> + <EvaluationBar> inside the same
 * `1.85fr / 1fr` grid, so it renders at the identical size with identical
 * colours, pieces, highlights and coordinates.
 *
 * Variation tree (lib/analysisTree): rooted at the game start with the
 * original mainline preloaded as first children. Every user move (drag,
 * click, or a clicked Stockfish candidate) creates or extends a branch; the
 * original game (`replay` / `moves`) is never modified. Variations persist
 * per game in localStorage and are re-validated against the PGN on load.
 *
 * Engine: one live search per settled position on this board's channel. A
 * new position supersedes the previous search server-side (it stops even
 * mid-search), stale responses are discarded client-side, and results are
 * cached by FEN+depth both here and in the backend.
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
  storageKey,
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
  /** localStorage key for this game's variations (omit to disable persistence). */
  storageKey?: string;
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
  const [depth, setDepth] = useState(DEFAULT_DEPTH);
  const [engineOn, setEngineOn] = useState(true);
  const [evals, setEvals] = useState<Record<string, EvalState>>({});
  const [retryNonce, setRetryNonce] = useState(0);
  const [redoStack, setRedoStack] = useState<RedoEntry[]>([]);
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(null);
  const [tab, setTab] = useState<"moves" | "critical">("moves");
  const [copied, setCopied] = useState(false);
  const [restored, setRestored] = useState(false);
  const evalsRef = useRef(evals);
  const channel = useRef<string>("");

  useEffect(() => {
    evalsRef.current = evals;
  }, [evals]);

  const current = useMemo(() => nodeAt(tree, path), [tree, path]);
  const mainline = onMainline(path, total);
  const gamePly = Math.min(gamePlyOf(path), total);
  const movesByPly = useMemo(() => new Map(moves.map((m) => [m.ply, m] as const)), [moves]);
  const detailedByPly = useMemo(() => new Map(detailedMoves.map((m) => [m.ply, m] as const)), [detailedMoves]);
  const position = useMemo(() => new Chess(current.fen), [current.fen]);
  const userNodes = useMemo(() => countUserNodes(tree, total), [tree, total]);
  const variationCount = useMemo(() => countVariations(tree, total), [tree, total]);

  /* ------------------------------------------------ persistence ------------ */

  // Restore saved variations once, after mount (localStorage is client-only).
  useEffect(() => {
    channel.current = (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9]/g, "").slice(0, 32);
    queueMicrotask(() => {
      if (storageKey) {
        try {
          const raw = window.localStorage.getItem(storageKey);
          const saved = raw ? (JSON.parse(raw) as SavedWorkspace) : null;
          if (saved && saved.v === STORAGE_VERSION && Array.isArray(saved.tree)) {
            const t = restoreTree(replay, saved.tree, Chess);
            setTree(t);
            if (Array.isArray(saved.path) && pathExists(t, saved.path)) setPath(saved.path);
          }
        } catch {
          /* corrupt save: start clean */
        }
      }
      setRestored(true);
    });
    // replay/storageKey identify the game; this runs once per mounted game.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!storageKey || !restored) return;
    try {
      if (userNodes === 0) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, JSON.stringify({ v: STORAGE_VERSION, tree: serializeTree(tree), path } satisfies SavedWorkspace));
    } catch {
      /* storage full / disabled: variations stay in memory */
    }
  }, [storageKey, restored, tree, path, userNodes]);

  /* ------------------------------------------------ live engine ------------ */

  // Progressive deepening on the settled position: depth QUICK_DEPTH first
  // (fast answer), then the target depth. Each step is cached by fen|depth.
  useEffect(() => {
    if (!engineOn) return;
    const fen = current.fen;
    const steps = depth > QUICK_DEPTH ? [QUICK_DEPTH, depth] : [depth];
    const ctrl = new AbortController();
    let live = true;
    const needed = steps.filter((d) => evalsRef.current[evalKey(fen, d)]?.status !== "ready");
    if (needed.length === 0) return;

    const run = async () => {
      for (const d of needed) {
        if (!live) return;
        const key = evalKey(fen, d);
        setEvals((e) => ({ ...e, [key]: { status: "loading" } }));
        const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
        try {
          const data = await evaluateFen(fen, d, 3, { channel: channel.current || undefined, signal: ctrl.signal });
          if (!live) return;
          setEvals((e) => ({ ...e, [key]: { status: "ready", data } }));
        } catch (err) {
          if (!live) return; // left this position: its outcome no longer matters
          if (err instanceof ApiError && err.status === 409) {
            setEvals((e) => {
              const next = { ...e };
              delete next[key];
              return next;
            });
            return;
          }
          const timedOut = err instanceof DOMException && err.name === "AbortError";
          setEvals((e) => ({
            ...e,
            [key]: {
              status: "error",
              message: timedOut ? "Stockfish took too long on this position. Retry, or lower the depth." : (err as Error)?.message ?? "Engine unavailable.",
            },
          }));
          return;
        } finally {
          clearTimeout(timer);
        }
      }
    };
    const t = setTimeout(run, SETTLE_MS);
    return () => {
      live = false;
      clearTimeout(t);
      ctrl.abort();
    };
  }, [current.fen, depth, engineOn, retryNonce]);

  // What the panel/bar show: the deepest finished result for this position,
  // while a deeper search may still be running.
  const deep = evals[evalKey(current.fen, depth)];
  const quick = depth > QUICK_DEPTH ? evals[evalKey(current.fen, QUICK_DEPTH)] : undefined;
  const shown = deep?.status === "ready" ? deep : quick?.status === "ready" ? quick : undefined;
  const evalData = shown?.data;
  const searching = engineOn && (deep?.status === "loading" || quick?.status === "loading" || (!deep && !shown));
  const errored = deep?.status === "error" ? deep : quick?.status === "error" ? quick : undefined;
  const panelState: EvalState | undefined = evalData
    ? { status: searching ? "loading" : "ready", data: evalData }
    : errored ?? (engineOn ? { status: "loading" } : undefined);

  // Eval bar: live engine value when available; stored game eval as instant fallback on the mainline.
  const stored = mainline ? movesByPly.get(gamePly) : undefined;
  const first = moves[0];
  const atStart = mainline && gamePly === 0;
  const barCp = evalData ? evalData.evaluation?.cp ?? null : atStart ? first?.eval_before_cp ?? null : stored?.eval_after_cp ?? null;
  const barMate = evalData ? evalData.evaluation?.mate ?? null : atStart ? first?.mate_before ?? null : stored?.mate_after ?? null;
  const barHint = evalData?.evaluation?.mate === 0
    ? (evalData.evaluation.side === "black" ? -1 : 1)
    : atStart ? 1 : stored?.mate_before ?? stored?.eval_before_cp ?? (position.turn() === "w" ? -1 : 1);

  /* ------------------------------------------------ navigation ------------- */

  const goTo = useCallback((p: number[]) => {
    setPath(p);
    setPendingPromo(null);
  }, []);

  function seek(ply: number) {
    goTo(pathForPly(Math.max(0, Math.min(total, ply))));
  }

  function selectCritical(card: DetailedCritical) {
    setAnchor(card);
    seek(plyForCritical(card));
  }

  // Step into a move: reuse an existing branch with the same FEN (so playing
  // the game move, or a line already explored, never duplicates it),
  // otherwise append a new branch.
  function stepTo(fen: string, san: string, mv: [string, string]) {
    const idx = current.children.findIndex((ch) => sameFen(ch.fen, fen));
    if (idx >= 0) {
      setPath((p) => [...p, idx]);
    } else {
      const i = current.children.length;
      setTree((t) => addChild(t, path, { fen, san, mv, children: [] }));
      setPath((p) => [...p, i]);
      setRedoStack([]);
    }
  }

  function applyMove(from: string, to: string, promotion?: PromotionPiece) {
    try {
      const c = new Chess(current.fen);
      const m = c.move({ from, to, ...(promotion ? { promotion } : {}) });
      stepTo(c.fen(), m.san, [from, to]);
    } catch {
      /* illegal move — board state never changes */
    }
  }

  function onBoardMove(from: string, to: string) {
    const legal = position.moves({ verbose: true }).filter((m) => m.from === from && m.to === to);
    if (legal.length === 0) return;
    if (legal.some((m) => m.promotion)) {
      setPendingPromo({ from, to });
      return;
    }
    applyMove(from, to);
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

  function prev() {
    if (path.length > 0) goTo(path.slice(0, -1));
  }
  function next(idx = 0) {
    if (current.children[idx]) goTo([...path, idx]);
  }
  function toStart() {
    goTo([]);
  }
  function toEnd() {
    goTo(lineEnd(tree, path));
  }

  // Undo takes back the move on the board when it is one of YOUR moves
  // (it and anything after it), and Redo puts it back. Game moves are never removed.
  const canUndo = path.length > 0 && !mainline;
  function undo() {
    if (!canUndo) return;
    const parentPath = path.slice(0, -1);
    const index = path[path.length - 1];
    const node = nodeAt(tree, path);
    setTree((t) => removeAt(t, path));
    setRedoStack((s) => [...s, { parentPath, index, node }]);
    goTo(parentPath);
  }
  function redo() {
    const entry = redoStack[redoStack.length - 1];
    if (!entry || !pathExists(tree, entry.parentPath)) return;
    setTree((t) => insertAt(t, entry.parentPath, entry.index, entry.node));
    setRedoStack((s) => s.slice(0, -1));
    goTo([...entry.parentPath, entry.index]);
  }

  function deleteVariation(p: number[]) {
    setTree((t) => removeAt(t, p));
    setRedoStack([]);
    // Standing inside the deleted branch (or a later sibling whose index shifts): go to its parent.
    const parent = p.slice(0, -1);
    const affected = path.length >= p.length && parent.every((v, i) => path[i] === v) && path[p.length - 1] >= p[p.length - 1];
    if (affected) goTo(parent);
  }

  // Back to the selected critical position (or the game position the
  // current variation branched from when nothing is selected).
  const resetPly = anchor ? plyForCritical(anchor) : gamePly;
  const resetPosition = () => seek(resetPly);
  const backToGame = () => seek(gamePly);
  function resetToOriginal() {
    if (userNodes > 0 && !window.confirm("Delete all your variations and return to the original game? The game itself is never changed.")) return;
    setTree(buildGameTree(replay));
    setRedoStack([]);
    seek(gamePly);
  }

  async function copyPgn() {
    const tags = [
      `[White "${white.name}"]`,
      `[Black "${black.name}"]`,
      ...(replay.fens[0] && !replay.fens[0].startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w")
        ? [`[SetUp "1"]`, `[FEN "${replay.fens[0]}"]`]
        : []),
      `[Annotator "Chess Trainer analysis"]`,
    ];
    const text = `${tags.join("\n")}\n\n${linePgn(tree, path)} *\n`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt("Copy this line:", text);
    }
  }

  // Keyboard: ←/→ prev/next, Home/End, Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z).
  const keys = useRef({ prev, next, toStart, toEnd, undo, redo });
  useEffect(() => {
    keys.current = { prev, next, toStart, toEnd, undo, redo };
  });
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const k = keys.current;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) k.redo();
        else k.undo();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        k.redo();
      } else if (!mod && e.key === "ArrowLeft") {
        e.preventDefault();
        k.prev();
      } else if (!mod && e.key === "ArrowRight") {
        e.preventDefault();
        k.next(0);
      } else if (!mod && e.key === "Home") {
        e.preventDefault();
        k.toStart();
      } else if (!mod && e.key === "End") {
        e.preventDefault();
        k.toEnd();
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
  const tabBtn = (on: boolean) =>
    `flex-1 rounded-[6px] px-2 py-1 text-xs font-bold transition-colors ${on ? "bg-[#35342E] text-[#F2F0EB]" : "text-[#A39F97] hover:text-[#E9E7E2]"}`;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
      {/* CENTRE: same column, bar and board as the Review page => same rendered size */}
      <section aria-label="Analysis board" className="min-w-0">
        <PlayerBar player={topPlayer} />
        <div className="flex gap-2 sm:gap-3">
          <EvaluationBar cp={engineOn || mainline ? barCp : null} mate={engineOn || mainline ? barMate : null} orientation={orientation} hint={barHint} />
          <div className="min-w-0 flex-1">
            <ChessBoard
              fen={current.fen}
              lastMove={current.mv}
              orientation={orientation}
              classification={mainline ? movesByPly.get(gamePly)?.classification : null}
              bestUci={engineOn ? evalData?.candidates?.[0]?.uci ?? null : null}
              label={boardLabel}
              interactive
              onMove={onBoardMove}
            />
          </div>
        </div>
        <PlayerBar player={bottomPlayer} />

        {/* navigation */}
        <div className="mt-1 flex flex-wrap items-center gap-1.5 rounded-[10px] border border-[#3A3935] bg-[#22211C] p-2">
          <button type="button" className={navBtn} onClick={toStart} disabled={path.length === 0} title="Start (Home)" aria-label="Go to start">
            ⏮
          </button>
          <button type="button" className={navBtn} onClick={prev} disabled={path.length === 0} title="Previous move (←)" aria-label="Previous move">
            ◀
          </button>
          <button type="button" className={navBtn} onClick={() => next(0)} disabled={current.children.length === 0} title="Next move (→)" aria-label="Next move">
            ▶
          </button>
          <button type="button" className={navBtn} onClick={toEnd} disabled={current.children.length === 0} title="End of this line (End)" aria-label="Go to end of line">
            ⏭
          </button>
          <span className="mx-1 h-5 w-px bg-[#3A3935]" aria-hidden="true" />
          <button type="button" className={navBtn} onClick={undo} disabled={!canUndo} title="Take back your last variation move (Ctrl+Z)" aria-label="Undo variation move">
            ↶ Undo
          </button>
          <button type="button" className={navBtn} onClick={redo} disabled={redoStack.length === 0} title="Restore the move you took back (Ctrl+Y)" aria-label="Redo variation move">
            ↷ Redo
          </button>
          <button type="button" className={navBtn} onClick={() => setOrientation((o) => (o === "white" ? "black" : "white"))} title="Flip the board" aria-label="Flip board">
            ⇅ Flip
          </button>
          <span
            className={`ml-auto rounded-[4px] px-2 py-1 text-[10px] font-bold uppercase tracking-wide ${
              mainline ? "bg-[#81B64C]/15 text-[#81B64C]" : "bg-[#F7C631]/15 text-[#F7C631]"
            }`}
          >
            {mainline ? "Game position" : "Your variation"} · {toMove} to move
          </span>
        </div>

        {/* position / variation actions */}
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {!mainline && (
            <button type="button" className={`${ghostBtn} hover:border-[#81B64C]`} onClick={backToGame} title="Back to the game position this variation started from (keeps your variations)">
              ↩ Back to game line
            </button>
          )}
          <button
            type="button"
            className={`${ghostBtn} hover:border-[#F7C631]`}
            onClick={resetPosition}
            disabled={path.length === resetPly && mainline}
            title={anchor ? "Back to the selected critical position" : "Back to the selected game position"}
          >
            Reset to selected position
          </button>
          <button
            type="button"
            className={`${ghostBtn} hover:border-[#FA8A7A]`}
            onClick={resetToOriginal}
            disabled={userNodes === 0}
            title="Delete all your variations (the original game is never modified)"
          >
            Reset to original game
          </button>
          <button type="button" className={`${ghostBtn} hover:border-[#81B64C]`} onClick={copyPgn} title="Copy the line on the board as PGN">
            {copied ? "Copied ✓" : "Copy line PGN"}
          </button>
        </div>

        {/* branch switcher + active variation line */}
        {current.children.length > 1 && (
          <div className="mt-2 flex flex-wrap items-center gap-1 text-[11px] text-[#7C786F]">
            Continue:
            {current.children.map((ch, i) => {
              const isGame = mainline && i === 0 && path.length < total;
              return (
                <button
                  key={`${ch.fen}-${i}`}
                  type="button"
                  onClick={() => next(i)}
                  className={`rounded-[6px] bg-[#35342E] px-2 py-0.5 font-mono text-[11px] font-bold transition-colors ${
                    isGame ? "text-[#81B64C] hover:bg-[#81B64C] hover:text-[#141311]" : "text-[#F7C631] hover:bg-[#F7C631] hover:text-[#141311]"
                  }`}
                  title={isGame ? "Original game move" : "Your variation"}
                >
                  {ch.san ?? `branch ${i + 1}`}
                </button>
              );
            })}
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
            state={panelState}
            depth={depth}
            onDeeper={() => setDepth((d) => Math.min(MAX_ENGINE_DEPTH, d + 4))}
            onRetry={() => {
              setEvals((e) => {
                const n = { ...e };
                delete n[evalKey(current.fen, depth)];
                delete n[evalKey(current.fen, QUICK_DEPTH)];
                return n;
              });
              setRetryNonce((n) => n + 1);
            }}
            onPlayCandidate={playCandidate}
            progress={{ reached: evalData?.depth ?? null, target: depth, searching }}
            enabled={engineOn}
            onToggle={() => setEngineOn((on) => !on)}
          />
          <CoachPanel fen={current.fen} depth={depth} notes={notes} />
        </div>
      </section>

      {/* RIGHT SIDEBAR: moves & variations / critical positions */}
      <aside aria-label="Game navigation" className="min-w-0 lg:sticky lg:top-4 lg:self-start">
        <div className="flex flex-col overflow-hidden rounded-[12px] border border-[#3A3935] bg-[#2A2926] lg:max-h-[calc(100vh-2rem)]">
          <div className="flex gap-1 border-b border-[#3A3935] p-1.5" role="tablist">
            <button type="button" role="tab" aria-selected={tab === "moves"} className={tabBtn(tab === "moves")} onClick={() => setTab("moves")}>
              Moves{variationCount > 0 ? ` · ${variationCount} variation${variationCount === 1 ? "" : "s"}` : ""}
            </button>
            <button type="button" role="tab" aria-selected={tab === "critical"} className={tabBtn(tab === "critical")} onClick={() => setTab("critical")}>
              Critical positions ({critical.length})
            </button>
          </div>
          {tab === "moves" ? (
            <>
              <div className="min-h-0 flex-1 overflow-hidden lg:max-h-[calc(100vh-10rem)]">
                <MoveTree tree={tree} path={path} total={total} movesByPly={movesByPly} onSelect={goTo} onDelete={deleteVariation} />
              </div>
              <p className="border-t border-[#3A3935] px-3 py-2 text-[10px] leading-relaxed text-[#7C786F]">
                Click any move to load that position, then move a piece (or click an engine line) to branch off.
                Your variations are saved in this browser — the original game is never modified.
              </p>
            </>
          ) : (
            <>
              {sidebarStatus && <div className="border-b border-[#3A3935] p-2">{sidebarStatus}</div>}
              {critical.length > 0 ? (
                <CriticalPositions
                  critical={critical}
                  activePly={anchor?.ply ?? null}
                  onSelect={(c) => {
                    selectCritical(c);
                  }}
                />
              ) : (
                <p className="px-3 py-4 text-xs leading-relaxed text-[#A39F97]">{criticalEmptyText}</p>
              )}
              <p className="border-t border-[#3A3935] px-3 py-2 text-[10px] leading-relaxed text-[#7C786F]">
                Click a position to load it (before the move was played). Drag pieces to explore — the original
                game is never modified.
              </p>
            </>
          )}
        </div>
      </aside>

      {pendingPromo && (
        <PromotionPicker
          color={position.turn() === "w" ? "white" : "black"}
          square={pendingPromo.to}
          onSelect={(piece) => {
            const { from, to } = pendingPromo;
            setPendingPromo(null);
            applyMove(from, to, piece);
          }}
          onCancel={() => setPendingPromo(null)}
        />
      )}
    </div>
  );
}
