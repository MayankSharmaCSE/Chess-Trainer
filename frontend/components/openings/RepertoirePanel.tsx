"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/bff";
import { openingsApi, replay, START_FEN, type OpeningBrief, type RepertoireEntry } from "@/lib/openings";
import { ColorToggle, Eco, Empty, ErrorLine, I, Icon, OpeningPicker, Section, Spinner, btn, btnPrimary, input, type BoardView } from "./ui";

interface Props {
  active: boolean;
  setView: (v: BoardView) => void;
  /** Bumped when another tab saves a line, so the list reloads. */
  version: number;
  onExplore: (line: string[]) => void;
  onLearn: (openingId: number) => void;
  onPractice: (openingId: number, color: "white" | "black") => void;
}

export default function RepertoirePanel({ active, setView, version, onExplore, onLearn, onPractice }: Props) {
  const [entries, setEntries] = useState<RepertoireEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [side, setSide] = useState<"white" | "black">("white");
  const [adding, setAdding] = useState<OpeningBrief | null>(null);
  const [folder, setFolder] = useState("");
  const [selected, setSelected] = useState<RepertoireEntry | null>(null);

  const reload = useCallback(() => {
    openingsApi.repertoire().then(setEntries).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load your repertoire."));
  }, []);
  useEffect(() => { reload(); }, [reload, version]);

  useEffect(() => {
    if (!active) return;
    setView({ fen: selected ? fenOf(selected) : START_FEN, interactive: false, orientation: side });
  }, [active, selected, side, setView]);

  async function add() {
    if (!adding) return;
    setError(null);
    try {
      await openingsApi.addRepertoire({ opening_id: adding.id, color: side, folder: folder || null });
      setAdding(null);
      setFolder("");
      reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save.");
    }
  }

  async function update(e: RepertoireEntry, patch: Partial<Pick<RepertoireEntry, "folder" | "notes" | "favorite">>) {
    try {
      const upd = await openingsApi.updateRepertoire(e.id, patch);
      setEntries((list) => list?.map((x) => (x.id === upd.id ? upd : x)) ?? null);
      if (selected?.id === upd.id) setSelected(upd);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not update.");
    }
  }

  async function remove(e: RepertoireEntry) {
    try {
      await openingsApi.deleteRepertoire(e.id);
      if (selected?.id === e.id) setSelected(null);
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not remove.");
    }
  }

  const mine = (entries ?? []).filter((e) => e.color === side);
  const folders = new Map<string, RepertoireEntry[]>();
  for (const e of [...mine].sort((a, b) => Number(b.favorite) - Number(a.favorite))) {
    const key = e.folder ?? "Unsorted";
    folders.set(key, [...(folders.get(key) ?? []), e]);
  }
  const counts = { white: (entries ?? []).filter((e) => e.color === "white").length, black: (entries ?? []).filter((e) => e.color === "black").length };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <ColorToggle value={side} onChange={(c) => { setSide(c); setSelected(null); }} />
        <span className="text-[11px] text-[#7C786F]">White {counts.white} · Black {counts.black}</span>
      </div>
      <ErrorLine message={error} />

      <Section title={`Add to your ${side === "white" ? "White" : "Black"} repertoire`}>
        {adding ? (
          <div className="flex flex-col gap-2 rounded-[8px] bg-[#2A2926] p-2.5">
            <p className="text-[13px] font-bold text-[#F2F0EB]"><Eco code={adding.eco} /> <span className="ml-1">{adding.name}</span></p>
            <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="Folder (optional), e.g. vs 1.e4" className={`${input} py-1.5 text-xs`} maxLength={64} />
            <div className="flex gap-1.5">
              <button type="button" className={btnPrimary} onClick={add}><Icon d={I.plus} size={12} /> Add</button>
              <button type="button" className={btn} onClick={() => setAdding(null)}>Cancel</button>
            </div>
          </div>
        ) : (
          <OpeningPicker onPick={setAdding} placeholder="Find a line to add…" />
        )}
      </Section>

      {!entries ? <Spinner /> : mine.length === 0 ? (
        <Empty>No {side === "white" ? "White" : "Black"} lines saved yet. Add one above or press <b>Save</b> on any opening in the explorer.</Empty>
      ) : (
        [...folders.entries()].map(([name, items]) => (
          <Section key={name} title={name}>
            <ul className="flex flex-col gap-1.5">
              {items.map((e) => (
                <Entry key={`${e.id}-${e.updated_at}`} e={e} selected={selected?.id === e.id} onSelect={() => setSelected(selected?.id === e.id ? null : e)}
                  onUpdate={(p) => update(e, p)} onRemove={() => remove(e)}
                  onExplore={() => onExplore(e.opening.uci)} onLearn={() => onLearn(e.opening.id)} onPractice={() => onPractice(e.opening.id, e.color)} />
              ))}
            </ul>
          </Section>
        ))
      )}
    </div>
  );
}

