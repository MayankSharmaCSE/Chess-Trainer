"use client";

import React, { useMemo, useState } from "react";
import { Chess, Square } from "chess.js";

interface InteractiveBoardProps {
  fen: string;
  orientation?: "white" | "black";
  lastMove?: [string, string] | null;
  interactive?: boolean;
  isCheck?: boolean;
  isCheckmate?: boolean;
  onMove?: (from: string, to: string) => void;
  className?: string;
  /** Side the human plays. Defaults to orientation; set this to allow flipping
   *  the view while still moving pieces (used by Endgame Drills). */
  playerColor?: "white" | "black";
  /** Squares to pulse-highlight (e.g. a hint's best move). */
  highlightSquares?: string[];
  /** Analysis mode: allow moving whichever side is to move (both colours),
   *  ignoring playerColor. Used by the Detailed Analysis workspace. */
  freeMovement?: boolean;
  /** Teaching overlays (Opening Training): arrows and coloured squares. */
  arrows?: BoardArrow[];
  squareMarks?: SquareMark[];
}

export type MarkColor = "g" | "r" | "b" | "y";
export interface BoardArrow { from: string; to: string; color?: MarkColor }
export interface SquareMark { square: string; color?: MarkColor }

const MARK_RGB: Record<MarkColor, string> = {
  g: "21,120,27",
  r: "210,58,58",
  b: "47,127,214",
  y: "230,176,32",
};

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const RANKS = ["8", "7", "6", "5", "4", "3", "2", "1"];

/* Chess.com-inspired board palette. */
const LIGHT = "#EEEED2";
const DARK = "#8CA395";
const COORD_ON_LIGHT = "#6E8A7A";
const COORD_ON_DARK = "#EEEED2";

const GLYPH: Record<string, string> = {
  k: "♚",
  q: "♛",
  r: "♜",
  b: "♝",
  n: "♞",
  p: "♟",
};

const PIECE_NAMES: Record<string, string> = {
  k: "King",
  q: "Queen",
  r: "Rook",
  b: "Bishop",
  n: "Knight",
  p: "Pawn",
};

/* Solid glyphs for both sides; stroke and shadow scale with the glyph (em),
   so pieces keep the same proportions at every board size. */
const PIECE_STYLE: Record<"w" | "b", React.CSSProperties> = {
  w: {
    color: "#FFFFFF",
    WebkitTextStroke: "0.03em #2B2926",
    filter: "drop-shadow(0 0.035em 0.02em rgba(0,0,0,0.38))",
  },
  b: {
    color: "#2E2B28",
    WebkitTextStroke: "0.012em #6E6A64",
    filter: "drop-shadow(0 0.035em 0.02em rgba(0,0,0,0.38))",
  },
};

const CHECK_BG =
  "radial-gradient(circle, rgba(255,40,40,0.95) 0%, rgba(231,0,0,0.75) 28%, rgba(169,0,0,0.25) 62%, rgba(169,0,0,0) 78%)";

