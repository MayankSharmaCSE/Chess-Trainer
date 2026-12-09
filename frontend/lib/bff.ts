export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Same-origin call to the backend via app/api/bff proxy (session cookie attached). */
export async function api<T>(
  path: string,
  opts?: { method?: string; body?: unknown; signal?: AbortSignal }
): Promise<T> {
  const res = await fetch(`/api/bff/${path}`, {
    method: opts?.method ?? "GET",
    headers: { "Content-Type": "application/json" },
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    cache: "no-store",
    signal: opts?.signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.detail ?? data?.error ?? `Request failed (${res.status}).`
    );
  }
  return data as T;
}

export interface ConnectedAccount {
  id: number;
  platform: string;
  username: string;
  status: string;
  game_count: number;
  last_synced_at: string | null;
  created_at: string;
}

export interface GameSummary {
  id: number;
  platform: string;
  account_id?: number | null;
  url: string | null;
  white_username: string | null;
  black_username: string | null;
  white_rating: number | null;
  black_rating: number | null;
  user_color: string | null;
  user_result: string | null;
  opponent: string | null;
  time_control: string | null;
  rated: boolean | null;
  opening_name: string | null;
  played_at: string | null;
  /** Library extras from GET /games (computed server-side; never triggers analysis). */
  time_class?: "bullet" | "blitz" | "rapid" | "classical" | "daily" | null;
  move_count?: number | null;
  analysis_status?: "pending" | "done" | "failed" | null;
  accuracy?: number | null;
  blunders?: number | null;
  mistakes?: number | null;
  inaccuracies?: number | null;
}

export interface GamesPage {
  games: GameSummary[];
  total: number;
  /** Distinct opening names in scope, for the opening filter. */
  openings?: string[];
}

export interface GameDetail extends GameSummary {
  pgn: string;
}

export function platformLabel(p: string) {
  if (p === "lichess") return "Lichess";
  if (p === "upload") return "Manual PGN upload";
  if (p === "bot") return "AI Bot Arena";
  return "Chess.com";
}

/** POST /accounts/{id}/sync */
export interface SyncOut {
  imported: number;
  skipped: number;
  total: number;
  last_synced_at: string | null;
  status: "synced" | "up_to_date" | "no_games" | "failed";
  failed?: number;
  relinked?: number;
  /** Fetched games the connected username did not play — never stored. */
  rejected?: number;
}

/** POST /uploads/parse — one game found in an uploaded PGN file. */
export interface ParsedPgnGame {
  index: number;
  white: string | null;
  black: string | null;
  white_elo: number | null;
  black_elo: number | null;
  result: string | null;
  event: string | null;
  date: string | null;
  eco: string | null;
  opening: string | null;
  time_control: string | null;
  move_count: number;
  valid: boolean;
  error: string | null;
}

/** A manually uploaded game kept temporarily for analysis (never in My Games). */
export interface UploadedGame {
  id: number;
  white: string | null;
  black: string | null;
  result: string | null;
  opening: string | null;
  perspective: "white" | "black" | null;
  move_count: number | null;
  analysis_status: "pending" | "done" | "failed" | null;
  created_at: string;
  expires_at: string;
}

export function resultLabel(r: string | null) {
  return r === "win" ? "WIN" : r === "loss" ? "LOSS" : r === "draw" ? "DRAW" : "—";
}

export interface PhaseBucket {
  phase: string; // Opening | Middlegame | Endgame
  blunder: number;
  mistake: number;
  inaccuracy: number;
  total: number;
}

export interface OpeningStat {
  opening: string;
  games: number;
  flags: number;
}

export interface EvidenceGame {
  id: number;
  opponent: string | null;
  played_at: string | null;
  user_result: string | null;
  flags: number;
}

export interface AnalyzedGame {
  id: number;
  opponent: string | null;
  played_at: string | null;
  user_result: string | null;
  opening_name: string | null;
}

export interface WeaknessReport {
  games_analyzed: number;
  user_moves_analyzed: number;
  blunders: number;
  mistakes: number;
  inaccuracies: number;
  phases: PhaseBucket[];
  top_openings: OpeningStat[];
  sample_games: EvidenceGame[];
  insufficient_data: boolean;
}

export interface MoveAnalysis {
  ply: number;
  played_san: string;
  played_uci: string;
  best_san: string | null;
  best_uci: string | null;
  pv_sans: string[] | null;
  eval_before_cp: number | null;
  mate_before: number | null;
  eval_after_cp: number | null;
  mate_after: number | null;
  cp_loss: number;
  /** Mover-POV expected points lost (0..1) — what the classification is based on. */
  ep_loss?: number | null;
  /** Search depth reached for the position before the move. */
  depth?: number | null;
  /** Board-based game phase of the move (backend services/phases). */
  phase?: "Opening" | "Middlegame" | "Endgame" | null;
  /** Brilliant detector checklist (backend services/brilliant.py), set when the move offered material. */
  brilliant?: {
    brilliant: boolean;
    tier: string;
    rating: number | null;
    summary: string;
    /** Reasons it IS Brilliant (empty when it is not). */
    why?: string[];
    /** Opponent takes the offer, player replies: is the player still down material? */
    accepted_line?: { capture: string; reply: string | null; deficit: number } | null;
    checks: { name: string; passed: boolean; detail: string }[];
    sacrifice: { square: string; piece: string; net_cp: number; kind: string; takers: string[] } | null;
    compensation: { accepted: boolean | null; line: string[]; kind: string } | null;
  } | null;
  classification: string | null;
  is_user_move: boolean;
}

