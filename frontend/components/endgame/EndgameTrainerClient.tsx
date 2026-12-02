"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import InteractiveBoard from "@/components/arena/InteractiveBoard";
import SolutionViewer from "@/components/endgame/SolutionViewer";
import { ApiError } from "@/lib/bff";
import {
  fetchTaxonomy, generateChallenge, startDrill, submitMove, requestHint, revealSolution, resetAttempt,
  uciOptions, accentOf, DIFFICULTY_STYLE, DIFFICULTIES, PIECE_SYMBOLS, formatClock,
  type Taxonomy, type TaxonomyCategory, type Subcategory, type DrillDetail, type Attempt,
  type HintResult, type RevealResult,
} from "@/lib/endgame";
import "./endgame.css";
import "./trainer.css";
import BackButton from "@/components/nav/BackButton";

/* ------------------------------- icons ------------------------------- */

function Icon({ d, size = 16 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d.split("|").map((p, i) => <path key={i} d={p} />)}
    </svg>
  );
}
const I_BACK = "M19 12H5|M11 18l-6-6 6-6";
const I_CHEVRON = "M6 9l6 6 6-6";
const I_RESET = "M3 3v5h5|M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8";
const I_HINT = "M9 18h6|M10 22h4|M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.4 1 2.3h6c0-.9.4-1.8 1-2.3A7 7 0 0 0 12 2z";
const I_FLIP = "M3 12a9 9 0 0 1 15-6.7L21 8|M21 3v5h-5|M21 12a9 9 0 0 1-15 6.7L3 16|M3 21v-5h5";
const I_EYE = "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z|M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z";
const I_CHECK = "M20 6 9 17l-5-5";
const I_X = "M18 6 6 18|M6 6l12 12";
const I_ARROW = "M5 12h14|M13 6l6 6-6 6";
const I_DICE = "M3 3h18v18H3z|M8 8h.01|M16 8h.01|M8 16h.01|M16 16h.01|M12 12h.01";
const I_CLOCK = "M12 7v5l3 2|M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z";
const I_SOUND = "M11 5 6 9H2v6h4l5 4z|M15.5 8.5a5 5 0 0 1 0 7|M19 5a9 9 0 0 1 0 14";
const I_MUTE = "M11 5 6 9H2v6h4l5 4z|M23 9l-6 6|M17 9l6 6";
const I_TARGET = "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z|M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z|M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z";
const I_SHIELD = "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z";
const I_EXPAND = "M4 9V4h5|M20 9V4h-5|M4 15v5h5|M20 15v5h-5";
const I_MINIMIZE = "M9 4v5H4|M15 4v5h5|M9 20v-5H4|M15 20v-5h5";
const I_SWORDS = "M14.5 17.5 3 6V3h3l11.5 11.5|M13 19l6-6|M16 16l4 4|M19 21l2-2";

const KIND_META: Record<string, { label: string; icon: string; cls: string }> = {
  mate: { label: "Mate", icon: I_SWORDS, cls: "text-emerald-300 border-emerald-500/30 bg-emerald-500/10" },
  win: { label: "Win", icon: I_ARROW, cls: "text-sky-300 border-sky-500/30 bg-sky-500/10" },
  defend: { label: "Draw", icon: I_SHIELD, cls: "text-amber-300 border-amber-500/30 bg-amber-500/10" },
  technique: { label: "Skill", icon: I_TARGET, cls: "text-violet-300 border-violet-500/30 bg-violet-500/10" },
};

const PROMO_PIECES = [
  { suffix: "q", label: "Queen", glyph: "♕" },
  { suffix: "r", label: "Rook", glyph: "♖" },
  { suffix: "b", label: "Bishop", glyph: "♗" },
  { suffix: "n", label: "Knight", glyph: "♘" },
];

/* Decorative position shown before the first challenge (the Lucena). */
const IDLE_FEN = "3K4/3P1k2/8/8/8/8/r7/2R5 w - - 0 1";

/* ------------------------------- sounds ------------------------------- */

type SoundKind = "move" | "capture" | "check" | "win" | "fail";

function useChessSounds(enabled: boolean) {
  const ctxRef = useRef<AudioContext | null>(null);
  return useCallback((kind: SoundKind) => {
    if (!enabled) return;
    try {
      const Ctor = window.AudioContext
        ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = ctxRef.current ?? (ctxRef.current = new Ctor());
      if (ctx.state === "suspended") void ctx.resume();
      const t = ctx.currentTime;
      const tone = (freq: number, start: number, dur: number, type: OscillatorType, gain = 0.12) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = type;
        o.frequency.value = freq;
        g.gain.setValueAtTime(gain, t + start);
        g.gain.exponentialRampToValueAtTime(0.0001, t + start + dur);
        o.connect(g);
        g.connect(ctx.destination);
        o.start(t + start);
        o.stop(t + start + dur + 0.02);
      };
      if (kind === "move") tone(220, 0, 0.07, "triangle", 0.18);
      else if (kind === "capture") { tone(140, 0, 0.1, "square", 0.13); tone(90, 0.02, 0.12, "triangle", 0.16); }
      else if (kind === "check") { tone(660, 0, 0.09, "sine", 0.12); tone(880, 0.07, 0.1, "sine", 0.1); }
      else if (kind === "win") { tone(523, 0, 0.12, "sine"); tone(659, 0.1, 0.12, "sine"); tone(784, 0.2, 0.22, "sine"); }
      else { tone(330, 0, 0.14, "sine"); tone(220, 0.12, 0.24, "sine"); }
    } catch { /* audio unavailable — stay silent */ }
  }, [enabled]);
}

