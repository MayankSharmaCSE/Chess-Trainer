"use client";

import { useEffect, useState } from "react";
import { Chess } from "chess.js";
import { ApiError } from "@/lib/bff";
import { openingsApi, replay, type RatingBands } from "@/lib/openings";
import { Spinner } from "../ui";

function moveLabel(ply: number, san: string): string {
  const n = Math.ceil(ply / 2);
  return ply % 2 === 1 ? `${n}.${san}` : `${n}...${san}`;
}

/**
 * "What players at each rating play here": one row per move, one column per
 * rating band (share of games and White's score). Numbers come from the
 * Lichess opening explorer through the backend; when it is not configured the
 * reason is shown instead of anything made up.
 *
 * With `course`, a row says whether the course covers the move and what the
 * course answers; `drill` lets the user click a row to go one level deeper
 * (the move plus the course's answer).
 */
export default function RatingBandsTable({ moves, course, drill = false, title }: {
  moves: string[];
  course?: string;
  drill?: boolean;
  title?: (path: string[], turn: "white" | "black" | undefined) => string;
}) {
  const [path, setPath] = useState<string[]>(moves);
  const key = path.join(",");
  const [state, setState] = useState<{ key: string; data?: RatingBands; error?: string } | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    openingsApi.ratingBands(path, course, ctrl.signal)
      .then((d) => setState({ key, data: d }))
      .catch((e) => {
        if (!ctrl.signal.aborted) setState({ key, error: e instanceof ApiError ? e.message : "Could not load the numbers." });
      });
    return () => ctrl.abort();
  }, [key, course]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = state?.key === key ? state : null;
  const data = current?.data;
  const sans = replay(path).sans;
  const base = moves.length;

  function deeper(uci: string, answer: string[]) {
    const next = [...path, uci];
    if (answer.length) {
      try {
        const g = new Chess();
        for (const u of next) g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
        const m = g.move(answer[0]);
        next.push(m.from + m.to + (m.promotion ?? ""));
      } catch { /* keep the opponent move only */ }
    }
    setPath(next);
  }

  const heading = title ? title(path, data?.turn) : (data?.turn === "white" ? "White" : "Black") + " plays";

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="text-[13px] font-extrabold text-[#F2F0EB]">{heading}</h3>
        {path.length > 0 && (
          <span className="font-mono text-[11px] text-[#A39F97]">
            after {sans.map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}.${s}` : s)).join(" ")}
          </span>
        )}
        {path.length > base && (
          <button type="button" onClick={() => setPath(path.slice(0, Math.max(base, path.length - 2)))}
            className="ml-auto text-[11px] font-semibold text-[#9CCB6A] hover:underline">← Back</button>
        )}
      </div>

      {!current && <div className="py-6"><Spinner /></div>}
      {current?.error && <p className="text-[12px] text-[#FA8A7A]">{current.error}</p>}
      {data && !data.available && (
        <div className="rounded-[10px] border border-dashed border-[#4A4840] px-3 py-3 text-[12px] leading-relaxed text-[#A39F97]">
          <p className="font-semibold text-[#D9D6CF]">Rating-band numbers are not connected yet.</p>
          <p className="mt-1">{data.reason}</p>
        </div>
      )}
      {data?.available && data.bands && data.moves && (
        <>
          <div className="overflow-x-auto rounded-[10px] border border-[#3A3935]">
            <table className="w-full min-w-[560px] border-collapse text-left text-[12px]">
              <thead>
                <tr className="bg-[#1F1E1B] text-[10px] uppercase tracking-wide text-[#7C786F]">
                  <th className="px-3 py-2 font-bold">{data.turn === "white" ? "White" : "Black"} plays</th>
                  {data.bands.map((b) => (
                    <th key={b.id} className="px-3 py-2 font-bold">
                      <span className="block text-[#C9C5BC]">{b.label}</span>
                      <span className="font-semibold normal-case">{b.enough ? `${b.games.toLocaleString()} games` : "too few games"}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.moves.length === 0 && (
                  <tr><td colSpan={5} className="px-3 py-4 text-center text-[#A39F97]">No games reached this position.</td></tr>
                )}
                {data.moves.map((m) => {
                  const label = moveLabel(path.length + 1, m.san);
                  const canDrill = drill && path.length - base < 6;
                  return (
                    <tr key={m.uci} className="border-t border-[#3A3935]">
                      <td className="px-3 py-2 align-top">
                        {canDrill ? (
                          <button type="button" onClick={() => deeper(m.uci, m.course_answer)}
                            className="font-mono font-bold text-[#F2F0EB] underline decoration-[#4A4840] underline-offset-2 hover:decoration-[#81B64C]"
                            title="See what is played next">{label}</button>
                        ) : <span className="font-mono font-bold text-[#F2F0EB]">{label}</span>}
                        {course && (m.course_answer.length > 0 ? (
                          <span className="mt-0.5 block text-[10.5px] text-[#9CCB6A]">course: …{m.course_answer.join(" / ")}</span>
                        ) : m.in_course ? (
                          <span className="mt-0.5 block text-[10.5px] text-[#9CCB6A]">in the course</span>
                        ) : (
                          <span className="mt-0.5 block text-[10.5px] text-[#7C786F]">not in the course</span>
                        ))}
                      </td>
                      {m.cells.map((c, i) => (
                        <td key={i} className="px-3 py-2 align-top">
                          {c ? (
                            <>
                              <div className="flex items-center gap-2">
                                <span className="w-10 font-mono font-bold text-[#F2F0EB]">{Math.round(c.share)}%</span>
                                <span className="relative h-1.5 w-14 overflow-hidden rounded-full bg-[#3A3935]">
                                  <span className="absolute inset-y-0 left-0 bg-[#81B64C]" style={{ width: `${Math.min(100, c.share)}%` }} />
                                </span>
                              </div>
                              <span className="text-[10.5px] text-[#A39F97]">
                                {c.white_score == null ? `${c.games.toLocaleString()} games` : `White scores ${c.white_score}%`}
                              </span>
                            </>
                          ) : <span className="text-[#5E5B55]">–</span>}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-[10.5px] leading-relaxed text-[#7C786F]">{data.source}</p>
        </>
      )}
    </div>
  );
}
