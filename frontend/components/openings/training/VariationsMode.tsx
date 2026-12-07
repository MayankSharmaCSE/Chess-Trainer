"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ApiError } from "@/lib/bff";
import { openingsApi, replay, type CourseDetail, type LineDetail, type OpeningBrief } from "@/lib/openings";
import { LineRow } from "../ExplorePanel";
import { Bullets, Eco, Icon, I, Spinner, btn } from "../ui";
import type { RenderShell } from "./CourseTrainer";

/** Every named variation under the course's opening (ECO dataset), expandable,
 *  each loadable on the board and studied in the Explorer. */
export default function VariationsMode({ course, render }: { course: CourseDetail; render: RenderShell }) {
  const [selected, setSelected] = useState<OpeningBrief | null>(course.theory_line);
  const [detail, setDetail] = useState<LineDetail | null>(null);
  const [view, setView] = useState<{ id: number; ply: number } | null>(null);
  const [msg, setMsg] = useState<{ id: number; text: string } | null>(null);

  useEffect(() => {
    if (!selected) return;
    let alive = true;
    openingsApi.line(selected.id).then((d) => { if (alive) setDetail(d); }).catch(() => {});
    return () => { alive = false; };
  }, [selected]);

  const line = selected ? replay(selected.uci) : null;
  const max = line ? line.sans.length : 0;
  const ply = selected && view?.id === selected.id ? view.ply : max;
  const shownDetail = detail && selected && detail.id === selected.id ? detail : null;
  const notes = useMemo(() => new Map(shownDetail?.moves_detail.map((m) => [m.ply, m]) ?? []), [shownDetail]);

  function open(o: OpeningBrief) {
    setSelected(o);
    setMsg(null);
  }

  async function save() {
    if (!selected) return;
    try {
      await openingsApi.addRepertoire({ opening_id: selected.id, color: course.side, folder: course.name });
      setMsg({ id: selected.id, text: "Saved to your repertoire." });
    } catch (e) {
      setMsg({ id: selected.id, text: e instanceof ApiError && e.status === 409 ? "Already in your repertoire." : "Could not save." });
    }
  }

  const go = (i: number) => selected && setView({ id: selected.id, ply: Math.max(0, Math.min(max, i)) });
  const at = line && ply > 0 ? line.fens[ply] : null;
  const uciAt = selected && ply > 0 ? selected.uci[ply - 1] : null;

  const board = line && selected ? {
    fen: at ?? line.fens[0],
    lastMove: uciAt ? [uciAt.slice(0, 2), uciAt.slice(2, 4)] as [string, string] : null,
    history: { sans: line.sans, current: ply, onSelect: go },
    nav: { index: ply, max, go },
    onReset: () => go(0),
    caption: selected.eco,
  } : { fen: course.fen };

  const note = notes.get(ply);
  const panel = (
    <div className="flex flex-col gap-3">
      {selected && (
        <div className="flex flex-col gap-2 rounded-[10px] bg-[#1F1E1B] p-3">
          <div className="flex items-start gap-2">
            <Eco code={selected.eco} />
            <div className="min-w-0">
              <p className="text-[13px] font-extrabold leading-snug text-[#F2F0EB]">{selected.name}</p>
              <p className="font-mono text-[11px] text-[#A39F97]">{selected.moves}</p>
            </div>
          </div>
          {note && ply > 0 && (
            <p className="text-[12.5px] leading-relaxed text-[#D9D6CF]">
              <b className="font-mono">{note.san}</b> {note.note}
              {note.note_source === "generated" && <span className="ml-1 text-[10px] text-[#7C786F]">(generated)</span>}
            </p>
          )}
          {!shownDetail && <Spinner />}
          {shownDetail?.theory?.summary && <p className="text-[12.5px] leading-relaxed text-[#C9C5BC]">{shownDetail.theory.summary}</p>}
          {shownDetail?.theory?.ideas && <Bullets items={shownDetail.theory.ideas.slice(0, 3)} />}
          {shownDetail && shownDetail.continuations.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">Book moves next:</span>
              {shownDetail.continuations.slice(0, 6).map((c) => (
                <button key={c.uci} type="button" disabled={!c.opening}
                  onClick={() => c.opening && open(c.opening)}
                  title={c.opening?.name ?? "No named line"}
                  className="rounded-[4px] bg-[#3A3935] px-1.5 py-0.5 font-mono text-[11px] text-[#E9E7E2] hover:bg-[#4A4840] disabled:opacity-60">
                  {c.san}
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={btn} onClick={save}><Icon d={I.plus} size={13} /> Save to repertoire</button>
            <Link href={`/openings/explorer?line=${selected.uci.join(",")}`} className={btn}><Icon d={I.search} size={13} /> Study in Explorer</Link>
            <Link href={`/openings/explorer?tab=learn&opening=${selected.id}`} className={btn}><Icon d={I.book} size={13} /> Learn vs Stockfish</Link>
          </div>
          {msg?.id === selected.id && <p className="text-[11px] font-semibold text-[#9CCB6A]">{msg.text}</p>}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">
          Variations ({course.variations}) · expand to go deeper
        </p>
        {course.theory_line && (
          <ul className="flex flex-col gap-0.5">
            <LineRow o={course.theory_line} onOpen={open} />
          </ul>
        )}
        <ul className="flex flex-col gap-0.5">
          {course.variation_roots.map((o) => <LineRow key={o.id} o={o} onOpen={open} depth={1} expandable />)}
        </ul>
        {course.variation_roots.length === 0 && <p className="text-xs text-[#A39F97]">No named sub-variations in the dataset.</p>}
        <p className="mt-1 text-[10.5px] leading-relaxed text-[#7C786F]">
          Transpositions: the Explorer recognises a position however it was reached, so &quot;Study in Explorer&quot; shows every move order into it.
        </p>
      </div>
    </div>
  );

  return render(board, panel);
}
