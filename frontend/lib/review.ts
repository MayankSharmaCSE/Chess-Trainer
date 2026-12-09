import { Chess } from "chess.js";
import type { GameDetail, MoveAnalysis } from "@/lib/bff";

/** Game Review move taxonomy — colors/icons are original, values come from the engine. */
export const CLASS_ORDER = [
  "BRILLIANT",
  "GREAT",
  "BEST",
  "EXCELLENT",
  "GOOD",
  "INACCURACY",
  "MISTAKE",
  "MISS",
  "BLUNDER",
] as const;

export type MoveClass = (typeof CLASS_ORDER)[number];

export interface ClassMeta {
  label: string;
  icon: string;
  color: string; // hex used for badges, graph markers and board tints
}

export const CLASS_META: Record<string, ClassMeta> = {
  BRILLIANT: { label: "Brilliant", icon: "!!", color: "#26C2A3" },
  GREAT: { label: "Great", icon: "!", color: "#5CA8F0" },
  BEST: { label: "Best", icon: "★", color: "#81B64C" },
  EXCELLENT: { label: "Excellent", icon: "✓", color: "#95BB4A" },
  GOOD: { label: "Good", icon: "✓", color: "#97A68D" },
  INACCURACY: { label: "Inaccuracy", icon: "?!", color: "#F7C631" },
  MISTAKE: { label: "Mistake", icon: "?", color: "#FFA459" },
  MISS: { label: "Miss", icon: "✗", color: "#FA7445" },
  BLUNDER: { label: "Blunder", icon: "??", color: "#FA412D" },
};

export const NEGATIVE_CLASSES = new Set(["INACCURACY", "MISTAKE", "MISS", "BLUNDER"]);

export function classMeta(cls: string | null | undefined): ClassMeta | null {
  return cls ? CLASS_META[cls] ?? null : null;
}

/** Human eval text, White-POV. Mate 0 means checkmate already on the board. */
export function fmtEval(cp: number | null, mate: number | null): string {
  if (mate != null) {
    if (mate === 0) return "#";
    return `${mate > 0 ? "+" : "−"}M${Math.abs(mate)}`;
  }
  if (cp == null) return "—";
  return `${cp > 0 ? "+" : cp < 0 ? "−" : ""}${(Math.abs(cp) / 100).toFixed(1)}`;
}

/** Numeric White-POV value for bar/graph. Mates saturate; `hint` disambiguates mate-0. */
export function evalValue(cp: number | null, mate: number | null, hint = 1): number {
  if (mate != null) {
    if (mate === 0) return hint >= 0 ? 1000 : -1000;
    return mate > 0 ? 1000 : -1000;
  }
  return cp ?? 0;
}

/*
 * Accuracy — mirror of backend app/services/accuracy.py (keep in sync).
 * Win-probability model over White-POV evals clamped to ±CP_CEILING; never
 * averages raw cp_loss, which holds a 100_000 cp sentinel for mate swings.
 */
const CP_CEILING = 1000;
const WIN_K = 0.00368208;

/** White-POV clamped cp for the position reached after `positionIndex` plies. */
export function whiteCp(cp: number | null, mate: number | null, positionIndex: number): number {
  if (mate != null) {
    // mate 0 = checkmate on the board: the side to move (White on even index) is mated.
    if (mate === 0) return positionIndex % 2 === 0 ? -CP_CEILING : CP_CEILING;
    return mate > 0 ? CP_CEILING : -CP_CEILING;
  }
  return Math.max(-CP_CEILING, Math.min(CP_CEILING, cp ?? 0));
}

export function winPercent(whiteCpValue: number, k: number = WIN_K): number {
  const cp = Math.max(-CP_CEILING, Math.min(CP_CEILING, whiteCpValue));
  return 50 + 50 * (2 / (1 + Math.exp(-k * cp)) - 1);
}

/*
 * Accuracy models the user can pick on the review page.
 *  - "lichess": the published Lichess win-probability method (default).
 *  - "chesscom": a Chess.com-STYLE ESTIMATE. Chess.com's CAPS2 is private; these
 *    constants are a black-box fit to accuracies Chess.com published for real
 *    games. Mirror of the CC_* constants in backend app/services/accuracy.py.
 */