export interface AnalysisOut {
  status: string; // pending | done | failed
  engine_name: string | null;
  engine_version: string | null;
  depth: number | null;
  blunder_count: number;
  mistake_count: number;
  inaccuracy_count: number;
  error: string | null;
  completed_at: string | null;
  /** Bumped on every fresh run; stale responses carry an older version. */
  version: number;
  /** queued | loading_pgn | initializing | analyzing | saving | done | failed */
  progress_stage: string;
  progress_ply: number;
  total_plies: number;
  moves: MoveAnalysis[];
}

/** Structured AI coach sections (LLM prose grounded in Stockfish evidence). */
export interface CoachSections {
  what_happened: string;
  why: string;
  opponent_next: string;
  better_move: string;
  lesson: string;
}

export interface MoveExplanation {
  ply: number;
  played_san: string;
  classification: string | null;
  explanation: string;
  source: string; // llm | rules-v1
  best_san: string | null;
  pv_sans: string[] | null;
  coach: CoachSections | null;
  ai_available: boolean;
  ai_error: string | null;
}

export interface SummarySections {
  overall: string;
  biggest_mistake_white: string;
  biggest_mistake_black: string;
  best_tactic: string;
  critical_moment: string;
  opening: string;
  middlegame: string;
  endgame: string;
  lessons: string[];
  improvements: string;
}

export interface MomentRef {
  ply: number;
  san: string;
  cp_loss?: number;
  classification?: string | null;
}

export interface SummaryHighlights {
  white_worst: MomentRef | null;
  black_worst: MomentRef | null;
  critical: MomentRef | null;
  best_tactic: MomentRef | null;
  accuracy: { white: number | null; black: number | null };
  acpl: { white: number | null; black: number | null };
  phases: Record<string, { white_accuracy: number | null; black_accuracy: number | null; white_moves: number; black_moves: number }>;
}

/** AI post-game summary (named AiGameSummary: GameSummary is the library item). */
export interface AiGameSummary {
  game_id: number;
  analysis_version: number;
  source: string; // llm | rules-v1
  ai_available: boolean;
  ai_error: string | null;
  sections: SummarySections;
  highlights: SummaryHighlights;
}

export interface Drill {
  id: number;
  game_id: number;
  fen_before: string;
  classification: string;
  phase: string;
  opening: string | null;
  played_san: string;
  best_san: string | null;
  pv_sans: string[] | null;
  solved: boolean;
  has_coaching?: boolean; // a hint is already cached server-side
}

export interface AttemptResult {
  correct: boolean;
  played_san: string | null;
  best_san: string | null;
  solved: boolean;
  equivalent: boolean;
}

export interface DrillCoaching {
  level: string;
  text: string;
  source: string;
}

export interface TrainingStats {
  total_drills: number;
  solved: number;
  unsolved: number;
  attempts: number;
  correct_attempts: number;
}

export interface ProgressGamePoint {
  game_id: number;
  played_at: string | null;
  user_result: string | null;
  user_rating: number | null;
  opponent: string | null;
  opening: string | null;
  blunders: number;
  mistakes: number;
  inaccuracies: number;
  user_moves: number;
  accuracy: number | null;
}

export interface ProgressReport {
  games_analyzed: number;
  points: ProgressGamePoint[];
  rating_trend: { played_at: string | null; rating: number }[];
  avg_blunders_per_game: number;
  avg_mistakes_per_game: number;
  avg_inaccuracies_per_game: number;
  overall_accuracy: number | null;
  phases: { phase: string; blunders: number; mistakes: number; inaccuracies: number; total: number }[];
  training: { day: string; attempts: number; correct: number }[];
  training_accuracy: number | null;
  training_completion_rate: number | null;
  insufficient_data: boolean;
}

export interface Bot {
  id: string;
  name: string;
  rating: number;
  skill_level: number;
  difficulty: string;
  description: string;
  avatar: string | null;
  depth: number;
}

export interface BotMoveHistoryItem {
  move_number: number;
  ply: number;
  san: string;
  uci: string;
  color: "white" | "black";
}

export interface BotGame {
  id: number;
  user_id: number;
  bot_id: string;
  bot: Bot;
  player_color: "white" | "black";
  result: "win" | "loss" | "draw" | "in_progress";
  status: string;
  pgn: string;
  fen: string;
  total_moves: number;
  time_control: string | null;
  moves: BotMoveHistoryItem[];
  captured_white: string[];
  captured_black: string[];
  material_advantage: number;
  turn: "white" | "black";
  is_check: boolean;
  is_checkmate: boolean;
  is_game_over: boolean;
  last_move: [string, string] | null;
  ai_move: string | null;
  started_at: string;
  completed_at: string | null;
  linked_game_id: number | null;
}

