import { Chess } from "chess.js";
import { api } from "./bff";

/* ----------------------------- API types ----------------------------- */

export interface OpeningBrief {
  id: number;
  eco: string;
  name: string;
  family: string;
  family_slug: string;
  variation: string | null;
  ply: number;
  uci: string[];
  moves: string;
  lines_below: number;
  children: number;
}

export interface Category {
  id: string;
  label: string;
  families: number;
  lines: number;
}

export interface OpeningsMeta {
  dataset: { name: string; url: string; license: string };
  lines: number;
  families: number;
  positions: number;
  categories: Category[];
  speeds: string[];
  lichess_available: boolean;
}

export interface Family {
  id: number;
  name: string;
  slug: string;
  category: string;
  category_label: string;
  eco_min: string;
  eco_max: string;
  line_count: number;
  common: boolean;
  difficulty: string | null;
  has_theory: boolean;
}

export interface Theory {
  summary?: string;
  history?: string;
  ideas?: string[];
  tactics?: string[];
  structures?: string[];
  white?: string[];
  black?: string[];
  mistakes?: string[];
  plans?: string[];
  difficulty?: string;
  aliases?: string[];
}

export interface FamilyDetail extends Family {
  theory: Theory | null;
  roots: OpeningBrief[];
}

export interface Continuation {
  san: string;
  uci: string;
  lines: number;
  opening: OpeningBrief | null;
}

export interface MoveDetail {
  ply: number;
  san: string;
  uci: string;
  fen: string;
  note: string;
  note_source: "theory" | "generated";
}

export interface LineDetail extends OpeningBrief {
  pgn: string;
  family_info: Family;
  moves_detail: MoveDetail[];
  final_fen: string;
  theory: Theory | null;
  theory_source: string | null;
  theory_inherited: boolean;
  difficulty: string | null;
  parent: OpeningBrief | null;
  sub_variations: OpeningBrief[];
  siblings: OpeningBrief[];
  continuations: Continuation[];
  traps: { id: string; name: string }[];
}

export interface Deviation {
  ply: number;
  move_number: number;
  color: "white" | "black";
  san: string;
  uci: string;
  book_moves: Continuation[];
}

export interface Identification {
  opening: OpeningBrief | null;
  matched_ply: number;
  book_ply: number;
  total_plies: number;
  in_book: boolean;
  deviation: Deviation | null;
}

export interface PositionInfo extends Identification {
  fen: string;
  ply: number;
  turn: "white" | "black";
  named_here: OpeningBrief | null;
  continuations: Continuation[];
}

export interface SearchResult {
  query: string;
  query_type: "text" | "eco" | "moves" | "browse";
  match: OpeningBrief | null;
  total: number;
  results: OpeningBrief[];
  families: { id: number; name: string; slug: string; count: number }[];
}

export interface StatMove {
  uci: string;
  san: string;
  total: number;
  white: number;
  draws: number;
  black: number;
  white_pct: number | null;
  draw_pct: number | null;
  black_pct: number | null;
  avg_rating: number | null;
}

export interface Stats {
  source: "mine" | "lichess" | "masters";
  source_label: string;
  available: boolean;
  reason?: string;
  total?: number;
  white?: number;
  draws?: number;
  black?: number;
  white_pct?: number | null;
  draw_pct?: number | null;
  black_pct?: number | null;
  avg_rating?: number | null;
  moves?: StatMove[];
  most_popular?: string | null;
  most_successful?: string | null;
  most_successful_score?: number | null;
  min_games_for_success?: number;
  user_score?: { win: number; draw: number; loss: number };
  games_indexed?: number;
}

export interface TrapSummary {
  id: string;
  name: string;
  opening: string;
  winner: "white" | "black";
  opening_line: OpeningBrief | null;
  plies: number;
  mistake_ply: number;
}

export interface TrapDetail extends TrapSummary {
  start_fen: string;
  moves: { ply: number; san: string; uci: string; fen: string }[];
  pgn: string;
  explanation: string;
  idea: string;
  mistake: string;
  correct_response: string;
  final: { checkmate: boolean; check: boolean };
}

