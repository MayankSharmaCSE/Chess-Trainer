"use client";

import React, { useEffect } from "react";

/* ---------- Pawn promotion picker ---------- */

export type PromotionPiece = "q" | "r" | "b" | "n";

const PROMOTION_CHOICES: { piece: PromotionPiece; name: string; glyph: string }[] = [
  { piece: "q", name: "Queen", glyph: "♛" },
  { piece: "r", name: "Rook", glyph: "♜" },
  { piece: "b", name: "Bishop", glyph: "♝" },
  { piece: "n", name: "Knight", glyph: "♞" },
];

/** Same glyph styling as InteractiveBoard so the choices match the board's pieces. */
const PIECE_STYLE: Record<"white" | "black", React.CSSProperties> = {
  white: { color: "#FFFFFF", WebkitTextStroke: "0.03em #2B2926", filter: "drop-shadow(0 0.035em 0.02em rgba(0,0,0,0.38))" },
  black: { color: "#2E2B28", WebkitTextStroke: "0.012em #6E6A64", filter: "drop-shadow(0 0.035em 0.02em rgba(0,0,0,0.38))" },
};

export default function PromotionPicker({
  color,
  square,
  onSelect,
  onCancel,
}: {
  color: "white" | "black";
  square: string;
  onSelect: (piece: PromotionPiece) => void;
  onCancel: () => void;
}) {
  // Q/R/B/N pick a piece, Escape cancels.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "escape") {
        e.preventDefault();
        onCancel();
      } else if (k === "q" || k === "r" || k === "b" || k === "n") {
        e.preventDefault();
        onSelect(k);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSelect, onCancel]);

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Choose promotion piece"
        className="w-full max-w-sm rounded-[10px] border border-[#3A3935] bg-[#262421] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="font-display text-base font-bold text-white">Promote your pawn</h3>
        <p className="mt-1 text-xs text-[#A39F97]">
          Choose a piece for <span className="font-mono font-bold text-[#F2F0EB]">{square}</span> — or press Q, R, B, N.
        </p>
        <div className="mt-4 grid grid-cols-4 gap-2">
          {PROMOTION_CHOICES.map((c, i) => (
            <button
              key={c.piece}
              type="button"
              autoFocus={i === 0}
              onClick={() => onSelect(c.piece)}
              aria-label={`Promote to ${c.name}`}
              className="group flex flex-col items-center gap-1 rounded-[6px] border border-transparent py-3 transition odd:bg-[#EEEED2] even:bg-[#8CA395] hover:border-[#81B64C] hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#81B64C]"
            >
              <span
                className="font-chesspieces text-[44px] leading-none transition-transform group-hover:scale-110"
                style={PIECE_STYLE[color]}
              >
                {c.glyph}
              </span>
              <span className="text-[11px] font-bold text-[#312E2B]">{c.name}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="mt-4 w-full rounded-[6px] bg-[#3A3935] py-2 text-xs font-semibold text-[#E9E7E2] transition hover:bg-[#4A4840]"
        >
          Cancel (Esc)
        </button>
      </div>
    </div>
  );
}