export type AccuracyModel = "lichess" | "chesscom";
export const ACCURACY_MODELS: { id: AccuracyModel; label: string; hint: string }[] = [
  {
    id: "lichess",
    label: "Lichess",
    hint: "Lichess's published win-probability method. Your worst blunders weigh heavily.",
  },
  {
    id: "chesscom",
    label: "Chess.com-style",
    hint: "Our estimate tuned to match Chess.com's accuracy scores. Not Chess.com's official number. Steady play counts more than single blunders.",
  },
];
const CC_WIN_K = 0.000824;
const CC_RATING_K = 0.0;
const CC_REF_RATING = 1200;
const CC_B = 0.2559;
const CC_C = 1.0459;
const CC_P = 0.3441;
const CC_ALPHA = 0.1387;

function ccWinK(rating: number | null): number {
  const r = rating ?? CC_REF_RATING;
  return CC_WIN_K * Math.exp((CC_RATING_K * (r - CC_REF_RATING)) / 400);
}

export function ccMoveAccuracy(winBefore: number, winAfter: number): number {
  const drop = winBefore - winAfter;
  if (drop <= 0) return 100;
  return Math.max(0, Math.min(100, 100 * Math.exp(-CC_B * drop ** CC_C)));
}

export function moveAccuracy(winBefore: number, winAfter: number): number {
  const drop = winBefore - winAfter;
  if (drop <= 0) return 100;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * drop) - 3.166924740191411 + 1;
  return Math.max(0, Math.min(100, raw));
}

export interface MoveScore {
  ply: number;
  white: boolean;
  accuracy: number;
  weight: number;
  lossCp: number;
  model: AccuracyModel;
  phase: "Opening" | "Middlegame" | "Endgame";
}

function stdev(xs: number[]): number {
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
}

/** Clamped std-dev of win% over the sliding window around each move. */
function volatility(wins: number[]): number[] {
  const n = wins.length - 1;
  const window = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const windows: number[][] = [];
  for (let i = 0; i < Math.max(0, Math.min(window, wins.length) - 2); i++) windows.push(wins.slice(0, window));
  for (let i = 0; i + window <= wins.length; i++) windows.push(wins.slice(i, i + window));
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Math.max(0.5, Math.min(12, stdev(windows[Math.min(i, windows.length - 1)]))));
  return out;
}

/** Per-move accuracy/weight/clamped loss from stored analysis rows (null if plies are not contiguous). */
export function scoreMoves(
  moves: MoveAnalysis[],
  model: AccuracyModel = "lichess",
  ratings: [number | null, number | null] = [null, null]
): MoveScore[] {
  const ordered = [...moves].sort((a, b) => a.ply - b.ply);
  if (!ordered.length || ordered.some((m, i) => m.ply !== i + 1)) return [];
  const cps = [whiteCp(ordered[0].eval_before_cp, ordered[0].mate_before, 0)];
  for (const m of ordered) cps.push(whiteCp(m.eval_after_cp, m.mate_after, m.ply));
  const n = cps.length - 1;
  // The Chess.com-style curve depends on the mover's rating, so each side gets its own win% series.
  const winsW = cps.map((c) => (model === "lichess" ? winPercent(c) : winPercent(c, ccWinK(ratings[0]))));
  const winsB = model === "lichess" ? winsW : cps.map((c) => winPercent(c, ccWinK(ratings[1])));
  const volW = volatility(winsW);
  const volB = model === "lichess" ? volW : volatility(winsB);
  const out: MoveScore[] = [];
  for (let i = 0; i < n; i++) {
    const white = i % 2 === 0;
    const wins = white ? winsW : winsB;
    const before = white ? wins[i] : 100 - wins[i];
    const after = white ? wins[i + 1] : 100 - wins[i + 1];
    const vol = (white ? volW : volB)[i];
    const loss = white ? cps[i] - cps[i + 1] : cps[i + 1] - cps[i];
    // The engine's own move scores 100 in either model: a drop is search
    // noise between two separate searches, not an error by the player.
    const m = ordered[i];
    const best = !!m.best_uci && m.best_uci === m.played_uci;
    const acc = model === "lichess" ? moveAccuracy(before, after) : ccMoveAccuracy(before, after);
    out.push({
      ply: i + 1,
      white,
      accuracy: best ? 100 : acc,
      weight: model === "lichess" ? vol : vol ** CC_ALPHA,
      lossCp: best ? 0 : Math.max(0, loss),
      model,
      phase: movePhase(m),
    });
  }
  return out;
}

/**
 * Player accuracy, using the model the moves were scored with:
 *  - lichess: (volatility-weighted mean + harmonic mean) / 2
 *  - chesscom: weighted power mean with exponent CC_P
 */
