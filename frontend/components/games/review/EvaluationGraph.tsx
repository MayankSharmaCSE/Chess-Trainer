"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CLASS_META, fmtEval, type GraphPoint } from "@/lib/review";

/** Marker radius by severity — bigger dots for the moves that matter. */
const MARKER_R: Record<string, number> = {
  BLUNDER: 6,
  MISS: 5.5,
  MISTAKE: 5,
  INACCURACY: 4.2,
  BRILLIANT: 5.5,
  GREAT: 5,
};
const MARKED = new Set(Object.keys(MARKER_R));

// Small vertical pad so saturated (mate / >cap) markers stay fully visible.
const PAD_Y = 10;

interface EvaluationGraphProps {
  points: GraphPoint[];
  total: number;
  selected: number;
  onSelect: (ply: number) => void;
  whiteName?: string;
  blackName?: string;
}

/** Catmull-Rom → cubic bezier: a smooth line that still passes through every eval. */
function smoothPath(pts: { px: number; py: number }[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0].px.toFixed(1)},${pts[0].py.toFixed(1)}`;
  let d = `M${pts[0].px.toFixed(1)},${pts[0].py.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.px + (p2.px - p0.px) / 6;
    const c1y = p1.py + (p2.py - p0.py) / 6;
    const c2x = p2.px - (p3.px - p1.px) / 6;
    const c2y = p2.py - (p3.py - p1.py) / 6;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2.px.toFixed(1)},${p2.py.toFixed(1)}`;
  }
  return d;
}

/**
 * Full-width responsive evaluation graph.
 * White-POV throughout: area above the midline = White advantage.
 * Real Stockfish evals only; the y-scale adapts to the game's actual range.
 */
export default function EvaluationGraph({
  points,
  total,
  selected,
  onSelect,
  whiteName = "White",
  blackName = "Black",
}: EvaluationGraphProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hoverPly, setHoverPly] = useState<number | null>(null);

  // Measure the container so the SVG maps 1:1 to pixels (no stretched viewBox).
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () =>
      setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Dynamic scale: the largest ordinary (non-mate) advantage in the game,
  // rounded up to a clean 50cp step, min ±1.5 so quiet games stay readable,
  // max ±5 so huge spikes saturate at the edge instead of flattening the rest.
  // Mates are handled separately (always pinned to the edge).
  const cap = useMemo(() => {
    let maxAbs = 0;
    for (const p of points) {
      if (p.mate != null) continue;
      maxAbs = Math.max(maxAbs, Math.abs(p.value));
    }
    return Math.min(500, Math.max(150, Math.ceil(maxAbs / 50) * 50));
  }, [points]);

  if (points.length === 0 || total === 0) return null;

  const { w, h } = size;
  const mid = h / 2;
  const x = (ply: number) => (ply / total) * w;
  const y = (value: number) => {
    const clamped = Math.max(-cap, Math.min(cap, value));
    return mid - (clamped / cap) * (mid - PAD_Y);
  };

  const coords = w > 0 && h > 0
    ? points.map((p) => ({ ...p, px: x(p.ply), py: y(p.value) }))
    : [];
  const byPly = new Map(coords.map((p) => [p.ply, p] as const));
  const curve = smoothPath(coords);
  const first = coords[0];
  const last = coords[coords.length - 1];
  const area =
    coords.length > 1
      ? `${curve} L${last.px.toFixed(1)},${mid.toFixed(1)} L${first.px.toFixed(1)},${mid.toFixed(1)} Z`
      : "";

  const selX = x(Math.min(selected, total));
  const selPoint = byPly.get(selected);
  const selY = selPoint ? selPoint.py : mid;
  const hoverPoint = hoverPly != null ? byPly.get(hoverPly) : undefined;

  function plyFromClientX(clientX: number): number {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.max(0, Math.min(total, Math.round(((clientX - rect.left) / rect.width) * total)));
  }

  const gridLevels = [cap, cap / 2, 0, -cap / 2, -cap];
  const showVerticals = total <= 120; // one line every 10 plies, only when it stays subtle

  return (
    <div className="rounded-[12px] border border-[#3A3935] bg-[#2A2926]">
      <div className="flex items-center justify-between px-3 pt-2.5">
        <p className="text-xs font-semibold uppercase tracking-wide text-[#A39F97]">Evaluation</p>
        <div className="flex items-center gap-3 text-[10px] text-[#7C786F]">
          <span className="hidden items-center gap-1 sm:flex">
            <span className="inline-block h-2 w-2 rounded-full bg-[#E9E7E2]" /> White advantage
          </span>
          <span className="hidden items-center gap-1 sm:flex">
            <span className="inline-block h-2 w-2 rounded-full bg-[#141311] ring-1 ring-[#4A4843]" /> Black advantage
          </span>
          <span>Click to jump to a move</span>
        </div>
      </div>

      <div ref={wrapRef} className="relative mt-1.5 h-[170px] w-full sm:h-[200px] lg:h-[220px]">
        {w > 0 && (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${w} ${h}`}
            width={w}
            height={h}
            className="absolute inset-0 cursor-crosshair rounded-b-[12px] bg-[#26251F]"
            onClick={(e) => onSelect(plyFromClientX(e.clientX))}
            onMouseMove={(e) => setHoverPly(plyFromClientX(e.clientX))}
            onMouseLeave={() => setHoverPly(null)}
            role="img"
            aria-label={`Evaluation graph, ${points.length} moves, scale plus or minus ${(cap / 100).toFixed(1)}. Positive favors White.`}
          >
            <defs>
              <clipPath id="eg-above">
                <rect x="0" y="0" width={w} height={mid} />
              </clipPath>
              <clipPath id="eg-below">
                <rect x="0" y={mid} width={w} height={mid} />
              </clipPath>
            </defs>

            {/* advantage regions (smooth curve, clipped above/below the midline) */}
            {area && (
              <>
                <path d={area} fill="#E9E7E2" opacity="0.9" clipPath="url(#eg-above)" />
                <path d={area} fill="#141311" opacity="0.92" clipPath="url(#eg-below)" />
              </>
            )}

            {/* subtle horizontal grid + eval labels */}
            {gridLevels.map((level) => {
              const gy = y(level);
              return (
                <g key={level}>
                  <line
                    x1="0"
                    y1={gy}
                    x2={w}
                    y2={gy}
                    stroke={level === 0 ? "#7C786F" : "#4A4843"}
                    strokeWidth="1"
                    strokeDasharray={level === 0 ? "4 4" : undefined}
                    opacity={level === 0 ? 0.7 : 0.35}
                  />
                  {level !== 0 && (
                    <text
                      x="4"
                      y={gy + (level > 0 ? 10 : -5)}
                      className="fill-[#7C786F] font-mono text-[9px]"
                      opacity="0.8"
                    >
                      {level > 0 ? "+" : "−"}
                      {(Math.abs(level) / 100).toFixed(1)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* vertical move-grid, every 10 plies */}
            {showVerticals &&
              Array.from({ length: Math.floor(total / 10) }, (_, i) => (i + 1) * 10).map((ply) => (
                <line
                  key={ply}
                  x1={x(ply)}
                  y1="0"
                  x2={x(ply)}
                  y2={h}
                  stroke="#3A3935"
                  strokeWidth="1"
                  opacity="0.4"
                />
              ))}

            {/* evaluation line */}
            <path d={curve} fill="none" stroke="#81B64C" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />

            {/* classification markers, sized by severity */}
            {coords
              .filter((p) => p.cls && MARKED.has(p.cls))
              .map((p) => (
                <circle
                  key={p.ply}
                  cx={p.px}
                  cy={p.py}
                  r={MARKER_R[p.cls!]}
                  fill={CLASS_META[p.cls!].color}
                  stroke="#1E1D1A"
                  strokeWidth="1.5"
                />
              ))}

            {/* hover crosshair */}
            {hoverPly != null && (
              <line
                x1={x(hoverPly)}
                y1="0"
                x2={x(hoverPly)}
                y2={h}
                stroke="#F2F0EB"
                strokeWidth="1"
                opacity="0.35"
                pointerEvents="none"
              />
            )}

            {/* selected move: vertical guide + dot, animated between moves */}
            <g
              style={{
                transform: `translate(${selX}px, ${selY}px)`,
                transition: "transform 150ms ease-out",
              }}
              pointerEvents="none"
            >
              <line x1="0" y1={-selY} x2="0" y2={h - selY} stroke="#F2F0EB" strokeWidth="1.4" opacity="0.8" />
              <circle cx="0" cy="0" r="7" fill="#F2F0EB" opacity="0.22" />
              <circle cx="0" cy="0" r="4.5" fill="#F2F0EB" stroke="#1E1D1A" strokeWidth="1.5" />
            </g>
          </svg>
        )}

        {/* hover tooltip (HTML overlay so text never distorts) */}
        {hoverPoint && (
          <div
            className="pointer-events-none absolute top-2 z-10 w-[132px] rounded-[8px] border border-[#4A4843] bg-[#1E1D1A]/95 px-2.5 py-2 shadow-lg"
            style={{
              left: Math.max(4, Math.min(hoverPoint.px - 66, w - 136)),
            }}
          >
            <p className="text-[11px] font-bold text-[#F2F0EB]">
              {hoverPoint.ply === 0
                ? "Start position"
                : `${hoverPoint.ply % 2 === 1 ? whiteName : blackName} · ${hoverPoint.san}`}
            </p>
            <p className="mt-0.5 font-mono text-[11px] text-[#C9C5BC]">
              {fmtEval(hoverPoint.cp, hoverPoint.mate)}
              <span className="ml-1 text-[9px] text-[#7C786F]">(White POV)</span>
            </p>
            {hoverPoint.cls && CLASS_META[hoverPoint.cls] && (
              <p className="mt-1 flex items-center gap-1.5 text-[10px]" style={{ color: CLASS_META[hoverPoint.cls].color }}>
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: CLASS_META[hoverPoint.cls].color }}
                />
                {CLASS_META[hoverPoint.cls].label} {CLASS_META[hoverPoint.cls].icon}
              </p>
            )}
          </div>
        )}
      </div>

      <p className="px-3 pb-2 pt-1 text-[10px] text-[#7C786F]">
        Scale: ±{(cap / 100).toFixed(1)}{cap < 500 ? " (auto-fit to this game)" : ""} · mates and larger
        edges saturate at the top/bottom · line and markers show Stockfish evals after each move
      </p>
    </div>
  );
}
