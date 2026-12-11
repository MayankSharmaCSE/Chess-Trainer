"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ApiError } from "@/lib/bff";
import { openingsApi, replay, toUci, type CourseDetail, type OpeningBrief, type PositionInfo } from "@/lib/openings";
import { LineRow } from "../ExplorePanel";
import { Eco, Icon, I, Spinner, btn } from "../ui";
import type { RenderShell } from "./CourseTrainer";
import { CoachPanel } from "./Coach";

/**
 * Variation tree explorer. The tree is the opening database itself: at every
 * position the server lists the book replies (with how many named lines run
 * through each), so any alternative opponent response can be followed. Moves
 * outside the database are allowed but clearly marked as unexplored.
 *
 * `line` + `cursor` give browser-style navigation: stepping back keeps the
 * moves ahead (forward = redo); playing a different move branches from there.
 */
export default function VariationsMode({ course, render }: { course: CourseDetail; render: RenderShell }) {
  const start = course.theory_line?.uci ?? [];
  const [line, setLine] = useState<string[]>(start);
  const [cursor, setCursor] = useState(start.length);
  const [info, setInfo] = useState<{ key: string; data?: PositionInfo; error?: string } | null>(null);
  const [msg, setMsg] = useState<{ id: number; text: string } | null>(null);

  const path = useMemo(() => line.slice(0, cursor), [line, cursor]);
  const key = path.join(",");
  const game = useMemo(() => replay(line), [line]);

  useEffect(() => {
    const ctrl = new AbortController();
    openingsApi.position(path, ctrl.signal)
      .then((d) => setInfo({ key, data: d }))
      .catch((e) => {
        if (ctrl.signal.aborted) return;
        setInfo({ key, error: e instanceof ApiError ? e.message : "Could not load this position." });
      });
    return () => ctrl.abort();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = info?.key === key ? info : null;
  const pos = current?.data ?? null;

  function play(uci: string) {
    if (line[cursor] === uci) { setCursor(cursor + 1); return; } // same as the move ahead: just step forward
    setLine([...path, uci]);
    setCursor(cursor + 1);
  }
  const go = (i: number) => setCursor(Math.max(0, Math.min(game.sans.length, i)));
  const openLine = (o: OpeningBrief) => { setLine(o.uci); setCursor(o.uci.length); setMsg(null); };

  const fen = game.fens[cursor] ?? game.fens[0];
  const last = cursor > 0 ? line[cursor - 1] : null;
  const named = pos?.named_here ?? null;
  const known = pos ? pos.in_book && !pos.deviation : null;

  async function save(o: OpeningBrief) {
    try {
      await openingsApi.addRepertoire({ opening_id: o.id, color: course.side, folder: course.name });
      setMsg({ id: o.id, text: "Saved to your repertoire." });
    } catch (e) {
      setMsg({ id: o.id, text: e instanceof ApiError && e.status === 409 ? "Already in your repertoire." : "Could not save." });
    }
  }

  const board = {
    fen,
    lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] as [string, string] : null,
    interactive: true,
    free: true,
    onMove: (from: string, to: string) => { const u = toUci(fen, from, to); if (u) play(u); },
    arrows: (pos?.continuations ?? []).slice(0, 3).map((c, i) => ({
      from: c.uci.slice(0, 2), to: c.uci.slice(2, 4), color: (i === 0 ? "g" : "b") as "g" | "b",
    })),
    history: { sans: game.sans, current: cursor, onSelect: go },
    nav: { index: cursor, max: game.sans.length, go },
    onReset: () => { setLine([]); setCursor(0); },
    caption: known === null ? "Explorer" : known ? "Known theory" : "Unexplored",
  };

  const total = pos?.continuations.reduce((n, c) => n + c.lines, 0) ?? 0;
  const panel = (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 rounded-[10px] bg-[#1F1E1B] p-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-extrabold text-[#F2F0EB]">Variation tree</h2>
          {known !== null && (
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
              known ? "bg-[#81B64C]/15 text-[#9CCB6A]" : "bg-[#F7C631]/12 text-[#E8C766]"}`}>
              {known ? "Known theory" : "Unexplored"}
            </span>
          )}
        </div>
        <p className="text-[11.5px] leading-relaxed text-[#A39F97]">
          Move pieces for either side or pick a reply below. ← → step through the line; a different move starts a new branch.
        </p>

        {current?.error && <p className="text-[12px] text-[#FA8A7A]">{current.error}</p>}
        {!current && <Spinner />}

        {pos && (
          <>
            {(named ?? pos.opening) && (
              <div className="flex items-start gap-2">
                <Eco code={(named ?? pos.opening)!.eco} />
                <div className="min-w-0">
                  <p className="text-[13px] font-extrabold leading-snug text-[#F2F0EB]">{(named ?? pos.opening)!.name}</p>
                  <p className="text-[11px] text-[#A39F97]">
                    {named ? "Named position" : `Last named position at ply ${pos.matched_ply}`}
                  </p>
                </div>
              </div>
            )}

            {pos.deviation && (
              <p className="rounded-[8px] bg-[#F7C631]/10 px-3 py-2 text-[12px] leading-relaxed text-[#E8C766]">
                Left the database at {pos.deviation.move_number}{pos.deviation.color === "white" ? "." : "..."}{pos.deviation.san}.
                {pos.deviation.book_moves.length > 0 && (
                  <> Book moves there were {pos.deviation.book_moves.slice(0, 4).map((b) => b.san).join(", ")}.</>
                )}
                {" "}From here on there is no stored theory — ask the coach for an engine-checked assessment.
              </p>
            )}

            {pos.continuations.length > 0 ? (
              <div className="flex flex-col gap-1">
                <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">
                  {pos.turn === "white" ? "White" : "Black"} replies in the database ({pos.continuations.length})
                </p>
                <ul className="flex flex-col gap-0.5">
                  {pos.continuations.map((c) => (
                    <li key={c.uci}>
                      <button type="button" onClick={() => play(c.uci)}
                        className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] transition hover:bg-[#3A3935] ${
                          line[cursor] === c.uci ? "bg-[#3A3935]" : ""}`}>
                        <span className="w-14 flex-none font-mono font-bold text-[#F2F0EB]">{c.san}</span>
                        <span className="min-w-0 flex-1 truncate text-[#C9C5BC]">{c.opening?.name ?? "—"}</span>
                        <span className="relative h-1.5 w-12 flex-none overflow-hidden rounded-full bg-[#3A3935]">
                          <span className="absolute inset-y-0 left-0 bg-[#81B64C]" style={{ width: `${(100 * c.lines) / Math.max(1, total)}%` }} />
                        </span>
                        <span className="w-8 flex-none text-right text-[10.5px] text-[#7C786F]" title="Named lines through this move">{c.lines}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : known ? (
              <p className="text-[12px] text-[#A39F97]">End of the stored theory for this line.</p>
            ) : null}

            {named && (
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={btn} onClick={() => save(named)}><Icon d={I.plus} size={13} /> Save to repertoire</button>
                <Link href={`/openings/explorer?line=${path.join(",")}`} className={btn}><Icon d={I.search} size={13} /> Explorer</Link>
              </div>
            )}
            {named && msg?.id === named.id && <p className="text-[11px] font-semibold text-[#9CCB6A]">{msg.text}</p>}
          </>
        )}
      </div>

      {path.length > 0 && <CoachPanel key={key} moves={path} onPlayBook={play} />}

      <div className="flex flex-col gap-1">
        <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">
          Named variations ({course.variations}) · click to load
        </p>
        {course.theory_line && (
          <ul className="flex flex-col gap-0.5">
            <LineRow o={course.theory_line} onOpen={openLine} />
          </ul>
        )}
        <ul className="flex flex-col gap-0.5">
          {course.variation_roots.map((o) => <LineRow key={o.id} o={o} onOpen={openLine} depth={1} expandable />)}
        </ul>
        {course.variation_roots.length === 0 && <p className="text-xs text-[#A39F97]">No named sub-variations in the dataset.</p>}
        <p className="mt-1 text-[10.5px] leading-relaxed text-[#7C786F]">
          Positions are recognised however they are reached, so transpositions land on the same theory.
        </p>
      </div>
    </div>
  );

  return render(board, panel);
}
