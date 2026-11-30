"use client";

import { useRef } from "react";
import { CLASS_META, type GraphPoint } from "@/lib/review";

const W = 600;
const H = 120;
const MID = H / 2;
const MARKED = new Set(["BRILLIANT", "GREAT", "INACCURACY", "MISTAKE", "MISS", "BLUNDER"]);

interface EvaluationGraphProps {
  points: GraphPoint[];
  total: number;
  selected: number;
  onSelect: (ply: number) => void;
}

function y(value: number) {
  // ±1000 (mates) saturate at the edges; ±300cp fills most of the height.
  const clamped = Math.max(-1000, Math.min(1000, value));
  return MID - (clamped / 1000) * (MID - 6);
}

/** Interactive eval graph: real Stockfish evals, click any point to jump there. */
export default function EvaluationGraph({ points, total, selected, onSelect }: EvaluationGraphProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  if (points.length === 0 || total === 0) return null;

  const x = (ply: number) => (ply / total) * W;
  const coords = points.map((p) => ({ ...p, px: x(p.ply), py: y(p.value) }));
  const curve = coords.map((p, i) => `${i === 0 ? "M" : "L"}${p.px.toFixed(1)},${p.py.toFixed(1)}`).join(" ");
  const area = `${curve} L${coords[coords.length - 1].px.toFixed(1)},${MID} L${coords[0].px.toFixed(1)},${MID} Z`;
  const sel = coords.find((p) => p.ply === selected);

  function handleClick(e: React.MouseEvent<SVGSVGElement>) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const ply = Math.round(((e.clientX - rect.left) / rect.width) * total);
    onSelect(Math.max(0, Math.min(total, ply)));
  }

  return (
    <div className="rounded-[12px] border border-[#3A3935] bg-[#2A2926] p-3">
      <div className="mb-1.5 flex items-center justify-between">
        <p className="text-xs font-semibold uppercase tracking-wide text-[#A39F97]">Evaluation</p>
        <p className="text-[10px] text-[#7C786F]">Click to jump to a move</p>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="h-[110px] w-full cursor-crosshair rounded-[6px] bg-[#26251F]"
        preserveAspectRatio="none"
        onClick={handleClick}
        role="img"
        aria-label={`Evaluation graph, ${points.length} moves. Positive favors White.`}
      >
        <defs>
          <clipPath id="eg-above"><rect x="0" y="0" width={W} height={MID} /></clipPath>
          <clipPath id="eg-below"><rect x="0" y={MID} width={W} height={MID} /></clipPath>
        </defs>
        <path d={area} fill="#E9E7E2" opacity="0.85" clipPath="url(#eg-above)" />
        <path d={area} fill="#141311" opacity="0.9" clipPath="url(#eg-below)" />
        <line x1="0" y1={MID} x2={W} y2={MID} stroke="#7C786F" strokeWidth="1" strokeDasharray="4 4" />
        <path d={curve} fill="none" stroke="#81B64C" strokeWidth="1.6" />
        {coords.filter((p) => p.cls && MARKED.has(p.cls)).map((p) => (
          <circle key={p.ply} cx={p.px} cy={p.py} r="4.5" fill={CLASS_META[p.cls!].color} stroke="#1E1D1A" strokeWidth="1.2" />
        ))}
        {sel && (
          <g>
            <line x1={sel.px} y1="0" x2={sel.px} y2={H} stroke="#F2F0EB" strokeWidth="1.4" opacity="0.8" />
            <circle cx={sel.px} cy={sel.py} r="5" fill="#F2F0EB" stroke="#1E1D1A" strokeWidth="1.4" />
          </g>
        )}
      </svg>
    </div>
  );
}