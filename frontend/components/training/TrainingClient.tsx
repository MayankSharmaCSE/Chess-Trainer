"use client";

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Chess } from "chess.js";
import InteractiveBoard from "@/components/arena/InteractiveBoard";
import PromotionPicker, { type PromotionPiece } from "@/components/arena/PromotionPicker";
import BackButton from "@/components/nav/BackButton";
import { api, type AttemptResult, type Drill, type DrillCoaching, ApiError } from "@/lib/bff";
import { uciOptions } from "@/lib/endgame";
// Same board-column / panel sizing as Endgame Drills (board left, panel right).
import "@/components/endgame/trainer.css";

/* ------------------------------------------------------------------ */
/* Shared look (matches Bot Arena + Endgame Drills)                    */
/* ------------------------------------------------------------------ */

function Icon({ d, size = 16 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d.split("|").map((p, i) => <path key={i} d={p} />)}
    </svg>
  );
}

const I_RESET = "M3 3v5h5|M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8";
const I_HINT = "M9 18h6|M10 22h4|M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.4 1 2.3h6c0-.9.4-1.8 1-2.3A7 7 0 0 0 12 2z";
const I_FLIP = "M3 12a9 9 0 0 1 15-6.7L21 8|M21 3v5h-5|M21 12a9 9 0 0 1-15 6.7L3 16|M3 21v-5h5";
const I_EYE = "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z|M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z";
const I_CHECK = "M20 6 9 17l-5-5";
const I_ARROW = "M5 12h14|M13 6l6 6-6 6";
const I_PREV = "M15 18l-6-6 6-6";
const I_NEXT = "M9 18l6-6-6-6";
const I_EXPAND = "M4 9V4h5|M20 9V4h-5|M4 15v5h5|M20 15v5h-5";
const I_MINIMIZE = "M9 4v5H4|M15 4v5h5|M9 20v-5H4|M15 20v-5h5";
const I_TARGET = "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z|M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z|M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z";

const ctrlBtn =
  "inline-flex items-center gap-1.5 rounded-[6px] bg-[#3A3935] px-2.5 py-1.5 text-xs font-semibold text-[#E9E7E2] transition hover:bg-[#4A4840] disabled:opacity-40 disabled:hover:bg-[#3A3935]";
const panelBtn =
  "inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#3A3935] py-2.5 text-xs font-bold text-[#E9E7E2] transition hover:bg-[#4A4840] disabled:opacity-45 disabled:hover:bg-[#3A3935]";
const primaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-[6px] bg-[#81B64C] py-3 text-sm font-bold text-[#141311] shadow-[0_3px_0_#5D8A32] transition hover:bg-[#8FC45A] active:translate-y-px disabled:opacity-45 disabled:shadow-none";

/** Chess.com Game Review classification colours. */
const KIND_STYLE: Record<string, { label: string; cls: string; dot: string; glyph: string }> = {
  BLUNDER: { label: "Blunder", cls: "bg-[#FA412D]/15 text-[#FA8A7A] ring-[#FA412D]/35", dot: "bg-[#FA412D]", glyph: "??" },
  MISTAKE: { label: "Mistake", cls: "bg-[#FFA459]/15 text-[#FFB77A] ring-[#FFA459]/35", dot: "bg-[#FFA459]", glyph: "?" },
  INACCURACY: { label: "Inaccuracy", cls: "bg-[#F7C631]/15 text-[#F7C631] ring-[#F7C631]/35", dot: "bg-[#F7C631]", glyph: "?!" },
};
const kindOf = (c: string) => KIND_STYLE[c] ?? { ...KIND_STYLE.MISTAKE, label: c.charAt(0) + c.slice(1).toLowerCase() };

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

function colorDot(c: "white" | "black") {
  return (
    <span className={`inline-block h-3 w-3 flex-none rounded-[3px] border ${
      c === "white" ? "border-[#C9C5BC] bg-[#F2F0EB]" : "border-[#6E6A64] bg-[#2E2B28]"}`} />
  );
}

/** from/to squares of a SAN move in a position (null if it can't be parsed). */
function sanSquares(fen: string, san: string | null | undefined): [string, string] | null {
  if (!san) return null;
  try {
    const m = new Chess(fen).move(san);
    return [m.from, m.to];
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Coaching (Stockfish best move explained by the AI coach)            */
/* ------------------------------------------------------------------ */

type CoachState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; text: string; source: string }
  | { status: "unavailable" }
  | { status: "error"; message: string };

/** Backend 503 detail when LLM_API_KEY is empty (the BFF also uses 503 for "backend down"). */
const COACHING_OFF = "AI coaching not configured";

function CoachingBox({ idleLabel, state, onLoad }: { idleLabel: string; state: CoachState; onLoad: () => void }) {
  return (
    <div aria-live="polite" aria-busy={state.status === "loading"}>
      {state.status === "idle" && (
        <button type="button" onClick={onLoad} className={`w-full ${panelBtn}`}>{idleLabel}</button>
      )}
      {state.status === "loading" && (
        <p className="flex items-center gap-2 text-xs text-[#A39F97]">
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#81B64C] border-t-transparent" />
          Coach is thinking…
        </p>
      )}
      {state.status === "ready" && (
        <div>
          <div className="flex items-center gap-2">
            <p className="text-[10px] font-bold uppercase tracking-wider text-[#A39F97]">Coach&apos;s explanation</p>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold tracking-wide ${
                state.source === "llm" ? "bg-[#4C9FFF]/15 text-[#8DC1FF]" : "bg-[#3A3935] text-[#A39F97]"}`}
              title={state.source === "llm" ? "Written by the AI coach from Stockfish's analysis" : "Rule-based text from Stockfish's analysis"}
            >
              {state.source === "llm" ? "AI" : "BASIC"}
            </span>
          </div>
          <p className="mt-1.5 whitespace-pre-line text-[13px] leading-relaxed text-[#E9E7E2]">{state.text}</p>
        </div>
      )}
      {state.status === "unavailable" && (
        <p className="text-xs text-[#A39F97]">AI coaching isn&apos;t set up on this server yet. Moves are still graded by the engine.</p>
      )}
      {state.status === "error" && (
        <p className="text-xs text-[#FA8A7A]">
          {state.message}{" "}
          <button type="button" onClick={onLoad} className="font-semibold underline underline-offset-2">Retry</button>
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Drill workspace: board left, training panel right                   */
/* ------------------------------------------------------------------ */

type Tone = "info" | "good" | "bad";

interface WorkspaceProps {
  drills: Drill[];
  index: number;
  showSolved: boolean;
  onSelect: (i: number) => void;
  onSolved: (id: number) => void;
  onToggleSolved: () => void;
  flipped: boolean;
  onFlip: () => void;
  isFullscreen: boolean;
  onFullscreen: () => void;
}

/** One drill's state lives here; the component is keyed by drill id so it resets per drill. */
function DrillWorkspace({
  drills, index, showSolved, onSelect, onSolved, onToggleSolved, flipped, onFlip, isFullscreen, onFullscreen,
}: WorkspaceProps) {
  const drill = drills[index];
  const [fen, setFen] = useState(drill.fen_before);
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [tone, setTone] = useState<Tone>("info");
  const [msg, setMsg] = useState("Find the best move. Click or drag one of your pieces.");
  // `solved` locks the board; Reset / Try Again re-opens it for practice.
  const [solved, setSolved] = useState(drill.solved);
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);
  const [hintLevel, setHintLevel] = useState<0 | 1>(0);
  const [showMistake, setShowMistake] = useState(false);
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string } | null>(null);
  // Stockfish's move is already in the drill; the LLM only explains it ("reveal").
  const [reveal, setReveal] = useState<CoachState>({ status: "idle" });
  const [solutionOpen, setSolutionOpen] = useState(drill.solved);
  const queueRef = useRef<HTMLOListElement | null>(null);

  const sideToMove: "white" | "black" = new Chess(drill.fen_before).turn() === "w" ? "white" : "black";
  const opponent = sideToMove === "white" ? "black" : "white";
  const orientation = flipped ? opponent : sideToMove;
  const kind = kindOf(drill.classification);
  const best = useMemo(() => sanSquares(drill.fen_before, drill.best_san), [drill.fen_before, drill.best_san]);
  const mistake = useMemo(() => sanSquares(drill.fen_before, drill.played_san), [drill.fen_before, drill.played_san]);
  const solvedCount = drills.filter((d) => d.solved).length;

  const boardState = useMemo(() => {
    try {
      const c = new Chess(fen);
      return { check: c.inCheck(), mate: c.isCheckmate() };
    } catch {
      return { check: false, mate: false };
    }
  }, [fen]);

  const highlight = showMistake && mistake ? mistake : hintLevel === 1 && best && !solved ? [best[0]] : undefined;

  const loadReveal = useCallback(async () => {
    setReveal({ status: "loading" });
    try {
      const r = await api<DrillCoaching>(`training/drills/${drill.id}/coaching`, { method: "POST", body: { level: "reveal" } });
      setReveal({ status: "ready", text: r.text, source: r.source });
    } catch (e) {
      if (e instanceof ApiError && e.status === 503 && e.message === COACHING_OFF) setReveal({ status: "unavailable" });
      else setReveal({ status: "error", message: e instanceof ApiError ? e.message : "Could not load coaching." });
    }
  }, [drill.id]);

  async function submitUci(uci: string, from: string, to: string) {
    setBusy(true);
    setShowMistake(false);
    try {
      const r = await api<AttemptResult>(`training/drills/${drill.id}/attempts`, { method: "POST", body: { played_uci: uci } });
      setTries((t) => t + 1);
      if (r.correct) {
        try {
          const c = new Chess(drill.fen_before);
          c.move({ from, to, promotion: uci.length === 5 ? uci[4] : undefined });
          setFen(c.fen());
          setLastMove([from, to]);
        } catch {
          /* keep position */
        }
        setSolved(true);
        setSolutionOpen(true);
        onSolved(drill.id);
        if (reveal.status === "idle" || reveal.status === "error") void loadReveal();
        setTone("good");
        setMsg(
          r.equivalent
            ? `Accepted — ${r.played_san} is just as good as ${drill.best_san ?? "the engine's top move"} here (within engine tolerance).`
            : `Correct — ${r.played_san} is the best move.`
        );
      } else {
        setTone("bad");
        setMsg(`${r.played_san ?? "That move"} is legal but not the best. Try again.`);
      }
    } catch (e) {
      setTone("bad");
      setMsg(e instanceof ApiError ? e.message : "Could not grade that move. Retry.");
    } finally {
      setBusy(false);
    }
  }

  function handleMove(from: string, to: string) {
    if (solved || busy) return;
    const options = uciOptions(from, to, fen);
    if (options.length === 0) {
      setTone("bad");
      setMsg("That move is not legal in this position. Try again.");
      return;
    }
    if (options.length > 1) {
      setPendingPromo({ from, to }); // promotion: ask which piece first
      return;
    }
    void submitUci(options[0], from, to);
  }

  const choosePromotion = useCallback(
    (piece: PromotionPiece) => {
      if (!pendingPromo) return;
      const { from, to } = pendingPromo;
      setPendingPromo(null);
      void submitUci(`${from}${to}${piece}`, from, to);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pendingPromo]
  );
  const cancelPromotion = useCallback(() => {
    setPendingPromo(null);
    setTone("info");
    setMsg("Promotion cancelled. Find the best move.");
  }, []);

  const resetPosition = useCallback(() => {
    setFen(drill.fen_before);
    setLastMove(null);
    setSolved(false);
    setShowMistake(false);
    setPendingPromo(null);
    setTone("info");
    setMsg(drill.solved ? "Position reset — solve it again for practice." : "Position reset. Find the best move.");
  }, [drill.fen_before, drill.solved]);

  const giveHint = useCallback(() => {
    if (solved) return;
    if (hintLevel === 0 && best) {
      setHintLevel(1);
      setTone("info");
      setMsg("Hint: the highlighted piece makes the best move.");
    } else {
      setSolutionOpen(true);
      if (reveal.status === "idle" || reveal.status === "error") void loadReveal();
    }
  }, [solved, hintLevel, best, reveal.status, loadReveal]);

  const showSolution = useCallback(() => {
    setSolutionOpen(true);
    if (reveal.status === "idle" || reveal.status === "error") void loadReveal();
  }, [reveal.status, loadReveal]);

  const hasPrev = index > 0;
  const hasNext = index < drills.length - 1;

  // Keyboard: ←/→ drills, F flip, R reset, H hint. Off while the promotion picker is open.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (pendingPromo || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (e.key === "ArrowLeft" && hasPrev) { e.preventDefault(); onSelect(index - 1); }
      else if (e.key === "ArrowRight" && hasNext) { e.preventDefault(); onSelect(index + 1); }
      else if (k === "f") onFlip();
      else if (k === "r") resetPosition();
      else if (k === "h") giveHint();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pendingPromo, hasPrev, hasNext, index, onSelect, onFlip, resetPosition, giveHint]);

  // Keep the current drill visible in the queue.
  useEffect(() => {
    queueRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const statusChip = busy
    ? { text: "Checking…", cls: "bg-[#3A3935] text-[#C9C5BC]" }
    : solved
      ? { text: "Solved", cls: "bg-[#81B64C]/15 text-[#81B64C]" }
      : tone === "bad"
        ? { text: "Try again", cls: "bg-[#FA412D]/15 text-[#FA8A7A]" }
        : { text: "Your move", cls: "bg-[#81B64C]/15 text-[#81B64C]" };

  const feedback = (
    <p className={`rounded-[6px] px-3 py-2 text-center text-xs font-semibold ${
      busy ? "bg-[#2F2D2A] text-[#C9C5BC]"
      : tone === "good" ? "bg-[#81B64C]/12 text-[#9CCB6A]"
      : tone === "bad" ? "bg-[#FA412D]/12 text-[#FA8A7A]"
      : "bg-[#2F2D2A] text-[#C9C5BC]"}`}>
      {busy ? "Checking with Stockfish…" : msg}
    </p>
  );

  return (
    <>
      {/* ============================ LEFT: BOARD ============================ */}
      <main className="eg-board-col flex flex-none flex-col justify-center gap-2 lg:min-h-0">
        {/* Drill strip */}
        <div className="flex min-h-[44px] items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BackButton tone="dark" size="sm" fallbackHref="/dashboard" />
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-bold text-[#F2F0EB]">
                Personalized Drills
                <span className="text-xs font-normal text-[#A39F97]">Drill {index + 1} of {drills.length}</span>
                <span className={`rounded-full px-1.5 py-px text-[10px] font-bold uppercase tracking-wide ring-1 ${kind.cls}`}>{kind.label}</span>
                <span className="rounded-full bg-[#3A3935] px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-[#C9C5BC]">{titleCase(drill.phase)}</span>
              </p>
              <p className="flex items-center gap-1.5 truncate text-[11px] text-[#A39F97]">
                {colorDot(sideToMove)} You play {titleCase(sideToMove)}
                <span className="text-[#5C5A55]">·</span>
                {sideToMove === "white" ? "White" : "Black"} to move
                <span className="text-[#5C5A55]">·</span>
                <Link href={`/games/${drill.game_id}`} className="truncate hover:text-[#F2F0EB] hover:underline">
                  from your game #{drill.game_id}
                </Link>
              </p>
            </div>
          </div>
          <span className={`inline-flex flex-none items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${statusChip.cls}`}>
            <span className={`h-1.5 w-1.5 rounded-full bg-current ${solved ? "" : "animate-pulse"}`} />
            {statusChip.text}
          </span>
        </div>

        <div className="relative">
          <InteractiveBoard
            fen={fen}
            orientation={orientation}
            playerColor={sideToMove}
            lastMove={lastMove}
            interactive={!solved && !busy && !pendingPromo}
            isCheck={boardState.check}
            isCheckmate={boardState.mate}
            highlightSquares={highlight}
            onMove={handleMove}
          />
        </div>

        {/* Board control bar */}
        <div className="flex min-h-[40px] flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={onFlip} title="Flip board (F)" className={ctrlBtn}>
              <Icon d={I_FLIP} size={13} /> Flip
            </button>
            <button type="button" onClick={resetPosition} disabled={busy} title="Reset position (R)" className={ctrlBtn}>
              <Icon d={I_RESET} size={13} /> Reset
            </button>
            <button type="button" onClick={onFullscreen} aria-pressed={isFullscreen}
              title={isFullscreen ? "Exit fullscreen" : "Fullscreen"} className={ctrlBtn}>
              <Icon d={isFullscreen ? I_MINIMIZE : I_EXPAND} size={13} /> {isFullscreen ? "Exit" : "Fullscreen"}
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => onSelect(index - 1)} disabled={!hasPrev} title="Previous drill (←)"
              aria-label="Previous drill" className={ctrlBtn}>
              <Icon d={I_PREV} size={14} />
            </button>
            <span className="min-w-[3.5rem] text-center font-mono text-xs font-bold text-[#C9C5BC]">
              {index + 1} / {drills.length}
            </span>
            <button type="button" onClick={() => onSelect(index + 1)} disabled={!hasNext} title="Next drill (→)"
              aria-label="Next drill" className={ctrlBtn}>
              <Icon d={I_NEXT} size={14} />
            </button>
          </div>
        </div>

        {/* Feedback line (desktop shows it in the panel) */}
        <div aria-live="polite" className="lg:hidden">{feedback}</div>
      </main>

      {/* ============================ RIGHT: PANEL ============================ */}
      <aside aria-label="Training panel"
        className="eg-panel eg-panel-w flex w-full min-w-0 flex-col overflow-y-auto rounded-[10px] border border-[#3A3935] bg-[#262421] lg:min-h-0">
        {/* Header: title + overall progress */}
        <div className="sticky top-0 z-10 border-b border-[#3A3935] bg-[#262421] px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-display text-xl font-extrabold tracking-tight text-[#F2F0EB]">Personalized Drills</h1>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#81B64C]/15 px-2 py-0.5 text-[10px] font-bold text-[#81B64C]">
              <span className="h-1.5 w-1.5 rounded-full bg-current" /> Stockfish graded
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-[#7C786F]">Positions you got wrong in your own games — worst mistakes first.</p>
          <div className="mt-2.5">
            <div className="flex items-center justify-between text-[11px] text-[#A39F97]">
              <span>Training progress</span>
              <span className="font-semibold text-[#E9E7E2]">{solvedCount}/{drills.length} solved</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#1A1917]">
              <div className="h-full rounded-full bg-[#81B64C] transition-all duration-500"
                style={{ width: `${drills.length ? (solvedCount / drills.length) * 100 : 0}%` }} />
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-3 p-3">
          {/* A. Current drill */}
          <section aria-label="Current drill" className="rounded-[8px] border border-[#3A3935] bg-[#1F1E1B] p-3">
            <div className="flex items-start gap-3">
              <span className={`grid h-10 w-10 flex-none place-items-center rounded-full text-sm font-extrabold text-[#141311] ${kind.dot}`}>
                {kind.glyph}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[#7C786F]">Drill {index + 1} of {drills.length}</p>
                <p className="text-sm font-bold text-[#F2F0EB]">
                  {kind.label} in the {drill.phase.toLowerCase()}
                </p>
                {drill.opening && <p className="truncate text-xs text-[#A39F97]" title={drill.opening}>{drill.opening}</p>}
              </div>
              {drill.solved && (
                <span className="inline-flex flex-none items-center gap-1 rounded-full bg-[#81B64C]/15 px-2 py-0.5 text-[10px] font-bold text-[#81B64C]">
                  <Icon d={I_CHECK} size={11} /> Solved
                </span>
              )}
            </div>
            <div className="mt-3 flex items-center justify-between gap-2 rounded-[6px] bg-[#2F2D2A] px-3 py-2 text-xs">
              <span className="text-[#A39F97]">In your game you played</span>
              <span className="flex items-center gap-2">
                <span className="font-mono text-sm font-bold text-[#FA8A7A]">{drill.played_san}</span>
                {mistake && (
                  <button type="button" onClick={() => setShowMistake((s) => !s)} aria-pressed={showMistake}
                    className="rounded-[4px] bg-[#3A3935] px-1.5 py-0.5 text-[10px] font-semibold text-[#C9C5BC] hover:bg-[#4A4840]">
                    {showMistake ? "Hide" : "Show"}
                  </button>
                )}
              </span>
            </div>
          </section>

          {/* B. Objective + live feedback */}
          <section aria-label="Objective" className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-xs text-[#C9C5BC]">
              <span className="text-[#81B64C]"><Icon d={I_TARGET} size={15} /></span>
              Find the best move for {titleCase(sideToMove)}.
              <span className="ml-auto text-[11px] text-[#7C786F]">Attempts: {tries}</span>
            </div>
            <div aria-live="polite" className="hidden lg:block">{feedback}</div>
          </section>

          {/* C. Training controls */}
          <section aria-label="Training controls" className="grid grid-cols-2 gap-2">
            <button type="button" onClick={giveHint} disabled={solved} className={panelBtn} title="Hint (H)">
              <Icon d={I_HINT} size={14} /> {hintLevel === 0 ? "Hint" : "More help"}
            </button>
            <button type="button" onClick={showSolution} disabled={solutionOpen} className={panelBtn}>
              <Icon d={I_EYE} size={14} /> Show Solution
            </button>
            <button type="button" onClick={resetPosition} disabled={busy} className={panelBtn} title="Reset (R)">
              <Icon d={I_RESET} size={14} /> {solved ? "Try Again" : "Reset Position"}
            </button>
            <button type="button" onClick={onFlip} className={panelBtn} title="Flip (F)">
              <Icon d={I_FLIP} size={14} /> Flip Board
            </button>
          </section>
          <div className="grid grid-cols-[auto_1fr] gap-2">
            <button type="button" onClick={() => onSelect(index - 1)} disabled={!hasPrev} className={`px-4 ${panelBtn}`}
              aria-label="Previous drill">
              <Icon d={I_PREV} size={14} />
            </button>
            <button type="button" onClick={() => onSelect(index + 1)} disabled={!hasNext} className={primaryBtn}>
              {hasNext ? <>Next Drill <Icon d={I_ARROW} size={14} /></> : "Last drill"}
            </button>
          </div>

          {/* D. Solution + coach */}
          {solutionOpen && (
            <section aria-label="Solution" aria-live="polite" className="rounded-[8px] border border-[#3A3935] bg-[#1F1E1B] p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#A39F97]">Stockfish&apos;s best move</p>
              <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
                <span className="font-mono text-lg font-extrabold text-[#81B64C]">{drill.best_san ?? "—"}</span>
                {drill.pv_sans && drill.pv_sans.length > 1 && (
                  <span className="font-mono text-xs text-[#A39F97]">{drill.pv_sans.join(" ")}</span>
                )}
              </p>
              {!solved && <p className="mt-1 text-[11px] text-[#7C786F]">Play it on the board to finish this drill.</p>}
              <div className="mt-3 border-t border-[#3A3935] pt-3">
                <CoachingBox idleLabel={solved ? "Explain this solution" : "Explain this move"} state={reveal} onLoad={loadReveal} />
              </div>
              <Link href={`/games/${drill.game_id}`}
                className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-[#81B64C] hover:underline">
                Review source game <Icon d={I_ARROW} size={12} />
              </Link>
            </section>
          )}

          {/* E. Drill queue */}
          <section aria-label="All drills" className="rounded-[8px] border border-[#3A3935] bg-[#1F1E1B]">
            <div className="flex items-center justify-between border-b border-[#3A3935] px-3 py-2">
              <h2 className="text-[11px] font-bold uppercase tracking-wider text-[#A39F97]">Drill queue</h2>
              <button type="button" onClick={onToggleSolved}
                className="text-[11px] font-semibold text-[#A39F97] hover:text-[#F2F0EB]">
                {showSolved ? "Hide solved" : "Include solved"}
              </button>
            </div>
            <ol ref={queueRef} className="eg-panel max-h-[280px] overflow-y-auto py-1">
              {drills.map((d, i) => {
                const k = kindOf(d.classification);
                const active = i === index;
                return (
                  <li key={d.id}>
                    <button type="button" onClick={() => onSelect(i)} aria-current={active ? "true" : undefined}
                      className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs transition ${
                        active ? "bg-[#4B4847] text-[#F2F0EB]" : "text-[#C9C5BC] hover:bg-[#2F2D2A]"}`}>
                      <span className="w-6 flex-none text-right font-mono text-[11px] text-[#7C786F]">{i + 1}</span>
                      <span className={`h-2 w-2 flex-none rounded-full ${k.dot}`} />
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-semibold">{k.label}</span>
                        <span className="text-[#7C786F]"> · {titleCase(d.phase)}{d.opening ? ` · ${d.opening}` : ""}</span>
                      </span>
                      {d.solved && <span className="flex-none text-[#81B64C]"><Icon d={I_CHECK} size={13} /></span>}
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>

          <p className="px-1 pb-1 text-[11px] leading-relaxed text-[#7C786F]">
            Click or drag a piece to move. Shortcuts: <span className="font-mono">←/→</span> drills ·{" "}
            <span className="font-mono">H</span> hint · <span className="font-mono">R</span> reset ·{" "}
            <span className="font-mono">F</span> flip.
          </p>
        </div>
      </aside>

      {pendingPromo && (
        <PromotionPicker color={sideToMove} square={pendingPromo.to} onSelect={choosePromotion} onCancel={cancelPromotion} />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Page shell: loading states + drill list                             */
/* ------------------------------------------------------------------ */

function CenterCard({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-[60dvh] w-full items-center justify-center lg:min-h-0 lg:flex-1">
      <div className="w-full max-w-md rounded-[10px] border border-[#3A3935] bg-[#262421] p-6 text-center shadow-[0_6px_24px_rgba(0,0,0,0.35)]">
        {children}
      </div>
    </div>
  );
}

export default function TrainingClient() {
  const [showSolved, setShowSolved] = useState(false);
  const [drills, setDrills] = useState<Drill[] | null>(null);
  const [index, setIndex] = useState(0);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [flipped, setFlipped] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === rootRef.current && !!rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void rootRef.current?.requestFullscreen?.().catch(() => { /* not allowed — ignore */ });
  }, []);

  async function load(solved: boolean) {
    setState("loading");
    setError(null);
    try {
      const d = await api<{ drills: Drill[]; total: number }>(`training/drills${solved ? "?include_solved=true" : ""}`);
      setDrills(d.drills);
      setIndex(0);
      setState("ready");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Failed to load drills.");
      setState("error");
    }
  }

  // Keep a solved drill in place (even when solved ones are hidden) so its
  // feedback and explanation stay visible; it drops out on the next load.
  const markSolved = useCallback((id: number) => {
    setDrills((ds) => ds && ds.map((d) => (d.id === id ? { ...d, solved: true } : d)));
  }, []);
  const drillCount = drills?.length ?? 0;
  const select = useCallback(
    (i: number) => setIndex(Math.max(0, Math.min(i, drillCount - 1))),
    [drillCount]
  );
  const flip = useCallback(() => setFlipped((f) => !f), []);

  let body: ReactNode;
  if (state === "idle") {
    body = (
      <CenterCard>
        <BackButton tone="dark" size="sm" fallbackHref="/dashboard" />
        <h1 className="mt-4 font-display text-2xl font-extrabold text-[#F2F0EB]">Personalized Drills</h1>
        <p className="mt-2 text-sm text-[#A39F97]">
          Positions you got wrong in your own games. Find Stockfish&apos;s best move — worst blunders first.
        </p>
        <button type="button" onClick={() => load(showSolved)} className={`mt-5 w-full ${primaryBtn}`}>
          Load my drills <Icon d={I_ARROW} size={14} />
        </button>
      </CenterCard>
    );
  } else if (state === "loading") {
    body = (
      <CenterCard>
        <span className="mx-auto block h-9 w-9 animate-spin rounded-full border-4 border-[#81B64C] border-t-transparent" />
        <p className="mt-3 text-sm font-semibold text-[#F2F0EB]" aria-live="polite">Generating personalized drills…</p>
      </CenterCard>
    );
  } else if (state === "error") {
    body = (
      <CenterCard>
        <p role="alert" className="text-sm font-semibold text-[#FA8A7A]">{error}</p>
        <button type="button" onClick={() => load(showSolved)} className={`mt-4 w-full ${panelBtn}`}>Retry</button>
      </CenterCard>
    );
  } else if (!drills || drills.length === 0) {
    body = (
      <CenterCard>
        <BackButton tone="dark" size="sm" fallbackHref="/dashboard" />
        <h1 className="mt-4 font-display text-xl font-extrabold text-[#F2F0EB]">
          {showSolved ? "No drills yet" : "Nothing left to solve"}
        </h1>
        <p className="mt-2 text-sm text-[#A39F97]">
          <Link href="/games" className="font-semibold text-[#81B64C] hover:underline">Analyze more games</Link> to generate drills from your mistakes.
        </p>
        {!showSolved && (
          <button type="button" onClick={() => { setShowSolved(true); void load(true); }} className={`mt-4 w-full ${panelBtn}`}>
            Practice solved drills
          </button>
        )}
      </CenterCard>
    );
  } else {
    const safeIndex = Math.min(index, drills.length - 1);
    body = (
      <DrillWorkspace
        key={drills[safeIndex].id}
        drills={drills}
        index={safeIndex}
        showSolved={showSolved}
        onSelect={select}
        onSolved={markSolved}
        onToggleSolved={() => { const next = !showSolved; setShowSolved(next); void load(next); }}
        flipped={flipped}
        onFlip={flip}
        isFullscreen={isFullscreen}
        onFullscreen={toggleFullscreen}
      />
    );
  }

  return (
    <div
      ref={rootRef}
      className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 bg-[#1E1D1A] p-3 lg:h-dvh lg:flex-row lg:items-stretch lg:justify-center lg:gap-5 lg:overflow-hidden lg:p-4"
    >
      {body}
    </div>
  );
}
