"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { MoveAnalysis } from "@/lib/bff";
import type { VNode } from "@/lib/analysisTree";
import { ClassificationIcon } from "./MoveClassification";

/**
 * Chess.com-style move list for the analysis workspace: the original game as
 * numbered rows, with every user variation shown in place (nested lines in
 * parentheses). Any move is clickable — game move or variation move — and
 * the position on the board is exactly that node's FEN. The node on the board
 * is highlighted, and the moves leading to it are emphasised so the active
 * variation is obvious. Variation heads carry a delete (×) control.
 */

interface MoveTreeProps {
  tree: VNode;
  path: number[];
  /** Length of the original game (plies). */
  total: number;
  movesByPly: Map<number, MoveAnalysis>;
  onSelect: (path: number[]) => void;
  onDelete: (path: number[]) => void;
}

const samePath = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const isPrefix = (a: number[], b: number[]) => a.length <= b.length && a.every((v, i) => v === b[i]);

/** Move number + whether the move was White's, from the FEN after it. */
function moveMeta(n: VNode): { no: number; white: boolean } {
  const [, turn, , , , full] = n.fen.split(" ");
  const fm = parseInt(full, 10) || 1;
  return turn === "b" ? { no: fm, white: true } : { no: fm - 1, white: false };
}

export default function MoveTree({ tree, path, total, movesByPly, onSelect, onDelete }: MoveTreeProps) {
  const boxRef = useRef<HTMLDivElement>(null);

  // Keep the node on the board in view while navigating.
  useEffect(() => {
    const el = boxRef.current?.querySelector<HTMLElement>("[data-active='true']");
    el?.scrollIntoView({ block: "nearest" });
  }, [path]);

  const varTok = (n: VNode, p: number[], showNo: boolean, head: boolean) => {
    const { no, white } = moveMeta(n);
    const active = samePath(p, path);
    const onLine = !active && isPrefix(p, path);
    return (
      <span key={`t${p.join(".")}`} className="inline-flex items-center">
        <button
          type="button"
          data-active={active ? "true" : undefined}
          onClick={() => onSelect(p)}
          aria-current={active ? "step" : undefined}
          className={`rounded-[4px] px-1 py-px font-mono text-[12px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#81B64C] ${
            active
              ? "bg-[#81B64C] text-[#141311]"
              : onLine
                ? "bg-[#F7C631]/15 text-[#F7C631]"
                : "text-[#D9C27A] hover:bg-[#35342E] hover:text-[#F7C631]"
          }`}
        >
          {showNo || white ? <span className="mr-0.5 opacity-70">{white ? `${no}.` : `${no}…`}</span> : null}
          {n.san}
        </button>
        {head && (
          <button
            type="button"
            onClick={() => onDelete(p)}
            aria-label={`Delete variation starting ${n.san}`}
            title="Delete this variation"
            className="ml-px rounded-[3px] px-0.5 text-[11px] leading-none text-[#7C786F] hover:bg-[#FA412D]/20 hover:text-[#FA8A7A]"
          >
            ×
          </button>
        )}
      </span>
    );
  };

  /** A variation line from `start`, with nested alternatives in parentheses. */
  const line = (start: VNode, startPath: number[]): ReactNode[] => {
    const out: ReactNode[] = [varTok(start, startPath, true, true)];
    let n = start;
    let p = startPath;
    let showNo = false;
    while (n.children.length) {
      const parentPath = p;
      const [main, ...alts] = n.children;
      p = [...parentPath, 0];
      out.push(varTok(main, p, showNo, false));
      showNo = false;
      alts.forEach((alt, i) => {
        const ap = [...parentPath, i + 1];
        out.push(
          <span key={`(${ap.join(".")}`} className="inline-flex flex-wrap items-center gap-x-0.5 text-[#7C786F]">
            ({line(alt, ap)})
          </span>,
        );
        showNo = true;
      });
      n = main;
    }
    return out;
  };

  const block = (key: string, lines: { node: VNode; path: number[] }[]) => (
    <div key={key} className="my-1 ml-6 space-y-1 border-l-2 border-[#F7C631]/40 py-0.5 pl-2">
      {lines.map(({ node, path: lp }) => (
        <div key={lp.join(".")} className="flex flex-wrap items-center gap-x-0.5 gap-y-1 leading-tight">
          {line(node, lp)}
        </div>
      ))}
    </div>
  );

  const gameTok = (ply: number, n: VNode, p: number[]) => {
    const active = samePath(p, path);
    const onLine = !active && isPrefix(p, path);
    const cls = movesByPly.get(ply)?.classification;
    return (
      <button
        type="button"
        data-active={active ? "true" : undefined}
        onClick={() => onSelect(p)}
        aria-current={active ? "step" : undefined}
        className={`flex min-w-0 items-center gap-1.5 rounded-[6px] px-2 py-1 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#81B64C] ${
          active ? "bg-[#81B64C]/25 text-white ring-1 ring-inset ring-[#81B64C]/70" : onLine ? "text-white" : "text-[#C9C5BC] hover:bg-[#35342E]"
        }`}
      >
        <span className="truncate font-mono text-[13px] font-semibold">{n.san}</span>
        {cls && <ClassificationIcon classification={cls} size={14} />}
      </button>
    );
  };

  // Mainline rows; a ply that has alternatives closes its row and is
  // followed by the variation block (the Black reply then starts a new row).
  const rows: ReactNode[] = [];
  let node = tree;
  let p: number[] = [];
  let row: { no: number; w?: ReactNode; b?: ReactNode } | null = null;
  const flush = () => {
    if (!row) return;
    const r = row;
    rows.push(
      <div key={`r${rows.length}`} className="grid grid-cols-[2.2rem_1fr_1fr] items-center gap-1">
        <span className="text-right font-mono text-[11px] text-[#7C786F]">{r.no}.</span>
        {r.w ?? <span className="px-2 font-mono text-[13px] text-[#7C786F]">…</span>}
        {r.b ?? <span />}
      </div>,
    );
    row = null;
  };
  for (let ply = 1; ply <= total && node.children.length; ply++) {
    const parent = node;
    const parentPath = p;
    const child = parent.children[0];
    p = [...parentPath, 0];
    const { no, white } = moveMeta(child);
    if (white) {
      flush();
      row = { no, w: gameTok(ply, child, p) };
    } else {
      if (!row) row = { no };
      row.b = gameTok(ply, child, p);
      flush();
    }
    const alts = parent.children.slice(1).map((alt, i) => ({ node: alt, path: [...parentPath, i + 1] }));
    if (alts.length) {
      flush();
      rows.push(block(`v${ply}`, alts));
    }
    node = child;
  }
  flush();
  // Moves played on from the game's final position.
  if (node.children.length) {
    rows.push(
      <p key="after" className="mt-1 px-2 text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">
        After the final move
      </p>,
    );
    rows.push(block("vend", node.children.map((c, i) => ({ node: c, path: [...p, i] }))));
  }

  return (
    <div ref={boxRef} className="space-y-0.5 overflow-y-auto p-2" aria-label="Moves and variations">
      <button
        type="button"
        data-active={path.length === 0 ? "true" : undefined}
        onClick={() => onSelect([])}
        className={`mb-1 rounded-[6px] px-2 py-0.5 text-[11px] font-semibold ${
          path.length === 0 ? "bg-[#81B64C]/25 text-white" : "text-[#7C786F] hover:bg-[#35342E]"
        }`}
      >
        Starting position
      </button>
      {rows}
    </div>
  );
}