export function aggregateAccuracy(scores: MoveScore[]): number | null {
  if (!scores.length) return null;
  const tw = scores.reduce((s, m) => s + m.weight, 0);
  if (scores[0].model === "chesscom") {
    const pm = (scores.reduce((s, m) => s + m.weight * Math.max(1, m.accuracy) ** CC_P, 0) / tw) ** (1 / CC_P);
    return Math.round(pm * 10) / 10;
  }
  const weighted = scores.reduce((s, m) => s + m.accuracy * m.weight, 0) / tw;
  const harmonic = scores.length / scores.reduce((s, m) => s + 1 / Math.max(1, m.accuracy), 0);
  return Math.round(((weighted + harmonic) / 2) * 10) / 10;
}

function acplOf(scores: MoveScore[]): number | null {
  return scores.length ? Math.round((scores.reduce((s, m) => s + m.lossCp, 0) / scores.length) * 10) / 10 : null;
}

/** Stored board-based phase; ply cut-offs only for analyses saved before it existed. */
export function movePhase(m: MoveAnalysis): "Opening" | "Middlegame" | "Endgame" {
  return m.phase ?? phaseForPly(m.ply);
}

/** Legacy ply cut-offs (match the backend weakness map, weaknesses.phase_for_ply). */
export function phaseForPly(ply: number): "Opening" | "Middlegame" | "Endgame" {
  if (ply <= 20) return "Opening";
  if (ply <= 60) return "Middlegame";
  return "Endgame";
}

export interface ReplayData {
  fens: string[]; // index = ply (0 = start)
  last: ([string, string] | null)[];
  sans: string[]; // index = ply - 1
  ucis: string[];
  /** Last known clock per side at each position (from PGN [%clk] comments). */
  clocks: { w: string | null; b: string | null }[];
}

export function buildReplay(pgn: string): ReplayData | null {
  try {
    const c = new Chess();
    c.loadPgn(pgn);
    const hist = c.history({ verbose: true });
    // Clock comments are keyed by the FEN they follow.
    const clockByFen = new Map<string, string>();
    for (const { fen, comment } of c.getComments()) {
      const m = /\[%clk\s+([^\]]+)\]/.exec(comment ?? "");
      if (m) clockByFen.set(fen, m[1].trim());
    }
    const walk = new Chess();
    const fens = [walk.fen()];
    const last: ([string, string] | null)[] = [null];
    const clocks: { w: string | null; b: string | null }[] = [{ w: null, b: null }];
    for (const m of hist) {
      walk.move({ from: m.from, to: m.to, promotion: m.promotion ?? "q" });
      fens.push(walk.fen());
      last.push([m.from, m.to]);
      const prev = clocks[clocks.length - 1];
      const clk = clockByFen.get(walk.fen()) ?? null;
      clocks.push({
        w: m.color === "w" ? clk ?? prev.w : prev.w,
        b: m.color === "b" ? clk ?? prev.b : prev.b,
      });
    }
    return { fens, last, sans: hist.map((m) => m.san), ucis: hist.map((m) => m.from + m.to + (m.promotion ?? "")), clocks };
  } catch {
    return null;
  }
}

export interface PhaseStats {
  phase: "Opening" | "Middlegame" | "Endgame";
  moves: number;
  accuracy: number | null;
}

export interface SideStats {
  moves: number;
  accuracy: number | null;
  meanLoss: number | null;
  counts: Record<string, number>;
  phases: PhaseStats[];
  /** Heuristic performance estimate from accuracy vs the opponent's rating. */
  estRating: number | null;
}

export interface ReviewStats {
  white: SideStats;
  black: SideStats;
}

function sideStats(moves: MoveAnalysis[], scores: MoveScore[], opponentRating: number | null): SideStats {
  const counts: Record<string, number> = {};
  for (const cls of CLASS_ORDER) counts[cls] = 0;
  for (const m of moves) if (m.classification) counts[m.classification] = (counts[m.classification] ?? 0) + 1;
  const accuracy = aggregateAccuracy(scores);
  const meanLoss = acplOf(scores);
  const phases: PhaseStats[] = (["Opening", "Middlegame", "Endgame"] as const).map((phase) => {
    const ps = scores.filter((s) => s.phase === phase);
    return { phase, moves: moves.filter((m) => movePhase(m) === phase).length, accuracy: aggregateAccuracy(ps) };
  });
  const estRating =
    accuracy != null && opponentRating != null
      ? Math.max(100, Math.min(3500, Math.round(opponentRating + (accuracy - 50) * 8)))
      : null;
  return { moves: moves.length, accuracy, meanLoss, counts, phases, estRating };
}

