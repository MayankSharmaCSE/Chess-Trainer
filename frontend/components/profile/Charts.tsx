"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { formatShortDate } from "@/lib/profile";

/* -------------------------------- sparkline ------------------------------- */

export function Sparkline({
  values,
  className = "",
  stroke = "#34d399",
}: {
  values: number[];
  className?: string;
  stroke?: string;
}) {
  if (values.length < 2) {
    return <span className="block h-7 w-full rounded border border-dashed border-slate-800" aria-hidden="true" />;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * 100;
    const y = 26 - ((value - min) / span) * 22;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <svg viewBox="0 0 100 28" preserveAspectRatio="none" className={`h-7 w-full ${className}`} role="img" aria-label={`Rating trend ${values[0]} to ${values[values.length - 1]}`}>
      <polygon points={`0,28 ${points.join(" ")} 100,28`} fill={stroke} fillOpacity="0.1" />
      <polyline
        points={points.join(" ")}
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/* ------------------------------- rating chart ----------------------------- */

export interface RatingSeriesPoint {
  rating: number;
  playedAt: string | null;
  result?: string | null;
  opponent?: string | null;
  gameId?: number;
}

const RESULT_TEXT: Record<string, { label: string; tone: string }> = {
  win: { label: "Win", tone: "text-emerald-300" },
  loss: { label: "Loss", tone: "text-rose-300" },
  draw: { label: "Draw", tone: "text-slate-300" },
};

function formatLongDate(iso: string | null): string {
  if (!iso) return "Unknown date";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

function formatTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/**
 * Rating history line. Every point is one game's recorded rating, so the
 * tooltip shows exactly the value the point is drawn at.
 *
 * Interaction (pointer events cover mouse, touch and pen):
 *  - hover / drag across the chart: the nearest game is highlighted with a
 *    marker, a vertical guide line and a tooltip;
 *  - click / tap: pins that point (click it again, or press Escape, to unpin);
 *  - keyboard: focus the chart, then ←/→ (Home/End) step through games.
 */
export function RatingChart({ points }: { points: RatingSeriesPoint[] }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);

  // A new series (time control / platform switch) clears the selection.
  const seriesKey = `${points.length}:${points[0]?.playedAt ?? ""}:${points.at(-1)?.playedAt ?? ""}`;
  const [lastKey, setLastKey] = useState(seriesKey);
  if (lastKey !== seriesKey) {
    setLastKey(seriesKey);
    setHover(null);
    setPinned(null);
  }

  if (points.length === 0) {
    return (
      <div className="flex h-44 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
        No rated games in this time control yet.
      </div>
    );
  }

  const ratings = points.map((point) => point.rating);
  const rawMin = Math.min(...ratings);
  const rawMax = Math.max(...ratings);
  const pad = Math.max(10, Math.round((rawMax - rawMin) * 0.15));
  const min = rawMin - pad;
  const max = rawMax + pad;

  const W = 640;
  const H = 200;
  const PX = 10;
  const PY = 16;
  const x = (index: number) =>
    points.length === 1 ? W / 2 : PX + (index / (points.length - 1)) * (W - PX * 2);
  const y = (rating: number) => H - PY - ((rating - min) / (max - min)) * (H - PY * 2);
  const line = points
    .map((point, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)} ${y(point.rating).toFixed(1)}`)
    .join(" ");
  const area = `${line} L ${x(points.length - 1).toFixed(1)} ${H - PY} L ${x(0).toFixed(1)} ${H - PY} Z`;
  const first = points[0];
  const last = points[points.length - 1];
  const delta = last.rating - first.rating;

  const active = hover ?? pinned;
  const activePoint = active != null ? points[active] : null;

  /** Nearest game to a pointer position (points are evenly spaced in x). */
  function indexAt(clientX: number): number | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0) return null;
    const vx = ((clientX - rect.left) / rect.width) * W;
    if (points.length === 1) return 0;
    const raw = ((vx - PX) / (W - PX * 2)) * (points.length - 1);
    return Math.min(points.length - 1, Math.max(0, Math.round(raw)));
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const current = active ?? points.length - 1;
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = Math.max(0, current - 1);
    else if (event.key === "ArrowRight") next = Math.min(points.length - 1, current + 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = points.length - 1;
    else if (event.key === "Escape") {
      setPinned(null);
      setHover(null);
      return;
    }
    if (next != null) {
      event.preventDefault();
      setHover(null);
      setPinned(next);
    }
  }

  // Tooltip placement in % of the plot, kept inside the chart: flip to the
  // left/right edge near the sides, and below the point near the top.
  let tipStyle: React.CSSProperties | undefined;
  let tipClass = "";
  if (activePoint && active != null) {
    const left = (x(active) / W) * 100;
    const top = (y(activePoint.rating) / H) * 100;
    const alignX = left < 22 ? "0%" : left > 78 ? "-100%" : "-50%";
    const below = top < 45;
    tipStyle = {
      left: `${left}%`,
      top: `${top}%`,
      transform: `translate(${alignX}, ${below ? "14px" : "calc(-100% - 14px)"})`,
    };
    tipClass = below ? "origin-top" : "origin-bottom";
  }
  const res = activePoint?.result ? RESULT_TEXT[activePoint.result] : undefined;
  const prev = active != null && active > 0 ? points[active - 1] : null;
  const change = activePoint && prev ? activePoint.rating - prev.rating : null;

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Rating over time</p>
        <span
          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${
            delta > 0
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : delta < 0
                ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                : "border-slate-700 bg-slate-800/60 text-slate-400"
          }`}
        >
          {delta > 0 ? "+" : ""}
          {delta}
        </span>
      </div>

      <div className="mt-2 flex gap-2">
        <div className="flex flex-col justify-between py-3 font-mono text-[10px] text-slate-600">
          <span>{rawMax}</span>
          <span>{rawMin}</span>
        </div>
        <div className="relative min-w-0 flex-1">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            className="block h-auto w-full cursor-crosshair touch-pan-y select-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
            role="img"
            tabIndex={0}
            aria-label={`Rating chart from ${first.rating} to ${last.rating}, high ${rawMax}, low ${rawMin}. Use the left and right arrow keys to inspect each game.`}
            onPointerMove={(event) => setHover(indexAt(event.clientX))}
            onPointerDown={(event) => {
              // Touch has no hover: show the touched point right away.
              if (event.pointerType !== "mouse") setHover(indexAt(event.clientX));
            }}
            onPointerLeave={() => setHover(null)}
            onPointerCancel={() => setHover(null)}
            onClick={(event) => {
              const index = indexAt(event.clientX);
              if (index == null) return;
              setPinned((p) => (p === index ? null : index));
            }}
            onKeyDown={onKeyDown}
            onBlur={() => setHover(null)}
          >
            {[0, 0.5, 1].map((fraction) => (
              <line
                key={fraction}
                x1={PX}
                x2={W - PX}
                y1={PY + fraction * (H - PY * 2)}
                y2={PY + fraction * (H - PY * 2)}
                stroke="#1e293b"
                strokeWidth="1"
                strokeDasharray="4 6"
              />
            ))}
            <path d={area} fill="#34d399" fillOpacity="0.1" />
            <path d={line} fill="none" stroke="#34d399" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
            {points.map((point, index) => (
              <circle
                key={`${point.gameId ?? point.playedAt ?? "point"}-${index}`}
                cx={x(index)}
                cy={y(point.rating)}
                r={index === points.length - 1 ? 4 : 2}
                fill={index === points.length - 1 ? "#151515" : "#34d399"}
                stroke="#34d399"
                strokeWidth={index === points.length - 1 ? 2 : 1}
                opacity={active != null && active !== index ? 0.35 : index === points.length - 1 ? 1 : 0.55}
              />
            ))}
            {activePoint && active != null && (
              <g pointerEvents="none">
                {/* crosshair: vertical guide through the selected game */}
                <line
                  x1={x(active)}
                  x2={x(active)}
                  y1={PY / 2}
                  y2={H - PY / 2}
                  stroke="#94a3b8"
                  strokeOpacity="0.55"
                  strokeWidth="1"
                  strokeDasharray="3 4"
                />
                <line
                  x1={PX}
                  x2={W - PX}
                  y1={y(activePoint.rating)}
                  y2={y(activePoint.rating)}
                  stroke="#94a3b8"
                  strokeOpacity="0.18"
                  strokeWidth="1"
                />
                <circle cx={x(active)} cy={y(activePoint.rating)} r="10" fill="#34d399" fillOpacity="0.18" />
                <circle
                  cx={x(active)}
                  cy={y(activePoint.rating)}
                  r="5.5"
                  fill="#151515"
                  stroke="#34d399"
                  strokeWidth="2.5"
                />
              </g>
            )}
          </svg>

          {activePoint && (
            <div
              role="status"
              aria-live="polite"
              style={tipStyle}
              className={`pointer-events-none absolute z-10 w-max min-w-[150px] max-w-[220px] rounded-lg border border-slate-700 bg-[#1b1b1b]/95 px-3 py-2 shadow-xl shadow-black/40 backdrop-blur-sm transition-[left,top,transform] duration-100 ease-out ${tipClass}`}
            >
              <p className="flex items-baseline gap-2">
                <span className="font-mono text-xl font-extrabold leading-none text-white">{activePoint.rating}</span>
                {change != null && change !== 0 && (
                  <span className={`font-mono text-[11px] font-bold ${change > 0 ? "text-emerald-300" : "text-rose-300"}`}>
                    {change > 0 ? "+" : ""}
                    {change}
                  </span>
                )}
                <span className="ml-auto text-[10px] font-semibold uppercase tracking-wider text-slate-500">Rating</span>
              </p>
              <p className="mt-1.5 text-[11px] text-slate-300">
                {formatLongDate(activePoint.playedAt)}
                {formatTime(activePoint.playedAt) && (
                  <span className="text-slate-500"> · {formatTime(activePoint.playedAt)}</span>
                )}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Game #{(active ?? 0) + 1}
                <span className="text-slate-600"> of {points.length}</span>
                {res && <span className={`font-semibold ${res.tone}`}> · {res.label}</span>}
              </p>
              {activePoint.opponent && (
                <p className="mt-0.5 truncate text-[11px] text-slate-500">vs {activePoint.opponent}</p>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2 pl-6 text-[10px] text-slate-600">
        <span>{formatShortDate(first.playedAt)}</span>
        <span className="text-center">
          {pinned != null && points[pinned]?.gameId != null ? (
            <Link href={`/games/${points[pinned].gameId}`} className="font-semibold text-emerald-300 hover:underline">
              Open game #{pinned + 1} →
            </Link>
          ) : (
            <>
              {points.length} rated game{points.length === 1 ? "" : "s"}
              <span className="hidden sm:inline"> · hover or tap a point</span>
            </>
          )}
        </span>
        <span>{formatShortDate(last.playedAt)}</span>
      </div>
    </div>
  );
}

/* ---------------------------------- donut --------------------------------- */

export interface DonutSegment {
  label: string;
  value: number;
  color: string;
}

export function Donut({
  segments,
  centerValue,
  centerLabel,
}: {
  segments: DonutSegment[];
  centerValue: string;
  centerLabel: string;
}) {
  const total = segments.reduce((sum, segment) => sum + segment.value, 0);
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const lengths = segments.map((segment) =>
    total > 0 ? (segment.value / total) * circumference : 0,
  );
  const offsets = lengths.map((_, index) =>
    lengths.slice(0, index).reduce((sum, length) => sum + length, 0),
  );

  return (
    <div className="relative mx-auto h-36 w-36">
      <svg viewBox="0 0 120 120" className="h-full w-full" role="img" aria-label={segments.map((s) => `${s.label}: ${s.value}`).join(", ")}>
        <circle cx="60" cy="60" r={radius} fill="none" stroke="#1e293b" strokeWidth="12" />
        {segments.map((segment, index) => (
          <circle
            key={segment.label}
            cx="60"
            cy="60"
            r={radius}
            fill="none"
            stroke={segment.color}
            strokeWidth="12"
            strokeDasharray={`${lengths[index]} ${circumference - lengths[index]}`}
            strokeDashoffset={-offsets[index]}
            transform="rotate(-90 60 60)"
          >
            <title>{`${segment.label}: ${segment.value}`}</title>
          </circle>
        ))}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-mono text-2xl font-extrabold text-white">{centerValue}</span>
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{centerLabel}</span>
      </div>
    </div>
  );
}

/* ------------------------------ phase bars -------------------------------- */

export interface PhaseBucket {
  phase: string;
  blunders: number;
  mistakes: number;
  inaccuracies: number;
  total: number;
}

export function PhaseBars({ phases }: { phases: PhaseBucket[] }) {
  const max = Math.max(1, ...phases.map((phase) => phase.blunders + phase.mistakes + phase.inaccuracies));
  return (
    <div>
      <div className="flex flex-wrap gap-3 text-[10px] font-semibold text-slate-400">
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-rose-500" /> Blunders</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-amber-400" /> Mistakes</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-sky-400" /> Inaccuracies</span>
      </div>
      <div className="mt-3 space-y-3">
        {phases.map((phase) => {
          const total = phase.blunders + phase.mistakes + phase.inaccuracies;
          return (
            <div key={phase.phase}>
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-300">{phase.phase}</span>
                <span className="font-mono text-[11px] text-slate-500">
                  {phase.blunders}B · {phase.mistakes}M · {phase.inaccuracies}I
                </span>
              </div>
              <div
                className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-slate-800"
                role="img"
                aria-label={`${phase.phase}: ${phase.blunders} blunders, ${phase.mistakes} mistakes, ${phase.inaccuracies} inaccuracies`}
              >
                {phase.blunders > 0 && <span className="bg-rose-500" style={{ width: `${(phase.blunders / max) * 100}%` }} />}
                {phase.mistakes > 0 && <span className="bg-amber-400" style={{ width: `${(phase.mistakes / max) * 100}%` }} />}
                {phase.inaccuracies > 0 && <span className="bg-sky-400" style={{ width: `${(phase.inaccuracies / max) * 100}%` }} />}
                {total === 0 && <span className="w-full bg-slate-800" />}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------- progress bar ----------------------------- */

export function ProgressTrack({
  value,
  tone = "bg-emerald-400",
  className = "",
}: {
  value: number;
  tone?: string;
  className?: string;
}) {
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-slate-800 ${className}`}>
      <div className={`h-full rounded-full ${tone} transition-[width]`} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}
