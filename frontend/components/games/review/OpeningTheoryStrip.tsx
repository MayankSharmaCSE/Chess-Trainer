"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Chess } from "chess.js";
import { openingsApi, type Identification } from "@/lib/openings";

/** Opening identification for a reviewed game: name, ECO, where the game
 * left known theory (and who left it), with links into the Opening Explorer. */
export default function OpeningTheoryStrip({ pgn, userColor }: { pgn: string; userColor: string | null }) {
  // Keyed by the PGN it belongs to, so a new game never shows the old result.
  const [result, setResult] = useState<{ pgn: string; info: Identification | null } | null>(null);

  const ucis = useMemo(() => {
    try {
      const g = new Chess();
      g.loadPgn(pgn);
      return g.history({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
    } catch {
      return [];
    }
  }, [pgn]);

  useEffect(() => {
    let alive = true;
    openingsApi.identifyPgn(pgn)
      .then((r) => { if (alive) setResult({ pgn, info: r }); })
      .catch(() => { if (alive) setResult({ pgn, info: null }); });
    return () => { alive = false; };
  }, [pgn]);

  const info = result?.pgn === pgn ? result.info : null;
  if (!info || !info.opening) return null;
  const o = info.opening;
  const dev = info.deviation;
  const byUser = dev && userColor ? dev.color === userColor : null;
  const bookLine = ucis.slice(0, info.book_ply);
  const moveLabel = dev ? `${dev.move_number}${dev.color === "white" ? "." : "..."} ${dev.san}` : "";

  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[10px] border border-[#3A3935] bg-[#2A2926] px-3 py-2 text-xs">
      <span className="rounded-[4px] bg-[#1A1917] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#C9C5BC]">{o.eco}</span>
      <Link href={`/openings/explorer?line=${o.uci.join(",")}`} className="font-semibold text-[#F2F0EB] underline-offset-2 hover:text-[#81B64C] hover:underline">
        {o.name}
      </Link>
      {dev ? (
        <span className="text-[#C9C5BC]">
          Left theory at <b className="font-mono text-[#F7C631]">{moveLabel}</b>
          {byUser != null && <> ({byUser ? "your move" : "opponent's move"})</>}
          {dev.book_moves.length > 0 && (
            <> · theory: <span className="font-mono text-[#E9E7E2]">{dev.book_moves.slice(0, 3).map((b) => b.san).join(", ")}</span></>
          )}
        </span>
      ) : (
        <span className="text-[#9CCB6A]">All {info.total_plies} plies stayed in known theory</span>
      )}
      <Link href={`/openings/explorer?line=${bookLine.join(",")}`} className="ml-auto font-semibold text-[#A39F97] hover:text-[#F2F0EB]">
        {dev ? "Explore the book position →" : "Open in Explorer →"}
      </Link>
    </div>
  );
}
