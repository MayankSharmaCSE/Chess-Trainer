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

/** True when `path` is exactly the original mainline (no experiments).
 *  Pass the game length: moves played after the game's last move are a
 *  variation even though they hang off child index 0. */
export function onMainline(path: number[], total = Infinity): boolean {
  return path.length <= total && path.every((i) => i === 0);
}

/** Immutable removal of the node at `path` (and its subtree). */
export function removeAt(root: VNode, path: number[]): VNode {
  if (path.length === 0) return root;
  const [head, ...rest] = path;
  if (rest.length === 0) return { ...root, children: root.children.filter((_, i) => i !== head) };
  return { ...root, children: root.children.map((c, i) => (i === head ? removeAt(c, rest) : c)) };
}

/** Immutable insert of `child` as child number `index` of the node at `parentPath`. */
export function insertAt(root: VNode, parentPath: number[], index: number, child: VNode): VNode {
  if (parentPath.length === 0) {
    const children = root.children.slice();
    children.splice(Math.min(index, children.length), 0, child);
    return { ...root, children };
  }
  const [head, ...rest] = parentPath;
  return { ...root, children: root.children.map((c, i) => (i === head ? insertAt(c, rest, index, child) : c)) };
}

export function pathExists(root: VNode, path: number[]): boolean {
  let n: VNode | undefined = root;
  for (const i of path) {
    n = n?.children[i];
    if (!n) return false;
  }
  return true;
}

/** Follow first children from `path` to the end of that line. */
export function lineEnd(root: VNode, path: number[]): number[] {
  const out = path.slice();
  let n = nodeAt(root, path);
  while (n.children.length) {
    out.push(0);
    n = n.children[0];
  }
  return out;
}

/** SANs of every move from the root to `path`. */
export function sansAlong(root: VNode, path: number[]): string[] {
  const out: string[] = [];
  let n = root;
  for (const i of path) {
    n = n.children[i];
    if (n.san) out.push(n.san);
  }
  return out;
}

/** Nodes the user added (everything beyond the original game's mainline). */
export function countUserNodes(root: VNode, total: number): number {
  let count = 0;
  const walk = (n: VNode, depth: number, onMain: boolean) => {
    n.children.forEach((c, i) => {
      const main = onMain && i === 0 && depth + 1 <= total;
      if (!main) count++;
      walk(c, depth + 1, main);
    });
  };
  walk(root, 0, true);
  return count;
}

/** Number of separate variations (branch heads off any line). */
export function countVariations(root: VNode, total: number): number {
  let count = 0;
  const walk = (n: VNode, depth: number, onMain: boolean) => {
    n.children.forEach((c, i) => {
      const main = onMain && i === 0 && depth + 1 <= total;
      if (!main && (i > 0 || onMain)) count++;
      walk(c, depth + 1, main);
    });
  };
  walk(root, 0, true);
  return count;
}

/* ------------------------------------------------ persistence ------------- */

/** Compact saved form: SAN + children. FENs are recomputed (and moves
 *  re-validated with chess.js) on restore, so a stale or tampered save can
 *  never put an illegal position on the board. */
export interface SavedNode {
  s: string;
  c?: SavedNode[];
}

export function serializeTree(root: VNode): SavedNode[] {
  const ser = (n: VNode): SavedNode => (n.children.length ? { s: n.san ?? "", c: n.children.map(ser) } : { s: n.san ?? "" });
  return root.children.map(ser);
}

/**
 * Rebuild the tree from the original game plus a saved variation tree.
 * The mainline always comes from `replay` (the PGN); saved moves are merged
 * onto it by SAN and replayed with chess.js — anything illegal is dropped.
 */
export function restoreTree(replay: ReplayData, saved: SavedNode[], ChessCtor: new (fen: string) => { move(m: string): { san: string; from: string; to: string }; fen(): string }): VNode {
  const merge = (node: VNode, kids: SavedNode[] | undefined): VNode => {
    if (!kids?.length) return node;
    const children = node.children.slice();
    for (const k of kids) {
      let idx = children.findIndex((c) => c.san === k.s);
      if (idx === -1) {
        try {
          const c = new ChessCtor(node.fen);
          const m = c.move(k.s);
          children.push({ fen: c.fen(), san: m.san, mv: [m.from, m.to], children: [] });
          idx = children.length - 1;
        } catch {
          continue; // illegal here: drop this branch
        }
      }
      children[idx] = merge(children[idx], k.c);
    }
    return { ...node, children };
  };
  return merge(buildGameTree(replay), saved);
}

/* ------------------------------------------------ export ------------------ */

/** PGN movetext for the line from the start of the game to `path`. */
export function linePgn(root: VNode, path: number[]): string {
  const parts: string[] = [];
  let n = root;
  let first = true;
  for (const i of path) {
    const parent = n;
    n = n.children[i];
    if (!n.san) continue;
    const [, turn, , , , full] = parent.fen.split(" ");
    if (turn === "w") parts.push(`${full}.`);
    else if (first) parts.push(`${full}...`);
    parts.push(n.san);
    first = false;
  }
  return parts.join(" ");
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