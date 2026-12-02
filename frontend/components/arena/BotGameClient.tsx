"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, type BotGame, type BotGameAnalysis, type BotMoveHistoryItem, ApiError } from "@/lib/bff";
import { uciOptions } from "@/lib/endgame";
import BotAvatar, { getDifficultyBadgeStyle } from "./BotAvatar";
import InteractiveBoard from "./InteractiveBoard";
import PromotionPicker, { type PromotionPiece } from "./PromotionPicker";
import "./zoom.css";
import BackButton from "@/components/nav/BackButton";

interface BotGameClientProps {
  gameId: string;
}

const PIECE_SYMBOLS: Record<string, string> = {
  P: "♙",
  N: "♘",
  B: "♗",
  R: "♖",
  Q: "♕",
  p: "♟",
  n: "♞",
  b: "♝",
  r: "♜",
  q: "♛",
};

function formatTime(seconds: number): string {
  if (seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

/* ---------- Inline icons for zoom controls (no extra dependencies) ---------- */

function Icon({ d, size = 15 }: { d: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {d.split("|").map((path, i) => (
        <path key={i} d={path} />
      ))}
    </svg>
  );
}

const ICON_EXPAND = "M4 9V4h5|M20 9V4h-5|M4 15v5h5|M20 15v5h-5";
const ICON_MINIMIZE = "M9 4v5H4|M15 4v5h5|M9 20v-5H4|M15 20v-5h5";
const ICON_RESTART = "M3 3v5h5|M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8";
const ICON_FLAG = "M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z|M4 22v-7";
const ICON_PANEL = "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z|M15 3v18";
const ICON_X = "M18 6 6 18|M6 6l12 12";
const ICON_PLUS = "M12 5v14|M5 12h14";
const ICON_SEARCH = "M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16z|M21 21l-4.35-4.35";

/* ---------- Shared panels (rendered identically in normal & zoom layouts) ---------- */

/** Board positions of the game, index 0 = start, i = after ply i (from the PGN). */
function buildPositions(pgn: string | undefined): { fen: string; last: [string, string] | null }[] {
  if (!pgn) return [];
  try {
    const c = new Chess();
    c.loadPgn(pgn);
    const hist = c.history({ verbose: true });
    if (hist.length === 0) return [{ fen: c.fen(), last: null }];
    const out: { fen: string; last: [string, string] | null }[] = [{ fen: hist[0].before, last: null }];
    for (const m of hist) out.push({ fen: m.after, last: [m.from, m.to] });
    return out;
  } catch {
    return [];
  }
}

/** Chess.com-style move list: numbered rows, clickable moves, current ply highlighted. */
function MoveHistoryList({
  moves,
  containerRef,
  className = "",
  selectedPly,
  onSelect,
}: {
  moves: BotMoveHistoryItem[];
  containerRef?: React.Ref<HTMLDivElement>;
  className?: string;
  /** Ply shown on the board (defaults to the last move). */
  selectedPly?: number;
  onSelect?: (ply: number) => void;
}) {
  const current = selectedPly ?? moves.length;
  const cell = (m: BotMoveHistoryItem | undefined) => {
    if (!m) return <span className="flex-1" />;
    const active = m.ply === current;
    return (
      <button
        type="button"
        disabled={!onSelect}
        onClick={() => onSelect?.(m.ply)}
        data-ply={m.ply}
        aria-current={active ? "step" : undefined}
        className={`flex-1 truncate rounded-[4px] px-2 py-[3px] text-left font-semibold transition-colors ${
          active ? "bg-[#4B4847] text-white" : "text-[#E9E7E2] enabled:hover:bg-[#3A3935]"
        }`}
      >
        {m.san}
      </button>
    );
  };
  return (
    <div ref={containerRef} className={`overflow-y-auto text-[13px] ${className}`}>
      {moves.length === 0 ? (
        <p className="py-8 text-center text-xs text-[#7C786F]">No moves yet — make the first move.</p>
      ) : (
        <ol>
          {Array.from({ length: Math.ceil(moves.length / 2) }).map((_, idx) => (
            <li
              key={idx}
              className={`flex items-center gap-1 px-2 py-[2px] ${idx % 2 === 0 ? "bg-transparent" : "bg-[#2B2926]"}`}
            >
              <span className="w-8 flex-none font-mono text-xs text-[#7C786F]">{idx + 1}.</span>
              {cell(moves[idx * 2])}
              {cell(moves[idx * 2 + 1])}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function CapturedRows({ game }: { game: BotGame }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-xs">
        <span className="text-[#A39F97]">Captured White:</span>
        <span className="font-chesspieces text-base tracking-widest text-[#E9E7E2]">
          {game.captured_white.length > 0
            ? game.captured_white.map((p) => PIECE_SYMBOLS[p] || p).join(" ")
            : "—"}
        </span>
      </div>
      <div className="flex items-center justify-between text-xs">
        <span className="text-[#A39F97]">Captured Black:</span>
        <span className="font-chesspieces text-base tracking-widest text-[#A39F97]">
          {game.captured_black.length > 0
            ? game.captured_black.map((p) => PIECE_SYMBOLS[p] || p).join(" ")
            : "—"}
        </span>
      </div>
    </div>
  );
}

/** Name / rating / colour / captured material / clock strip above or below the board. */
function PlayerStrip({
  avatar,
  name,
  meta,
  color,
  captured,
  advantage,
  clock,
  clockActive,
  children,
}: {
  avatar: React.ReactNode;
  name: string;
  meta: React.ReactNode;
  color: "white" | "black";
  /** Opponent pieces this side has captured (piece letters). */
  captured: string[];
  advantage: number;
  clock: string;
  clockActive: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex h-11 items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        {avatar}
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              aria-label={color === "white" ? "Plays White" : "Plays Black"}
              title={color === "white" ? "White" : "Black"}
              className={`h-3 w-3 flex-none rounded-[3px] border ${
                color === "white" ? "border-[#C9C5BC] bg-[#F2F0EB]" : "border-[#6E6A64] bg-[#2E2B28]"
              }`}
            />
            <span className="truncate text-sm font-bold text-[#F2F0EB]">{name}</span>
            <span className="hidden truncate text-xs text-[#A39F97] sm:inline">{meta}</span>
          </div>
          <div className="flex h-4 items-center gap-1 text-[#A39F97]">
            <span className="font-chesspieces truncate text-[13px] leading-none tracking-[-0.05em]">
              {captured.map((p) => PIECE_SYMBOLS[p] || p).join("")}
            </span>
            {advantage > 0 && <span className="text-[11px] font-semibold text-[#C9C5BC]">+{advantage}</span>}
          </div>
        </div>
      </div>
      <div className="flex flex-none items-center gap-2">
        {children}
        <span
          className={`min-w-[84px] rounded-[4px] px-3 py-1.5 text-right font-mono text-lg font-bold tabular-nums leading-none ${
            clockActive ? "bg-[#F2F0EB] text-[#1E1D1A]" : "bg-[#1A1917] text-[#7C786F]"
          }`}
        >
          {clock}
        </span>
      </div>
    </div>
  );
}

const ICON_FIRST = "M18 17l-5-5 5-5|M11 17l-5-5 5-5";
const ICON_PREV = "M15 18l-6-6 6-6";
const ICON_NEXT = "M9 18l6-6-6-6";
const ICON_LAST = "M6 17l5-5-5-5|M13 17l5-5-5-5";
const ICON_FLIP = "M7 4v16|M3 8l4-4 4 4|M17 20V4|M21 16l-4 4-4-4";
const ICON_GEAR =
  "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z|M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z";

/** First / previous / next / last navigation through the played moves. */
function MoveNav({ ply, total, onGo }: { ply: number; total: number; onGo: (ply: number) => void }) {
  const btn =
    "grid h-8 w-9 place-items-center rounded-[4px] bg-[#3A3935] text-[#C9C5BC] transition-colors hover:bg-[#4A4840] hover:text-white disabled:opacity-35 disabled:hover:bg-[#3A3935]";
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Move navigation">
      <button type="button" className={btn} onClick={() => onGo(0)} disabled={ply === 0} aria-label="First position" title="First position">
        <Icon d={ICON_FIRST} />
      </button>
      <button type="button" className={btn} onClick={() => onGo(ply - 1)} disabled={ply === 0} aria-label="Previous move" title="Previous move (←)">
        <Icon d={ICON_PREV} />
      </button>
      <button type="button" className={btn} onClick={() => onGo(ply + 1)} disabled={ply >= total} aria-label="Next move" title="Next move (→)">
        <Icon d={ICON_NEXT} />
      </button>
      <button type="button" className={btn} onClick={() => onGo(total)} disabled={ply >= total} aria-label="Latest position" title="Latest position">
        <Icon d={ICON_LAST} />
      </button>
    </div>
  );
}

function AnalysisCard({
  game,
  analysis,
  analyzing,
  analysisError,
  onAnalyze,
}: {
  game: BotGame;
  analysis: BotGameAnalysis | null;
  analyzing: boolean;
  analysisError: string | null;
  onAnalyze: () => void;
}) {
  return (
    <div className="rounded-[8px] border border-[#3A3935] bg-[#1F1E1B] p-4">
      <div className="flex items-center gap-3">
        <span className="text-2xl">
          {game.result === "win" ? "🏆" : game.result === "loss" ? "⚔️" : "🤝"}
        </span>
        <div>
          <h3 className="font-display text-base font-bold text-[#F2F0EB]">
            {game.result === "win" ? "Victory!" : game.result === "loss" ? "Game Over — Defeat" : "Draw"}
          </h3>
          <p className="text-xs capitalize text-[#A39F97]">{game.status.replace(/_/g, " ")}</p>
        </div>
      </div>

      {!analysis && (
        <div className="mt-4">
          <button
            type="button"
            disabled={analyzing}
            onClick={onAnalyze}
            className="inline-flex w-full items-center justify-center gap-2 rounded-[6px] bg-[#81B64C] py-2.5 text-sm font-bold text-[#141311] shadow-[0_3px_0_#5D8A32] transition hover:bg-[#8FC45A] disabled:opacity-60"
          >
            {analyzing ? (
              <>
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#141311] border-t-transparent" />
                Analyzing with Stockfish...
              </>
            ) : (
              <>
                <Icon d={ICON_SEARCH} size={14} /> Analyze My Game
              </>
            )}
          </button>
          {analysisError && <p className="mt-2 text-center text-xs text-[#FA8A7A]">{analysisError}</p>}
        </div>
      )}

      {analysis && (
        <div className="mt-4 space-y-3 border-t border-[#3A3935] pt-4">
          <div className="grid grid-cols-2 gap-2 text-center">
            <div className="rounded-[6px] bg-[#262421] p-2.5">
              <p className="text-[10px] font-bold uppercase text-[#7C786F]">Accuracy</p>
              <p className="text-lg font-extrabold text-[#81B64C]">{analysis.accuracy.toFixed(1)}%</p>
            </div>
            <div className="rounded-[6px] bg-[#262421] p-2.5">
              <p className="text-[10px] font-bold uppercase text-[#7C786F]">Performance</p>
              <p className="text-lg font-extrabold text-[#F7C631]">~{analysis.performance_rating || game.bot.rating}</p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5 text-center text-xs">
            <div className="rounded-[6px] bg-[#FA412D]/12 p-2">
              <p className="text-sm font-extrabold text-[#FA412D]">{analysis.blunders}</p>
              <p className="text-[10px] text-[#C9C5BC]">Blunders</p>
            </div>
            <div className="rounded-[6px] bg-[#FFA459]/12 p-2">
              <p className="text-sm font-extrabold text-[#FFA459]">{analysis.mistakes}</p>
              <p className="text-[10px] text-[#C9C5BC]">Mistakes</p>
            </div>
            <div className="rounded-[6px] bg-[#F7C631]/12 p-2">
              <p className="text-sm font-extrabold text-[#F7C631]">{analysis.inaccuracies}</p>
              <p className="text-[10px] text-[#C9C5BC]">Inaccuracies</p>
            </div>
          </div>

          <div className="space-y-1.5 text-xs">
            {analysis.best_move && (
              <div className="flex items-center justify-between text-[#C9C5BC]">
                <span className="text-[#A39F97]">Best move played:</span>
                <span className="font-bold text-[#81B64C]">{analysis.best_move}</span>
              </div>
            )}
            {analysis.worst_move && (
              <div className="flex items-center justify-between text-[#C9C5BC]">
                <span className="text-[#A39F97]">Biggest error:</span>
                <span className="font-bold text-[#FA412D]">{analysis.worst_move}</span>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2 pt-1">
            {game.linked_game_id && (
              <Link
                href={`/games/${game.linked_game_id}`}
                className="inline-flex items-center justify-center rounded-[6px] bg-[#3A3935] py-2 text-xs font-semibold text-[#E9E7E2] transition hover:bg-[#4A4840]"
              >
                Open Full Replay & Moves Analysis →
              </Link>
            )}
            <Link
              href="/training"
              className="inline-flex items-center justify-center rounded-[6px] bg-[#3A3935] py-2 text-xs font-semibold text-[#E9E7E2] transition hover:bg-[#4A4840]"
            >
              Practice Mistakes in Drills →
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export default function BotGameClient({ gameId }: BotGameClientProps) {
  const router = useRouter();
  const [game, setGame] = useState<BotGame | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isBotThinking, setIsBotThinking] = useState(false);

  // Clocks
  const [whiteTime, setWhiteTime] = useState<number>(600);
  const [blackTime, setBlackTime] = useState<number>(600);
  const [timerRunning, setTimerRunning] = useState<boolean>(false);

  // Resign modal state
  const [showResignModal, setShowResignModal] = useState(false);
  const [resigning, setResigning] = useState(false);

  // Pawn promotion awaiting the player's piece choice
  const [pendingPromotion, setPendingPromotion] = useState<{ from: string; to: string } | null>(null);

  // Board view: flip + move navigation (null = live position)
  const [flipped, setFlipped] = useState(false);
  const [viewPly, setViewPly] = useState<number | null>(null);
  const [showRestartModal, setShowRestartModal] = useState(false);
  const pgn = game?.pgn;
  const positions = useMemo(() => buildPositions(pgn), [pgn]);

  // Post game analysis state
  const [analysis, setAnalysis] = useState<BotGameAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  // Move history scroll refs (normal sidebar + zoom panel)
  const movesContainerRef = useRef<HTMLDivElement>(null);
  const zoomMovesRef = useRef<HTMLDivElement>(null);

  // Immersive zoom mode — presentation only, never touches game state
  const [zoomOpen, setZoomOpen] = useState(false);
  const [zoomClosing, setZoomClosing] = useState(false);
  const [zoomReturning, setZoomReturning] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const zoomTimerRef = useRef<number | null>(null);
  const returnTimerRef = useRef<number | null>(null);

  const openZoom = useCallback(() => {
    if (zoomTimerRef.current !== null) return;
    setPanelOpen(false);
    setZoomOpen(true);
  }, []);

  const closeZoom = useCallback(() => {
    if (zoomTimerRef.current !== null) return; // already animating out
    setZoomClosing(true);
    zoomTimerRef.current = window.setTimeout(() => {
      zoomTimerRef.current = null;
      setZoomOpen(false);
      setZoomClosing(false);
      setPanelOpen(false);
      setZoomReturning(true);
      returnTimerRef.current = window.setTimeout(() => {
        returnTimerRef.current = null;
        setZoomReturning(false);
      }, 280);
    }, 200);
  }, []);

  // Clear pending transition timers on unmount
  useEffect(
    () => () => {
      if (zoomTimerRef.current !== null) window.clearTimeout(zoomTimerRef.current);
      if (returnTimerRef.current !== null) window.clearTimeout(returnTimerRef.current);
    },
    []
  );

  // Lock page scroll while immersive mode is open
  useEffect(() => {
    if (!zoomOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [zoomOpen]);

  // Keyboard shortcuts: F toggles zoom, Escape closes panel / exits zoom
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      // The promotion picker owns the keyboard while it is open.
      if (pendingPromotion) return;
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && game && !zoomOpen && !showResignModal && !showRestartModal) {
        e.preventDefault();
        const total = game.moves.length;
        const left = e.key === "ArrowLeft";
        setViewPly((v) => {
          const cur = v ?? total;
          const next = left ? Math.max(0, cur - 1) : cur + 1;
          return next >= total ? null : next;
        });
        return;
      }
      if (e.key === "Escape") {
        if (showRestartModal) {
          setShowRestartModal(false);
          return;
        }
        if (showResignModal) {
          setShowResignModal(false);
          return;
        }
        if (!zoomOpen) return;
        if (panelOpen) setPanelOpen(false);
        else closeZoom();
        return;
      }
      if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (!game || loading) return;
        if (zoomOpen) closeZoom();
        else openZoom();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoomOpen, panelOpen, showResignModal, showRestartModal, pendingPromotion, game, loading, closeZoom, openZoom]);

  // Initial load
  useEffect(() => {
    let active = true;
    api<BotGame>(`bots/game/${gameId}`)
      .then((data) => {
        if (!active) return;
        setGame(data);
        setLoading(false);

        // Configure initial clocks based on time_control
        let initialSeconds = 600;
        if (data.time_control === "5+0") initialSeconds = 300;
        else if (data.time_control === "3+0") initialSeconds = 180;
        else if (data.time_control === "unlimited") initialSeconds = 0;

        setWhiteTime(initialSeconds);
        setBlackTime(initialSeconds);
        if (!data.is_game_over && data.time_control !== "unlimited") {
          setTimerRunning(true);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof ApiError ? err.message : "Failed to load game.");
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [gameId]);

  // Clock countdown ticker
  useEffect(() => {
    if (!timerRunning || !game || game.is_game_over || game.time_control === "unlimited") return;

    const interval = window.setInterval(() => {
      if (game.turn === "white") {
        setWhiteTime((prev) => Math.max(0, prev - 1));
      } else {
        setBlackTime((prev) => Math.max(0, prev - 1));
      }
    }, 1000);

    return () => window.clearInterval(interval);
  }, [timerRunning, game]);

  // Auto-scroll moves containers (normal sidebar + zoom panel)
  useEffect(() => {
    for (const ref of [movesContainerRef, zoomMovesRef]) {
      if (ref.current) {
        ref.current.scrollTop = ref.current.scrollHeight;
      }
    }
  }, [game?.moves, zoomOpen, panelOpen]);

  useEffect(() => {
    movesContainerRef.current?.querySelector('[aria-current="step"]')?.scrollIntoView({ block: "nearest" });
  }, [viewPly]);

  // Handle Player Move. A pawn reaching the last rank has four legal moves
  // (e7e8q/r/b/n) and no legal bare "e7e8", so promotions must wait for the
  // player's piece choice before anything is sent to the backend.
  function handleMakeMove(from: string, to: string) {
    if (!game || game.is_game_over || isBotThinking) return;
    const options = uciOptions(from, to, game.fen);
    if (options.length > 1) {
      setError(null);
      setPendingPromotion({ from, to });
      return;
    }
    void submitMove(options[0] ?? `${from}${to}`);
  }

  const cancelPromotion = useCallback(() => setPendingPromotion(null), []);

  function choosePromotion(piece: PromotionPiece) {
    if (!pendingPromotion) return;
    const { from, to } = pendingPromotion;
    setPendingPromotion(null);
    void submitMove(`${from}${to}${piece}`);
  }

  async function submitMove(moveUci: string) {
    if (!game || game.is_game_over || isBotThinking) return;

    setIsBotThinking(true);
    setError(null);

    try {
      const updated = await api<BotGame>(`bots/game/${game.id}/move`, {
        method: "POST",
        body: { move: moveUci },
      });
      setGame(updated);
      setViewPly(null);
      setIsBotThinking(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Move failed.");
      setIsBotThinking(false);
    }
  }

  // Handle Resign
  async function handleResign() {
    if (!game || game.is_game_over) return;
    setResigning(true);
    try {
      const updated = await api<BotGame>(`bots/game/${game.id}/resign`, {
        method: "POST",
      });
      setGame(updated);
      setShowResignModal(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Resign request failed.");
    } finally {
      setResigning(false);
    }
  }

  // Handle Restart
  async function handleRestart() {
    if (!game) return;
    setLoading(true);
    setError(null);
    setAnalysis(null);
    setPendingPromotion(null);
    try {
      const restarted = await api<BotGame>(`bots/game/${game.id}/restart`, {
        method: "POST",
      });
      setGame(restarted);
      setViewPly(null);
      setShowRestartModal(false);
      let initialSeconds = 600;
      if (restarted.time_control === "5+0") initialSeconds = 300;
      else if (restarted.time_control === "3+0") initialSeconds = 180;
      else if (restarted.time_control === "unlimited") initialSeconds = 0;

      setWhiteTime(initialSeconds);
      setBlackTime(initialSeconds);
      setTimerRunning(!restarted.is_game_over && restarted.time_control !== "unlimited");
      setLoading(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to restart game.");
      setLoading(false);
    }
  }

  // Run Post-Game Analysis
  async function handleAnalyzeGame() {
    if (!game) return;
    setAnalyzing(true);
    setAnalysisError(null);
    try {
      const result = await api<BotGameAnalysis>(`bots/game/${game.id}/analyze?depth=12`, {
        method: "POST",
      });
      setAnalysis(result);
      // Surface the results immediately when playing in immersive mode
      if (zoomOpen) setPanelOpen(true);
    } catch (err) {
      setAnalysisError(err instanceof ApiError ? err.message : "Analysis request failed.");
    } finally {
      setAnalyzing(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
          <p className="font-semibold text-slate-300">Loading Bot Arena match...</p>
        </div>
      </div>
    );
  }

  if (error && !game) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <div className="rounded-2xl border border-rose-500/40 bg-rose-950/40 p-6 text-center text-rose-300">
          <p className="font-bold text-lg">Unable to load game</p>
          <p className="mt-2 text-sm">{error}</p>
          <Link
            href="/bots"
            className="mt-4 inline-block rounded-xl bg-slate-800 px-4 py-2 font-semibold text-white hover:bg-slate-700"
          >
            Back to Bot Selection
          </Link>
        </div>
      </div>
    );
  }

  if (!game) return null;

  const playerIsWhite = game.player_color === "white";
  const botIsWhite = !playerIsWhite;
  const isPlayerTurn =
    (playerIsWhite && game.turn === "white") || (!playerIsWhite && game.turn === "black");
  const badgeStyle = getDifficultyBadgeStyle(game.bot.difficulty);

  const playerClock = playerIsWhite ? whiteTime : blackTime;
  const botClock = botIsWhite ? whiteTime : blackTime;

  // ---- board view (flip + history navigation; the live game is never changed)
  const orientation: "white" | "black" = flipped ? (playerIsWhite ? "black" : "white") : game.player_color;
  const topIsBot = orientation === game.player_color;
  const totalPlies = game.moves.length;
  const shownPly = viewPly == null || positions.length === 0 ? totalPlies : Math.min(viewPly, totalPlies);
  const live = shownPly === totalPlies;
  const shownPos = live ? undefined : positions[shownPly];
  const shownFen = shownPos?.fen ?? game.fen;
  const shownLast = shownPos ? shownPos.last : game.last_move;
  let shownCheck = game.is_check;
  let shownMate = game.is_checkmate;
  if (shownPos) {
    try {
      const c = new Chess(shownPos.fen);
      shownCheck = c.inCheck();
      shownMate = c.isCheckmate();
    } catch {
      /* keep live flags */
    }
  }
  const goToPly = (ply: number) => setViewPly(ply >= totalPlies ? null : Math.max(0, ply));
  const flipBoard = () => setFlipped((f) => !f);
  const fmtClock = (s: number) => (game.time_control === "unlimited" ? "∞" : formatTime(s));
  const iconBtn =
    "grid h-8 w-8 place-items-center rounded-[6px] bg-[#3A3935] text-[#C9C5BC] transition-colors hover:bg-[#4A4840] hover:text-white";

  const statusLabel = game.status.replace(/_/g, " ");
  const status = game.is_game_over
    ? game.result === "win"
      ? { text: `You won · ${statusLabel}`, cls: "bg-[#81B64C]/10 text-[#81B64C]", pulse: false }
      : game.result === "loss"
        ? { text: `${game.bot.name} won · ${statusLabel}`, cls: "bg-[#FA412D]/10 text-[#FA8A7A]", pulse: false }
        : { text: `Draw · ${statusLabel}`, cls: "bg-[#3A3935]/50 text-[#C9C5BC]", pulse: false }
    : isBotThinking
      ? { text: `${game.bot.name} is thinking…`, cls: "bg-[#F7C631]/10 text-[#F7C631]", pulse: true }
      : isPlayerTurn
        ? { text: game.is_check ? "Check! Your move" : "Your move", cls: "bg-[#81B64C]/10 text-[#81B64C]", pulse: true }
        : { text: `Waiting for ${game.bot.name}`, cls: "bg-[#3A3935]/50 text-[#C9C5BC]", pulse: true };

  const botStrip = (
    <PlayerStrip
      avatar={<BotAvatar id={game.bot.id} name={game.bot.name} size="sm" />}
      name={game.bot.name}
      meta={`(${game.bot.rating}) · ${game.bot.difficulty}`}
      color={botIsWhite ? "white" : "black"}
      captured={playerIsWhite ? game.captured_white : game.captured_black}
      advantage={-game.material_advantage}
      clock={fmtClock(botClock)}
      clockActive={!game.is_game_over && !isPlayerTurn}
    >
      {isBotThinking && (
        <span className="hidden items-center gap-1.5 text-xs font-bold text-[#F7C631] sm:inline-flex">
          <span className="h-1.5 w-1.5 animate-ping rounded-full bg-[#F7C631]" /> Thinking
        </span>
      )}
    </PlayerStrip>
  );
  const playerStrip = (
    <PlayerStrip
      avatar={
        <span className="grid h-9 w-9 flex-none place-items-center rounded-[6px] bg-[#3A3935] text-xs font-bold text-[#81B64C]">
          You
        </span>
      }
      name="You"
      meta={game.time_control === "unlimited" ? "Casual" : game.time_control || "10+0"}
      color={playerIsWhite ? "white" : "black"}
      captured={playerIsWhite ? game.captured_black : game.captured_white}
      advantage={game.material_advantage}
      clock={fmtClock(playerClock)}
      clockActive={!game.is_game_over && isPlayerTurn}
    />
  );

  return (
    <>
    <div
      className={`arena-shell mx-auto flex w-full flex-col gap-4 px-3 py-3 sm:px-4 lg:h-dvh lg:flex-row lg:items-stretch lg:justify-center lg:gap-5 lg:overflow-hidden lg:py-4 ${
        zoomOpen ? "bz-hidden" : zoomReturning ? "bz-return" : ""
      }`}
    >
      {/* Compact header on small screens (desktop shows it in the side panel) */}
      <div className="flex items-center justify-between gap-2 lg:hidden">
        <BackButton tone="dark" size="sm" fallbackHref="/bots" />
        <button type="button" onClick={openZoom} className={iconBtn} aria-label="Immersive view" title="Immersive view (F)">
          <Icon d={ICON_EXPAND} />
        </button>
      </div>

      {/* ============ LEFT: player strips + board ============ */}
      <section aria-label="Board" className="arena-board-col flex flex-none flex-col justify-center gap-1.5 lg:min-h-0">
        {topIsBot ? botStrip : playerStrip}
        <div className="relative">
          <InteractiveBoard
            fen={shownFen}
            orientation={orientation}
            playerColor={game.player_color}
            lastMove={shownLast}
            interactive={live && !game.is_game_over && !isBotThinking}
            isCheck={shownCheck}
            isCheckmate={shownMate}
            onMove={handleMakeMove}
          />
          {!live && (
            <button
              type="button"
              onClick={() => goToPly(totalPlies)}
              className="absolute bottom-3 left-1/2 z-30 -translate-x-1/2 rounded-full bg-[#262421]/95 px-4 py-1.5 text-xs font-bold text-[#F2F0EB] shadow-lg ring-1 ring-[#4A4840] transition hover:bg-[#3A3935]"
            >
              Viewing move {Math.ceil(shownPly / 2)} · Back to live game →
            </button>
          )}
        </div>
        {topIsBot ? playerStrip : botStrip}
        <div className="flex items-center justify-between gap-2 pt-1 lg:hidden">
          <MoveNav ply={shownPly} total={totalPlies} onGo={goToPly} />
          <button type="button" onClick={flipBoard} className={iconBtn} aria-label="Flip board" title="Flip board">
            <Icon d={ICON_FLIP} />
          </button>
        </div>
      </section>

      {/* ============ RIGHT: game panel ============ */}
      <aside
        aria-label="Game panel"
        className="arena-panel flex min-w-0 flex-col overflow-hidden rounded-[10px] border border-[#3A3935] bg-[#262421] lg:min-h-0"
      >
        {/* panel header (desktop) */}
        <div className="hidden items-center justify-between gap-2 border-b border-[#3A3935] px-3 py-2 lg:flex">
          <div className="flex min-w-0 items-center gap-2 text-xs text-[#A39F97]">
            <BackButton tone="dark" size="sm" fallbackHref="/bots" />
            <Link href="/bots" className="font-semibold transition hover:text-[#F2F0EB]">
              Bot Arena
            </Link>
          </div>
          <button type="button" onClick={openZoom} className={iconBtn} aria-label="Immersive view" title="Immersive view (F)">
            <Icon d={ICON_EXPAND} />
          </button>
        </div>

        {/* bot card */}
        <div className="flex gap-3 border-b border-[#3A3935] px-4 py-3">
          <BotAvatar id={game.bot.id} name={game.bot.name} size="md" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate font-display text-base font-extrabold text-[#F2F0EB]">{game.bot.name}</h1>
              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${badgeStyle.bg} ${badgeStyle.text} ${badgeStyle.border}`}>
                {game.bot.difficulty}
              </span>
            </div>
            <p className="text-xs text-[#A39F97]">
              ~{game.bot.rating} Elo · plays {botIsWhite ? "White" : "Black"} · {game.time_control === "unlimited" ? "No clock" : game.time_control || "10+0"}
            </p>
            <p className="mt-1 line-clamp-2 text-xs italic leading-relaxed text-[#7C786F]">&ldquo;{game.bot.description}&rdquo;</p>
          </div>
        </div>

        {/* game status */}
        <div role="status" aria-live="polite" className={`flex items-center gap-2 px-4 py-2.5 text-sm font-bold ${status.cls}`}>
          <span className={`h-2 w-2 flex-none rounded-full bg-current ${status.pulse ? "animate-pulse" : ""}`} />
          {status.text}
        </div>

        {/* move history */}
        <div className="flex items-center justify-between border-y border-[#3A3935] bg-[#21201D] px-4 py-2">
          <h2 className="text-[11px] font-bold uppercase tracking-wider text-[#A39F97]">Moves</h2>
          <span className="text-[11px] text-[#7C786F]">{Math.ceil(game.moves.length / 2)} moves</span>
        </div>
        <MoveHistoryList
          moves={game.moves}
          containerRef={movesContainerRef}
          selectedPly={shownPly}
          onSelect={goToPly}
          className="arena-scroll min-h-[140px] flex-1 py-1 max-lg:max-h-[260px]"
        />
        <div className="hidden items-center justify-between border-t border-[#3A3935] bg-[#21201D] px-3 py-2 lg:flex">
          <MoveNav ply={shownPly} total={totalPlies} onGo={goToPly} />
          <button type="button" onClick={flipBoard} className={iconBtn} aria-label="Flip board" title="Flip board">
            <Icon d={ICON_FLIP} />
          </button>
        </div>

        {error && (
          <p className="border-t border-[#FA412D]/30 bg-[#FA412D]/10 px-4 py-2 text-center text-xs font-semibold text-[#FA8A7A]">{error}</p>
        )}

        {/* actions + settings + post-game */}
        <div className="arena-scroll flex flex-none flex-col gap-3 overflow-y-auto border-t border-[#3A3935] p-3 lg:max-h-[48%]">
          <div className="grid grid-cols-2 gap-2">
            {!game.is_game_over ? (
              <>
                <button
                  type="button"
                  onClick={() => setShowResignModal(true)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#3A3935] py-2.5 text-xs font-bold text-[#E9E7E2] transition hover:bg-[#4A4840]"
                >
                  <Icon d={ICON_FLAG} size={14} /> Resign
                </button>
                <button
                  type="button"
                  onClick={() => (game.moves.length > 0 ? setShowRestartModal(true) : void handleRestart())}
                  className="inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#3A3935] py-2.5 text-xs font-bold text-[#E9E7E2] transition hover:bg-[#4A4840]"
                >
                  <Icon d={ICON_RESTART} size={14} /> Restart
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleRestart()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#3A3935] py-2.5 text-xs font-bold text-[#E9E7E2] transition hover:bg-[#4A4840]"
                >
                  <Icon d={ICON_RESTART} size={14} /> Rematch
                </button>
                <button
                  type="button"
                  onClick={() => router.push("/bots")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#81B64C] py-2.5 text-xs font-bold text-[#141311] shadow-[0_3px_0_#5D8A32] transition hover:bg-[#8FC45A]"
                >
                  <Icon d={ICON_PLUS} size={14} /> New Opponent
                </button>
              </>
            )}
          </div>

          <details className="group rounded-[8px] border border-[#3A3935] bg-[#1F1E1B]">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs font-bold text-[#C9C5BC] hover:text-[#F2F0EB]">
              <Icon d={ICON_GEAR} size={14} /> Game settings
              <span className="ml-auto text-[#7C786F] transition-transform group-open:rotate-180">▾</span>
            </summary>
            <div className="space-y-2 border-t border-[#3A3935] px-3 py-2.5 text-xs text-[#C9C5BC]">
              <div className="flex items-center justify-between gap-2">
                <span>Board orientation</span>
                <button type="button" onClick={flipBoard} className="rounded-[4px] bg-[#3A3935] px-2.5 py-1 font-semibold hover:bg-[#4A4840]">
                  {orientation === game.player_color ? "Your side" : "Bot's side"} · Flip
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>Immersive view</span>
                <button type="button" onClick={openZoom} className="rounded-[4px] bg-[#3A3935] px-2.5 py-1 font-semibold hover:bg-[#4A4840]">
                  Open <span className="bz-kbd ml-1">F</span>
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>Time control</span>
                <span className="font-semibold text-[#F2F0EB]">{game.time_control === "unlimited" ? "Unlimited" : game.time_control || "10+0"}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span>Opponent</span>
                <Link href="/bots" className="font-semibold text-[#81B64C] hover:underline">Change bot →</Link>
              </div>
            </div>
          </details>

          {game.is_game_over && (
            <AnalysisCard
              game={game}
              analysis={analysis}
              analyzing={analyzing}
              analysisError={analysisError}
              onAnalyze={handleAnalyzeGame}
            />
          )}
        </div>
      </aside>
    </div>

    {/* ============ Immersive Zoom Mode (presentation only) ============ */}
    {zoomOpen && (
      <div
        className={`bz-overlay ${zoomClosing ? "bz-closing" : ""} ${panelOpen ? "bz-panel-open" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={`Immersive chess mode — match vs ${game.bot.name}`}
      >
        {/* Top bar: bot identity, clock, panel & exit controls */}
        <header className="bz-top">
          <div className="flex min-w-0 items-center gap-3">
            <BotAvatar id={game.bot.id} name={game.bot.name} size="sm" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-bold text-white">{game.bot.name}</span>
                <span
                  className={`hidden sm:inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${badgeStyle.bg} ${badgeStyle.text} ${badgeStyle.border}`}
                >
                  {game.bot.difficulty}
                </span>
              </div>
              <div className="flex items-center gap-2 overflow-hidden whitespace-nowrap text-xs text-slate-400">
                <span>~{game.bot.rating} Elo</span>
                <span>•</span>
                <span className="capitalize">{botIsWhite ? "White" : "Black"}</span>
                <span className="hidden sm:inline">•</span>
                <span className="hidden sm:inline">{game.time_control || "10+0"}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isBotThinking && (
              <div className="hidden md:flex items-center gap-1.5 rounded-md border border-amber-500/20 bg-amber-500/10 px-2 py-1 text-xs font-bold text-amber-300">
                <span className="h-2 w-2 animate-ping rounded-full bg-amber-400" />
                Thinking...
              </div>
            )}
            <div
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-sm font-extrabold ${
                !isPlayerTurn && !game.is_game_over
                  ? "border-amber-500/50 bg-amber-950/30 text-amber-300 ring-2 ring-amber-500/30"
                  : "border-slate-800 bg-slate-900 text-slate-300"
              }`}
            >
              <span className="text-xs">⏱</span>
              {game.time_control === "unlimited" ? "∞" : formatTime(botClock)}
            </div>
            <button
              type="button"
              onClick={() => setPanelOpen((v) => !v)}
              className="bz-btn bz-btn-icon"
              aria-label={panelOpen ? "Hide match panel" : "Show match panel"}
              title={panelOpen ? "Hide match panel" : "Moves, captures & analysis"}
            >
              <Icon d={panelOpen ? ICON_X : ICON_PANEL} />
            </button>
            <button
              type="button"
              onClick={closeZoom}
              className="bz-btn bz-btn-exit"
              title="Exit immersive mode (Esc)"
            >
              <Icon d={ICON_MINIMIZE} />
              <span className="hidden sm:inline">Exit Zoom</span>
              <span className="bz-kbd hidden sm:inline-flex">Esc</span>
            </button>
          </div>
        </header>

        {/* Stage: the board is the hero, sized to the viewport by CSS */}
        <div className="bz-stage">
          <div className="bz-board-wrap">
            <InteractiveBoard
              fen={game.fen}
              orientation={game.player_color}
              lastMove={game.last_move}
              interactive={!game.is_game_over && !isBotThinking}
              isCheck={game.is_check}
              isCheckmate={game.is_checkmate}
              onMove={handleMakeMove}
              className="bz-board"
            />
          </div>

          {/* Scrim only renders below desktop, where the panel slides over the stage */}
          {panelOpen && (
            <div className="bz-scrim" onClick={() => setPanelOpen(false)} aria-hidden="true" />
          )}

          <aside className="bz-panel bz-scroll" aria-label="Match panel">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Match Panel
              </h3>
              <button
                type="button"
                onClick={() => setPanelOpen(false)}
                className="bz-btn bz-btn-icon"
                aria-label="Close panel"
              >
                <Icon d={ICON_X} size={13} />
              </button>
            </div>

            {/* Bot profile */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <div className="flex items-center gap-3">
                <BotAvatar id={game.bot.id} name={game.bot.name} size="md" />
                <div className="min-w-0">
                  <p className="truncate font-display text-sm font-bold text-white">
                    {game.bot.name}
                  </p>
                  <p className="text-xs text-slate-400">
                    ~{game.bot.rating} Elo • {game.bot.difficulty}
                  </p>
                </div>
              </div>
              <p className="mt-2 border-l-2 border-slate-700 pl-2.5 text-xs italic leading-relaxed text-slate-300">
                &ldquo;{game.bot.description}&rdquo;
              </p>
            </div>

            {/* Captured pieces */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <h4 className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Captured Pieces
              </h4>
              <div className="mt-2">
                <CapturedRows game={game} />
              </div>
            </div>

            {/* Move history */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <h4 className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Move History
                </h4>
                <span className="text-[10px] text-slate-400">
                  {Math.ceil(game.moves.length / 2)} moves
                </span>
              </div>
              <MoveHistoryList
                moves={game.moves}
                containerRef={zoomMovesRef}
                className="bz-scroll mt-2 max-h-[240px]"
              />
            </div>

            {/* Post-game summary & analysis */}
            {game.is_game_over && (
              <AnalysisCard
                game={game}
                analysis={analysis}
                analyzing={analyzing}
                analysisError={analysisError}
                onAnalyze={handleAnalyzeGame}
              />
            )}
          </aside>
        </div>

        {/* Bottom bar: player identity, clock, recent moves, game controls */}
        <footer className="bz-bottom">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 flex-none items-center justify-center rounded-xl border border-slate-700 bg-slate-800 text-sm font-bold text-sky-400">
              You
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-white">You</span>
                {game.is_game_over ? (
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                      game.result === "win"
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                        : game.result === "loss"
                        ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                        : "border-slate-600 bg-slate-800 text-slate-300"
                    }`}
                  >
                    {game.result === "win" ? "🏆 Victory" : game.result === "loss" ? "Defeat" : "Draw"}
                  </span>
                ) : isPlayerTurn ? (
                  <span className="hidden sm:flex items-center gap-1.5 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-2 py-1 text-xs font-bold text-emerald-400">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                    Your Turn
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <span className="capitalize">{playerIsWhite ? "White" : "Black"}</span>
                {game.material_advantage !== 0 && (
                  <span className="font-bold text-emerald-400">
                    {game.material_advantage > 0 ? `+${game.material_advantage}` : game.material_advantage}
                  </span>
                )}
              </div>
            </div>
            <div
              className={`flex flex-none items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-sm font-extrabold ${
                isPlayerTurn && !game.is_game_over
                  ? "border-emerald-500/50 bg-emerald-950/30 text-emerald-300 ring-2 ring-emerald-500/30"
                  : "border-slate-800 bg-slate-900 text-slate-300"
              }`}
            >
              <span className="text-xs">⏱</span>
              {game.time_control === "unlimited" ? "∞" : formatTime(playerClock)}
            </div>
          </div>

          {/* Recent moves strip */}
          <div className="hidden lg:flex min-w-0 items-center gap-1.5 overflow-hidden">
            {game.moves.slice(-6).map((m, i, arr) => (
              <span
                key={`${m.ply}-${m.san}`}
                className={`bz-move-chip ${i === arr.length - 1 ? "bz-move-chip-last" : ""}`}
              >
                <span className="text-slate-500">
                  {m.color === "white" ? `${m.move_number}.` : `${m.move_number}…`}
                </span>
                {m.san}
              </span>
            ))}
          </div>

          {/* Essential game controls */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRestart}
              className="bz-btn"
              title="Restart this match"
            >
              <Icon d={ICON_RESTART} />
              <span className="hidden sm:inline">Restart</span>
            </button>
            {!game.is_game_over ? (
              <button
                type="button"
                onClick={() => setShowResignModal(true)}
                className="bz-btn bz-btn-danger"
                title="Resign this game"
              >
                <Icon d={ICON_FLAG} />
                <span className="hidden sm:inline">Resign</span>
              </button>
            ) : (
              !analysis && (
                <button
                  type="button"
                  disabled={analyzing}
                  onClick={handleAnalyzeGame}
                  className="bz-btn bz-btn-primary"
                  title="Analyze this game with Stockfish"
                >
                  {analyzing ? (
                    <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  ) : (
                    <Icon d={ICON_SEARCH} />
                  )}
                  <span className="hidden sm:inline">{analyzing ? "Analyzing..." : "Analyze"}</span>
                </button>
              )
            )}
            <button
              type="button"
              onClick={() => router.push("/bots")}
              className="bz-btn bz-btn-primary"
              title="Choose a new opponent"
            >
              <Icon d={ICON_PLUS} />
              <span className="hidden sm:inline">New Game</span>
            </button>
          </div>
        </footer>

        {/* Transient move errors float above the bottom bar */}
        {error && <div className="bz-error">{error}</div>}
      </div>
    )}

    {/* Pawn promotion choice (above both normal and zoom layouts) */}
    {pendingPromotion && (
      <PromotionPicker
        color={game.player_color === "black" ? "black" : "white"}
        square={pendingPromotion.to}
        onSelect={choosePromotion}
        onCancel={cancelPromotion}
      />
    )}

    {/* Confirmation modals (above both normal and zoom layouts) */}
    {(showResignModal || showRestartModal) && (
      <div
        className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        onClick={() => {
          setShowResignModal(false);
          setShowRestartModal(false);
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          className="w-full max-w-sm rounded-[10px] border border-[#3A3935] bg-[#262421] p-6 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <h3 className="font-display text-lg font-bold text-[#F2F0EB]">
            {showResignModal ? "Resign game?" : "Restart this game?"}
          </h3>
          <p className="mt-2 text-sm text-[#C9C5BC]">
            {showResignModal
              ? `Are you sure you want to resign against ${game.bot.name}? This will count as a loss.`
              : `The current game against ${game.bot.name} will be discarded and a new one started with the same settings.`}
          </p>
          <div className="mt-6 flex justify-end gap-3">
            <button
              type="button"
              onClick={() => {
                setShowResignModal(false);
                setShowRestartModal(false);
              }}
              className="rounded-[6px] bg-[#3A3935] px-4 py-2 text-xs font-semibold text-[#E9E7E2] transition hover:bg-[#4A4840]"
            >
              Cancel
            </button>
            {showResignModal ? (
              <button
                type="button"
                disabled={resigning}
                onClick={handleResign}
                className="rounded-[6px] bg-[#D9443A] px-4 py-2 text-xs font-bold text-white transition hover:bg-[#E5534B] disabled:opacity-50"
              >
                {resigning ? "Resigning..." : "Yes, Resign"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRestart()}
                className="rounded-[6px] bg-[#81B64C] px-4 py-2 text-xs font-bold text-[#141311] transition hover:bg-[#8FC45A]"
              >
                Restart
              </button>
            )}
          </div>
        </div>
      </div>
    )}
    </>
  );
}
