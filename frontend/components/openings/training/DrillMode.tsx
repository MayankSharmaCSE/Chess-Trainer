"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/bff";
import { formatClock, openingsApi, toUci, type Arrow, type CourseDetail, type Drill, type DrillHint, type DrillMode as Mode } from "@/lib/openings";
import { ErrorLine, Icon, I, Spinner, btn, btnPrimary } from "../ui";
import type { RenderShell } from "./CourseTrainer";

const AUTO_NEXT_MS = 1100;

/** Local wall-clock deadline for an arena run (the server keeps the real clock). */
function deadlineFor(d: Drill): number | null {
  return d.time_left != null && d.status === "active" ? Date.now() + d.time_left * 1000 : null;
}

const ABOUT: Record<Mode, { title: string; text: string; icon: string }> = {
  practice: {
    title: "Practice",
    text: "Random positions from the lines you have learned. Find the theory move; use hints if you need them. Every answer is explained, and your accuracy is tracked.",
    icon: I.target,
  },
  arena: {
    title: "Arena",
    text: "3 minutes on the clock. Solve as many positions as you can. Positions get deeper (harder) every 3 correct answers, and deeper positions score more. A hint halves the points.",
    icon: I.cpu,
  },
  streak: {
    title: "Streak",
    text: "How many theory moves in a row can you find? Positions get deeper as your streak grows. The run ends on the first wrong move. Your best streak is saved.",
    icon: I.star,
  },
};

