"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import Board, { type BoardArrow } from "@/components/landing/Board";
import EvaluationBar from "./EvaluationBar";
import { evaluateFen, type PositionEval } from "@/lib/bff";
import { fmtEval } from "@/lib/review";

/**
 * Interactive analysis board for ANY position (critical cards, the game position).
 *
 * The variation tree lives ENTIRELY in this component's state: every branch
 * is a local node, moves are validated with chess.js, and evaluations are
 * read-only Stockfish cache hits/computations via POST /api/engine/evaluate.
 * The original PGN, move list and stored analysis are never modified.
 */

interface VNode {
  fen: string;
  san: string | null; // move that led here
  mv: [string, string] | null; // for last-move highlight
  children: VNode[];
}

interface EvalState {
  status: "loading" | "ready" | "error";
  data?: PositionEval;
  message?: string;
}

function nodeLabel(n: VNode, i: number): string {
  return n.san ?? `branch ${i + 1}`;
}

function addChild(root: VNode, path: number[], child: VNode): VNode {
  if (path.length === 0) return { ...root, children: [...root.children, child] };
  const [head, ...rest] = path;
  return {
    ...root,
    children: root.children.map((c, i) => (i === head ? addChild(c, rest, child) : c)),
  };
}

export default function VariationExplorer({
  startFen,
  startLabel,
  orientation,
  onClose,
}: {
  startFen: string;
  startLabel: string; // e.g. "Position after 23...Rxd4"
  orientation: "white" | "black";
  onClose: () => void;
}) {
  const root = useMemo<VNode>(() => ({ fen: startFen, san: null, mv: null, children: [] }), [startFen]);
  const [tree, setTree] = useState<VNode>(root);
  const [path, setPath] = useState<number[]>([]);
  const [depth, setDepth] = useState(12);
  const [evals, setEvals] = useState<Record<string, EvalState>>({});
  const [retryNonce, setRetryNonce] = useState(0);
  const seen = useRef<Set<string>>(new Set());
  const reqSeq = useRef(0);

  const current = useMemo(() => path.reduce<VNode>((n, i) => n.children[i], tree), [tree, path]);

  // ---- live Stockfish: evaluate the CURRENT position, never block the UI.
  // One request per (fen, depth) until retried; the microtask hop keeps the
  // loading-flag update out of the effect body (React re-render batching).
  useEffect(() => {
    const fen = current.fen;
    const key = `${fen}|${depth}|${retryNonce}`;
    if (seen.current.has(key)) return;
    seen.current.add(key);
    const seq = ++reqSeq.current;
    queueMicrotask(() => {
      setEvals((e) => ({ ...e, [fen]: { status: "loading" } }));
      evaluateFen(fen, depth, 3)
        .then((data) => {
          if (seq !== reqSeq.current) return;
          setEvals((e) => ({ ...e, [fen]: { status: "ready", data } }));
        })
        .catch((err) => {
          if (seq !== reqSeq.current) return;
          setEvals((e) => ({ ...e, [fen]: { status: "error", message: err?.message ?? "Engine unavailable." } }));
        });
    });
  }, [current.fen, depth, retryNonce]);

  const curEval = evals[current.fen];

  // Append a child to the current node and step forward onto it. `path` and
  // `current` come from the render snapshot, and each user interaction runs
  // against freshly rendered state, so tree and path stay in sync.
  function pushChild(child: VNode) {
    const idx = current.children.length;
    setTree((t) => addChild(t, path, child));
    setPath((p) => [...p, idx]);
  }

  function onBoardMove(from: string, to: string) {
    let c: Chess;
    try {
      c = new Chess(current.fen);
      let m;
      try {
        m = c.move({ from, to });
      } catch {
        m = c.move({ from, to, promotion: "q" });
      }
      pushChild({ fen: c.fen(), san: m.san, mv: [from, to], children: [] });
    } catch {
      /* illegal drag — ignore, board state never changes */
    }
  }

  function playCandidate(uci: string, san: string | null) {
    if (!uci) return;
    try {
      const c = new Chess(current.fen);
      const m = c.move(uci);
      pushChild({ fen: c.fen(), san: san ?? m.san, mv: [uci.slice(0, 2), uci.slice(2, 4)], children: [] });
    } catch {
      /* candidate not replayable here — no-op */
    }
  }

  function goBack() {
    setPath((p) => p.slice(0, -1));
  }
  function goForward(childIdx: number) {
    setPath((p) => [...p, childIdx]);
  }
  function resetLine() {
    setPath([]);
    setTree(root);
  }

  const line = useMemo(() => {
    const out: { san: string | null; node: VNode }[] = [];
    let n = tree;
    out.push({ san: null, node: n });
    for (const i of path) {
      n = n.children[i];
      out.push({ san: n.san, node: n });
    }
    return out;
  }, [tree, path]);

  const evalData = curEval?.data;
  const arrows: BoardArrow[] = [];
  if (evalData?.candidates?.[0]?.uci) {
    const u = evalData.candidates[0].uci;
    arrows.push({ from: u.slice(0, 2), to: u.slice(2, 4), color: "#81B64C" });
  }

  return (
    <div className="rounded-[12px] border border-[#81B64C]/40 bg-[#26251F] p-3 sm:p-4" role="dialog" aria-label="Variation explorer">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[#81B64C]">Variation explorer</p>
          <p className="text-sm font-semibold text-[#E9E7E2]">{startLabel}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-[6px] border border-[#4A4840] px-2.5 py-1 text-xs font-semibold text-[#C9C5BC] transition-colors hover:border-[#81B64C] hover:text-[#F2F0EB]"
        >
          Close
        </button>
      </div>

      <div className="mt-3 flex gap-2 sm:gap-3">
        {evalData && (
          <EvaluationBar
            cp={evalData.evaluation?.cp ?? null}
            mate={evalData.evaluation?.mate ?? null}
            orientation={orientation}
            hint={1}
          />
        )}
        <div className="min-w-0 flex-1">
          <Board
            fen={current.fen}
            lastMove={current.mv}
            arrows={arrows}
            interactive
            onMove={onBoardMove}
            orientation={orientation}
            label={`Exploration position: ${current.san ? `after ${current.san}` : startLabel}`}
            pieceSize="text-[clamp(22px,4.6vw,44px)]"
          />
        </div>
      </div>

      {/* navigation + line */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={goBack}
          disabled={path.length === 0}
          className="rounded-[6px] bg-[#35342E] px-2.5 py-1 text-xs font-semibold text-[#E9E7E2] disabled:opacity-40"
          title="Back to previous position"
        >
          ← Back
        </button>
        {current.children.length === 1 && (
          <button
            type="button"
            onClick={() => goForward(0)}
            className="rounded-[6px] bg-[#35342E] px-2.5 py-1 text-xs font-semibold text-[#E9E7E2]"
          >
            → {current.children[0].san}
          </button>
        )}
        {current.children.length > 1 && (
          <span className="flex items-center gap-1 text-[11px] text-[#7C786F]">
            Continue:
            {current.children.map((ch, i) => (
              <button
                key={`${ch.fen}-${i}`}
                type="button"
                onClick={() => goForward(i)}
                className="rounded-[6px] bg-[#35342E] px-2 py-0.5 font-mono text-[11px] font-bold text-[#81B64C] hover:bg-[#81B64C] hover:text-[#141311]"
              >
                {nodeLabel(ch, i)}
              </button>
            ))}
          </span>
        )}
        <button
          type="button"
          onClick={resetLine}
          className="rounded-[6px] border border-[#4A4840] px-2.5 py-1 text-xs font-semibold text-[#C9C5BC] hover:border-[#F7C631]"
          title="Reset the board to the original selected position"
        >
          Reset position
        </button>
        <span className="ml-auto font-mono text-[11px] text-[#7C786F]" aria-live="polite">
          {line.slice(1).map((s) => s.san).join(" ")}
          {line.length <= 1 && "—"}
        </span>
      </div>

      {/* engine panel */}
      <div className="mt-3 rounded-[10px] bg-[#22211C] p-3" aria-busy={curEval?.status === "loading"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[#7C786F]">
            Stockfish · depth {depth} · MultiPV 3
          </p>
          <div className="flex items-center gap-2">
            {depth < 18 && (
              <button
                type="button"
                onClick={() => setDepth((d) => Math.min(18, d + 4))}
                className="rounded-[6px] border border-[#4A4840] px-2 py-0.5 text-[11px] font-semibold text-[#C9C5BC] hover:border-[#81B64C]"
              >
                Deeper (+4)
              </button>
            )}
            {evalData?.cached && (
              <span className="rounded-[4px] bg-[#81B64C]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#81B64C]">cached</span>
            )}
          </div>
        </div>

        {curEval?.status === "loading" && (
          <div className="mt-2 space-y-1.5" aria-label="Engine is calculating">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-4 w-full animate-pulse rounded bg-[#3A3935]" style={{ opacity: 1 - i * 0.25 }} />
            ))}
            <p className="text-[11px] text-[#7C786F]">Stockfish is calculating — the board stays playable.</p>
          </div>
        )}
        {curEval?.status === "error" && (
          <div className="mt-2 flex items-center justify-between gap-3">
            <p className="text-xs text-[#FA8A7A]">{curEval.message}</p>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="flex-none rounded-[6px] border border-[#4A4840] px-2 py-1 text-[11px] font-semibold text-[#E9E7E2] hover:border-[#81B64C]"
            >
              Retry
            </button>
          </div>
        )}
        {curEval?.status === "ready" && evalData?.game_over && (
          <p className="mt-2 text-sm font-semibold text-[#F7C631]">{evalData.result_note} — no further engine evaluation.</p>
        )}
        {curEval?.status === "ready" && evalData && !evalData.game_over && (
          <ul className="mt-2 space-y-1.5">
            {evalData.candidates.slice(0, 3).map((c) => (
              <li key={`${c.rank}-${c.uci}`}>
                <button
                  type="button"
                  onClick={() => playCandidate(c.uci ?? "", c.san)}
                  className="group flex w-full items-center gap-2 rounded-[8px] bg-[#2A2926] px-2.5 py-1.5 text-left transition-colors hover:bg-[#35342E]"
                  title={c.pv_sans.length ? `Play ${c.san} and explore this line` : undefined}
                >
                  <span className="w-4 flex-none font-mono text-[11px] font-bold text-[#7C786F]">{c.rank}.</span>
                  <span className="w-14 flex-none font-mono text-sm font-bold text-[#81B64C] group-hover:underline">
                    {c.san ?? c.uci ?? "?"}
                  </span>
                  <span className="w-14 flex-none font-mono text-xs text-[#C9C5BC]">
                    {fmtEval(c.cp ?? null, c.mate ?? null)}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#7C786F]">
                    {c.pv_sans.slice(0, 5).join(" ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-[10px] leading-relaxed text-[#7C786F]">
          Moves and evaluations are computed by Stockfish. Drag pieces or click a candidate to build
          your own branches — this exploration never changes the original game.
        </p>
      </div>
    </div>
  );
}
