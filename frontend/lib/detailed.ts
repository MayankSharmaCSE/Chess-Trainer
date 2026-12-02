import type {
  CoachSections,
  DetailedCandidate,
  DetailedCritical,
  DetailedData,
  DetailedMove,
  DetailedTurningPoint,
} from "./bff";

/**
 * Normalization layer for the Detailed Summary wire payload.
 *
 * GET /games/:id/detailed returns `data` as a loose dict that is PARTIAL while
 * the build runs (only the finished sections, e.g. {moves, meta} — no overview
 * or critical yet) and stays partial after an interrupted build. Components
 * must never read the raw payload; this module validates every section and
 * fills safe defaults so rendering can never touch an undefined nested prop.
 */

export interface NormalizedDetailedMeta {
  llm_moves: number;
  llm_available: boolean;
  engine_depth: number | null;
  candidate_depth: number | null;
  generated_at: string | null;
  critical_count: number;
  complete: boolean;
}

export interface NormalizedDetailed {
  moves: DetailedMove[];
  critical: DetailedCritical[];
  /** null until the build actually wrote the overview section. */
  overview: DetailedData["overview"] | null;
  meta: NormalizedDetailedMeta;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, fallback: string): string => (typeof v === "string" ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);
const strArray = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function normalizeCandidate(v: unknown): DetailedCandidate | null {
  if (!isObj(v)) return null;
  const rank = numOrNull(v.rank);
  if (rank == null) return null;
  return {
    rank,
    uci: strOrNull(v.uci),
    san: strOrNull(v.san),
    cp: numOrNull(v.cp),
    mate: numOrNull(v.mate),
    pv_sans: strArray(v.pv_sans),
  };
}

function normalizeCoach(v: unknown): CoachSections | null {
  if (!isObj(v)) return null;
  return {
    what_happened: str(v.what_happened, ""),
    why: str(v.why, ""),
    opponent_next: str(v.opponent_next, ""),
    better_move: str(v.better_move, ""),
    lesson: str(v.lesson, ""),
  };
}

function normalizeMove(v: unknown): DetailedMove | null {
  if (!isObj(v)) return null;
  const ply = numOrNull(v.ply);
  const san = strOrNull(v.san);
  if (ply == null || san == null) return null; // unusable row — drop it
  return {
    ply,
    move_no: num(v.move_no, Math.ceil(ply / 2)),
    side: str(v.side, ply % 2 === 1 ? "White" : "Black"),
    san,
    classification: strOrNull(v.classification),
    eval_before: str(v.eval_before, "—"),
    eval_after: str(v.eval_after, "—"),
    cp_loss: num(v.cp_loss, 0),
    phase: str(v.phase, ""),
    optimal: bool(v.optimal, false),
    best_san: strOrNull(v.best_san),
    pv_sans: Array.isArray(v.pv_sans) ? strArray(v.pv_sans) : null,
    explanation: str(v.explanation, ""),
    coach: normalizeCoach(v.coach),
    source: str(v.source, "rules-v1"),
    forced: bool(v.forced, false),
  };
}

function normalizeCritical(v: unknown): DetailedCritical | null {
  if (!isObj(v)) return null;
  const ply = numOrNull(v.ply);
  const san = strOrNull(v.san);
  const fen = strOrNull(v.fen);
  if (ply == null || san == null || fen == null) return null;
  const candidates = Array.isArray(v.candidates)
    ? v.candidates.map(normalizeCandidate).filter((c): c is DetailedCandidate => c != null)
    : null;
  return {
    ply,
    move_no: num(v.move_no, Math.ceil(ply / 2)),
    side: str(v.side, ply % 2 === 1 ? "White" : "Black"),
    san,
    classification: strOrNull(v.classification),
    reasons: strArray(v.reasons),
    eval_before: str(v.eval_before, "—"),
    eval_after: str(v.eval_after, "—"),
    swing: num(v.swing, 0),
    fen,
    best_san: strOrNull(v.best_san),
    candidates: candidates && candidates.length > 0 ? candidates : null,
    candidates_error: strOrNull(v.candidates_error),
    forced: bool(v.forced, false),
    engine_depth: num(v.engine_depth, 0),
    source: str(v.source, "rules-v1"),
    why_matters: str(v.why_matters, ""),
    best_continuation: strOrNull(v.best_continuation),
    comparison: strOrNull(v.comparison),
  };
}

function normalizeTurningPoint(v: unknown): DetailedTurningPoint | null {
  if (!isObj(v)) return null;
  const ply = numOrNull(v.ply);
  const san = strOrNull(v.san);
  if (ply == null || san == null) return null;
  return {
    ply,
    san,
    side: str(v.side, ply % 2 === 1 ? "White" : "Black"),
    swing: num(v.swing, 0),
    classification: strOrNull(v.classification),
    headline: str(v.headline, ""),
  };
}

function normalizeSideStats(v: unknown): { white: number | null; black: number | null } {
  const o = isObj(v) ? v : {};
  return { white: numOrNull(o.white), black: numOrNull(o.black) };
}

function normalizeOverview(v: unknown): DetailedData["overview"] | null {
  // The overview is written only at the END of a build. Absent/malformed →
  // null, and the section simply does not render yet.
  if (!isObj(v) || numOrNull(v.total_plies) == null) return null;
  const sections = isObj(v.summary_sections) ? v.summary_sections : {};
  return {
    result: strOrNull(v.result),
    opening: strOrNull(v.opening),
    total_plies: num(v.total_plies, 0),
    accuracy: normalizeSideStats(v.accuracy),
    acpl: normalizeSideStats(v.acpl),
    phases: isObj(v.phases) ? (v.phases as DetailedData["overview"]["phases"]) : {},
    turning_points: Array.isArray(v.turning_points)
      ? v.turning_points.map(normalizeTurningPoint).filter((t): t is DetailedTurningPoint => t != null)
      : [],
    summary_sections: {
      overall: str(sections.overall, ""),
      biggest_mistake_white: str(sections.biggest_mistake_white, ""),
      biggest_mistake_black: str(sections.biggest_mistake_black, ""),
      best_tactic: str(sections.best_tactic, ""),
      critical_moment: str(sections.critical_moment, ""),
      opening: str(sections.opening, ""),
      middlegame: str(sections.middlegame, ""),
      endgame: str(sections.endgame, ""),
      lessons: strArray(sections.lessons),
      improvements: str(sections.improvements, ""),
    },
    summary_source: str(v.summary_source, "rules-v1"),
  };
}

function normalizeMeta(v: unknown): NormalizedDetailedMeta {
  const o = isObj(v) ? v : {};
  return {
    llm_moves: num(o.llm_moves, 0),
    llm_available: bool(o.llm_available, false),
    engine_depth: numOrNull(o.engine_depth),
    candidate_depth: numOrNull(o.candidate_depth),
    generated_at: strOrNull(o.generated_at),
    critical_count: num(o.critical_count, 0),
    complete: bool(o.complete, false),
  };
}

/** Validate + default-fill the raw `data` dict. Returns null when absent. */
export function normalizeDetailed(raw: unknown): NormalizedDetailed | null {
  if (!isObj(raw)) return null;
  return {
    moves: Array.isArray(raw.moves)
      ? raw.moves.map(normalizeMove).filter((m): m is DetailedMove => m != null)
      : [],
    critical: Array.isArray(raw.critical)
      ? raw.critical.map(normalizeCritical).filter((c): c is DetailedCritical => c != null)
      : [],
    overview: normalizeOverview(raw.overview),
    meta: normalizeMeta(raw.meta),
  };
}