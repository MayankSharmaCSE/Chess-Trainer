"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/bff";
import {
  openingsApi, toUci, formatClock,
  type OpeningBrief, type PracticeHistory, type PracticeSession,
} from "@/lib/openings";
import { ColorToggle, Eco, Empty, ErrorLine, I, Icon, MoveList, OpeningPicker, Section, btn, btnPrimary, type BoardView } from "./ui";

interface Props {
  active: boolean;
  setView: (v: BoardView) => void;
  request: { openingId: number; color?: "white" | "black"; nonce: number } | null;
}

export default function PracticePanel({ active, setView, request }: Props) {
  const [opening, setOpening] = useState<OpeningBrief | null>(null);
  const [color, setColor] = useState<"white" | "black">(request?.color ?? "white");
  const [session, setSession] = useState<PracticeSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<{ from: string; to: string; san: string; why: string } | null>(null);
  const [history, setHistory] = useState<PracticeHistory | null>(null);
  // Live clock: server elapsed time + time since that answer arrived.
  const [sessionAt, setSessionAt] = useState(0);
  const [now, setNow] = useState(0);
  const [requestedId, setRequestedId] = useState<number | null>(request?.openingId ?? null);
  const applySession = useCallback((s: PracticeSession) => {
    setSession(s);
    setSessionAt(Date.now());
    setNow(Date.now());
  }, []);

  const refreshHistory = useCallback(() => { openingsApi.practiceHistory().then(setHistory).catch(() => {}); }, []);
  useEffect(() => { if (active) refreshHistory(); }, [active, refreshHistory]);

  // A line requested from another tab (Practice button) is selected here.
  const [seenRequest, setSeenRequest] = useState(request);
  if (request !== seenRequest) {
    setSeenRequest(request);
    if (request) {
      setSession(null);
      setHint(null);
      if (request.color) setColor(request.color);
      setRequestedId(request.openingId);
    }
  }
  useEffect(() => {
    if (requestedId == null) return;
    openingsApi.line(requestedId).then((d) => setOpening(d)).catch(() => setError("Could not load that opening."));
  }, [requestedId]);

  const running = session?.status === "in_progress";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  const clock = session ? session.elapsed_seconds + (running ? Math.max(0, Math.floor((now - sessionAt) / 1000)) : 0) : 0;

  async function start() {
    if (!opening) return;
    setBusy(true);
    setError(null);
    setHint(null);
    try {
      applySession(await openingsApi.startPractice(opening.id, color));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start practice.");
    } finally {
      setBusy(false);
    }
  }

  const move = useCallback(async (from: string, to: string) => {
    if (!session || busy) return;
    const uci = toUci(session.fen, from, to);
    if (!uci) return;
    setBusy(true);
    setError(null);
    setHint(null);
    try {
      const s = await openingsApi.practiceMove(session.id, uci);
      applySession(s);
      if (s.status === "completed") refreshHistory();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not submit the move.");
    } finally {
      setBusy(false);
    }
  }, [session, busy, refreshHistory, applySession]);

  async function showHint() {
    if (!session) return;
    try {
      setHint(await openingsApi.practiceHint(session.id));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "No hint available.");
    }
  }

  useEffect(() => {
    if (!active) return;
    if (!session) {
      setView({ fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", interactive: false, orientation: color });
      return;
    }
    const myTurn = session.status === "in_progress" && session.turn === session.color;
    setView({
      fen: session.fen,
      lastMove: session.last_move,
      interactive: myTurn && !busy,
      playerColor: session.color,
      onMove: move,
      orientation: session.color,
      highlight: hint ? [hint.from, hint.to] : [],
      busy,
      caption: session.status === "completed" ? "Line complete" : myTurn ? "Your move" : undefined,
      onReset: () => void start(),
    });
  }, [active, session, busy, hint, move, color, setView]); // eslint-disable-line react-hooks/exhaustive-deps

  const r = session?.result;

  return (
    <div className="flex flex-col gap-4">
      <Section title="1 · Choose a line">
        <OpeningPicker onPick={(o) => { setOpening(o); setSession(null); }} placeholder="Opening or variation to practise…" />
        {opening && (
          <div className="flex items-start gap-2 rounded-[8px] bg-[#2A2926] p-2.5">
            <Eco code={opening.eco} />
            <div className="min-w-0">
              <p className="text-[13px] font-bold text-[#F2F0EB]">{opening.name}</p>
              <p className="truncate font-mono text-[11px] text-[#A39F97]">{opening.moves}</p>
            </div>
          </div>
        )}
      </Section>
      <Section title="2 · Your colour">
        <div className="flex flex-wrap items-center gap-2">
          <ColorToggle value={color} onChange={setColor} />
          <button type="button" className={btnPrimary} disabled={!opening || busy} onClick={start}>
            <Icon d={I.target} size={12} /> {session ? "Restart" : "Start practice"}
          </button>
        </div>
        <p className="text-[11px] leading-relaxed text-[#7C786F]">
          Play the theory moves for your side; the computer answers with book moves. Any book move that stays in this opening counts as correct, not only the main line.
        </p>
      </Section>
      <ErrorLine message={error} />

      {session && (
        <>
          <div className="grid grid-cols-4 gap-1.5 text-center">
            <Tile label="Correct" value={String(session.correct)} tone="text-[#9CCB6A]" />
            <Tile label="Wrong" value={String(session.incorrect)} tone="text-[#FA8A7A]" />
            <Tile label="Accuracy" value={session.accuracy != null ? `${session.accuracy}%` : "—"} />
            <Tile label="Time" value={formatClock(session.status === "completed" ? session.elapsed_seconds : clock)} />
          </div>
          {session.target_ply != null && (
            <div>
              <div className="h-1.5 rounded-full bg-[#1A1917]">
                <div className="h-1.5 rounded-full bg-[#81B64C] transition-all" style={{ width: `${Math.min(100, (100 * session.progress_ply) / session.target_ply)}%` }} />
              </div>
              <p className="mt-1 text-[11px] text-[#7C786F]">Following: <span className="text-[#C9C5BC]">{session.target.name}</span></p>
            </div>
          )}

          {r && (
            <div className={`rounded-[8px] p-3 ${r.ok ? "bg-[#81B64C]/12" : "bg-[#FA412D]/10"}`}>
              <p className={`flex items-center gap-1.5 text-sm font-bold ${r.ok ? "text-[#9CCB6A]" : "text-[#FA8A7A]"}`}>
                <Icon d={r.ok ? I.check : I.x} size={14} /> {r.ok ? "Correct" : r.kind === "other_opening" ? "Theory, but a different opening" : "Not in the book"}
              </p>
              <p className="mt-1 text-[13px] leading-relaxed text-[#E9E7E2]">{r.feedback}</p>
              {r.engine && (
                <p className="mt-1.5 text-xs text-[#C9C5BC]">
                  Stockfish (depth {r.engine.depth}): your move {fmtCp(r.engine.played_cp)}, the book move {fmtCp(r.engine.book_cp)}
                  {r.engine.loss_cp > 0 ? ` — about ${(r.engine.loss_cp / 100).toFixed(1)} pawns worse.` : " — engine-wise it is fine, but it leaves known theory."}
                </p>
              )}
              {r.expected && r.expected.length > 0 && (
                <ul className="mt-2 flex flex-col gap-1.5">
                  {r.expected.map((e) => (
                    <li key={e.uci} className="rounded-[6px] bg-[#1F1E1B] p-2">
                      <p className="text-xs font-bold text-[#F2F0EB]">
                        <span className="font-mono">{e.san}</span>
                        {e.main && <span className="ml-1.5 text-[9px] uppercase text-[#81B64C]">main line</span>}
                        {e.leads_to && <span className="ml-1.5 font-normal text-[#A39F97]">→ {e.leads_to}</span>}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#C9C5BC]">{e.why}</p>
                    </li>
                  ))}
                </ul>
              )}
              {!r.ok && <p className="mt-2 text-[11px] font-semibold text-[#C9C5BC]">The position is unchanged — try again.</p>}
            </div>
          )}
          {session.reply && session.status === "in_progress" && (
            <p className="text-xs text-[#A39F97]">Computer played <b className="font-mono text-[#F2F0EB]">{session.reply.san}</b>: {session.reply.why}</p>
          )}
          {hint && <p className="rounded-[6px] bg-[#4C9FFF]/12 px-3 py-2 text-xs text-[#9CC7FF]">Hint: <b className="font-mono">{hint.san}</b> — {hint.why}</p>}
          {session.status === "completed" ? (
            <div className="rounded-[8px] bg-[#81B64C]/12 p-3 text-center">
              <p className="text-sm font-extrabold text-[#9CCB6A]">Line complete!</p>
              <p className="mt-1 text-xs text-[#C9C5BC]">{session.correct} correct, {session.incorrect} wrong · {session.accuracy ?? 100}% accuracy in {formatClock(session.elapsed_seconds)}.</p>
              <button type="button" className={`${btnPrimary} mt-2`} onClick={start}>Practise again</button>
            </div>
          ) : (
            <button type="button" className={btn} onClick={showHint} disabled={busy || session.turn !== session.color}>
              <Icon d={I.bulb} size={12} /> Hint
            </button>
          )}
          <Section title="Moves"><MoveList sans={session.sans} current={session.sans.length} /></Section>
        </>
      )}

      {history && history.sessions.length > 0 && (
        <Section title="Practice history" right={history.average_accuracy != null ? <span className="text-[11px] text-[#A39F97]">avg {history.average_accuracy}% · {history.completed} completed</span> : null}>
          <ul className="flex flex-col gap-0.5">
            {history.sessions.slice(0, 8).map((h) => (
              <li key={h.id} className="flex items-center gap-2 rounded-[6px] px-2 py-1.5 text-xs hover:bg-[#2F2D2A]">
                <span className={`h-2 w-2 flex-none rounded-full ${h.status === "completed" ? "bg-[#81B64C]" : "bg-[#5C5A55]"}`} />
                <span className="min-w-0 flex-1 truncate text-[#D9D6CF]">{h.opening.name}</span>
                <span className="text-[#7C786F]">{h.color === "white" ? "W" : "B"}</span>
                <span className="w-12 text-right tabular-nums text-[#C9C5BC]">{h.accuracy != null ? `${h.accuracy}%` : "—"}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {!session && !opening && <Empty>Choose a line to practise, or press <b>Practice</b> on an opening in the explorer or your repertoire.</Empty>}
    </div>
  );
}

function fmtCp(cp: number): string {
  if (Math.abs(cp) >= 10000) return cp > 0 ? "wins by force" : "loses by force";
  return `${cp >= 0 ? "+" : ""}${(cp / 100).toFixed(2)}`;
}

function Tile({ label, value, tone = "text-[#F2F0EB]" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-[6px] bg-[#1F1E1B] p-2">
      <p className="text-[9px] uppercase text-[#7C786F]">{label}</p>
      <p className={`text-sm font-extrabold tabular-nums ${tone}`}>{value}</p>
    </div>
  );
}