function Stars({ n, big = false }: { n: number; big?: boolean }) {
  return (
    <div className={`flex justify-center gap-1.5 ${big ? "text-4xl" : "text-sm"}`} aria-label={`${n} of 3 stars`}>
      {[1, 2, 3].map((i) => (
        <span key={i} className={`${big ? "eg-star" : ""} ${i <= n ? "eg-star-lit" : "eg-star-dim"}`}
          style={big ? { animationDelay: `${0.15 + i * 0.18}s` } : undefined}>★</span>
      ))}
    </div>
  );
}

/* =============================== COMPONENT =============================== */

export default function EndgameTrainerClient() {
  const [taxonomy, setTaxonomy] = useState<Taxonomy | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unauth, setUnauth] = useState(false);

  const [expanded, setExpanded] = useState<string | null>("checkmates");
  const [mode, setMode] = useState<"browse" | "train">("browse");
  const [activeCat, setActiveCat] = useState<TaxonomyCategory | null>(null);
  const [activeSub, setActiveSub] = useState<Subcategory | null>(null);
  const [difficulty, setDifficulty] = useState<string>("Intermediate");

  const [drill, setDrill] = useState<DrillDetail | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [hints, setHints] = useState<HintResult[]>([]);
  const [hintSquares, setHintSquares] = useState<string[]>([]);
  const [hintBusy, setHintBusy] = useState(false);
  const [reveal, setReveal] = useState<RevealResult | null>(null);
  const [orientation, setOrientation] = useState<"white" | "black">("white");
  const [soundOn, setSoundOn] = useState(true);
  const [pendingPromo, setPendingPromo] = useState<{ from: string; to: string; options: string[] } | null>(null);
  const [showResult, setShowResult] = useState(false);
  const [clock, setClock] = useState(0);
  const movesRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const play = useChessSounds(soundOn);

  /* ---- sound preference ---- */
  useEffect(() => {
    const t = window.setTimeout(() => {
      setSoundOn(window.localStorage.getItem("eg-trainer-sound") !== "off");
    }, 0);
    return () => window.clearTimeout(t);
  }, []);
  const toggleSound = useCallback(() => {
    setSoundOn((s) => {
      window.localStorage.setItem("eg-trainer-sound", s ? "off" : "on");
      return !s;
    });
  }, []);

  /* ---- taxonomy load ---- */
  useEffect(() => {
    let active = true;
    fetchTaxonomy()
      .then((t) => { if (active) { setTaxonomy(t); setLoading(false); } })
      .catch((e) => {
        if (!active) return;
        if (e instanceof ApiError && e.status === 401) setUnauth(true);
        else setError(e instanceof ApiError ? e.message : "Failed to load Endgames.");
        setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const refreshProgress = useCallback(() => {
    fetchTaxonomy().then(setTaxonomy).catch(() => { /* keep stale progress */ });
  }, []);

  /* ---- live clock (async timer callbacks only) ---- */
  const attemptId = attempt?.id;
  const attemptStatus = attempt?.status;
  const attemptElapsed = attempt?.elapsed_seconds ?? 0;
  useEffect(() => {
    if (attemptId == null || attemptStatus !== "in_progress") {
      const t = window.setTimeout(() => setClock(attemptId == null ? 0 : attemptElapsed), 0);
      return () => window.clearTimeout(t);
    }
    const start = Date.now();
    const update = () => setClock(attemptElapsed + Math.floor((Date.now() - start) / 1000));
    const t0 = window.setTimeout(update, 0);
    const t = window.setInterval(update, 1000);
    return () => { window.clearTimeout(t0); window.clearInterval(t); };
  }, [attemptId, attemptStatus, attemptElapsed]);

  useEffect(() => {
    if (movesRef.current) movesRef.current.scrollTop = movesRef.current.scrollHeight;
  }, [attempt?.moves.length]);

  /* Keep the panel scrolled to the top so the sticky header never covers the
     back button / first controls when switching views or challenges. */
  const drillId = drill?.id;
  useEffect(() => {
    panelRef.current?.scrollTo({ top: 0 });
  }, [mode, drillId]);

  const clearExtras = useCallback(() => {
    setHints([]); setHintSquares([]); setReveal(null); setMoveError(null);
    setPendingPromo(null); setShowResult(false);
  }, []);

  /* ---- load a fresh challenge for a subcategory (stays on this page) ---- */
  const loadChallenge = useCallback(async (cat: TaxonomyCategory, sub: Subcategory) => {
    setBusy(true); setMoveError(null);
    try {
      const d = await generateChallenge(cat.id, difficulty, sub.id);
      const a = await startDrill(d.id);
      setActiveCat(cat); setActiveSub(sub);
      setDrill(d); setAttempt(a);
      setOrientation(d.player_color);
      setMode("train");
      clearExtras();
    } catch (e) {
      setMoveError(e instanceof ApiError ? e.message : "Could not generate a challenge.");
    } finally { setBusy(false); }
  }, [difficulty, clearExtras]);

  const newChallenge = useCallback(() => {
    if (activeCat && activeSub && !busy) void loadChallenge(activeCat, activeSub);
  }, [activeCat, activeSub, busy, loadChallenge]);

  const doMove = useCallback(async (uci: string) => {
    if (!attempt || attempt.status !== "in_progress" || moving) return;
    setMoving(true); setMoveError(null); setPendingPromo(null);
    const prevCaptured = attempt.captured_black.length + attempt.captured_white.length;
    try {
      const a = await submitMove(attempt.id, uci);
      setAttempt(a);
      setHints([]); setHintSquares([]);
      // The position changed — any previously revealed solution is now stale
      // and must never stay on screen (it would show moves for the old board).
      setReveal(null);
      const captured = a.captured_black.length + a.captured_white.length > prevCaptured;
      if (a.status === "completed") { play("win"); setShowResult(true); refreshProgress(); }
      else if (a.status === "failed") { play("fail"); setShowResult(true); }
      else if (a.is_check) play("check");
      else if (captured) play("capture");
      else play("move");
    } catch (e) {
      setMoveError(e instanceof ApiError ? e.message : "Move failed.");
    } finally { setMoving(false); }
  }, [attempt, moving, play, refreshProgress]);

  const handleBoardMove = useCallback((from: string, to: string) => {
    if (!attempt || attempt.status !== "in_progress" || moving) return;
    const options = uciOptions(from, to, attempt.fen);
    if (options.length === 0) { setMoveError("That move is not legal."); return; }
    if (options.length > 1) { setPendingPromo({ from, to, options }); return; }
    void doMove(options[0]);
  }, [attempt, moving, doMove]);

  const doHint = useCallback(async () => {
    if (!attempt || attempt.status !== "in_progress" || hintBusy) return;
    setHintBusy(true);
    try {
      const h = await requestHint(attempt.id);
      setHints((prev) => [...prev, h]);
      if (h.level >= 3 && h.from_square && h.to_square) setHintSquares([h.from_square, h.to_square]);
      setAttempt((a) => a ? { ...a, hints_used: h.hints_used, hint_level: h.level } : a);
    } catch (e) {
      setMoveError(e instanceof ApiError ? e.message : "Could not load hint.");
    } finally { setHintBusy(false); }
  }, [attempt, hintBusy]);

  const doReveal = useCallback(async () => {
    if (!attempt) return;
    try {
      const r = await revealSolution(attempt.id);
      setReveal(r);
      setAttempt((a) => a ? { ...a, solution_revealed: true } : a);
    } catch (e) {
      setMoveError(e instanceof ApiError ? e.message : "Could not reveal solution.");
    }
  }, [attempt]);

  const doReset = useCallback(async () => {
    if (!attempt || moving) return;
    setMoving(true);
    try {
      const a = await resetAttempt(attempt.id);
      setAttempt(a); clearExtras();
    } catch (e) {
      setMoveError(e instanceof ApiError ? e.message : "Could not reset.");
    } finally { setMoving(false); }
  }, [attempt, moving, clearExtras]);

  const backToBrowse = useCallback(() => {
    setMode("browse");
    if (activeCat) setExpanded(activeCat.id);
  }, [activeCat]);

  /* ---- keyboard shortcuts ---- */
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.key === "Escape") { setShowResult(false); setPendingPromo(null); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "h") { e.preventDefault(); void doHint(); }
      else if (k === "r") { e.preventDefault(); void doReset(); }
      else if (k === "f") { e.preventDefault(); setOrientation((o) => o === "white" ? "black" : "white"); }
      else if (k === "n") { e.preventDefault(); newChallenge(); }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doHint, doReset, newChallenge]);

  const accent = useMemo(() => accentOf(activeCat?.accent ?? "emerald"), [activeCat?.accent]);

  /* ---- browser fullscreen for the whole trainer ---- */
  const rootRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === rootRef.current && rootRef.current !== null);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void rootRef.current?.requestFullscreen?.().catch(() => { /* not allowed — ignore */ });
  }, []);

  /* ------------------------------ render gates ------------------------------ */
  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-5 p-3 lg:h-dvh lg:flex-row lg:justify-center lg:p-4">
        <div className="eg-board-col flex flex-col justify-center">
          <div className="aspect-square w-full animate-pulse rounded-[4px] bg-[#262421]" />
        </div>
        <div className="eg-panel-w w-full space-y-2 rounded-[10px] border border-[#3A3935] bg-[#262421] p-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-14 animate-pulse rounded-[6px] bg-[#2F2D2A]" />
          ))}
        </div>
      </div>
    );
  }
  if (unauth) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16">
        <div className="eg-pop rounded-[10px] border border-[#3A3935] bg-[#262421] p-8 text-center shadow-2xl">
          <span className="font-chesspieces text-5xl text-[#81B64C]">♚</span>
          <h2 className="mt-3 font-display text-xl font-bold text-[#F2F0EB]">Sign in to train</h2>
          <p className="mt-2 text-sm text-[#C9C5BC]">
            Endgame training saves your progress, stars and streaks to your account.
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Link href="/login" className="rounded-[6px] bg-[#81B64C] px-5 py-2.5 text-sm font-bold text-[#141311] transition hover:bg-[#8FC45A]">Log in</Link>
            <Link href="/signup" className="rounded-[6px] bg-[#3A3935] px-5 py-2.5 text-sm font-semibold text-[#E9E7E2] transition hover:bg-[#4A4840]">Create account</Link>
          </div>
        </div>
      </div>
    );
  }
  if (error || !taxonomy) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16">
        <div className="rounded-[10px] border border-[#FA412D]/40 bg-[#FA412D]/10 p-6 text-center text-[#FA8A7A]">
          <p className="text-lg font-bold">Unable to load Endgames</p>
          <p className="mt-2 text-sm">{error}</p>
          <button type="button" onClick={() => window.location.reload()}
            className="mt-4 rounded-[6px] bg-[#3A3935] px-4 py-2 text-sm font-semibold text-[#E9E7E2] hover:bg-[#4A4840]">Retry</button>
        </div>
      </div>
    );
  }

  const a = attempt;
  const inProgress = a?.status === "in_progress";
  const playerTurn = a ? a.turn === a.player_color : false;
  const boardInteractive = !!a && inProgress && !moving && !busy && playerTurn;
  const boardFen = a?.fen ?? drill?.fen ?? IDLE_FEN;
  const feedback = a?.feedback;
  const solutionOpen = !!reveal && (reveal.solution.length > 0 || !!reveal.error);
  const totalSolved = taxonomy.categories.reduce((n, c) => n + c.completed, 0);
  const allTopics = taxonomy.categories.flatMap((c) => c.subcategories);
  const topicsSolved = allTopics.filter((s) => s.progress.completed > 0).length;
  const kindMeta = activeSub ? KIND_META[activeSub.kind] ?? KIND_META.win : KIND_META.win;
  const playerColor = drill?.player_color ?? "white";
  const opponentColor = playerColor === "white" ? "black" : "white";
  // Live progress of the topic being trained (taxonomy refreshes after a solve).
  const liveSub = activeSub
    ? taxonomy.categories.flatMap((c) => c.subcategories).find((s) => s.id === activeSub.id) ?? activeSub
    : null;

  const statusChip = busy ? { text: "Generating…", cls: "bg-violet-500/15 text-violet-300" }
    : mode === "browse" ? { text: "Pick a topic", cls: "bg-[#3A3935] text-[#A39F97]" }
    : moving ? { text: "Defender thinking…", cls: "bg-[#F7C631]/15 text-[#F7C631]" }
    : a?.status === "completed" ? { text: "Objective achieved!", cls: "bg-[#81B64C]/15 text-[#81B64C]" }
    : a?.status === "failed" ? { text: a.fail_reason?.replace(/_/g, " ") ?? "Failed", cls: "bg-[#FA412D]/15 text-[#FA8A7A]" }
    : a?.is_check ? { text: "Check!", cls: "bg-[#FA412D]/15 text-[#FA8A7A]" }
    : inProgress && playerTurn ? { text: "Your turn", cls: "bg-[#81B64C]/15 text-[#81B64C]" }
    : { text: "In progress", cls: "bg-[#3A3935] text-[#C9C5BC]" };

  const ctrlBtn =
    "inline-flex items-center gap-1.5 rounded-[6px] bg-[#3A3935] px-2.5 py-1.5 text-xs font-semibold text-[#E9E7E2] transition hover:bg-[#4A4840] disabled:opacity-40 disabled:hover:bg-[#3A3935]";
  const panelBtn =
    "inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#3A3935] py-2.5 text-xs font-bold text-[#E9E7E2] transition hover:bg-[#4A4840] disabled:opacity-45 disabled:hover:bg-[#3A3935]";

  const colorDot = (c: "white" | "black") => (
    <span className={`inline-block h-3 w-3 flex-none rounded-[3px] border ${c === "white" ? "border-[#C9C5BC] bg-[#F2F0EB]" : "border-[#6E6A64] bg-[#2E2B28]"}`} />
  );

  const feedbackLine = moveError ? (
    <p className="rounded-[6px] bg-[#FA412D]/12 px-3 py-2 text-center text-xs font-semibold text-[#FA8A7A]">{moveError}</p>
  ) : feedback && mode === "train" ? (
    <p className={`rounded-[6px] px-3 py-2 text-center text-xs font-semibold ${
      feedback.tone === "good" ? "bg-[#81B64C]/12 text-[#9CCB6A]"
      : feedback.tone === "warn" ? "bg-[#F7C631]/12 text-[#F7C631]"
      : feedback.tone === "bad" ? "bg-[#FA412D]/12 text-[#FA8A7A]"
      : "bg-[#2F2D2A] text-[#C9C5BC]"
    }`}>{feedback.message}</p>
  ) : (
    <p className="rounded-[6px] bg-[#2F2D2A] px-3 py-2 text-center text-xs text-[#A39F97]">
      {mode === "train"
        ? "Click or drag a piece to move. Legal squares are highlighted."
        : "Every position is generated fresh, validated and Stockfish-verified."}
    </p>
  );

  return (
    <div
      ref={rootRef}
      className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 bg-[#1E1D1A] p-3 lg:h-dvh lg:flex-row lg:items-stretch lg:justify-center lg:gap-5 lg:overflow-hidden lg:p-4"
    >
      {/* ============================ LEFT: BOARD ============================ */}
      <main className="eg-board-col flex flex-none flex-col justify-center gap-2 lg:min-h-0">
        {/* Challenge strip */}
        <div className="flex min-h-[44px] items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BackButton tone="dark" size="sm" fallbackHref="/dashboard" />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-[#F2F0EB]">
                {mode === "train" && activeSub ? activeSub.title : "Endgame Drills"}
                {mode === "train" && activeCat && <span className="ml-2 text-xs font-normal text-[#A39F97]">{activeCat.title}</span>}
              </p>
              {mode === "train" && drill ? (
                <p className="flex items-center gap-1.5 text-[11px] text-[#A39F97]">
                  {colorDot(playerColor)} You play {playerColor === "white" ? "White" : "Black"}
                  <span className="text-[#5C5A55]">vs</span>
                  {colorDot(opponentColor)} Defender {opponentColor === "white" ? "White" : "Black"}
                </p>
              ) : (
                <p className="text-[11px] text-[#A39F97]">Choose a topic on the right to start training</p>
              )}
            </div>
          </div>
          <span className={`inline-flex flex-none items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${statusChip.cls}`}>
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
            {statusChip.text}
          </span>
        </div>

        {/* Board — or the verified solution replay when Show Solution is active */}
        {solutionOpen && reveal ? (
          <div className="eg-scroll lg:min-h-0 lg:overflow-y-auto">
            <SolutionViewer
              startFen={reveal.start_fen ?? boardFen}
              moves={reveal.solution}
              objectiveLabel={drill?.objective_label ?? ""}
              objectiveAchieved={reveal.objective_achieved}
              playerColor={drill?.player_color ?? "white"}
              source={reveal.source}
              note={reveal.note}
              error={reveal.error}
              onClose={() => setReveal(null)}
            />
          </div>
        ) : (
        <div className="relative">
          <InteractiveBoard
            fen={boardFen}
            orientation={orientation}
            playerColor={drill?.player_color ?? "white"}
            lastMove={a?.last_move ?? null}
            interactive={boardInteractive}
            isCheck={a?.is_check ?? false}
            isCheckmate={a?.is_checkmate ?? false}
            highlightSquares={hintSquares}
            onMove={handleBoardMove}
          />

          {/* Generating overlay */}
          {busy && (
            <div className="absolute inset-0 z-30 flex items-center justify-center rounded-[4px] bg-[#161512]/70 backdrop-blur-sm">
              <div className="flex flex-col items-center gap-3">
                <span className="h-9 w-9 animate-spin rounded-full border-4 border-[#81B64C] border-t-transparent" />
                <p className="text-xs font-bold text-[#F2F0EB]">Generating a verified challenge…</p>
              </div>
            </div>
          )}

          {/* Idle hint */}
          {mode === "browse" && !a && !busy && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex justify-center bg-gradient-to-t from-black/55 to-transparent p-4">
              <span className="rounded-full bg-[#262421]/95 px-4 py-1.5 text-xs font-bold text-[#F2F0EB] ring-1 ring-[#4A4840]">
                Select a topic on the right to start training
              </span>
            </div>
          )}

          {/* Promotion picker */}
          {pendingPromo && (
            <div className="absolute inset-0 z-40 flex items-center justify-center rounded-[4px] bg-black/60 backdrop-blur-sm">
              <div className="eg-pop rounded-[10px] border border-[#3A3935] bg-[#262421] p-4 text-center shadow-2xl">
                <p className="text-sm font-bold text-[#F2F0EB]">Promote to</p>
                <div className="mt-3 flex gap-2">
                  {PROMO_PIECES.filter((p) => pendingPromo.options.includes(`${pendingPromo.from}${pendingPromo.to}${p.suffix}`)).map((p) => (
                    <button key={p.suffix} type="button"
                      onClick={() => doMove(`${pendingPromo.from}${pendingPromo.to}${p.suffix}`)}
                      className="flex flex-col items-center gap-1 rounded-[6px] border border-transparent px-3 py-2 transition odd:bg-[#EEEED2] even:bg-[#8CA395] hover:border-[#81B64C]">
                      <span className="font-chesspieces text-3xl text-[#2E2B28]">{p.glyph}</span>
                      <span className="text-[10px] font-bold text-[#312E2B]">{p.label}</span>
                    </button>
                  ))}
                </div>
                <button type="button" onClick={() => setPendingPromo(null)}
                  className="mt-3 text-xs font-semibold text-[#A39F97] hover:text-[#F2F0EB]">Cancel</button>
              </div>
            </div>
          )}

          {/* Result modal */}
          {showResult && a && a.status !== "in_progress" && (
            <div className="absolute inset-0 z-40 flex items-center justify-center rounded-[4px] bg-black/60 p-4 backdrop-blur-sm">
              <div className={`eg-pop w-full max-w-sm rounded-[10px] border bg-[#262421] p-6 text-center shadow-2xl ${
                a.status === "completed" ? "border-[#81B64C]/50" : "border-[#FA412D]/40"
              }`}>
                {a.status === "completed" ? (
                  <>
                    <p className="text-4xl">🏆</p>
                    <h3 className="mt-2 font-display text-xl font-extrabold text-[#F2F0EB]">
                      {a.objective.type === "defend" ? "Draw Secured!" : "Challenge Complete!"}
                    </h3>
                    <div className="mt-3"><Stars n={a.stars ?? 1} big /></div>
                    <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-[6px] bg-[#1F1E1B] p-2">
                        <p className="text-[9px] uppercase text-[#7C786F]">Moves</p>
                        <p className="text-sm font-extrabold text-[#F2F0EB]">{a.player_moves}</p>
                      </div>
                      <div className="rounded-[6px] bg-[#1F1E1B] p-2">
                        <p className="text-[9px] uppercase text-[#7C786F]">Time</p>
                        <p className="text-sm font-extrabold text-[#F2F0EB]">{formatClock(a.elapsed_seconds)}</p>
                      </div>
                      <div className="rounded-[6px] bg-[#1F1E1B] p-2">
                        <p className="text-[9px] uppercase text-[#7C786F]">Accuracy</p>
                        <p className="text-sm font-extrabold text-[#81B64C]">{a.accuracy != null ? `${a.accuracy}%` : "—"}</p>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <span className="inline-grid h-12 w-12 place-items-center rounded-full bg-[#FA412D]/12 text-[#FA8A7A]">
                      <Icon d={I_X} size={22} />
                    </span>
                    <h3 className="mt-2 font-display text-xl font-extrabold text-[#F2F0EB]">Not this time</h3>
                    <p className="mt-2 text-xs leading-relaxed text-[#C9C5BC]">{feedback?.message}</p>
                  </>
                )}
                <div className="mt-5 flex flex-col gap-2">
                  <button type="button" onClick={newChallenge} disabled={busy}
                    className="inline-flex items-center justify-center gap-2 rounded-[6px] bg-[#81B64C] py-2.5 text-sm font-bold text-[#141311] shadow-[0_3px_0_#5D8A32] transition hover:bg-[#8FC45A] active:translate-y-px disabled:opacity-60">
                    <Icon d={I_DICE} size={15} /> Next Challenge <Icon d={I_ARROW} size={14} />
                  </button>
                  <div className="flex gap-2">
                    <button type="button" onClick={doReset} className={`flex-1 ${panelBtn}`}>
                      {a.status === "completed" ? "Replay" : "Retry"}
                    </button>
                    {a.status === "failed" && (
                      <button type="button" onClick={() => { setShowResult(false); void doReveal(); }} className={`flex-1 ${panelBtn}`}>
                        Show Solution
                      </button>
                    )}
                    <button type="button" onClick={() => setShowResult(false)} className={`flex-1 ${panelBtn}`}>
                      View board
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
        )}

        {/* Board control bar */}
        {!solutionOpen && (
        <div className="flex min-h-[40px] flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={() => setOrientation((o) => o === "white" ? "black" : "white")} title="Flip board (F)" className={ctrlBtn}>
              <Icon d={I_FLIP} size={13} /> Flip
            </button>
            <button type="button" onClick={doReset} disabled={!a || moving} title="Reset position (R)" className={ctrlBtn}>
              <Icon d={I_RESET} size={13} /> Reset
            </button>
            <button type="button" onClick={toggleFullscreen} aria-pressed={isFullscreen}
              title={isFullscreen ? "Exit fullscreen" : "Fullscreen"} className={ctrlBtn}>
              <Icon d={isFullscreen ? I_MINIMIZE : I_EXPAND} size={13} /> {isFullscreen ? "Exit" : "Fullscreen"}
            </button>
            <button type="button" onClick={toggleSound} title={soundOn ? "Mute sounds" : "Enable sounds"}
              aria-pressed={soundOn}
              className={`${ctrlBtn} ${soundOn ? "" : "text-[#7C786F]"}`}>
              <Icon d={soundOn ? I_SOUND : I_MUTE} size={13} /> {soundOn ? "Sound on" : "Muted"}
            </button>
          </div>
          <div className="flex items-center gap-3 text-xs text-[#A39F97]">
            {a && (
              <span className="hidden items-center gap-1 sm:inline-flex">
                <span className="font-chesspieces tracking-wider text-[#C9C5BC]">
                  {a.captured_black.map((p) => PIECE_SYMBOLS[p] ?? p).join("")}
                </span>
                {a.material_advantage > 0 && <span className="font-bold text-[#81B64C]">+{a.material_advantage}</span>}
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#1A1917] px-2 py-1 font-mono font-bold text-[#E9E7E2]">
              <Icon d={I_CLOCK} size={13} /> {formatClock(clock)}
            </span>
          </div>
        </div>
        )}

        {/* Feedback line (desktop shows it in the panel) */}
        <div aria-live="polite" className="lg:hidden">{feedbackLine}</div>
      </main>

      {/* ============================ RIGHT: PANEL ============================ */}
      <aside ref={panelRef} className="eg-panel eg-panel-w flex w-full min-w-0 flex-col overflow-y-auto rounded-[10px] border border-[#3A3935] bg-[#262421] lg:min-h-0">
        {/* Panel header: title, engine status, progress, difficulty */}
        <div className="sticky top-0 z-10 border-b border-[#3A3935] bg-[#262421] px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-display text-xl font-extrabold tracking-tight text-[#F2F0EB]">Endgames</h1>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold ${
              taxonomy.engine_available ? "bg-[#81B64C]/15 text-[#81B64C]" : "bg-[#F7C631]/15 text-[#F7C631]"
            }`}>
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {taxonomy.engine_available ? "Stockfish verified" : "Engine offline"}
            </span>
          </div>
          <div className="mt-2.5">
            <div className="flex items-center justify-between text-[11px] text-[#A39F97]">
              <span>Training progress</span>
              <span className="font-semibold text-[#E9E7E2]">
                {topicsSolved}/{allTopics.length} topics · {totalSolved} solved
              </span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#1A1917]">
              <div className="h-full rounded-full bg-[#81B64C] transition-all duration-500"
                style={{ width: `${allTopics.length ? (topicsSolved / allTopics.length) * 100 : 0}%` }} />
            </div>
          </div>
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <span className="text-[11px] text-[#A39F97]">Difficulty</span>
            <div role="radiogroup" aria-label="Challenge difficulty" className="flex rounded-[6px] bg-[#1A1917] p-0.5">
              {DIFFICULTIES.map((d) => (
                <button key={d} type="button" role="radio" aria-checked={difficulty === d} onClick={() => setDifficulty(d)}
                  className={`rounded-[4px] px-2.5 py-1 text-[11px] font-bold transition ${
                    difficulty === d ? "bg-[#3A3935] text-[#F2F0EB]" : "text-[#7C786F] hover:text-[#C9C5BC]"
                  }`}>
                  {d}
                </button>
              ))}
            </div>
          </div>
        </div>

        {mode === "browse" ? (
          /* ------------------------- BROWSE: categories ------------------------- */
          <nav className="px-2 py-2" aria-label="Endgame categories">
            {taxonomy.categories.map((cat) => {
              const open = expanded === cat.id;
              const ca = accentOf(cat.accent);
              const solvedTopics = cat.subcategories.filter((s) => s.progress.completed > 0).length;
              return (
                <div key={cat.id} className="border-b border-[#3A3935] last:border-b-0">
                  <button type="button" onClick={() => setExpanded(open ? null : cat.id)}
                    aria-expanded={open}
                    className="flex w-full items-center gap-3 rounded-[6px] px-2 py-2.5 text-left transition hover:bg-[#2F2D2A]">
                    <span className={`font-chesspieces grid h-10 w-10 flex-none place-items-center rounded-[6px] text-2xl ${ca.chip}`}>
                      {cat.glyph}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-[#F2F0EB]">{cat.title}</span>
                      <span className="mt-1 flex items-center gap-2">
                        <span className="h-1 w-16 overflow-hidden rounded-full bg-[#1A1917]">
                          <span className="block h-full rounded-full bg-[#81B64C]"
                            style={{ width: `${(solvedTopics / Math.max(1, cat.subcategories.length)) * 100}%` }} />
                        </span>
                        <span className="text-[10px] text-[#7C786F]">
                          {solvedTopics}/{cat.subcategories.length} topics{cat.completed > 0 ? ` · ${cat.completed} solved` : ""}
                        </span>
                      </span>
                    </span>
                    <span className={`flex-none text-[#7C786F] transition-transform duration-300 ${open ? "rotate-180" : ""}`}>
                      <Icon d={I_CHEVRON} size={16} />
                    </span>
                  </button>
                  <div className={`grid transition-all duration-300 ease-in-out ${open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
                    <div className="overflow-hidden" inert={!open} aria-hidden={!open}>
                      <div className="space-y-1 pb-2 pl-3 pr-1">
                        <p className="px-2 pb-1 text-[11px] italic leading-snug text-[#7C786F]">{cat.tagline}</p>
                        {cat.subcategories.map((sub) => {
                          const km = KIND_META[sub.kind] ?? KIND_META.win;
                          const isActive = activeSub?.id === sub.id;
                          const done = sub.progress.completed > 0;
                          return (
                            <button key={sub.id} type="button" disabled={busy}
                              onClick={() => void loadChallenge(cat, sub)}
                              className={`group flex w-full items-center gap-2.5 rounded-[6px] px-2.5 py-2 text-left transition disabled:opacity-50 ${
                                isActive ? "bg-[#3A3935]" : "hover:bg-[#2F2D2A]"
                              }`}>
                              <span className={`grid h-7 w-7 flex-none place-items-center rounded-full ${
                                done ? "bg-[#81B64C] text-[#141311]" : "bg-[#1A1917] text-[#5C5A55]"
                              }`} aria-label={done ? "Completed" : "Not started"}>
                                <Icon d={done ? I_CHECK : km.icon} size={13} />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1.5">
                                  <span className="truncate text-[13px] font-semibold text-[#E9E7E2] group-hover:text-white">{sub.title}</span>
                                  <span className={`flex-none rounded-[3px] border px-1 text-[9px] font-bold uppercase ${km.cls}`}>{km.label}</span>
                                </span>
                                <span className="block truncate text-[11px] text-[#7C786F]">{sub.blurb}</span>
                              </span>
                              <span className="flex flex-none flex-col items-end text-[10px] leading-tight">
                                {done ? (
                                  <>
                                    <span className="font-bold text-[#81B64C]">{sub.progress.completed} solved</span>
                                    {sub.progress.stars > 0 && <span className="text-[#F7C631]">★ {sub.progress.stars}</span>}
                                  </>
                                ) : (
                                  <span className="text-[#5C5A55]">{sub.progress.attempts > 0 ? `${sub.progress.attempts} tried` : "New"}</span>
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
            <p className="px-2 pt-3 text-[11px] leading-relaxed text-[#5C5A55]">
              Positions are constructed from real endgame theory, validated with python-chess and
              verified by Stockfish before you see them. Recently played positions are remembered
              so you always get a fresh challenge.
            </p>
          </nav>
        ) : (
          /* ------------------------- TRAIN: exercise panel ------------------------- */
          <div className="flex flex-col gap-3 px-4 py-3">
            <button type="button" onClick={backToBrowse} className={`w-fit px-3 ${panelBtn} py-1.5`}>
              <Icon d={I_BACK} size={13} /> All endgames
            </button>

            {drill && (
              <>
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${kindMeta.cls}`}>
                      <Icon d={kindMeta.icon} size={10} /> {kindMeta.label}
                    </span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${DIFFICULTY_STYLE[drill.difficulty] ?? ""}`}>
                      {drill.difficulty}
                    </span>
                  </div>
                  <h2 className="mt-2 font-display text-lg font-extrabold leading-tight text-[#F2F0EB]">{drill.title}</h2>
                  <p className={`mt-0.5 text-xs ${accent.text}`}>{drill.tagline}</p>
                </div>

                {/* Live feedback (desktop) */}
                <div aria-live="polite" className="hidden lg:block">{feedbackLine}</div>

                {/* Objective + move counter */}
                <div className="rounded-[8px] bg-[#1F1E1B] p-3">
                  <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#7C786F]">
                    <Icon d={I_TARGET} size={12} /> Objective
                  </p>
                  <p className="mt-1 text-[13px] font-semibold leading-snug text-[#F2F0EB]">{drill.objective_label}</p>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-[#A39F97]">
                    <span>Moves used</span>
                    <span className="font-mono font-bold text-[#E9E7E2]">{a?.player_moves ?? 0} / {drill.max_moves}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#1A1917]">
                    <div className="h-full rounded-full bg-[#81B64C] transition-all duration-500"
                      style={{ width: `${Math.min(100, ((a?.player_moves ?? 0) / drill.max_moves) * 100)}%` }} />
                  </div>
                </div>

                {/* Training controls */}
                <div className="flex flex-col gap-2">
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={doHint} disabled={!inProgress || hintBusy || (a ? a.hint_level >= drill.hint_max : false)} className={panelBtn}>
                      <Icon d={I_HINT} size={13} />
                      {hintBusy ? "Thinking…" : a && a.hint_level >= drill.hint_max ? "Hints maxed" : `Hint (${a?.hint_level ?? 0}/${drill.hint_max})`}
                    </button>
                    <button type="button" onClick={doReveal} disabled={!a} className={panelBtn}>
                      <Icon d={I_EYE} size={13} /> Show Solution
                    </button>
                    <button type="button" onClick={doReset} disabled={!a || moving} className={panelBtn}>
                      <Icon d={I_RESET} size={13} /> Reset Position
                    </button>
                    <button type="button" onClick={() => setOrientation((o) => o === "white" ? "black" : "white")} className={panelBtn}>
                      <Icon d={I_FLIP} size={13} /> Flip Board
                    </button>
                  </div>
                  <button type="button" onClick={newChallenge} disabled={busy}
                    className="inline-flex items-center justify-center gap-2 rounded-[6px] bg-[#81B64C] py-3 text-sm font-bold text-[#141311] shadow-[0_3px_0_#5D8A32] transition hover:bg-[#8FC45A] active:translate-y-px disabled:opacity-60">
                    {busy ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#141311] border-t-transparent" /> : <Icon d={I_DICE} size={15} />}
                    {busy ? "Generating…" : "Next Challenge"}
                    <span className="ml-1 rounded border border-[#141311]/30 px-1 text-[10px]">N</span>
                  </button>
                </div>

                {/* Hints + solution */}
                {(hints.length > 0 || reveal) && (
                  <div className="space-y-2">
                    {hints.map((h, i) => (
                      <div key={i} className="rounded-[6px] border-l-2 border-[#4C9FFF] bg-[#4C9FFF]/8 p-2.5">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#7DB8FF]">
                          Hint {h.level}{h.best_san ? ` · ${h.best_san}` : ""}
                        </p>
                        <p className="mt-1 text-xs leading-relaxed text-[#C9C5BC]">{h.text}</p>
                      </div>
                    ))}
                    {reveal && (
                      <div className="rounded-[6px] border-l-2 border-[#81B64C] bg-[#81B64C]/8 p-2.5">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#81B64C]">Solution</p>
                        <p className="mt-1 text-xs leading-relaxed text-[#C9C5BC]">
                          {reveal.error
                            ? reveal.error
                            : `A verified ${reveal.source === "model" ? "technique" : "engine"} line from your current position is open on the board. Use Previous / Next / Autoplay to replay it — your game is unchanged.`}
                        </p>
                        <button type="button" onClick={() => setReveal(null)} className={`mt-2 px-3 ${panelBtn} py-1.5`}>
                          Close Solution
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Topic progress */}
                {liveSub && (
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-[6px] bg-[#1F1E1B] p-2">
                      <p className="text-[9px] uppercase text-[#7C786F]">Solved</p>
                      <p className="text-sm font-extrabold text-[#81B64C]">{liveSub.progress.completed}</p>
                    </div>
                    <div className="rounded-[6px] bg-[#1F1E1B] p-2">
                      <p className="text-[9px] uppercase text-[#7C786F]">Attempts</p>
                      <p className="text-sm font-extrabold text-[#F2F0EB]">{liveSub.progress.attempts}</p>
                    </div>
                    <div className="rounded-[6px] bg-[#1F1E1B] p-2">
                      <p className="text-[9px] uppercase text-[#7C786F]">Stars</p>
                      <p className="text-sm font-extrabold text-[#F7C631]">★ {liveSub.progress.stars}</p>
                    </div>
                  </div>
                )}

                {/* Instructions */}
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#7C786F]">Instructions</p>
                  <ol className="mt-1.5 space-y-1.5">
                    {drill.instructions.map((ins, i) => (
                      <li key={i} className="flex gap-2 text-xs leading-relaxed text-[#C9C5BC]">
                        <span className={`flex-none font-bold ${accent.text}`}>{i + 1}.</span>
                        <span>{ins}</span>
                      </li>
                    ))}
                  </ol>
                </div>

                {/* Move history */}
                <div className="overflow-hidden rounded-[8px] bg-[#1F1E1B]">
                  <div className="flex items-center justify-between px-3 py-2">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#7C786F]">Moves</p>
                    <span className="text-[10px] text-[#7C786F]">{a ? Math.ceil(a.moves.length / 2) : 0}</span>
                  </div>
                  <div ref={movesRef} className="eg-scroll max-h-[132px] overflow-y-auto pb-1 text-[13px]">
                    {!a || a.moves.length === 0 ? (
                      <p className="py-2 text-center text-xs text-[#5C5A55]">No moves yet.</p>
                    ) : (
                      <ol>
                        {Array.from({ length: Math.ceil(a.moves.length / 2) }).map((_, idx) => {
                          const w = a.moves[idx * 2];
                          const b = a.moves[idx * 2 + 1];
                          const lastPly = a.moves.length;
                          const cell = (m: typeof w | undefined) => (
                            <span className={`flex-1 truncate rounded-[4px] px-2 py-[2px] font-semibold ${
                              m && m.ply === lastPly ? "bg-[#4B4847] text-white" : "text-[#E9E7E2]"
                            }`}>{m?.san ?? ""}</span>
                          );
                          return (
                            <li key={idx} className={`flex items-center gap-1 px-2 py-[2px] ${idx % 2 ? "bg-[#262421]" : ""}`}>
                              <span className="w-7 flex-none font-mono text-xs text-[#7C786F]">{idx + 1}.</span>
                              {cell(w)}
                              {cell(b)}
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </div>
                </div>

                {/* Theory */}
                <details className="rounded-[8px] bg-[#1F1E1B] p-3">
                  <summary className="cursor-pointer text-[10px] font-bold uppercase tracking-wider text-[#7C786F]">
                    Theory · {activeCat?.title}
                  </summary>
                  <p className="mt-2 text-[11px] italic leading-relaxed text-[#A39F97]">{drill.theory}</p>
                </details>
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