function fenOf(e: RepertoireEntry): string {
  const { fens } = replay(e.opening.uci);
  return fens[fens.length - 1];
}

function Entry({ e, selected, onSelect, onUpdate, onRemove, onExplore, onLearn, onPractice }: {
  e: RepertoireEntry; selected: boolean; onSelect: () => void;
  onUpdate: (p: Partial<Pick<RepertoireEntry, "folder" | "notes" | "favorite">>) => void;
  onRemove: () => void; onExplore: () => void; onLearn: () => void; onPractice: () => void;
}) {
  const [notes, setNotes] = useState(e.notes ?? "");
  const [folder, setFolder] = useState(e.folder ?? "");
  const dirty = notes !== (e.notes ?? "") || folder !== (e.folder ?? "");
  return (
    <li className={`rounded-[8px] ${selected ? "bg-[#33312D] ring-1 ring-[#4A4840]" : "bg-[#2A2926]"}`}>
      <div className="flex items-start gap-2 p-2.5">
        <button type="button" onClick={() => onUpdate({ favorite: !e.favorite })} aria-pressed={e.favorite}
          title={e.favorite ? "Unmark favourite" : "Mark favourite"}
          className={`mt-0.5 ${e.favorite ? "text-[#F7C631]" : "text-[#5C5A55] hover:text-[#A39F97]"}`}>
          <Icon d={I.star} size={14} />
        </button>
        <button type="button" onClick={onSelect} className="min-w-0 flex-1 text-left">
          <span className="flex items-center gap-1.5"><Eco code={e.opening.eco} /><span className="truncate text-[13px] font-bold text-[#F2F0EB]">{e.opening.name}</span></span>
          <span className="mt-0.5 block truncate font-mono text-[11px] text-[#A39F97]">{e.opening.moves}</span>
          {e.notes && !selected && <span className="mt-1 block truncate text-[11px] italic text-[#C9C5BC]">{e.notes}</span>}
        </button>
      </div>
      {selected && (
        <div className="flex flex-col gap-2 border-t border-[#3A3935] p-2.5">
          <textarea value={notes} onChange={(ev) => setNotes(ev.target.value)} rows={3} maxLength={5000}
            placeholder="Your notes: plans, traps to remember, move-order tricks…" className={`${input} resize-y text-xs`} />
          <input value={folder} onChange={(ev) => setFolder(ev.target.value)} placeholder="Folder" maxLength={64} className={`${input} py-1.5 text-xs`} />
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={btnPrimary} disabled={!dirty} onClick={() => onUpdate({ notes, folder })}>Save notes</button>
            <button type="button" className={btn} onClick={onExplore}><Icon d={I.book} size={12} /> Explore</button>
            <button type="button" className={btn} onClick={onLearn}><Icon d={I.play} size={11} /> Learn</button>
            <button type="button" className={btn} onClick={onPractice}><Icon d={I.target} size={12} /> Practice</button>
            <button type="button" className={`${btn} text-[#FA8A7A]`} onClick={onRemove}><Icon d={I.trash} size={12} /> Remove</button>
          </div>
        </div>
      )}
    </li>
  );
}