export interface BotGameAnalysis {
  game_id: number;
  linked_game_id: number | null;
  result: string;
  player_color: string;
  accuracy: number;
  performance_rating: number | null;
  blunders: number;
  mistakes: number;
  inaccuracies: number;
  best_move: string | null;
  worst_move: string | null;
  moves: MoveAnalysis[];
}

/* ---------------- Detailed Summary (analysis page) ----------------------- */

/** One engine-ranked candidate move (real Stockfish MultiPV output). */
export interface DetailedCandidate {
  rank: number;
  uci: string | null;
  san: string | null;
  cp: number | null;
  mate: number | null;
  pv_sans: string[];
}

/** Move-by-move row of the detailed summary. */
export interface DetailedMove {
  ply: number;
  move_no: number;
  side: string; // White | Black
  san: string;
  classification: string | null;
  eval_before: string;
  eval_after: string;
  cp_loss: number;
  phase: string;
  optimal: boolean;
  best_san: string | null;
  pv_sans: string[] | null;
  explanation: string;
  coach: CoachSections | null;
  source: string; // llm | rules-v1
  forced: boolean;
}

/** Critical-position analysis card (Modules 2+3). */
export interface DetailedCritical {
  ply: number;
  move_no: number;
  side: string;
  san: string;
  classification: string | null;
  reasons: string[];
  eval_before: string;
  eval_after: string;
  swing: number;
  fen: string;
  best_san: string | null;
  candidates: DetailedCandidate[] | null;
  candidates_error: string | null;
  forced: boolean;
  engine_depth: number;
  source: string;
  why_matters: string;
  best_continuation: string | null;
  comparison: string | null;
}

export interface DetailedTurningPoint {
  ply: number;
  san: string;
  side: string;
  swing: number;
  classification: string | null;
  headline: string;
}

export interface DetailedData {
  moves: DetailedMove[];
  critical: DetailedCritical[];
  overview: {
    result: string | null;
    opening: string | null;
    total_plies: number;
    accuracy: { white: number | null; black: number | null };
    acpl: { white: number | null; black: number | null };
    phases: SummaryHighlights["phases"];
    turning_points: DetailedTurningPoint[];
    summary_sections: SummarySections;
    summary_source: string;
  };
  meta: {
    llm_moves: number;
    llm_available: boolean;
    engine_depth: number | null;
    candidate_depth: number | null;
    generated_at: string;
    critical_count: number;
    complete: boolean;
  };
}

export interface DetailedOut {
  game_id: number;
  analysis_version: number;
  status: string; // pending | building | done | partial | failed
  progress_stage: string;
  progress_ply: number;
  total_plies: number;
  error: string | null;
  // Wire payload is a loose dict: while status is pending/building (or after
  // an interrupted build) it holds ONLY the finished sections, e.g.
  // {moves, meta} without overview/critical. Never read it directly — run it
  // through normalizeDetailed() in lib/detailed.ts first.
  data: unknown;
  created_at: string | null;
  completed_at: string | null;
}

/** Live MultiPV answer for any (variation) position — engine cache-backed. */
export interface PositionEval {
  fen: string;
  depth: number;
  multipv: number;
  cached: boolean;
  game_over: boolean;
  result_note: string | null;
  evaluation: { cp: number | null; mate: number | null; side?: string } | null;
  candidates: DetailedCandidate[];
}

export const startDetailed = (gameId: string, force = false) =>
  api<DetailedOut>(`games/${gameId}/detailed${force ? "?force=true" : ""}`, { method: "POST" });

export const getDetailed = (gameId: string) =>
  api<DetailedOut>(`games/${gameId}/detailed`);

/**
 * Stockfish MultiPV for any position. `channel` (one per open analysis board)
 * lets the server cancel this board's previous, now-outdated search: a
 * superseded request answers 409 (ApiError.status), which callers ignore.
 */
export const evaluateFen = (
  fen: string,
  depth = 12,
  multipv = 3,
  opts?: { channel?: string; signal?: AbortSignal },
) =>
  api<PositionEval>("engine/evaluate", {
    method: "POST",
    body: { fen, depth, multipv, ...(opts?.channel ? { channel: opts.channel } : {}) },
    signal: opts?.signal,
  });

/** Grounded per-position AI explanation (cached server-side per FEN+config). */
export interface PositionExplanation {
  cached: boolean;
  source: string; // "llm" | "rules-v1"
  importance: string;
  best_move: string;
  alternatives: string;
  threats: string;
  plan: string;
  opponent_reply: string;
}

export const explainPosition = (fen: string, depth = 12, multipv = 3) =>
  api<PositionExplanation>("engine/explain", { method: "POST", body: { fen, depth, multipv } });