export default function InteractiveBoard({
  fen,
  orientation = "white",
  lastMove,
  interactive = true,
  isCheck = false,
  isCheckmate = false,
  onMove,
  className = "",
  playerColor,
  highlightSquares,
  freeMovement = false,
  arrows,
  squareMarks,
}: InteractiveBoardProps) {
  const [selectedSquare, setSelectedSquare] = useState<string | null>(null);
  const [draggedSquare, setDraggedSquare] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);

  const game = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return new Chess();
    }
  }, [fen]);

  const turn = game.turn(); // 'w' or 'b'
  const moverColor = playerColor ?? orientation;
  const isTurn = freeMovement || (moverColor === "white" && turn === "w") || (moverColor === "black" && turn === "b");

  // Determine legal destination squares for currently selected or dragged piece
  const activeSquare = selectedSquare || draggedSquare;
  const legalTargets = useMemo(() => {
    if (!activeSquare) return [] as string[];
    try {
      const moves = game.moves({ square: activeSquare as Square, verbose: true });
      return moves.map((m) => m.to as string);
    } catch {
      return [] as string[];
    }
  }, [activeSquare, game]);

  // Find king square for check/checkmate indicator
  const kingSquare = useMemo(() => {
    if (!isCheck && !isCheckmate) return null;
    const currentTurn = game.turn();
    const board = game.board();
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const piece = board[r][f];
        if (piece && piece.type === "k" && piece.color === currentTurn) {
          return `${FILES[f]}${8 - r}`;
        }
      }
    }
    return null;
  }, [game, isCheck, isCheckmate]);

  // Coordinate display based on orientation
  const displayedRanks = orientation === "white" ? RANKS : [...RANKS].reverse();
  const displayedFiles = orientation === "white" ? FILES : [...FILES].reverse();

  function handleSquareClick(sq: string, pieceColor: "w" | "b" | null) {
    if (!interactive) return;

    // If already selected a piece and clicked another square
    if (selectedSquare) {
      if (sq === selectedSquare) {
        setSelectedSquare(null);
        return;
      }
      if (legalTargets.includes(sq)) {
        onMove?.(selectedSquare, sq);
        setSelectedSquare(null);
        return;
      }
    }

    // Select piece if it's the mover's piece and player's turn
    if (pieceColor && pieceColor === turn && isTurn) {
      setSelectedSquare(sq);
    } else {
      setSelectedSquare(null);
    }
  }

  function handleDragStart(e: React.DragEvent, sq: string, pieceColor: "w" | "b") {
    if (!interactive || !isTurn || pieceColor !== turn) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData("text/plain", sq);
    e.dataTransfer.effectAllowed = "move";
    setDraggedSquare(sq);
    setSelectedSquare(sq);
  }

  function handleDragOver(e: React.DragEvent, sq: string) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOver !== sq) setDragOver(sq);
  }

  function handleDrop(e: React.DragEvent, targetSq: string) {
    e.preventDefault();
    const fromSq = e.dataTransfer.getData("text/plain") || draggedSquare;
    setDraggedSquare(null);
    setDragOver(null);

    if (fromSq && fromSq !== targetSq) {
      // Validate with chess.js
      try {
        const moves = game.moves({ square: fromSq as Square, verbose: true });
        if (moves.some((m) => m.to === targetSq)) {
          onMove?.(fromSq, targetSq);
          setSelectedSquare(null);
          return;
        }
      } catch {
        // ignore
      }
    }
    setSelectedSquare(null);
  }

  return (
    <div
      className={`relative aspect-square w-full select-none overflow-hidden rounded-[4px] shadow-[0_6px_24px_rgba(0,0,0,0.45)] ${className}`}
      style={{ containerType: "inline-size" }}
    >
      <div className="grid h-full w-full grid-cols-8 grid-rows-8">
        {displayedRanks.map((rank, ri) =>
          displayedFiles.map((file, fi) => {
            const sq = `${file}${rank}`;
            const fileIndex = FILES.indexOf(file);
            const rankIndex = parseInt(rank, 10);
            const isDark = (fileIndex + rankIndex) % 2 === 0;

            const piece = game.get(sq as Square);
            const isSelected = selectedSquare === sq;
            const isLastMove = lastMove && (lastMove[0] === sq || lastMove[1] === sq);
            const isLegalTarget = legalTargets.includes(sq);
            const isKingInCheck = kingSquare === sq;
            const isDragOver = dragOver === sq && isLegalTarget;

            const pieceColor = piece ? piece.color : null;
            const canDrag = interactive && isTurn && pieceColor === turn;
            const coordColor = isDark ? COORD_ON_DARK : COORD_ON_LIGHT;

            return (
              <div
                key={sq}
                onClick={() => handleSquareClick(sq, pieceColor)}
                onDragOver={(e) => handleDragOver(e, sq)}
                onDragLeave={() => dragOver === sq && setDragOver(null)}
                onDrop={(e) => handleDrop(e, sq)}
                style={{ backgroundColor: isDark ? DARK : LIGHT }}
                className={`relative flex items-center justify-center ${
                  canDrag ? "cursor-grab active:cursor-grabbing" : isLegalTarget ? "cursor-pointer" : ""
                }`}
                role="button"
                tabIndex={0}
                aria-label={`${sq} ${piece ? `${piece.color === "w" ? "White" : "Black"} ${PIECE_NAMES[piece.type]}` : "Empty"}`}
              >
                {/* Last move + selected square: Chess.com-style yellow tint */}
                {(isLastMove || isSelected) && (
                  <span
                    className="pointer-events-none absolute inset-0"
                    style={{ backgroundColor: isSelected ? "rgba(246,246,105,0.72)" : "rgba(246,246,105,0.5)" }}
                  />
                )}

                {/* King in check / checkmate */}
                {isKingInCheck && (
                  <span
                    className="pointer-events-none absolute inset-0"
                    style={{ background: CHECK_BG, opacity: isCheckmate ? 1 : 0.85 }}
                  />
                )}

                {/* Teaching mark (coloured square) */}
                {squareMarks?.filter((m) => m.square === sq).slice(0, 1).map((m) => (
                  <span key="mark" className="pointer-events-none absolute inset-0 z-[4]"
                    style={{ backgroundColor: `rgba(${MARK_RGB[m.color ?? "g"]},0.42)`, boxShadow: `inset 0 0 0 0.5cqw rgba(${MARK_RGB[m.color ?? "g"]},0.85)` }} />
                ))}

                {/* Hint highlight (best-move suggestion) */}
                {highlightSquares?.includes(sq) && (
                  <span className="pointer-events-none absolute inset-0 z-[5] bg-[#4C9FFF]/35 ring-[0.45cqw] ring-inset ring-[#4C9FFF]" />
                )}

                {/* Drop-target outline while dragging */}
                {isDragOver && (
                  <span className="pointer-events-none absolute inset-0 z-[6] ring-[0.6cqw] ring-inset ring-white/70" />
                )}

                {/* Legal move indicator: dot on empty square, ring on capture */}
                {isLegalTarget &&
                  (piece ? (
                    <span className="pointer-events-none absolute inset-0 z-20 rounded-full border-[0.9cqw] border-black/15" />
                  ) : (
                    <span className="pointer-events-none absolute z-20 h-[32%] w-[32%] rounded-full bg-black/15" />
                  ))}

                {/* Piece */}
                {piece && (
                  <div
                    draggable={canDrag}
                    onDragStart={(e) => handleDragStart(e, sq, piece.color)}
                    onDragEnd={() => {
                      setDraggedSquare(null);
                      setDragOver(null);
                    }}
                    className={`relative z-10 flex h-full w-full items-center justify-center select-none ${
                      draggedSquare === sq ? "opacity-40" : ""
                    }`}
                  >
                    <span
                      className="font-chesspieces select-none leading-none text-[length:var(--board-piece-size,10.2cqw)]"
                      style={PIECE_STYLE[piece.color]}
                    >
                      {GLYPH[piece.type]}
                    </span>
                  </div>
                )}

                {/* Rank coordinate (left edge) */}
                {fi === 0 && (
                  <span
                    className="bz-coord pointer-events-none absolute left-[5%] top-[3%] z-[15] font-bold leading-none text-[length:clamp(8px,1.9cqw,15px)]"
                    style={{ color: coordColor }}
                  >
                    {rank}
                  </span>
                )}

                {/* File coordinate (bottom edge) */}
                {ri === 7 && (
                  <span
                    className="bz-coord pointer-events-none absolute bottom-[3%] right-[6%] z-[15] font-bold leading-none text-[length:clamp(8px,1.9cqw,15px)]"
                    style={{ color: coordColor }}
                  >
                    {file}
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>
      {arrows && arrows.length > 0 && <ArrowLayer arrows={arrows} orientation={orientation} />}
    </div>
  );
}

/** Arrows drawn over the board in an 8x8 viewBox (one unit per square).
 *  Knight moves are drawn as an L, like on a real analysis board. */
function ArrowLayer({ arrows, orientation }: { arrows: BoardArrow[]; orientation: "white" | "black" }) {
  const centre = (sq: string): [number, number] => {
    const f = FILES.indexOf(sq[0]);
    const r = parseInt(sq[1], 10) - 1;
    return orientation === "white" ? [f + 0.5, 7 - r + 0.5] : [7 - f + 0.5, r + 0.5];
  };
  return (
    <svg viewBox="0 0 8 8" className="pointer-events-none absolute inset-0 z-30 h-full w-full" aria-hidden="true">
      {arrows.map((a, i) => {
        if (!/^[a-h][1-8]$/.test(a.from) || !/^[a-h][1-8]$/.test(a.to) || a.from === a.to) return null;
        const [x1, y1] = centre(a.from);
        const [x2, y2] = centre(a.to);
        const dx = x2 - x1;
        const dy = y2 - y1;
        const knight = (Math.abs(dx) === 1 && Math.abs(dy) === 2) || (Math.abs(dx) === 2 && Math.abs(dy) === 1);
        // Corner of the L: go the long way first.
        const [cx, cy] = knight ? (Math.abs(dx) > Math.abs(dy) ? [x2, y1] : [x1, y2]) : [x1, y1];
        const lx = knight ? x2 - cx : dx;
        const ly = knight ? y2 - cy : dy;
        const len = Math.hypot(lx, ly);
        const ux = lx / len;
        const uy = ly / len;
        const head = 0.42;
        const bx = x2 - ux * head; // base of the arrow head
        const by = y2 - uy * head;
        const px = -uy * 0.24;
        const py = ux * 0.24;
        const sx = knight ? x1 : x1 + ux * 0.28;
        const sy = knight ? y1 : y1 + uy * 0.28;
        const color = `rgba(${MARK_RGB[a.color ?? "g"]},0.82)`;
        const d = knight ? `M${sx} ${sy} L${cx} ${cy} L${bx} ${by}` : `M${sx} ${sy} L${bx} ${by}`;
        return (
          <g key={`${a.from}${a.to}${i}`}>
            <path d={d} stroke={color} strokeWidth={0.17} strokeLinecap="round" strokeLinejoin="round" fill="none" />
            <polygon points={`${x2},${y2} ${bx + px},${by + py} ${bx - px},${by - py}`} fill={color} />
          </g>
        );
      })}
    </svg>
  );
}
