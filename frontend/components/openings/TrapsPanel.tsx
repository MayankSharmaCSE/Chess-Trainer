"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/bff";
import { openingsApi, toUci, formatPly, type TrapDetail, type TrapSummary } from "@/lib/openings";
import { Bullets, Empty, ErrorLine, I, Icon, MoveList, Section, Spinner, btn, btnPrimary, type BoardView } from "./ui";

interface Props {
  active: boolean;
  setView: (v: BoardView) => void;
  request: { trapId: string; nonce: number } | null;
  onExplore: (line: string[]) => void;
}

export default function TrapsPanel({ active, setView, request, onExplore }: Props) {
  const [list, setList] = useState<TrapSummary[] | null>(null);
  const [trapId, setTrapId] = useState<string | null>(request?.trapId ?? null);
  const [loaded, setLoaded] = useState<TrapDetail | null>(null);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    openingsApi.traps().then(setList).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load traps."));
  }, []);

  const open = (id: string | null) => {
    setTrapId(id);
    setStep(0);
    setMsg(null);
  };
  // A trap requested from another tab (opening theory) opens here.
  const [seenRequest, setSeenRequest] = useState(request);
  if (request !== seenRequest) {
    setSeenRequest(request);
    if (request) open(request.trapId);
  }
  useEffect(() => {
    if (!trapId) return;
    openingsApi.trap(trapId).then((t) => { setLoaded(t); setError(null); })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the trap."));
  }, [trapId]);
  const trap = loaded && loaded.id === trapId ? loaded : null;

  const fen = trap ? (step === 0 ? trap.start_fen : trap.moves[step - 1].fen) : null;

  // Play through: the user may find the next move on the board.
  const onMove = useCallback((from: string, to: string) => {
    if (!trap || !fen) return;
    const next = trap.moves[step];
    if (!next) return;
    const uci = toUci(fen, from, to);
    if (uci === next.uci) {
      setStep((s) => s + 1);
      setMsg({ ok: true, text: `Yes — ${formatPly(next.ply, next.san)}.` });
    } else {
      setMsg({ ok: false, text: "That is not the move in this line. Press → to see it." });
    }
  }, [trap, fen, step]);

  useEffect(() => {
    if (!active) return;
    if (!trap || !fen) {
      setView({ fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", interactive: false });
      return;
    }
    const last = step > 0 ? trap.moves[step - 1].uci : null;
    setView({
      fen,
      lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : null,
      interactive: step < trap.moves.length,
      freeMovement: true,
      onMove,
      orientation: trap.winner,
      nav: { index: step, max: trap.moves.length, go: (i) => { setStep(Math.max(0, Math.min(trap.moves.length, i))); setMsg(null); } },
      onReset: () => { setStep(0); setMsg(null); },
      caption: step === trap.moves.length && trap.final.checkmate ? "Checkmate" : step === trap.mistake_ply ? "The mistake" : undefined,
    });
  }, [active, trap, fen, step, onMove, setView]);

  if (error) return <ErrorLine message={error} />;
  if (!list || (trapId && !trap)) return <Spinner />;

  if (!trap) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-xs leading-relaxed text-[#A39F97]">Famous opening traps. Every line is checked move by move; play through each one on the board.</p>
        <ul className="flex flex-col gap-1">
          {list.map((t) => (
            <li key={t.id}>
              <button type="button" onClick={() => open(t.id)}
                className="flex w-full items-center gap-3 rounded-[8px] bg-[#2A2926] px-3 py-2.5 text-left transition hover:bg-[#33312D]">
                <span className={`h-3 w-3 flex-none rounded-[3px] border ${t.winner === "white" ? "border-[#C9C5BC] bg-[#F2F0EB]" : "border-[#6E6A64] bg-[#2E2B28]"}`}
                  title={`${t.winner === "white" ? "White" : "Black"} springs the trap`} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-bold text-[#F2F0EB]">{t.name}</span>
                  <span className="block truncate text-[11px] text-[#A39F97]">{t.opening}</span>
                </span>
                <span className="text-[11px] text-[#7C786F]">{Math.ceil(t.plies / 2)} moves</span>
              </button>
            </li>
          ))}
        </ul>
        {list.length === 0 && <Empty>No traps loaded.</Empty>}
      </div>
    );
  }

  const mistake = trap.moves[trap.mistake_ply - 1];
  return (
    <div className="flex flex-col gap-4">
      <button type="button" onClick={() => open(null)} className="self-start text-xs font-semibold text-[#A39F97] hover:text-[#F2F0EB]">← All traps</button>
      <div>
        <h2 className="font-display text-lg font-extrabold leading-tight text-[#F2F0EB]">{trap.name}</h2>
        <p className="mt-0.5 text-xs text-[#A39F97]">
          {trap.opening} · {trap.winner === "white" ? "White" : "Black"} springs the trap
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={btn} disabled={step === 0} onClick={() => { setStep((s) => s - 1); setMsg(null); }}><Icon d={I.prev} size={12} /> Back</button>
        <button type="button" className={btnPrimary} disabled={step >= trap.moves.length} onClick={() => { setStep((s) => s + 1); setMsg(null); }}>Next move <Icon d={I.next} size={12} /></button>
        <button type="button" className={btn} onClick={() => setStep(trap.mistake_ply - 1)}>Go to the mistake</button>
        {trap.opening_line && <button type="button" className={btn} onClick={() => onExplore(trap.opening_line!.uci)}><Icon d={I.book} size={12} /> Opening</button>}
      </div>
      {msg && <p className={`rounded-[6px] px-3 py-2 text-xs font-semibold ${msg.ok ? "bg-[#81B64C]/12 text-[#9CCB6A]" : "bg-[#2F2D2A] text-[#C9C5BC]"}`}>{msg.text}</p>}
      <Section title="Move sequence">
        <MoveList sans={trap.moves.map((m) => m.san)} current={step} onSelect={(p) => { setStep(p); setMsg(null); }} markPly={trap.mistake_ply} />
        <p className="text-[11px] text-[#7C786F]">Underlined in red: the losing move, {formatPly(mistake.ply, mistake.san)}.</p>
      </Section>
      <Section title="What happens"><p className="text-[13px] leading-relaxed text-[#E9E7E2]">{trap.explanation}</p></Section>
      <Section title="Tactical idea"><Bullets items={[trap.idea]} /></Section>
      <Section title="Common mistake"><Bullets items={[trap.mistake]} /></Section>
      <Section title="Correct response"><Bullets items={[trap.correct_response]} /></Section>
      <p className="font-mono text-[11px] text-[#7C786F]">Start: standard position · {trap.pgn}</p>
    </div>
  );
}