export interface RepertoireEntry {
  id: number;
  color: "white" | "black";
  folder: string | null;
  notes: string | null;
  favorite: boolean;
  created_at: string;
  updated_at: string;
  opening: OpeningBrief;
}

export interface ExpectedMove {
  uci: string;
  san: string;
  main: boolean;
  leads_to: string | null;
  why: string;
}

export interface PracticeResult {
  ok: boolean;
  kind: "main" | "alternative" | "other_opening" | "not_book";
  san?: string;
  feedback: string;
  expected?: ExpectedMove[];
  engine?: { played_cp: number; book_cp: number; loss_cp: number; depth: number } | null;
}

export interface PracticeSession {
  id: number;
  status: "in_progress" | "completed" | "abandoned";
  color: "white" | "black";
  opening: OpeningBrief;
  target: OpeningBrief;
  fen: string;
  moves: string[];
  sans: string[];
  pgn: string;
  last_move: [string, string] | null;
  turn: "white" | "black";
  correct: number;
  incorrect: number;
  accuracy: number | null;
  elapsed_seconds: number;
  progress_ply: number;
  target_ply: number | null;
  result?: PracticeResult;
  reply?: { uci: string; san: string; why: string } | null;
}

export interface PracticeHistory {
  sessions: {
    id: number;
    status: string;
    color: string;
    opening: OpeningBrief;
    correct: number;
    incorrect: number;
    accuracy: number | null;
    elapsed_seconds: number;
    started_at: string;
  }[];
  completed: number;
  average_accuracy: number | null;
}

export interface EngineMove {
  uci: string;
  san: string;
  fen: string;
  in_book: boolean;
  opening: OpeningBrief | null;
  is_checkmate: boolean;
  is_game_over: boolean;
}

/* -------------------------- Opening Training -------------------------- */

export type MarkColor = "g" | "r" | "b" | "y";
export interface Arrow { from: string; to: string; color: MarkColor }
export interface SquareMark { square: string; color: MarkColor }

export interface CourseStyle {
  tactical: number; // 0 positional .. 100 tactical
  aggressive: number; // 0 defensive .. 100 aggressive
  bookworm: number; // 0 easy .. 100 bookworm
  rationale: string;
  varies?: string | null;
}

export interface CourseCard {
  slug: string;
  name: string;
  side: "white" | "black";
  description: string;
  difficulty: "beginner" | "intermediate" | "advanced";
  tags: string[];
  style: CourseStyle;
  eco: string | null;
  opening: OpeningBrief | null;
  moves: string;
  fen: string;
  last_move: [string, string] | null;
  variations: number;
  lessons_total: number;
  lessons_learned: number;
  progress_pct: number;
  lessons_source: "authored" | "generated";
  bookmarked: boolean;
  in_repertoire: boolean;
  repertoire_entry_ids: number[];
  /** Editorial ChessLens labels derived from the course (guidance, not statistics). */
  category: "open" | "semi-open" | "closed" | "indian" | "flank";
  character: "aggressive" | "positional" | "defensive";
  gambit: boolean;
  rating_range: string;
  /** One line addressed to the learner. */
  pitch: string;
  group: "white" | "vs-e4" | "vs-d4" | "vs-other";
  group_label: string;
  tag: "solid" | "sharp" | "gambit";
  /** Lines (lessons) excluding the introduction. */
  lines: number;
}

export const TAG_LABEL: Record<CourseCard["tag"], string> = { solid: "Solid", sharp: "Sharp", gambit: "Gambit" };

/* ------------------------------ course overview ------------------------------ */

export interface CoursePlan {
  lesson_id: string;
  title: string;
  against: string | null;
  summary: string;
  points: string[];
  watch_out: string[];
  source: "authored" | "generated";
}

