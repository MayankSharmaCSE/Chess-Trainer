"use client";

interface AnalysisNavigationProps {
  ply: number;
  total: number;
  playing: boolean;
  onSeek: (ply: number) => void;
  onTogglePlay: () => void;
  orientation: "white" | "black";
  onFlip: () => void;
}

/** First / prev / play-pause / next / last + board flip. Keyboard: ← → Space. */
export default function AnalysisNavigation({
  ply,
  total,
  playing,
  onSeek,
  onTogglePlay,
  orientation,
  onFlip,
}: AnalysisNavigationProps) {
  const btn =
    "grid h-10 flex-1 place-items-center rounded-[8px] bg-[#35342E] text-sm text-[#E9E7E2] transition-colors hover:bg-[#4A4840] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#81B64C] disabled:opacity-40 disabled:hover:bg-[#35342E]";
  return (
    <div className="mt-2 flex items-center gap-1.5" aria-label="Game navigation">
      <button type="button" aria-label="First move" className={btn} disabled={ply === 0} onClick={() => onSeek(0)}>
        ⏮
      </button>
      <button type="button" aria-label="Previous move" className={btn} disabled={ply === 0} onClick={() => onSeek(ply - 1)}>
        ◀
      </button>
      <button
        type="button"
        aria-label={playing ? "Pause replay" : "Play replay"}
        className={`${btn} ${playing ? "bg-[#81B64C] text-[#1E1D1A] hover:bg-[#92C75D]" : ""}`}
        onClick={onTogglePlay}
      >
        {playing ? "⏸" : "▶"}
      </button>
      <button type="button" aria-label="Next move" className={btn} disabled={ply >= total} onClick={() => onSeek(ply + 1)}>
        ▶
      </button>
      <button type="button" aria-label="Last move" className={btn} disabled={ply >= total} onClick={() => onSeek(total)}>
        ⏭
      </button>
      <button
        type="button"
        aria-label={`Flip board (currently ${orientation} at bottom)`}
        title="Flip board"
        className={`${btn} max-w-12`}
        onClick={onFlip}
      >
        ⇅
      </button>
    </div>
  );
}