export default function DrillMode({ course, mode, render, initialLesson, onFinished }: {
  course: CourseDetail;
  mode: Mode;
  render: RenderShell;
  initialLesson: string | null;
  onFinished: () => void;
}) {
  const [drill, setDrill] = useState<Drill | null>(null);
  const [lessonPool, setLessonPool] = useState<string>(initialLesson ?? "");
  const [feedback, setFeedback] = useState<Drill | null>(null); // response whose `last` is being shown
  const [hint, setHint] = useState<DrillHint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const expiring = useRef(false);

  const learnedCount = course.lessons.filter((l) => l.completed).length;
  const active = drill?.status === "active";
  const summary = drill && drill.status === "finished" && !feedback;

  function receive(d: Drill) {
    setDrill(d);
    setDeadline(deadlineFor(d));
    if (d.status === "finished") onFinished();
  }

  async function start() {
    setBusy(true);
    setError(null);
    setFeedback(null);
    setHint(null);
    expiring.current = false;
    try {
      receive(await openingsApi.startDrill(course.slug, mode, mode === "practice" && lessonPool ? lessonPool : null));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start.");
    } finally {
      setBusy(false);
    }
  }

  async function onMove(from: string, to: string) {
    if (!drill?.challenge || busy || feedback) return;
    const uci = toUci(drill.challenge.fen, from, to);
    if (!uci) return;
    setBusy(true);
    try {
      const d = await openingsApi.drillAnswer(drill.id, uci);
      setHint(null);
      if (d.last?.expired) {
        receive(d);
        return;
      }
      setFeedback(d);
      setDeadline(deadlineFor(d));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not check the move.");
    } finally {
      setBusy(false);
    }
  }

  function advance() {
    if (!feedback) return;
    const d = feedback;
    setFeedback(null);
    receive(d);
  }

  async function askHint() {
    if (!drill) return;
    try {
      setHint(await openingsApi.drillHint(drill.id));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "No hint available.");
    }
  }

  async function finish() {
    if (!drill) return;
    try {
      setFeedback(null);
      receive(await openingsApi.drillFinish(drill.id));
    } catch {
      /* keep current state */
    }
  }

  // Arena and Streak move on by themselves after a correct answer.
  useEffect(() => {
    if (!feedback || mode === "practice") return; // practice waits for "Next position"
    const t = setTimeout(advance, feedback.last?.ok ? AUTO_NEXT_MS : AUTO_NEXT_MS * 2);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedback, mode]);

  // Arena clock.
  useEffect(() => {
    if (deadline == null) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [deadline]);
  const timeLeft = deadline != null ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;
  useEffect(() => {
    if (mode !== "arena" || !drill || drill.status !== "active" || timeLeft !== 0 || expiring.current) return;
    expiring.current = true;
    openingsApi.drill(drill.id).then((d) => { setFeedback(null); receive(d); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeLeft, mode, drill]);

  /* -------------------------------- board -------------------------------- */
  const last = feedback?.last;
  let board;
  if (feedback && last?.fen_after && last.answer) {
    const arrows: Arrow[] = [{ from: last.answer.uci.slice(0, 2), to: last.answer.uci.slice(2, 4), color: "g" }];
    if (!last.ok && last.played) arrows.push({ from: last.played.uci.slice(0, 2), to: last.played.uci.slice(2, 4), color: "r" });
    board = {
      fen: last.fen_before ?? last.fen_after,
      arrows,
      caption: last.ok ? "Correct" : "Missed",
    };
  } else if (drill?.challenge && active) {
    const ch = drill.challenge;
    board = {
      fen: ch.fen,
      lastMove: ch.last_move,
      interactive: !busy,
      onMove,
      highlight: hint ? [hint.from, ...(hint.to ? [hint.to] : [])] : undefined,
      arrows: hint?.to ? [{ from: hint.from, to: hint.to, color: "b" as const }] : [],
      caption: `Level ${ch.level}`,
      history: { sans: ch.history, current: ch.history.length },
    };
  } else {
    board = { fen: course.fen, lastMove: course.last_move, caption: ABOUT[mode].title };
  }

  /* -------------------------------- panel -------------------------------- */
  const about = ABOUT[mode];
  const bests = (feedback ?? drill)?.bests ?? course.bests;
  const side = course.side === "white" ? "White" : "Black";
  const stat = (k: string, v: string, accent = false) => (
    <div className="rounded-[8px] bg-[#1F1E1B] px-2.5 py-2">
      <p className="text-[9.5px] font-bold uppercase tracking-wide text-[#7C786F]">{k}</p>
      <p className={`text-base font-extrabold ${accent ? "text-[#9CCB6A]" : "text-[#F2F0EB]"}`}>{v}</p>
    </div>
  );
  const shown = feedback ?? drill;

  const panel = (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-2.5 rounded-[10px] bg-[#1F1E1B] p-3">
        <span className="grid h-8 w-8 flex-none place-items-center rounded-full bg-[#81B64C]/15 text-[#9CCB6A]"><Icon d={about.icon} size={16} /></span>
        <div>
          <h2 className="text-sm font-extrabold text-[#F2F0EB]">{about.title}</h2>
          <p className="text-[12px] leading-relaxed text-[#A39F97]">{about.text}</p>
        </div>
      </div>
      <ErrorLine message={error} />

      {/* ----------------------------- start ----------------------------- */}
      {(!drill || summary) && (
        <div className="flex flex-col gap-2">
          {mode === "practice" && (
            <label className="flex flex-col gap-1 text-[11px] font-semibold text-[#A39F97]">
              Positions from
              <select value={lessonPool} onChange={(e) => setLessonPool(e.target.value)}
                className="rounded-[6px] border border-[#3A3935] bg-[#1A1917] px-2.5 py-2 text-xs font-semibold text-[#E9E7E2] focus:border-[#81B64C] focus:outline-none">
                <option value="">{learnedCount ? `My learned lines (${learnedCount})` : "All lines (nothing learned yet)"}</option>
                {course.lessons.map((l) => <option key={l.id} value={l.id}>Only: {l.title}</option>)}
              </select>
            </label>
          )}
          <div className="grid grid-cols-3 gap-1.5">
            {mode === "arena" && stat("Best score", String(bests.arena_best))}
            {mode === "streak" && stat("Best streak", String(bests.streak_best))}
            {mode === "practice" && stat("Answered", String(bests.practice_answered))}
            {mode === "practice" && stat("Accuracy", bests.practice_accuracy != null ? `${bests.practice_accuracy}%` : "—")}
            {stat("Positions", String(course.challenges))}
          </div>
          <button type="button" className={`${btnPrimary} py-2.5 text-sm`} onClick={start} disabled={busy}>
            {busy ? <Spinner /> : <Icon d={I.play} size={14} />} {summary ? "Play again" : `Start ${about.title}`}
          </button>
        </div>
      )}

      {/* ---------------------------- summary ---------------------------- */}
      {summary && drill && (
        <div className="flex flex-col gap-2 rounded-[10px] border border-[#3A3935] p-3">
          <p className="text-sm font-extrabold text-[#F2F0EB]">
            {mode === "streak" ? `Streak over: ${drill.best_streak}` : mode === "arena" ? `Time! Score ${drill.score}` : "Session summary"}
          </p>
          <div className="grid grid-cols-3 gap-1.5">
            {stat("Correct", String(drill.correct), true)}
            {stat("Wrong", String(drill.incorrect))}
            {stat("Accuracy", drill.accuracy != null ? `${drill.accuracy}%` : "—")}
            {mode === "arena" && stat("Score", String(drill.score))}
            {mode === "arena" && stat("Best", String(bests.arena_best))}
            {mode === "streak" && stat("Personal best", String(bests.streak_best))}
            {stat("Hints", String(drill.hints))}
          </div>
          {mode === "streak" && drill.best_streak > 0 && drill.best_streak >= bests.streak_best && (
            <p className="text-xs font-bold text-[#F7C631]">New personal best!</p>
          )}
          {mode === "arena" && drill.score > 0 && drill.score >= bests.arena_best && (
            <p className="text-xs font-bold text-[#F7C631]">New personal best!</p>
          )}
        </div>
      )}

      {/* ----------------------------- running ---------------------------- */}
      {drill && !summary && shown && (
        <>
          <div className="grid grid-cols-3 gap-1.5">
            {mode === "arena" && stat("Time", formatClock(timeLeft ?? 0), (timeLeft ?? 0) > 20)}
            {mode === "arena" && stat("Score", String(shown.score), true)}
            {mode === "streak" && stat("Streak", String(shown.streak), true)}
            {mode === "streak" && stat("Best", String(Math.max(bests.streak_best, shown.best_streak)))}
            {mode === "practice" && stat("Correct", String(shown.correct), true)}
            {mode === "practice" && stat("Accuracy", shown.accuracy != null ? `${shown.accuracy}%` : "—")}
            {stat("Level", `${shown.level}/${shown.max_level}`)}
          </div>

          {!feedback && drill.challenge && (
            <div className="flex flex-col gap-1.5 rounded-[10px] bg-[#1F1E1B] p-3">
              <p className="text-[13px] font-bold text-[#F2F0EB]">Find {side}&apos;s theory move</p>
              <p className="text-[11px] text-[#A39F97]">From: {drill.challenge.lesson_title}</p>
              {drill.challenge.moves && <p className="font-mono text-[11.5px] text-[#C9C5BC]">{drill.challenge.moves}</p>}
              {hint && (
                <p className="text-[12px] text-[#8DBEFF]">
                  {hint.to ? `Hint: ${hint.san}` : `Hint: move the ${hint.piece ?? "piece"} on ${hint.from}.`}
                </p>
              )}
              <div className="mt-1 flex gap-1.5">
                <button type="button" className={btn} onClick={askHint} disabled={busy || (hint?.level ?? 0) >= 2}>
                  <Icon d={I.bulb} size={13} /> {hint ? "Show move" : "Hint"}
                </button>
                <button type="button" className={`${btn} ml-auto`} onClick={finish}>
                  <Icon d={I.x} size={13} /> End
                </button>
              </div>
            </div>
          )}

          {feedback && last && (
            <div className={`flex flex-col gap-2 rounded-[10px] p-3 ${last.ok ? "bg-[#81B64C]/12" : "bg-[#FA412D]/10"}`}>
              <p className={`text-sm font-extrabold ${last.ok ? "text-[#9CCB6A]" : "text-[#FA8A7A]"}`}>
                {last.ok ? `Correct: ${last.played?.san}` : `${last.played?.san} is not the theory move`}
                {last.ok && (last.points ?? 0) > 0 && mode === "arena" && <span className="ml-1.5 text-xs text-[#F7C631]">+{last.points}</span>}
              </p>
              {!last.ok && last.why_wrong && <p className="text-[12.5px] leading-relaxed text-[#FA8A7A]">{last.why_wrong}</p>}
              {!last.ok && <p className="text-[12.5px] text-[#E9E7E2]">Theory: <b className="font-mono">{last.answer?.san}</b></p>}
              {last.accepted && last.accepted.length > 1 && (
                <p className="text-[11px] text-[#A39F97]">Accepted here: {last.accepted.map((a) => `${a.san} (${a.lesson})`).join(", ")}</p>
              )}
              {last.explanation && <p className="text-[12.5px] leading-relaxed text-[#D9D6CF]">{last.explanation}</p>}
              <button type="button" className={`${btnPrimary} self-start`} onClick={advance}>
                {feedback.status === "finished" ? "See results" : "Next position"} <Icon d={I.next} size={13} />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );

  return render(board, panel);
}
