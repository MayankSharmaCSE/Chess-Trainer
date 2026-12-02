import type { MoveAnalysis, DetailedCritical } from "./bff";
import { fmtEval, type ReplayData } from "./review";

/**
 * Variation tree for the Detailed Analysis workspace.
 *
 * The tree is rooted at the game's START position and the original mainline
 * is preloaded as the chain of first children (index 0 at every node). A
 * `path` of child indices addresses any node; an all-zero path IS the original
 * game, so `gamePlyOf(path)` maps tree navigation back to PGN plies. User
 * experiments append extra children — the mainline chain is never mutated,
 * which is what keeps the original PGN/analysis untouched.
 */

export interface VNode {
  fen: string;
  san: string | null; // move that led here
  mv: [string, string] | null; // for last-move highlight
  children: VNode[];
}

export function buildGameTree(replay: ReplayData): VNode {
  const root: VNode = { fen: replay.fens[0], san: null, mv: null, children: [] };
  let n = root;
  for (let i = 1; i < replay.fens.length; i++) {
    const child: VNode = { fen: replay.fens[i], san: replay.sans[i - 1], mv: replay.last[i], children: [] };
    n.children.push(child);
    n = child;
  }
  return root;
}

/** Immutable append: returns a new root with `child` added at `path`. */
export function addChild(root: VNode, path: number[], child: VNode): VNode {
  if (path.length === 0) return { ...root, children: [...root.children, child] };
  const [head, ...rest] = path;
  return {
    ...root,
    children: root.children.map((c, i) => (i === head ? addChild(c, rest, child) : c)),
  };
}

export function nodeAt(tree: VNode, path: number[]): VNode {
  return path.reduce<VNode>((n, i) => n.children[i], tree);
}

/** Leading all-zero prefix length = how deep we still are in the ORIGINAL game. */
export function gamePlyOf(path: number[]): number {
  let ply = 0;
  for (const i of path) {
    if (i !== 0) break;
    ply++;
  }
  return ply;
}

export function pathForPly(ply: number): number[] {
  return Array<number>(Math.max(0, ply)).fill(0);
}

/** True when `path` is exactly the original mainline (no experiments). */
export function onMainline(path: number[]): boolean {
  return path.every((i) => i === 0);
}

/* ------------------------------------------------ key moments ------------- */

export type MomentCategory =
  | "blunders"
  | "mistakes"
  | "inaccuracies"
  | "missed"
  | "best"
  | "brilliant"
  | "tactical";

export interface KeyMoment {
  ply: number;
  san: string;
  side: "White" | "Black";
  classification: string | null;
  evalBefore: string;
  evalAfter: string;
  categories: MomentCategory[];
  /** Detection reasons from the detailed build, when one exists. */
  reasons: string[];
}

export const MOMENT_FILTERS: { id: MomentCategory | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "blunders", label: "Blunders" },
  { id: "mistakes", label: "Mistakes" },
  { id: "inaccuracies", label: "Inaccuracies" },
  { id: "missed", label: "Missed" },
  { id: "best", label: "Best" },
  { id: "brilliant", label: "Brilliant" },
  { id: "tactical", label: "Tactical" },
];

const CLASS_CATEGORY: Record<string, MomentCategory> = {
  BLUNDER: "blunders",
  MISTAKE: "mistakes",
  INACCURACY: "inaccuracies",
  MISS: "missed",
  BEST: "best",
  BRILLIANT: "brilliant",
  GREAT: "brilliant",
};

const TACTICAL_REASON = /tactic|checkmate|swing|swapped/i;

/**
 * Important positions derived ONLY from stored Stockfish evidence: the
 * per-move classifications, mate appearances, and (when built) the detailed
 * pipeline's critical-position reasons. Nothing here is LLM-generated.
 */
export function buildKeyMoments(moves: MoveAnalysis[], critical: DetailedCritical[]): KeyMoment[] {
  const reasonsByPly = new Map(critical.map((c) => [c.ply, c.reasons] as const));
  const out: KeyMoment[] = [];
  for (const m of moves) {
    const categories: MomentCategory[] = [];
    const byClass = m.classification ? CLASS_CATEGORY[m.classification] : undefined;
    if (byClass) categories.push(byClass);
    const reasons = reasonsByPly.get(m.ply) ?? [];
    const tacticAppeared = m.mate_after != null && m.mate_after !== 0 && m.mate_before == null;
    if (tacticAppeared || reasons.some((r) => TACTICAL_REASON.test(r))) categories.push("tactical");
    if (reasons.includes("missed checkmate") && !categories.includes("missed")) categories.push("missed");
    if (categories.length === 0) continue;
    out.push({
      ply: m.ply,
      san: m.played_san,
      side: m.ply % 2 === 1 ? "White" : "Black",
      classification: m.classification,
      evalBefore: fmtEval(m.eval_before_cp, m.mate_before),
      evalAfter: fmtEval(m.eval_after_cp, m.mate_after),
      categories,
      reasons,
    });
  }
  return out.sort((a, b) => a.ply - b.ply);
}