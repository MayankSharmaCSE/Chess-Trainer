"use client";

import Board, { type BoardArrow } from "@/components/landing/Board";
import { classMeta } from "@/lib/review";

export interface PlayerInfo {
  name: string;
  rating: number | null;
  color: "white" | "black";
  clock: string | null;
  captured: string[];
  advantage: number; // show +N only when this side is ahead
}

/** Name / rating / captured pieces / clock strip above or below the board. */
export function PlayerBar({ player }: { player: PlayerInfo }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden="true"
          className={`h-4 w-4 flex-none rounded-[4px] border ${
            player.color === "white" ? "border-[#C9C5BC] bg-[#F2F0EB]" : "border-[#55524B] bg-[#26251F]"
          }`}
        />
        <p className="truncate text-sm font-semibold text-[#E9E7E2]">
          {player.name}
          {player.rating != null && <span className="ml-1.5 font-normal text-[#A39F97]">({player.rating})</span>}
        </p>
        {player.captured.length > 0 && (
          <span className="font-chesspieces hidden truncate text-sm leading-none text-[#A39F97] sm:inline" aria-label="Captured pieces">
            {player.captured.join("")}
            {player.advantage > 0 && <span className="ml-1 font-sans text-xs font-semibold text-[#C9C5BC]">+{player.advantage}</span>}
          </span>
        )}
      </div>
      {player.clock && (
        <span className="flex-none rounded-[6px] bg-[#26251F] px-2.5 py-1 font-mono text-sm font-semibold tabular-nums text-[#E9E7E2]">
          {player.clock}
        </span>
      )}
    </div>
  );
}

interface ChessBoardProps {
  fen: string;
  lastMove: [string, string] | null;
  orientation: "white" | "black";
  label: string;
  /** Classification of the move just played — tints the from/to squares. */
  classification?: string | null;
  /** Engine best move for the selected position (drawn as a green arrow). */
  bestUci?: string | null;
  playedUci?: string | null;
  showBestArrow?: boolean;
  /** Analysis workspace only: click/drag moves. Off by default (Review page). */
  interactive?: boolean;
  onMove?: (from: string, to: string) => void;
}

/** Review board: reuses the landing Board with orientation, class tint and best-move arrow. */
export default function ChessBoard({
  fen,
  lastMove,
  orientation,
  label,
  classification,
  bestUci,
  playedUci,
  showBestArrow = true,
  interactive = false,
  onMove,
}: ChessBoardProps) {
  const meta = classMeta(classification);
  const arrows: BoardArrow[] = [];
  if (showBestArrow && bestUci && bestUci.length >= 4 && bestUci !== playedUci) {
    arrows.push({ from: bestUci.slice(0, 2), to: bestUci.slice(2, 4), color: "#81B64C" });
  }
  return (
    <Board
      fen={fen}
      lastMove={lastMove}
      lastMoveColor={meta?.color ?? "#F2C94C"}
      arrows={arrows}
      orientation={orientation}
      label={label}
      pieceSize="text-[clamp(24px,5.2vw,52px)]"
      interactive={interactive}
      draggablePieces={interactive}
      onMove={onMove}
    />
  );
}