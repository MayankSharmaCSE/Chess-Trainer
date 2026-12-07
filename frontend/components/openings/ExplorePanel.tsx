"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  openingsApi, replay, toUci, inCheck, DIFFICULTY_LABEL,
  type Category, type Family, type FamilyDetail, type LineDetail, type OpeningBrief,
  type PositionInfo, type SearchResult, type Stats,
} from "@/lib/openings";
import { ApiError } from "@/lib/bff";
import {
  Bullets, ColorToggle, Eco, Empty, ErrorLine, I, Icon, MoveList, Section, Spinner,
  btn, btnPrimary, input, type BoardView,
} from "./ui";

type View = "moves" | "browse" | "theory" | "stats";

interface Props {
  active: boolean;
  setView: (v: BoardView) => void;
  categories: Category[];
  initialLine: string[];
  /** Load a line from another tab (nonce forces reload). */
  request: { line: string[]; view?: View; nonce: number } | null;
  onLineChange: (line: string[]) => void;
  onLearn: (openingId: number) => void;
  onPractice: (openingId: number) => void;
  onTrap: (trapId: string) => void;
  onSaved: () => void;
}

export default function ExplorePanel({
  active, setView, categories, initialLine, request, onLineChange, onLearn, onPractice, onTrap, onSaved,
}: Props) {
  const [line, setLine] = useState<string[]>(initialLine);
  const [cursor, setCursor] = useState(initialLine.length);
  const [view, setSub] = useState<View>(initialLine.length ? "moves" : "browse");
  const [pos, setPos] = useState<PositionInfo | null>(null);
  const [posError, setPosError] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<number | null>(null); // opening chosen for Theory

  const { fens, sans } = useMemo(() => replay(line), [line]);
  const shown = line.slice(0, cursor);

  // A line sent from another tab replaces the explorer's line.
  const [seenRequest, setSeenRequest] = useState(request);
  if (request !== seenRequest) {
    setSeenRequest(request);
    if (request) {
      setLine(request.line);
      setCursor(request.line.length);
      setFocusId(null);
      if (request.view) setSub(request.view);
    }
  }

  useEffect(() => { onLineChange(shown); }, [shown.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  // Explorer data for the position on the board.
  useEffect(() => {
    const ctrl = new AbortController();
    openingsApi.position(shown, ctrl.signal)
      .then((p) => { setPos(p); setPosError(null); })
      .catch((e) => { if (!ctrl.signal.aborted) setPosError(e instanceof ApiError ? e.message : "Could not load the position."); });
    return () => ctrl.abort();
  }, [shown.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const playMove = useCallback((uci: string) => {
    setLine((prev) => {
      const head = prev.slice(0, cursor);
      // Following the existing line keeps the rest of it (forward stays available).
      if (prev[cursor] === uci) return prev;
      return [...head, uci];
    });
    setCursor((c) => c + 1);
    setFocusId(null);
  }, [cursor]);

  const loadLine = useCallback((o: OpeningBrief, sub?: View) => {
    setLine(o.uci);
    setCursor(o.uci.length);
    setFocusId(o.id);
    if (sub) setSub(sub);
  }, []);

  const fen = fens[cursor] ?? fens[fens.length - 1];
  useEffect(() => {
    if (!active) return;
    const last = cursor > 0 ? line[cursor - 1] : null;
    const chk = inCheck(fen);
    setView({
      fen,
      lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : null,
      interactive: true,
      freeMovement: true,
      onMove: (from, to) => {
        const uci = toUci(fen, from, to);
        if (uci) playMove(uci);
      },
      highlight: [],
      nav: { index: cursor, max: line.length, go: (i) => setCursor(Math.max(0, Math.min(line.length, i))) },
      onReset: () => { setLine([]); setCursor(0); setFocusId(null); },
      caption: chk.mate ? "Checkmate" : undefined,
    });
  }, [active, fen, cursor, line, playMove, setView]);

  const current = pos?.named_here ?? pos?.opening ?? null;
  const theoryId = focusId ?? current?.id ?? null;

  return (
    <div className="flex min-h-0 flex-col gap-3">
      {/* Current position header */}
      <div className="rounded-[8px] bg-[#2A2926] p-3">
        {current ? (
          <div className="flex items-start gap-2">
            <Eco code={current.eco} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold leading-snug text-[#F2F0EB]">{current.name}</p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-[#A39F97]">{current.moves}</p>
            </div>
          </div>
        ) : (
          <p className="text-sm font-bold text-[#F2F0EB]">{cursor === 0 ? "Starting position" : "Unnamed position"}</p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {pos && (pos.in_book ? (
            <span className="rounded-full bg-[#81B64C]/15 px-2 py-0.5 text-[10px] font-bold uppercase text-[#9CCB6A]">In book</span>
          ) : (
            <span className="rounded-full bg-[#F7C631]/15 px-2 py-0.5 text-[10px] font-bold uppercase text-[#F7C631]">
              Out of book{pos.deviation ? ` after ${pos.deviation.move_number}${pos.deviation.color === "white" ? "." : "..."} ${pos.deviation.san}` : ""}
            </span>
          ))}
          {pos && <span className="text-[11px] text-[#7C786F]">{pos.turn === "white" ? "White" : "Black"} to move</span>}
        </div>
        {current && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            <button type="button" className={btn} onClick={() => { setFocusId(current.id); setSub("theory"); }}>
              <Icon d={I.book} size={12} /> Theory
            </button>
            <button type="button" className={btn} onClick={() => onLearn(current.id)}><Icon d={I.play} size={11} /> Learn</button>
            <button type="button" className={btn} onClick={() => onPractice(current.id)}><Icon d={I.target} size={12} /> Practice</button>
            <SaveButton key={current.id} opening={current} onSaved={onSaved} />
          </div>
        )}
        <ErrorLine message={posError} />
      </div>

      {/* Sub-views */}
      <div className="grid grid-cols-4 gap-1 rounded-[8px] bg-[#1A1917] p-1" role="tablist">
        {(["moves", "browse", "theory", "stats"] as View[]).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setSub(v)}
            className={`rounded-[6px] py-1.5 text-xs font-bold capitalize transition ${
              view === v ? "bg-[#3A3935] text-[#F2F0EB]" : "text-[#A39F97] hover:text-[#F2F0EB]"}`}>
            {v}
          </button>
        ))}
      </div>

      {view === "moves" && (
        <div className="flex flex-col gap-4">
          <Section title="Book moves" right={<span className="text-[10px] text-[#7C786F]">named lines below each move</span>}>
            {!pos ? <Spinner /> : pos.continuations.length === 0 ? (
              <Empty>No book continuations from this position.</Empty>
            ) : (
              <ContinuationList items={pos.continuations} onPlay={playMove} />
            )}
          </Section>
          <Section title="Move history">
            <MoveList sans={sans} current={cursor} onSelect={setCursor} bookPly={pos && !pos.in_book ? pos.book_ply : null} />
          </Section>
        </div>
      )}

      {view === "browse" && (
        <BrowseView categories={categories} onOpen={(o) => loadLine(o, "theory")} />
      )}

      {view === "theory" && (
        theoryId ? <TheoryView id={theoryId} onOpen={(o) => loadLine(o)} onTrap={onTrap} />
          : <Empty>Play some moves or pick an opening to read its theory.</Empty>
      )}

      {view === "stats" && <StatsView moves={shown} onPlay={playMove} />}
    </div>
  );
}

/* --------------------------- continuations --------------------------- */

function ContinuationList({ items, onPlay }: { items: PositionInfo["continuations"]; onPlay: (uci: string) => void }) {
  const max = Math.max(...items.map((c) => c.lines), 1);
  return (
    <ul className="flex flex-col gap-1">
      {items.map((c) => (
        <li key={c.uci}>
          <button type="button" onClick={() => onPlay(c.uci)}
            className="group grid w-full grid-cols-[3.2rem_1fr_auto] items-center gap-2 rounded-[6px] px-2 py-1.5 text-left transition hover:bg-[#3A3935]">
            <span className="font-mono text-sm font-bold text-[#F2F0EB]">{c.san}</span>
            <span className="min-w-0">
              <span className="block truncate text-xs text-[#D9D6CF]">{c.opening?.name ?? "—"}</span>
              <span className="mt-1 block h-1 rounded-full bg-[#1A1917]">
                <span className="block h-1 rounded-full bg-[#81B64C]/70" style={{ width: `${Math.max(4, (100 * c.lines) / max)}%` }} />
              </span>
            </span>
            <span className="text-[11px] tabular-nums text-[#7C786F]">{c.lines}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------- save -------------------------------- */

function SaveButton({ opening, onSaved }: { opening: OpeningBrief; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [color, setColor] = useState<"white" | "black">("white");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await openingsApi.addRepertoire({ opening_id: opening.id, color });
      setMsg("Saved to your repertoire.");
      onSaved();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="relative">
      <button type="button" className={btn} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Icon d={I.star} size={12} /> Save
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1.5 w-60 rounded-[8px] border border-[#3A3935] bg-[#262421] p-3 shadow-2xl">
          <p className="text-xs font-bold text-[#F2F0EB]">Add to my repertoire as</p>
          <div className="mt-2"><ColorToggle value={color} onChange={setColor} /></div>
          <button type="button" onClick={save} disabled={busy} className={`${btnPrimary} mt-3 w-full`}>Save line</button>
          {msg && <p className="mt-2 text-[11px] text-[#C9C5BC]">{msg}</p>}
        </div>
      )}
    </div>
  );
}

/* ------------------------------- browse ------------------------------ */

function BrowseView({ categories, onOpen }: { categories: Category[]; onOpen: (o: OpeningBrief) => void }) {
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [eco, setEco] = useState("");
  const [common, setCommon] = useState(false);
  const [difficulty, setDifficulty] = useState("");
  const [res, setRes] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [limit, setLimit] = useState(40);
  const filtering = q.trim() !== "" || !!category || !!eco || common || !!difficulty;

  // Any filter change starts the result list again from the first page.
  const change = <T,>(set: (v: T) => void) => (v: T) => { set(v); setLimit(40); };
  useEffect(() => {
    if (!filtering) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        setRes(await openingsApi.search({ q: q.trim(), category, eco, common, difficulty, limit }, ctrl.signal));
      } catch { /* aborted */ } finally { setLoading(false); }
    }, 200);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q, category, eco, common, difficulty, limit, filtering]);

  const results = res && filtering ? (res.match ? [res.match, ...res.results.filter((r) => r.id !== res.match!.id)] : res.results) : [];

  return (
    <div className="flex flex-col gap-3">
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7C786F]"><Icon d={I.search} size={14} /></span>
        <input value={q} onChange={(e) => change(setQ)(e.target.value)} className={`${input} pl-9`}
          placeholder="Najdorf, C50, B90-B99, 1.e4 e5 2.Nf3…" aria-label="Search openings"
          onKeyDown={(e) => { if (e.key === "Enter" && results[0]) onOpen(results[0]); }} />
        {loading && <span className="absolute right-3 top-1/2 -translate-y-1/2"><Spinner /></span>}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <select value={category} onChange={(e) => change(setCategory)(e.target.value)} className={`${input} py-1.5 text-xs`} aria-label="Opening family">
          <option value="">All families</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <select value={eco} onChange={(e) => change(setEco)(e.target.value)} className={`${input} py-1.5 text-xs`} aria-label="ECO classification">
          <option value="">All ECO (A–E)</option>
          <option value="A">A — Flank openings</option>
          <option value="B">B — Semi-open games</option>
          <option value="C">C — Open games &amp; French</option>
          <option value="D">D — Closed games</option>
          <option value="E">E — Indian defences</option>
        </select>
        <select value={difficulty} onChange={(e) => change(setDifficulty)(e.target.value)} className={`${input} py-1.5 text-xs`} aria-label="Difficulty">
          <option value="">Any difficulty</option>
          {Object.entries(DIFFICULTY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label className="flex items-center gap-2 rounded-[6px] border border-[#3A3935] bg-[#1A1917] px-3 text-xs text-[#D9D6CF]"
          title="Curated list of mainstream openings (an editorial label, not a statistic)">
          <input type="checkbox" checked={common} onChange={(e) => change(setCommon)(e.target.checked)} className="accent-[#81B64C]" />
          Mainstream only
        </label>
      </div>

      {filtering ? (
        <div className="flex flex-col gap-2">
          {res && (
            <p className="text-[11px] text-[#A39F97]">
              {res.total} line{res.total === 1 ? "" : "s"}
              {res.query_type === "moves" && res.match && <> · position recognised as <b className="text-[#F2F0EB]">{res.match.name}</b></>}
              {res.query_type === "eco" && " by ECO code"}
            </p>
          )}
          {res && res.families.length > 1 && (
            <div className="flex flex-wrap gap-1">
              {res.families.slice(0, 6).map((f) => (
                <span key={f.id} className="rounded-full bg-[#2F2D2A] px-2 py-0.5 text-[10px] text-[#C9C5BC]">{f.name} · {f.count}</span>
              ))}
            </div>
          )}
          {res && res.total === 0 && <Empty>No openings match. Try a name, an ECO code like C50, or moves like 1.e4 c5.</Empty>}
          <ul className="flex flex-col gap-0.5">
            {results.map((o) => <LineRow key={o.id} o={o} onOpen={onOpen} />)}
          </ul>
          {res && res.total > results.length && (
            <button type="button" className={btn} onClick={() => setLimit((l) => l + 40)}>Show more ({res.total - results.length} left)</button>
          )}
        </div>
      ) : (
        <ul className="flex flex-col gap-1">
          {categories.map((c) => <CategoryRow key={c.id} cat={c} onOpen={onOpen} />)}
        </ul>
      )}
    </div>
  );
}

export function LineRow({ o, onOpen, depth = 0, expandable = false }: { o: OpeningBrief; onOpen: (o: OpeningBrief) => void; depth?: number; expandable?: boolean }) {
  const [open, setOpen] = useState(false);
  const [kids, setKids] = useState<OpeningBrief[] | null>(null);
  async function toggle() {
    if (!open && kids === null) setKids(await openingsApi.children(o.id).catch(() => []));
    setOpen((v) => !v);
  }
  const label = depth > 0 && o.variation ? o.variation : o.name;
  return (
    <li>
      <div className="flex items-center gap-1 rounded-[6px] transition hover:bg-[#2F2D2A]" style={{ paddingLeft: depth * 12 }}>
        {expandable && o.children > 0 ? (
          <button type="button" onClick={toggle} aria-expanded={open} aria-label={open ? "Collapse variations" : "Expand variations"}
            className="grid h-7 w-6 flex-none place-items-center text-[#A39F97] hover:text-[#F2F0EB]">
            <Icon d={I.chevron} size={13} className={`transition ${open ? "" : "-rotate-90"}`} />
          </button>
        ) : <span className="w-6 flex-none" />}
        <button type="button" onClick={() => onOpen(o)} className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-2 text-left">
          <Eco code={o.eco} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold text-[#F2F0EB]">{label}</span>
            <span className="block truncate font-mono text-[10.5px] text-[#8E8A82]">{o.moves}</span>
          </span>
          {expandable && o.children > 0 && <span className="text-[10px] text-[#7C786F]">{o.children}</span>}
        </button>
      </div>
      {open && kids && (
        <ul className="flex flex-col gap-0.5">
          {kids.map((k) => <LineRow key={k.id} o={k} onOpen={onOpen} depth={depth + 1} expandable />)}
        </ul>
      )}
    </li>
  );
}

function CategoryRow({ cat, onOpen }: { cat: Category; onOpen: (o: OpeningBrief) => void }) {
  const [open, setOpen] = useState(false);
  const [fams, setFams] = useState<Family[] | null>(null);
  const [fam, setFam] = useState<FamilyDetail | null>(null);
  async function toggle() {
    if (!open && fams === null) setFams(await openingsApi.families(cat.id).catch(() => []));
    setOpen((v) => !v);
  }
  return (
    <li className="rounded-[8px] bg-[#2A2926]">
      <button type="button" onClick={toggle} aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left">
        <span className="text-[13px] font-bold text-[#F2F0EB]">{cat.label}</span>
        <span className="flex items-center gap-2 text-[11px] text-[#7C786F]">
          {cat.lines} lines
          <Icon d={I.chevron} size={14} className={`transition ${open ? "rotate-180" : ""}`} />
        </span>
      </button>
      {open && (
        <div className="border-t border-[#3A3935] px-2 py-2">
          {fam ? (
            <div className="flex flex-col gap-2">
              <button type="button" onClick={() => setFam(null)} className="self-start text-[11px] font-semibold text-[#A39F97] hover:text-[#F2F0EB]">← {cat.label}</button>
              <div className="px-1">
                <p className="text-sm font-bold text-[#F2F0EB]">{fam.name} <span className="ml-1 font-mono text-[11px] font-normal text-[#A39F97]">{fam.eco_min}–{fam.eco_max}</span></p>
                {fam.theory?.summary && <p className="mt-1 text-xs leading-relaxed text-[#C9C5BC]">{fam.theory.summary}</p>}
              </div>
              <ul className="flex flex-col gap-0.5">
                {fam.roots.map((r) => <LineRow key={r.id} o={r} onOpen={onOpen} expandable />)}
              </ul>
            </div>
          ) : !fams ? <Spinner /> : (
            <ul className="flex flex-col">
              {fams.map((f) => (
                <li key={f.id}>
                  <button type="button" onClick={async () => setFam(await openingsApi.family(f.slug))}
                    className="flex w-full items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-left transition hover:bg-[#3A3935]">
                    <span className="min-w-0 truncate text-[13px] text-[#E9E7E2]">
                      {f.name}
                      {f.common && <span className="ml-1.5 text-[9px] font-bold uppercase text-[#81B64C]">main</span>}
                    </span>
                    <span className="flex-none font-mono text-[10px] text-[#7C786F]">{f.eco_min === f.eco_max ? f.eco_min : `${f.eco_min}–${f.eco_max}`} · {f.line_count}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

/* ------------------------------- theory ------------------------------ */

export function TheoryView({ id, onOpen, onTrap }: { id: number; onOpen: (o: OpeningBrief) => void; onTrap: (id: string) => void }) {
  const [loaded, setLoaded] = useState<LineDetail | null>(null);
  const [err, setErr] = useState<{ id: number; message: string } | null>(null);
  useEffect(() => {
    openingsApi.line(id).then(setLoaded)
      .catch((e) => setErr({ id, message: e instanceof ApiError ? e.message : "Could not load the opening." }));
  }, [id]);
  const d = loaded?.id === id ? loaded : null;
  if (!d) return err?.id === id ? <ErrorLine message={err.message} /> : <Spinner />;
  const t = d.theory;
  return (
    <div className="flex flex-col gap-4">
      <div>
        <div className="flex items-center gap-2"><Eco code={d.eco} />
          {d.difficulty && <span className="rounded-full bg-[#2F2D2A] px-2 py-0.5 text-[10px] font-bold text-[#C9C5BC]">{DIFFICULTY_LABEL[d.difficulty] ?? d.difficulty}</span>}
        </div>
        <h2 className="mt-1.5 font-display text-lg font-extrabold leading-tight text-[#F2F0EB]">{d.name}</h2>
        <p className="mt-1 font-mono text-xs text-[#A39F97]">{d.pgn}</p>
      </div>
      {t ? (
        <>
          {d.theory_inherited && <p className="text-[11px] text-[#7C786F]">Notes for <b className="text-[#C9C5BC]">{d.theory_source}</b>, which this line belongs to.</p>}
          {t.summary && <p className="text-[13px] leading-relaxed text-[#E9E7E2]">{t.summary}</p>}
          {t.history && <Section title="History"><p className="text-[13px] leading-relaxed text-[#D9D6CF]">{t.history}</p></Section>}
          {t.ideas && <Section title="Strategic ideas"><Bullets items={t.ideas} /></Section>}
          {t.tactics && <Section title="Tactical ideas"><Bullets items={t.tactics} /></Section>}
          {t.structures && <Section title="Typical pawn structures"><Bullets items={t.structures} /></Section>}
          {(t.white || t.black) && (
            <div className="grid gap-3 sm:grid-cols-2">
              {t.white && <Section title="For White"><Bullets items={t.white} /></Section>}
              {t.black && <Section title="For Black"><Bullets items={t.black} /></Section>}
            </div>
          )}
          {t.mistakes && <Section title="Common mistakes"><Bullets items={t.mistakes} /></Section>}
          {t.plans && <Section title="Recommended plans"><Bullets items={t.plans} /></Section>}
        </>
      ) : (
        <Empty>No written notes for this line yet. The moves, variations and statistics below come from the opening database.</Empty>
      )}
      {d.parent && (
        <Section title="Parent line"><ul><LineRow o={d.parent} onOpen={onOpen} /></ul></Section>
      )}
      {d.sub_variations.length > 0 && (
        <Section title={`Sub-variations (${d.sub_variations.length})`}>
          <ul className="flex flex-col gap-0.5">{d.sub_variations.map((c) => <LineRow key={c.id} o={c} onOpen={onOpen} expandable />)}</ul>
        </Section>
      )}
      {d.siblings.length > 0 && (
        <Section title="Alternative lines">
          <ul className="flex flex-col gap-0.5">{d.siblings.slice(0, 10).map((c) => <LineRow key={c.id} o={c} onOpen={onOpen} />)}</ul>
        </Section>
      )}
      {d.traps.length > 0 && (
        <Section title="Traps in this opening">
          <div className="flex flex-wrap gap-1.5">
            {d.traps.map((tr) => <button key={tr.id} type="button" className={btn} onClick={() => onTrap(tr.id)}>{tr.name}</button>)}
          </div>
        </Section>
      )}
    </div>
  );
}

/* ------------------------------- stats ------------------------------- */

const SPEEDS = ["bullet", "blitz", "rapid", "classical", "daily"];

function StatsView({ moves, onPlay }: { moves: string[]; onPlay: (uci: string) => void }) {
  const [source, setSource] = useState<"mine" | "lichess" | "masters">("mine");
  const [color, setColor] = useState("");
  const [speeds, setSpeeds] = useState<string[]>([]);
  const [rmin, setRmin] = useState("");
  const [rmax, setRmax] = useState("");
  const [minGames, setMinGames] = useState(3);
  const [s, setS] = useState<Stats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      setErr(null);
      try {
        setS(await openingsApi.stats({
          moves, source, color: source === "mine" ? color || undefined : undefined,
          speeds: source === "masters" ? [] : speeds,
          ratingMin: rmin ? Number(rmin) : null, ratingMax: rmax ? Number(rmax) : null, minGames,
        }, ctrl.signal));
      } catch (e) {
        if (!ctrl.signal.aborted) setErr(e instanceof ApiError ? e.message : "Could not load statistics.");
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [moves.join(","), source, color, speeds.join(","), rmin, rmax, minGames]); // eslint-disable-line react-hooks/exhaustive-deps

  const chip = (on: boolean) => `rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${on ? "bg-[#81B64C]/20 text-[#9CCB6A]" : "bg-[#2F2D2A] text-[#A39F97] hover:text-[#F2F0EB]"}`;

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-1 rounded-[8px] bg-[#1A1917] p-1">
        {([["mine", "My games"], ["lichess", "Lichess"], ["masters", "Masters"]] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setSource(k)}
            className={`rounded-[6px] py-1.5 text-xs font-bold transition ${source === k ? "bg-[#3A3935] text-[#F2F0EB]" : "text-[#A39F97] hover:text-[#F2F0EB]"}`}>{label}</button>
        ))}
      </div>
      <div className="flex flex-col gap-2 rounded-[8px] bg-[#2A2926] p-2.5">
        {source !== "masters" && (
          <div className="flex flex-wrap gap-1">
            {SPEEDS.map((sp) => (
              <button key={sp} type="button" className={chip(speeds.includes(sp))}
                onClick={() => setSpeeds((cur) => cur.includes(sp) ? cur.filter((x) => x !== sp) : [...cur, sp])}>
                {sp}
              </button>
            ))}
          </div>
        )}
        <div className="grid grid-cols-[1fr_1fr_auto] gap-1.5">
          <input value={rmin} onChange={(e) => setRmin(e.target.value.replace(/\D/g, ""))} placeholder="Min rating" className={`${input} py-1.5 text-xs`} aria-label="Minimum average rating" />
          <input value={rmax} onChange={(e) => setRmax(e.target.value.replace(/\D/g, ""))} placeholder="Max rating" className={`${input} py-1.5 text-xs`} aria-label="Maximum average rating" />
          <select value={minGames} onChange={(e) => setMinGames(Number(e.target.value))} className={`${input} py-1.5 text-xs`} aria-label="Minimum games for 'most successful'">
            {[1, 3, 5, 10, 25, 100].map((n) => <option key={n} value={n}>≥{n} games</option>)}
          </select>
        </div>
        {source === "mine" && (
          <select value={color} onChange={(e) => setColor(e.target.value)} className={`${input} py-1.5 text-xs`} aria-label="Your colour">
            <option value="">Games with either colour</option>
            <option value="white">Games where I had White</option>
            <option value="black">Games where I had Black</option>
          </select>
        )}
      </div>

      <ErrorLine message={err} />
      {loading && !s && <Spinner />}
      {s && !s.available && <Empty>{s.reason}</Empty>}
      {s && s.available && (
        <div className={`flex flex-col gap-3 transition ${loading ? "opacity-60" : ""}`}>
          <p className="text-[11px] text-[#7C786F]">Source: <b className="text-[#C9C5BC]">{s.source_label}</b>{s.source === "mine" && s.games_indexed != null && ` (${s.games_indexed} games indexed)`}</p>
          {!s.total ? (
            <Empty>No games in this source reached this position with these filters.</Empty>
          ) : (
            <>
              <ResultBar w={s.white_pct ?? 0} d={s.draw_pct ?? 0} b={s.black_pct ?? 0} />
              <div className="grid grid-cols-3 gap-1.5 text-center">
                <Stat label="Games" value={s.total!.toLocaleString()} />
                <Stat label="Avg rating" value={s.avg_rating ? String(s.avg_rating) : "—"} />
                <Stat label="Popular" value={s.most_popular ?? "—"} />
              </div>
              <p className="text-[11px] text-[#A39F97]">
                Most successful for the side to move{s.min_games_for_success ? ` (≥${s.min_games_for_success} games)` : ""}:{" "}
                <b className="text-[#F2F0EB]">{s.most_successful ?? "not enough games"}</b>
                {s.most_successful_score != null && ` · ${s.most_successful_score}% score`}
              </p>
              {s.user_score && (s.user_score.win + s.user_score.draw + s.user_score.loss > 0) && (
                <p className="text-[11px] text-[#A39F97]">Your results here: <b className="text-[#9CCB6A]">{s.user_score.win}W</b> · {s.user_score.draw}D · <b className="text-[#FA8A7A]">{s.user_score.loss}L</b></p>
              )}
              <table className="w-full text-left text-xs">
                <thead className="text-[10px] uppercase text-[#7C786F]">
                  <tr><th className="py-1 font-semibold">Move</th><th className="font-semibold">Games</th><th className="w-[45%] font-semibold">White / Draw / Black</th></tr>
                </thead>
                <tbody>
                  {s.moves!.map((m) => (
                    <tr key={m.uci} className="cursor-pointer border-t border-[#2F2D2A] hover:bg-[#2F2D2A]" onClick={() => onPlay(m.uci)}>
                      <td className="py-1.5 font-mono font-bold text-[#F2F0EB]">{m.san}</td>
                      <td className="tabular-nums text-[#C9C5BC]">{m.total.toLocaleString()}</td>
                      <td><ResultBar w={m.white_pct ?? 0} d={m.draw_pct ?? 0} b={m.black_pct ?? 0} slim /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[6px] bg-[#1F1E1B] p-2">
      <p className="text-[9px] uppercase text-[#7C786F]">{label}</p>
      <p className="truncate text-sm font-extrabold text-[#F2F0EB]">{value}</p>
    </div>
  );
}

function ResultBar({ w, d, b, slim = false }: { w: number; d: number; b: number; slim?: boolean }) {
  const seg = (pct: number, cls: string) => pct > 0 && (
    <span className={`flex items-center justify-center overflow-hidden ${cls}`} style={{ width: `${pct}%` }}>
      {!slim && pct >= 12 ? `${Math.round(pct)}%` : ""}
    </span>
  );
  return (
    <div className={`flex w-full overflow-hidden rounded-[4px] text-[10px] font-bold ${slim ? "h-2" : "h-5"}`}
      title={`White ${w}% · Draw ${d}% · Black ${b}%`}>
      {seg(w, "bg-[#F2F0EB] text-[#262421]")}
      {seg(d, "bg-[#8A877F] text-[#1A1917]")}
      {seg(b, "bg-[#45423D] text-[#F2F0EB]")}
    </div>
  );
}