export interface CourseOverview {
  slug: string;
  intro: { text: string; summary: string; points: string[] } | null;
  root_ucis: string[];
  mainline: { lesson_id: string; title: string; ucis: string[]; sans: string[]; summary: string } | null;
  plans: CoursePlan[];
  lessons_source: "authored" | "generated";
}

export interface BandCell { share: number; games: number; white_score: number | null }

export interface RatingBands {
  available: boolean;
  reason?: string;
  source: string;
  fen?: string;
  turn?: "white" | "black";
  bands?: { id: string; label: string; games: number; enough: boolean }[];
  moves?: { uci: string; san: string; cells: (BandCell | null)[]; in_course: boolean; course_answer: string[] }[];
  moves_played: string[];
}

export interface CourseMistake {
  moves: string[];
  ply: number;
  san: string;
  uci: string;
  loss_pawns: number | null;
  allows_mate: boolean;
  mate_in: number | null;
  best: { san: string; uci: string } | null;
  refutation: string[];
  fen_before: string;
  depth: number | null;
  why: string | null;
  source: "course" | "lichess";
  share: number | null;
  games?: number;
}

export interface CourseMistakes {
  items: CourseMistake[];
  complete: boolean;
  engine_error: string | null;
  lichess_note: string | null;
  source: string;
}

export interface LeftCourse { ply: number; played: string; label: string; count: number; moves: string[]; game_id: number }

export interface CourseMyGames {
  games: number;
  wins: number;
  draws: number;
  losses: number;
  score_pct: number | null;
  avg_book_plies: number | null;
  you_left: (LeftCourse & { expected: string[] })[];
  they_left: (LeftCourse & { covered: string[] })[];
  recent: {
    id: number; played_at: string | null; opponent: string | null; platform: string;
    result: "win" | "draw" | "loss" | null; outcome: "you" | "they" | "end"; ply: number; label: string | null; expected: string[];
  }[];
  side: "white" | "black";
}

export const CATEGORY_LABEL: Record<CourseCard["category"], string> = {
  open: "Open Game",
  "semi-open": "Semi-Open Game",
  closed: "Closed Game",
  indian: "Indian Defence",
  flank: "Flank Opening",
};

/** Spaced-repetition state of one line (lesson) for the user. */
export interface LineReview {
  due_at: string | null;
  due: boolean;
  interval_days: number;
  reps: number;
  lapses: number;
  last_accuracy: number | null;
  best_accuracy: number | null;
  mastered: boolean;
  forgotten: { ply: number; san: string; misses: number }[];
}

export interface ResumeState {
  mode: string;
  lesson_id: string | null;
  ply: number;
  updated_at: string;
}

export interface AttemptResult {
  lesson_id: string;
  mode: "memory" | "review";
  total: number;
  correct: number;
  accuracy: number;
  forgotten: { ply: number; san: string; played: string | null }[];
  review: LineReview;
  lessons_learned: number;
  progress_pct: number;
}

export interface ReviewItem extends LineReview {
  course_slug: string;
  course_name: string;
  side: "white" | "black";
  lesson_id: string;
  lesson_title: string;
  user_moves: number;
}

export interface TrainingProgress {
  openings_started: number;
  openings_completed: number;
  variations_mastered: number;
  lines_learned: number;
  practice_accuracy: number | null;
  moves_answered: number;
  forgotten_moves: { course_slug: string; course_name: string; lesson_id: string; lesson_title: string; ply: number; san: string; misses: number }[];
  forgotten_total: number;
  streak_days: number;
  reviews_due: number;
  resume: { course_slug: string; course_name: string; mode: string; lesson_id: string | null; lesson_title: string | null; ply: number; updated_at: string } | null;
  recommended: { slug: string; name: string; side: "white" | "black"; reason: "continue" | "new"; progress_pct: number } | null;
}

export interface CoachCandidate { rank: number; san: string; uci: string; cp: number | null; mate: number | null; pv: string[] }
export interface CoachBookMove { san: string; uci: string; lines: number; name: string | null }