export function buildStats(moves: MoveAnalysis[], game: GameDetail, model: AccuracyModel = "lichess"): ReviewStats {
  // White moves on odd plies, Black on even plies.
  const white = moves.filter((m) => m.ply % 2 === 1);
  const black = moves.filter((m) => m.ply % 2 === 0);
  const scores = scoreMoves(moves, model, [game.white_rating, game.black_rating]);
  return {
    white: sideStats(white, scores.filter((s) => s.white), game.black_rating),
    black: sideStats(black, scores.filter((s) => !s.white), game.white_rating),
  };
}

export interface GraphPoint {
  ply: number;
  value: number; // clamped White-POV numeric value used for the y position
  cls: string | null;
  /** SAN of the move that produced this position; null for the start position. */
  san: string | null;
  /** Exact Stockfish centipawn eval after the move (null on mate scores). */
  cp: number | null;
  /** Exact mate distance after the move (null for ordinary evals). */
  mate: number | null;
}

export function buildGraphPoints(moves: MoveAnalysis[]): GraphPoint[] {
  const pts: GraphPoint[] = moves.map((m) => {
    const hint = m.mate_before != null ? m.mate_before : m.eval_before_cp ?? 1;
    const raw = evalValue(m.eval_after_cp, m.mate_after, hint);
    return {
      ply: m.ply,
      value: Math.max(-1000, Math.min(1000, raw)),
      cls: m.classification,
      san: m.played_san,
      cp: m.eval_after_cp,
      mate: m.mate_after,
    };
  });
  // Anchor the curve at move 0 with the engine's eval of the start position.
  const first = moves[0];
  if (first && (first.eval_before_cp != null || first.mate_before != null)) {
    const hint = first.mate_before != null ? first.mate_before : first.eval_before_cp ?? 1;
    const raw = evalValue(first.eval_before_cp, first.mate_before, hint);
    pts.unshift({
      ply: 0,
      value: Math.max(-1000, Math.min(1000, raw)),
      cls: null,
      san: null,
      cp: first.eval_before_cp,
      mate: first.mate_before,
    });
  }
  return pts;
}

export type ReviewFilter = "all" | "blunders" | "mistakes" | "inaccuracies" | "best";

export const REVIEW_FILTERS: { id: ReviewFilter; label: string }[] = [
  { id: "all", label: "All moves" },
  { id: "blunders", label: "Blunders" },
  { id: "mistakes", label: "Mistakes" },
  { id: "inaccuracies", label: "Inaccuracies" },
  { id: "best", label: "Best" },
];

export function matchesFilter(cls: string | null | undefined, filter: ReviewFilter): boolean {
  if (filter === "all") return true;
  if (!cls) return false;
  if (filter === "blunders") return cls === "BLUNDER";
  if (filter === "mistakes") return cls === "MISTAKE" || cls === "MISS";
  if (filter === "inaccuracies") return cls === "INACCURACY";
  return cls === "BEST" || cls === "BRILLIANT" || cls === "GREAT";
}

const START_COUNTS: Record<string, number> = { p: 8, n: 2, b: 2, r: 2, q: 1, k: 1 };
const CAPTURE_GLYPH: Record<string, string> = { p: "♟", n: "♞", b: "♝", r: "♜", q: "♛" };
const PIECE_VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

export interface CapturedInfo {
  /** Pieces White captured (missing Black pieces), glyphs sorted by value. */
  byWhite: string[];
  byBlack: string[];
  /** Material lead in pawns, positive = White ahead. */
  advantage: number;
}

export function capturedFromFen(fen: string): CapturedInfo {
  try {
    const board = new Chess(fen).board();
    const count: Record<"w" | "b", Record<string, number>> = { w: {}, b: {} };
    for (const row of board) for (const cell of row) if (cell) count[cell.color][cell.type] = (count[cell.color][cell.type] ?? 0) + 1;
    const missing = (color: "w" | "b") =>
      Object.entries(START_COUNTS)
        .flatMap(([type, n]) => Array(Math.max(0, n - (count[color][type] ?? 0))).fill(type) as string[])
        .sort((a, b) => PIECE_VALUE[a] - PIECE_VALUE[b]);
    const missingBlack = missing("b"); // captured by White
    const missingWhite = missing("w");
    const sum = (types: string[]) => types.reduce((s, t) => s + PIECE_VALUE[t], 0);
    return {
      byWhite: missingBlack.map((t) => CAPTURE_GLYPH[t]),
      byBlack: missingWhite.map((t) => CAPTURE_GLYPH[t]),
      advantage: sum(missingBlack) - sum(missingWhite),
    };
  } catch {
    return { byWhite: [], byBlack: [], advantage: 0 };
  }
}