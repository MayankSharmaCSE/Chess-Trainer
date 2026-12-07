"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Chess } from "chess.js";
import { ApiError } from "@/lib/bff";
import {
  openingsApi, toUci, inCheck, formatPly, START_FEN,
  type LineDetail, type OpeningBrief, type PositionInfo,
} from "@/lib/openings";
import { Bullets, Eco, Empty, ErrorLine, I, Icon, MoveList, OpeningPicker, Section, Spinner, btn, btnPrimary, type BoardView } from "./ui";

interface Props {
  active: boolean;
  setView: (v: BoardView) => void;
  request: { openingId: number; nonce: number } | null;
  onExplore: (line: string[]) => void;
  onPractice: (openingId: number) => void;
}

const LEVELS = [
  { level: 3, label: "Easy" },
  { level: 8, label: "Club" },
  { level: 14, label: "Strong" },
  { level: 20, label: "Max" },
];

export default function LearnPanel({ active, setView, request, onExplore, onPractice }: Props) {
  const [lessonId, setLessonId] = useState<number | null>(request?.openingId ?? null);
  const [loaded, setLoaded] = useState<LineDetail | null>(null);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<{ id: number; message: string } | null>(null);
  const [hint, setHint] = useState<{ tone: "good" | "info"; text: string } | null>(null);
  const [alts, setAlts] = useState<PositionInfo | null>(null);

  // Play-vs-computer mode, starting from the lesson position.
  const [play, setPlay] = useState<{ startFen: string; ucis: string[]; sans: string[]; color: "white" | "black" } | null>(null);
  const [level, setLevel] = useState(8);
  const [thinking, setThinking] = useState(false);
  const [playMsg, setPlayMsg] = useState<string | null>(null);

  const startLesson = (id: number) => {
    setLessonId(id);
    setStep(0);
    setHint(null);
    setPlay(null);
  };
  // A lesson requested from another tab (Learn button) starts it here.
  const [seenRequest, setSeenRequest] = useState(request);
  if (request !== seenRequest) {
    setSeenRequest(request);
    if (request) startLesson(request.openingId);
  }
  useEffect(() => {
    if (lessonId == null) return;
    openingsApi.line(lessonId).then(setLoaded)
      .catch((e) => setError({ id: lessonId, message: e instanceof ApiError ? e.message : "Could not load the lesson." }));
  }, [lessonId]);
  const detail = loaded && loaded.id === lessonId ? loaded : null;
  const loading = lessonId != null && !detail && error?.id !== lessonId;


  const moves = useMemo(() => detail?.moves_detail ?? [], [detail]);
  const lessonFen = step === 0 ? START_FEN : moves[step - 1]?.fen ?? START_FEN;
  const lessonUcis = useMemo(() => moves.slice(0, step).map((m) => m.uci), [moves, step]);

  // Book alternatives at the current lesson step.
  useEffect(() => {
    if (!detail) return;
    const ctrl = new AbortController();
    openingsApi.position(lessonUcis, ctrl.signal).then(setAlts).catch(() => {});
    return () => ctrl.abort();
  }, [detail, lessonUcis]);

  const playFen = useMemo(() => {
    if (!play) return null;
    const g = new Chess(play.startFen);
    for (const u of play.ucis) g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
    return g.fen();
  }, [play]);

  const engineReply = useCallback(async (fen: string) => {
    setThinking(true);
    try {
      const r = await openingsApi.engineMove(fen, level);
      setPlay((p) => p && { ...p, ucis: [...p.ucis, r.uci], sans: [...p.sans, r.san] });
      setPlayMsg(r.is_checkmate ? "Checkmate — Stockfish wins." : r.opening && r.in_book ? `Still in book: ${r.opening.name}` : r.in_book ? "Still in book." : "Out of book — you are on your own now.");
    } catch (e) {
      setPlayMsg(e instanceof ApiError ? e.message : "Stockfish could not reply.");
    } finally {
      setThinking(false);
    }
  }, [level]);

  const onLessonMove = useCallback((from: string, to: string) => {
    const next = moves[step];
    const uci = toUci(lessonFen, from, to);
    if (!uci) return;
    if (next && uci === next.uci) {
      setStep((s) => s + 1);
      setHint({ tone: "good", text: `Correct — ${next.san}.` });
    } else {
      const san = new Chess(lessonFen).move({ from, to, promotion: "q" })?.san;
      setHint({ tone: "info", text: next ? `${san} is not the lesson move. Press Next to see the move this line plays.` : "The lesson line ends here. Try playing the computer from this position." });
    }
  }, [moves, step, lessonFen]);

  const onPlayMove = useCallback((from: string, to: string) => {
    if (!play || !playFen || thinking) return;
    const uci = toUci(playFen, from, to);
    if (!uci) return;
    const g = new Chess(playFen);
    const m = g.move({ from, to, promotion: uci[4] || undefined });
    setPlay({ ...play, ucis: [...play.ucis, uci], sans: [...play.sans, m.san] });
    if (g.isGameOver()) { setPlayMsg(g.isCheckmate() ? "Checkmate — you win!" : "Game over."); return; }
    void engineReply(g.fen());
  }, [play, playFen, thinking, engineReply]);

  useEffect(() => {
    if (!active) return;
    if (play && playFen) {
      const last = play.ucis[play.ucis.length - 1];
      setView({
        fen: playFen,
        lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : null,
        interactive: !thinking,
        playerColor: play.color,
        onMove: onPlayMove,
        orientation: play.color,
        busy: thinking,
        caption: inCheck(playFen).mate ? "Checkmate" : thinking ? "Stockfish is thinking…" : undefined,
        onReset: () => { setPlay(null); setPlayMsg(null); },
      });
      return;
    }
    const last = step > 0 ? moves[step - 1]?.uci : null;
    setView({
      fen: lessonFen,
      lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : null,
      interactive: !!detail,
      freeMovement: true,
      onMove: onLessonMove,
      nav: detail ? { index: step, max: moves.length, go: (i) => { setStep(Math.max(0, Math.min(moves.length, i))); setHint(null); } } : undefined,
      onReset: () => { setStep(0); setHint(null); },
    });
  }, [active, play, playFen, thinking, onPlayMove, lessonFen, step, moves, detail, onLessonMove, setView]);

  const startPlay = () => {
    const turn = new Chess(lessonFen).turn() === "w" ? "white" : "black";
    setPlay({ startFen: lessonFen, ucis: [], sans: [], color: turn });
    setPlayMsg(`You play ${turn === "white" ? "White" : "Black"} from move ${Math.floor(step / 2) + 1}. Stockfish replies.`);
  };

  const pick = (o: OpeningBrief) => startLesson(o.id);
  const cur = step > 0 ? moves[step - 1] : null;
  const nextMove = moves[step];

  return (
    <div className="flex flex-col gap-4">
      <OpeningPicker onPick={pick} placeholder="Choose an opening to learn…" />
      <ErrorLine message={error?.id === lessonId ? error.message : null} />
      {loading && <Spinner />}
      {!detail && !loading && (
        <Empty>Pick an opening above, or press <b>Learn</b> on any opening in the explorer. You will step through it move by move with an explanation for each move.</Empty>
      )}

      {detail && !play && (
        <>
          <div>
            <div className="flex items-center gap-2"><Eco code={detail.eco} /><span className="text-[11px] text-[#7C786F]">{moves.length} moves</span></div>
            <h2 className="mt-1 font-display text-lg font-extrabold leading-tight text-[#F2F0EB]">{detail.name}</h2>
          </div>

          <div className="rounded-[8px] bg-[#2A2926] p-3">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#A39F97]">
              {cur ? `Current move · ${formatPly(cur.ply, cur.san)}` : "Starting position"}
            </p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-[#E9E7E2]">
              {cur ? cur.note : "Press Next (or the → key) to play the first move, or try to find it on the board yourself."}
            </p>
            {cur && (
              <p className="mt-1.5 text-[10px] text-[#7C786F]">
                {cur.note_source === "theory" ? "From the opening notes" : "Described from the position (what the move does on the board)"}
              </p>
            )}
            {hint && (
              <p className={`mt-2 rounded-[6px] px-2.5 py-1.5 text-xs font-semibold ${hint.tone === "good" ? "bg-[#81B64C]/12 text-[#9CCB6A]" : "bg-[#2F2D2A] text-[#C9C5BC]"}`}>{hint.text}</p>
            )}
            <div className="mt-3 flex flex-wrap gap-1.5">
              <button type="button" className={btn} disabled={step === 0} onClick={() => { setStep((s) => s - 1); setHint(null); }}><Icon d={I.prev} size={12} /> Previous</button>
              <button type="button" className={btnPrimary} disabled={step >= moves.length} onClick={() => { setStep((s) => s + 1); setHint(null); }}>
                Next{nextMove ? `: ${formatPly(nextMove.ply, "?")}` : ""} <Icon d={I.next} size={12} />
              </button>
              <button type="button" className={btn} onClick={() => { setStep(0); setHint(null); }}><Icon d={I.reset} size={12} /> Reset lesson</button>
            </div>
            {step >= moves.length && <p className="mt-2 text-xs font-semibold text-[#9CCB6A]">Lesson complete — you have played the whole line.</p>}
          </div>

          <Section title="Moves of this line">
            <MoveList sans={moves.map((m) => m.san)} current={step} onSelect={(p) => { setStep(p); setHint(null); }} />
          </Section>

          {alts && alts.continuations.length > 0 && (
            <Section title="Alternative variations here">
              <ul className="flex flex-col gap-0.5">
                {alts.continuations.slice(0, 6).map((c) => (
                  <li key={c.uci}>
                    <button type="button" onClick={() => onExplore([...lessonUcis, c.uci])}
                      className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left transition hover:bg-[#3A3935] ${c.uci === nextMove?.uci ? "bg-[#81B64C]/10" : ""}`}>
                      <span className="w-12 font-mono text-sm font-bold text-[#F2F0EB]">{c.san}</span>
                      <span className="min-w-0 flex-1 truncate text-xs text-[#C9C5BC]">{c.opening?.name ?? "—"}</span>
                      {c.uci === nextMove?.uci && <span className="text-[9px] font-bold uppercase text-[#81B64C]">lesson</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {detail.theory && (
            <Section title="Opening theory">
              {detail.theory.summary && <p className="text-[13px] leading-relaxed text-[#D9D6CF]">{detail.theory.summary}</p>}
              <Bullets items={detail.theory.plans} />
            </Section>
          )}

          <Section title="Play it out">
            <div className="flex flex-wrap items-center gap-1.5">
              {LEVELS.map((l) => (
                <button key={l.level} type="button" onClick={() => setLevel(l.level)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${level === l.level ? "bg-[#81B64C]/20 text-[#9CCB6A]" : "bg-[#2F2D2A] text-[#A39F97] hover:text-[#F2F0EB]"}`}>
                  {l.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className={btnPrimary} onClick={startPlay}><Icon d={I.cpu} size={12} /> Play Stockfish from here</button>
              <button type="button" className={btn} onClick={() => onPractice(detail.id)}><Icon d={I.target} size={12} /> Practice this line</button>
            </div>
          </Section>
        </>
      )}

      {detail && play && (
        <>
          <div className="rounded-[8px] bg-[#2A2926] p-3">
            <p className="text-sm font-bold text-[#F2F0EB]">Playing Stockfish · {LEVELS.find((l) => l.level === level)?.label}</p>
            <p className="mt-1 text-xs text-[#C9C5BC]">{playMsg}</p>
            <div className="mt-3 flex gap-1.5">
              <button type="button" className={btn} onClick={() => { setPlay(null); setPlayMsg(null); }}><Icon d={I.prev} size={12} /> Back to lesson</button>
              <button type="button" className={btn} onClick={startPlay}><Icon d={I.reset} size={12} /> Restart</button>
            </div>
          </div>
          <Section title="Moves played">
            <MoveList sans={play.sans} current={play.sans.length} />
          </Section>
        </>
      )}
    </div>
  );
}