/** POST /openings/coach: engine + book facts and the (grounded) explanation. */
export interface CoachOut {
  moves: string[];
  ply: number;
  san: string;
  uci: string;
  mover: "white" | "black";
  in_book: boolean;
  opening: { name: string; eco: string } | null;
  book_replies: CoachBookMove[];
  next_book_replies: CoachBookMove[];
  engine: {
    depth: number | null;
    eval_after: { cp: number | null; mate: number | null } | null;
    eval_after_text: string;
    best_before: { san: string; uci: string } | null;
    played_is_best: boolean;
    loss_cp: number | null;
    candidates_before: CoachCandidate[];
    candidates_after: CoachCandidate[];
  };
  explanation: Record<"why" | "threats" | "opponent_idea" | "plan" | "mistakes" | "tactics" | "alternatives", string>;
  source: "llm" | "facts";
  cached: boolean;
}

export interface LessonMove {
  ply: number;
  san: string;
  uci: string;
  fen: string;
  before_fen: string;
  by: "user" | "opponent";
  text: string;
  text_source: "authored" | "theory" | "generated";
  arrows: Arrow[];
  squares: SquareMark[];
  wrong: { san: string; uci: string; why: string }[];
}

export interface Lesson {
  id: string;
  title: string;
  source: "authored" | "generated";
  pre_ply: number;
  pre_sans: string[];
  start_fen: string;
  intro: { text: string; arrows: Arrow[]; squares: SquareMark[] };
  moves: LessonMove[];
  sans: string[];
  final_fen: string;
  summary: string;
  strategic: string[];
  tactical: string[];
  mistakes: string[];
  user_moves: number;
  completed: boolean;
  attempts: number;
  correct: number;
  review: LineReview | null;
}

export interface CourseBests {
  arena_best: number;
  streak_best: number;
  practice_answered: number;
  practice_accuracy: number | null;
}

export interface CourseDetail extends CourseCard {
  lessons: Lesson[];
  variation_roots: OpeningBrief[];
  theory_line: OpeningBrief | null;
  challenges: number;
  max_level: number;
  bests: CourseBests;
  resume: ResumeState | null;
}

export type DrillMode = "practice" | "arena" | "streak";

export interface DrillChallenge {
  fen: string;
  turn: "white" | "black";
  last_move: [string, string] | null;
  history: string[];
  moves: string;
  ply: number;
  level: number;
  lesson_id: string;
  lesson_title: string;
  hint_level: number;
}

export interface DrillResult {
  ok?: boolean;
  expired?: boolean;
  skipped?: boolean;
  played?: { uci: string; san: string };
  answer?: { uci: string; san: string };
  accepted?: { uci: string; san: string; lesson: string }[];
  explanation?: string;
  why_wrong?: string | null;
  fen_before?: string;
  fen_after?: string;
  lesson_title?: string;
  points?: number;
}

export interface Drill {
  id: number;
  course: string;
  mode: DrillMode;
  status: "active" | "finished";
  pool: string;
  score: number;
  correct: number;
  incorrect: number;
  hints: number;
  accuracy: number | null;
  streak: number;
  best_streak: number;
  level: number;
  max_level: number;
  time_left: number | null;
  duration: number | null;
  challenge: DrillChallenge | null;
  last: DrillResult | null;
  bests: CourseBests;
}

export interface DrillHint { level: number; from: string; piece: string | null; to?: string; san?: string; uci?: string }

/* ----------------------------- API calls ----------------------------- */

const enc = encodeURIComponent;

