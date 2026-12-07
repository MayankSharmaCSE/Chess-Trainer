"use client";

import { useCallback, useEffect, useState } from "react";
import InteractiveBoard from "@/components/arena/InteractiveBoard";
import BackButton from "@/components/nav/BackButton";
import { ApiError } from "@/lib/bff";
import { openingsApi, inCheck, START_FEN, type OpeningsMeta } from "@/lib/openings";
import ExplorePanel from "./ExplorePanel";
import LearnPanel from "./LearnPanel";
import PracticePanel from "./PracticePanel";
import TrapsPanel from "./TrapsPanel";
import RepertoirePanel from "./RepertoirePanel";
import { I, Icon, type BoardView } from "./ui";
import "./openings.css";

export type Tab = "explore" | "learn" | "practice" | "traps" | "repertoire";

const TABS: { id: Tab; label: string }[] = [
  { id: "explore", label: "Explore" },
  { id: "learn", label: "Learn" },
  { id: "practice", label: "Practice" },
  { id: "traps", label: "Traps" },
  { id: "repertoire", label: "Repertoire" },
];

interface Props {
  initialTab: Tab;
  initialLine: string[];
  initialOpening: number | null;
  initialTrap: string | null;
}

export default function OpeningExplorerClient({ initialTab, initialLine, initialOpening, initialTrap }: Props) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [view, setView] = useState<BoardView>({ fen: START_FEN });
  const [flipped, setFlipped] = useState(false);
  const [meta, setMeta] = useState<OpeningsMeta | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [exploreLine, setExploreLine] = useState<string[]>(initialLine);

  // Cross-tab requests (nonce makes repeated requests for the same item fire).
  const [exploreReq, setExploreReq] = useState<{ line: string[]; nonce: number } | null>(null);
  const [learnReq, setLearnReq] = useState<{ openingId: number; nonce: number } | null>(
    initialTab === "learn" && initialOpening ? { openingId: initialOpening, nonce: 1 } : null);
  const [practiceReq, setPracticeReq] = useState<{ openingId: number; color?: "white" | "black"; nonce: number } | null>(
    initialTab === "practice" && initialOpening ? { openingId: initialOpening, nonce: 1 } : null);
  const [trapReq, setTrapReq] = useState<{ trapId: string; nonce: number } | null>(
    initialTrap ? { trapId: initialTrap, nonce: 1 } : null);
  const [repVersion, setRepVersion] = useState(0);

  useEffect(() => {
    openingsApi.meta().then(setMeta).catch((e) => setMetaError(e instanceof ApiError ? e.message : "Could not load the opening database."));
  }, []);

  // Keep the URL shareable: tab + explorer line.
  useEffect(() => {
    const qs = new URLSearchParams();
    if (tab !== "explore") qs.set("tab", tab);
    if (tab === "explore" && exploreLine.length) qs.set("line", exploreLine.join(","));
    const url = `${window.location.pathname}${qs.toString() ? `?${qs}` : ""}`;
    window.history.replaceState(window.history.state, "", url);
  }, [tab, exploreLine]);

  const nonce = () => Date.now();
  const goExplore = useCallback((line: string[]) => { setExploreReq({ line, nonce: nonce() }); setTab("explore"); }, []);
  const goLearn = useCallback((openingId: number) => { setLearnReq({ openingId, nonce: nonce() }); setTab("learn"); }, []);
  const goPractice = useCallback((openingId: number, color?: "white" | "black") => { setPracticeReq({ openingId, color, nonce: nonce() }); setTab("practice"); }, []);
  const goTrap = useCallback((trapId: string) => { setTrapReq({ trapId, nonce: nonce() }); setTab("traps"); }, []);

  // A panel's requested orientation resets manual flipping.
  const baseOrientation = view.orientation ?? "white";
  const flipKey = `${baseOrientation}|${tab}`;
  const [seenFlipKey, setSeenFlipKey] = useState(flipKey);
  if (flipKey !== seenFlipKey) {
    setSeenFlipKey(flipKey);
    setFlipped(false);
  }
  const orientation = flipped ? (baseOrientation === "white" ? "black" : "white") : baseOrientation;

  // Keyboard: arrows step through the line, F flips.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const nav = view.nav;
      if (e.key === "f" || e.key === "F") { setFlipped((f) => !f); return; }
      if (!nav) return;
      if (e.key === "ArrowLeft") { e.preventDefault(); nav.go(nav.index - 1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); nav.go(nav.index + 1); }
      else if (e.key === "Home") { e.preventDefault(); nav.go(0); }
      else if (e.key === "End") { e.preventDefault(); nav.go(nav.max); }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view.nav]);

  const chk = inCheck(view.fen);
  const nav = view.nav;
  const ctrl =
    "inline-flex h-9 items-center justify-center gap-1.5 rounded-[6px] bg-[#3A3935] px-3 text-xs font-semibold text-[#E9E7E2] transition hover:bg-[#4A4840] disabled:opacity-35 disabled:hover:bg-[#3A3935]";

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 p-3 lg:h-dvh lg:flex-row lg:items-stretch lg:justify-center lg:gap-5 lg:overflow-hidden lg:p-4">
      {/* ============================== BOARD ============================== */}
      <main className="op-board-col flex flex-none flex-col justify-center gap-2 lg:min-h-0">
        <div className="flex min-h-[44px] items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BackButton tone="dark" size="sm" fallbackHref="/openings" />
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold text-[#F2F0EB]">Chess Opening Explorer</h1>
              <p className="truncate text-[11px] text-[#A39F97]">
                {meta ? `${meta.lines.toLocaleString()} named lines · ${meta.families} families · ECO A00–E99` : "Loading the opening database…"}
              </p>
            </div>
          </div>
          {view.caption && (
            <span className="inline-flex flex-none items-center gap-1.5 rounded-full bg-[#81B64C]/15 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-[#9CCB6A]">
              {view.caption}
            </span>
          )}
        </div>

        <div className="relative">
          <InteractiveBoard
            fen={view.fen}
            orientation={orientation}
            playerColor={view.playerColor}
            freeMovement={view.freeMovement}
            lastMove={view.lastMove ?? null}
            interactive={view.interactive ?? false}
            isCheck={chk.check}
            isCheckmate={chk.mate}
            highlightSquares={view.highlight}
            onMove={view.onMove}
          />
          {view.busy && (
            <div className="pointer-events-none absolute right-2 top-2 z-30 rounded-full bg-[#161512]/80 px-3 py-1 text-[11px] font-bold text-[#F2F0EB]">
              Thinking…
            </div>
          )}
        </div>

        <div className="flex min-h-[40px] flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <button type="button" className={ctrl} disabled={!nav || nav.index <= 0} onClick={() => nav?.go(0)} aria-label="First move (Home)" title="First move (Home)"><Icon d={I.first} size={14} /></button>
            <button type="button" className={ctrl} disabled={!nav || nav.index <= 0} onClick={() => nav?.go(nav.index - 1)} aria-label="Previous move (←)" title="Previous move (←)"><Icon d={I.prev} size={14} /></button>
            <button type="button" className={ctrl} disabled={!nav || nav.index >= nav.max} onClick={() => nav?.go(nav.index + 1)} aria-label="Next move (→)" title="Next move (→)"><Icon d={I.next} size={14} /></button>
            <button type="button" className={ctrl} disabled={!nav || nav.index >= nav.max} onClick={() => nav?.go(nav.max)} aria-label="Last move (End)" title="Last move (End)"><Icon d={I.last} size={14} /></button>
          </div>
          <div className="flex items-center gap-1">
            <button type="button" className={ctrl} onClick={() => setFlipped((f) => !f)} title="Flip board (F)"><Icon d={I.flip} size={13} /> Flip</button>
            <button type="button" className={ctrl} disabled={!view.onReset} onClick={() => view.onReset?.()} title="Reset"><Icon d={I.reset} size={13} /> Reset</button>
          </div>
        </div>
      </main>

      {/* ============================== PANEL ============================== */}
      <aside className="op-panel-w flex min-h-0 flex-col overflow-hidden rounded-[10px] bg-[#262421] lg:max-h-full">
        <nav className="grid grid-cols-5 border-b border-[#3A3935]" role="tablist" aria-label="Opening explorer sections">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
              className={`relative py-3 text-[12px] font-bold transition ${tab === t.id ? "text-[#F2F0EB]" : "text-[#8E8A82] hover:text-[#E9E7E2]"}`}>
              {t.label}
              {tab === t.id && <span className="absolute inset-x-3 bottom-0 h-[3px] rounded-t bg-[#81B64C]" />}
            </button>
          ))}
        </nav>
        <div className="op-scroll min-h-0 flex-1 overflow-y-auto p-3.5">
          {metaError && <p className="mb-3 rounded-[6px] bg-[#FA412D]/12 px-3 py-2 text-xs font-semibold text-[#FA8A7A]">{metaError}</p>}
          {/* All tabs stay mounted so switching keeps their state; only the active one drives the board. */}
          <div hidden={tab !== "explore"}>
            <ExplorePanel active={tab === "explore"} setView={setView} categories={meta?.categories ?? []}
              initialLine={initialLine} request={exploreReq} onLineChange={setExploreLine}
              onLearn={goLearn} onPractice={(id) => goPractice(id)} onTrap={goTrap} onSaved={() => setRepVersion((v) => v + 1)} />
          </div>
          <div hidden={tab !== "learn"}>
            <LearnPanel active={tab === "learn"} setView={setView} request={learnReq} onExplore={goExplore} onPractice={(id) => goPractice(id)} />
          </div>
          <div hidden={tab !== "practice"}>
            <PracticePanel active={tab === "practice"} setView={setView} request={practiceReq} />
          </div>
          <div hidden={tab !== "traps"}>
            <TrapsPanel active={tab === "traps"} setView={setView} request={trapReq} onExplore={goExplore} />
          </div>
          <div hidden={tab !== "repertoire"}>
            <RepertoirePanel active={tab === "repertoire"} setView={setView} version={repVersion}
              onExplore={goExplore} onLearn={goLearn} onPractice={goPractice} />
          </div>
          {meta && (
            <p className="mt-6 border-t border-[#3A3935] pt-3 text-[10px] leading-relaxed text-[#6E6A64]">
              Opening names &amp; ECO codes: <a href={meta.dataset.url} target="_blank" rel="noreferrer" className="underline hover:text-[#A39F97]">{meta.dataset.name}</a> ({meta.dataset.license}).
              Statistics only come from real games: yours, or Lichess when configured.
            </p>
          )}
        </div>
      </aside>
    </div>
  );
}
