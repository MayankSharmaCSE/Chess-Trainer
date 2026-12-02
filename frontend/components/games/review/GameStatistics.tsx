"use client";

import { resultLabel, type AnalysisOut, type GameDetail } from "@/lib/bff";
import { CLASS_META, CLASS_ORDER, type ReviewStats, type SideStats } from "@/lib/review";
import { ClassificationIcon } from "./MoveClassification";

function AccuracyBar({ value }: { value: number | null }) {
  return (
    <div className="h-2 overflow-hidden rounded-full bg-[#35342E]">
      <div
        className="h-full rounded-full bg-[#81B64C] transition-all duration-500"
        style={{ width: `${value ?? 0}%` }}
      />
    </div>
  );
}

function PlayerCard({ name, color, stats }: { name: string; color: "white" | "black"; stats: SideStats }) {
  return (
    <div className="rounded-[12px] border border-[#3A3935] bg-[#26251F] p-4">
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className={`h-3.5 w-3.5 rounded-[3px] border ${
            color === "white" ? "border-[#C9C5BC] bg-[#F2F0EB]" : "border-[#55524B] bg-[#141311]"
          }`}
        />
        <p className="truncate text-sm font-semibold text-[#E9E7E2]">{name}</p>
        <p className="ml-auto text-[11px] uppercase tracking-wide text-[#7C786F]">{color}</p>
      </div>
      <div className="mt-3 flex items-end justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-wide text-[#A39F97]">Accuracy</p>
          <p className="font-display text-3xl font-extrabold text-[#F2F0EB]">
            {stats.accuracy != null ? stats.accuracy.toFixed(1) : "—"}
            <span className="text-base font-bold text-[#A39F97]">%</span>
          </p>
        </div>
        <div className="text-right">
          <p className="text-[11px] uppercase tracking-wide text-[#A39F97]" title="Heuristic estimate from accuracy vs the opponent's rating — not an official rating.">
            Est. performance
          </p>
          <p className="font-display text-2xl font-extrabold text-[#C9C5BC]">{stats.estRating ?? "—"}</p>
        </div>
      </div>
      <div className="mt-2">
        <AccuracyBar value={stats.accuracy} />
      </div>
      <p className="mt-2 text-[11px] text-[#7C786F]" title="Average centipawn loss per move (Stockfish).">
        {stats.moves} moves · ACPL {stats.meanLoss != null ? Math.round(stats.meanLoss) : "—"} cp
        {stats.meanLoss != null && ` (${(stats.meanLoss / 100).toFixed(2)} pawns/move)`}
      </p>
    </div>
  );
}

interface GameStatisticsProps {
  game: GameDetail;
  stats: ReviewStats;
  analysis: AnalysisOut;
  totalMoves: number;
}

/** Post-analysis dashboard: summary, per-side performance, class counts and phases. */
export default function GameStatistics({ game, stats, analysis, totalMoves }: GameStatisticsProps) {
  return (
    <section aria-label="Game statistics" className="mt-6 rounded-[14px] border border-[#3A3935] bg-[#2A2926] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg font-extrabold text-[#F2F0EB]">Game statistics</h2>
        <p className="text-[11px] text-[#7C786F]">
          {analysis.engine_version || analysis.engine_name} · depth {analysis.depth} · every move engine-checked
        </p>
      </div>

      {/* Game summary */}
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { k: "Result", v: resultLabel(game.user_result) },
          { k: "Moves", v: String(Math.ceil(totalMoves / 2)) },
          { k: "Opening", v: game.opening_name ?? "Unknown" },
          { k: "Time control", v: game.time_control ?? "—" },
        ].map((item) => (
          <div key={item.k} className="rounded-[10px] bg-[#26251F] px-3 py-2.5">
            <p className="text-[10px] uppercase tracking-wide text-[#7C786F]">{item.k}</p>
            <p className="mt-0.5 truncate text-sm font-semibold text-[#E9E7E2]" title={item.v}>{item.v}</p>
          </div>
        ))}
      </div>

      {/* Player performance */}
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <PlayerCard name={game.white_username ?? "White"} color="white" stats={stats.white} />
        <PlayerCard name={game.black_username ?? "Black"} color="black" stats={stats.black} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {/* Move class comparison */}
        <div className="rounded-[12px] border border-[#3A3935] bg-[#26251F] p-4">
          <div className="grid grid-cols-[1fr_3.2rem_3.2rem] items-center gap-x-2 text-[11px] font-semibold uppercase tracking-wide text-[#7C786F]">
            <span>Move quality</span>
            <span className="text-right">White</span>
            <span className="text-right">Black</span>
          </div>
          <ul className="mt-2 space-y-1">
            {CLASS_ORDER.map((cls) => (
              <li key={cls} className="grid grid-cols-[1fr_3.2rem_3.2rem] items-center gap-x-2 rounded-[6px] px-1 py-1 hover:bg-[#2E2D28]">
                <span className="flex items-center gap-2 text-sm text-[#E9E7E2]">
                  <ClassificationIcon classification={cls} size={16} />
                  {CLASS_META[cls].label}
                </span>
                <span className="text-right font-mono text-sm font-semibold text-[#C9C5BC]">{stats.white.counts[cls] ?? 0}</span>
                <span className="text-right font-mono text-sm font-semibold text-[#C9C5BC]">{stats.black.counts[cls] ?? 0}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Phase-wise accuracy */}
        <div className="rounded-[12px] border border-[#3A3935] bg-[#26251F] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#7C786F]">Accuracy by phase</p>
          <ul className="mt-3 space-y-4">
            {stats.white.phases.map((phase, i) => {
              const blackPhase = stats.black.phases[i];
              return (
                <li key={phase.phase}>
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-semibold text-[#E9E7E2]">{phase.phase}</span>
                    <span className="font-mono text-xs text-[#A39F97]">
                      {phase.accuracy != null ? phase.accuracy.toFixed(1) : "—"} / {blackPhase.accuracy != null ? blackPhase.accuracy.toFixed(1) : "—"}
                    </span>
                  </div>
                  <div className="mt-1.5 space-y-1">
                    <AccuracyBar value={phase.accuracy} />
                    <div className="h-2 overflow-hidden rounded-full bg-[#35342E]">
                      <div
                        className="h-full rounded-full bg-[#5CA8F0] transition-all duration-500"
                        style={{ width: `${blackPhase.accuracy ?? 0}%` }}
                      />
                    </div>
                  </div>
                  <p className="mt-1 text-[10px] text-[#7C786F]">
                    {phase.moves} white / {blackPhase.moves} black moves · green = White, blue = Black
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
}