export const openingsApi = {
  meta: () => api<OpeningsMeta>("openings/meta"),
  families: (category?: string) =>
    api<Family[]>(`openings/families${category ? `?category=${enc(category)}` : ""}`),
  family: (slug: string) => api<FamilyDetail>(`openings/families/${enc(slug)}`),
  search: (p: { q: string; category?: string; eco?: string; common?: boolean; difficulty?: string; limit?: number; offset?: number }, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ q: p.q });
    if (p.category) qs.set("category", p.category);
    if (p.eco) qs.set("eco", p.eco);
    if (p.common) qs.set("common", "true");
    if (p.difficulty) qs.set("difficulty", p.difficulty);
    qs.set("limit", String(p.limit ?? 40));
    if (p.offset) qs.set("offset", String(p.offset));
    return api<SearchResult>(`openings/search?${qs}`, { signal });
  },
  line: (id: number) => api<LineDetail>(`openings/lines/${id}`),
  children: (id: number) => api<OpeningBrief[]>(`openings/lines/${id}/children`),
  position: (moves: string[], signal?: AbortSignal) =>
    api<PositionInfo>(`openings/position${moves.length ? `?moves=${moves.join(",")}` : ""}`, { signal }),
  identifyPgn: (pgn: string) => api<Identification>("openings/identify", { method: "POST", body: { pgn } }),
  stats: (p: { moves: string[]; source: string; color?: string; speeds?: string[]; ratingMin?: number | null; ratingMax?: number | null; minGames?: number }, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ source: p.source });
    if (p.moves.length) qs.set("moves", p.moves.join(","));
    if (p.color) qs.set("color", p.color);
    if (p.speeds?.length) qs.set("speeds", p.speeds.join(","));
    if (p.ratingMin != null) qs.set("rating_min", String(p.ratingMin));
    if (p.ratingMax != null) qs.set("rating_max", String(p.ratingMax));
    if (p.minGames) qs.set("min_games", String(p.minGames));
    return api<Stats>(`openings/stats?${qs}`, { signal });
  },
  traps: () => api<TrapSummary[]>("openings/traps"),
  trap: (id: string) => api<TrapDetail>(`openings/traps/${enc(id)}`),
  engineMove: (fen: string, level: number) =>
    api<EngineMove>("openings/engine-move", { method: "POST", body: { fen, level } }),
  repertoire: () => api<RepertoireEntry[]>("openings/repertoire"),
  addRepertoire: (body: { opening_id: number; color: "white" | "black"; folder?: string | null; notes?: string | null }) =>
    api<RepertoireEntry>("openings/repertoire", { method: "POST", body }),
  updateRepertoire: (id: number, body: Partial<Pick<RepertoireEntry, "folder" | "notes" | "favorite" | "color">>) =>
    api<RepertoireEntry>(`openings/repertoire/${id}`, { method: "POST", body }),
  deleteRepertoire: (id: number) => api<{ ok: boolean }>(`openings/repertoire/${id}`, { method: "DELETE" }),
  startPractice: (opening_id: number, color: "white" | "black") =>
    api<PracticeSession>("openings/practice/sessions", { method: "POST", body: { opening_id, color } }),
  practiceMove: (id: number, uci: string) =>
    api<PracticeSession>(`openings/practice/sessions/${id}/move`, { method: "POST", body: { uci } }),
  practiceHint: (id: number) =>
    api<{ uci: string; san: string; from: string; to: string; why: string }>(`openings/practice/sessions/${id}/hint`, { method: "POST" }),
  practiceHistory: () => api<PracticeHistory>("openings/practice/history"),
  courses: () => api<CourseCard[]>("openings/courses"),
  course: (slug: string) => api<CourseDetail>(`openings/courses/${enc(slug)}`),
  completeLesson: (slug: string, lessonId: string) =>
    api<{ lessons_learned: number; lessons_total: number; progress_pct: number }>(
      `openings/courses/${enc(slug)}/lessons/${enc(lessonId)}/complete`, { method: "POST" }),
  resetProgress: (slug: string) => api<{ ok: boolean }>(`openings/courses/${enc(slug)}/progress/reset`, { method: "POST" }),
  bookmark: (slug: string, on: boolean) =>
    api<{ bookmarked: boolean }>(`openings/courses/${enc(slug)}/bookmark`, { method: on ? "POST" : "DELETE" }),
  startDrill: (slug: string, mode: DrillMode, lessonId?: string | null) =>
    api<Drill>(`openings/courses/${enc(slug)}/drills`, { method: "POST", body: { mode, lesson_id: lessonId ?? null } }),
  drill: (id: number) => api<Drill>(`openings/drills/${id}`),
  drillAnswer: (id: number, uci: string) => api<Drill>(`openings/drills/${id}/answer`, { method: "POST", body: { uci } }),
  drillHint: (id: number) => api<DrillHint>(`openings/drills/${id}/hint`, { method: "POST" }),
  drillFinish: (id: number) => api<Drill>(`openings/drills/${id}/finish`, { method: "POST" }),
  attempt: (slug: string, lessonId: string, mode: "memory" | "review", answers: { ply: number; uci: string | null }[]) =>
    api<AttemptResult>(`openings/courses/${enc(slug)}/lessons/${enc(lessonId)}/attempt`, { method: "POST", body: { mode, answers } }),
  reviewQueue: (course?: string) => api<ReviewItem[]>(`openings/review/queue${course ? `?course=${enc(course)}` : ""}`),
  progress: () => api<TrainingProgress>("openings/training/progress"),
  saveResume: (slug: string, body: { mode: string; lesson_id: string | null; ply: number }) =>
    api<{ ok: boolean }>(`openings/courses/${enc(slug)}/resume`, { method: "POST", body }),
  coach: (moves: string[]) => api<CoachOut>("openings/coach", { method: "POST", body: { moves } }),
  overview: (slug: string) => api<CourseOverview>(`openings/courses/${enc(slug)}/overview`),
  ratingBands: (moves: string[], course?: string, signal?: AbortSignal) =>
    api<RatingBands>(`openings/rating-bands?moves=${moves.join(",")}${course ? `&course=${enc(course)}` : ""}`, { signal }),
  mistakes: (slug: string) => api<CourseMistakes>(`openings/courses/${enc(slug)}/mistakes`),
  myGames: (slug: string) => api<CourseMyGames>(`openings/courses/${enc(slug)}/my-games`),
};

/* ------------------------------ helpers ------------------------------ */

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** Replay UCI moves from the start: FEN after each ply and SAN of each move. */
export function replay(ucis: string[]): { fens: string[]; sans: string[] } {
  const game = new Chess();
  const fens = [game.fen()];
  const sans: string[] = [];
  for (const u of ucis) {
    try {
      const m = game.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
      sans.push(m.san);
      fens.push(game.fen());
    } catch {
      break;
    }
  }
  return { fens, sans };
}

/** Board drag/click -> legal UCI (auto-queen in openings), or null if illegal. */
export function toUci(fen: string, from: string, to: string): string | null {
  const game = new Chess(fen);
  const legal = game.moves({ verbose: true }).filter((m) => m.from === from && m.to === to);
  if (!legal.length) return null;
  const promo = legal.find((m) => m.promotion === "q") ?? legal[0];
  return `${from}${to}${promo.promotion ?? ""}`;
}

/** Every move of a lesson from the start position, as UCI (pre-moves included). */
export function lessonUcis(lesson: { pre_sans: string[]; moves: { uci: string }[] }): string[] {
  const game = new Chess();
  const pre: string[] = [];
  for (const san of lesson.pre_sans) {
    const m = game.move(san);
    pre.push(`${m.from}${m.to}${m.promotion ?? ""}`);
  }
  return [...pre, ...lesson.moves.map((m) => m.uci)];
}

export function inCheck(fen: string): { check: boolean; mate: boolean } {
  try {
    const g = new Chess(fen);
    return { check: g.inCheck(), mate: g.isCheckmate() };
  } catch {
    return { check: false, mate: false };
  }
}

export function formatPly(ply: number, san: string): string {
  const n = Math.ceil(ply / 2);
  return ply % 2 === 1 ? `${n}. ${san}` : `${n}... ${san}`;
}

export function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export const DIFFICULTY_LABEL: Record<string, string> = {
  beginner: "Beginner",
  intermediate: "Intermediate",
  advanced: "Advanced",
};
