"use client";

import { useEffect, useRef, useState } from "react";
import { lessonUcis, openingsApi, toUci, type CourseDetail, type Lesson } from "@/lib/openings";
import { Bullets, Icon, I, btn, btnPrimary } from "../ui";
import { ProgressBar } from "./shared";
import type { RenderShell } from "./CourseTrainer";
import { CoachPanel, PrefToggles, type TrainerPrefs } from "./Coach";

const OPPONENT_DELAY = 650;

export default function LearnMode({ course, render, onLessonDone, onPractice, onMemory, prefs, setPrefs, onProgress }: {
  course: CourseDetail;
  render: RenderShell;
  onLessonDone: (lessonId: string, learned: number, pct: number) => void;
  onPractice: (lessonId: string) => void;
  onMemory: () => void;
  prefs: TrainerPrefs;
  setPrefs: (p: Partial<TrainerPrefs>) => void;
  onProgress: (lessonId: string, step: number) => void;
}) {
  // Resume where the user left this course (lesson + move), else the first unfinished lesson.
  const resume = course.resume?.mode === "learn" && course.lessons.some((l) => l.id === course.resume?.lesson_id)
    ? course.resume : null;
  const firstOpen = course.lessons.find((l) => !l.completed) ?? course.lessons[0];
  const [lessonId, setLessonId] = useState(resume?.lesson_id ?? firstOpen?.id ?? "");
  const [resumeStep] = useState(resume?.ply ?? 0);
  const lesson = course.lessons.find((l) => l.id === lessonId) ?? course.lessons[0];
  if (!lesson) return render({ fen: course.fen }, <p className="text-sm text-[#A39F97]">This course has no lessons yet.</p>);

  const idx = course.lessons.indexOf(lesson);
  const next = course.lessons[idx + 1] ?? null;
  const picker = (
    <LessonPicker course={course} current={lesson.id} onPick={setLessonId} />
  );
  return (
    <LessonRunner key={lesson.id} course={course} lesson={lesson} render={render} picker={picker}
      initialStep={lesson.id === resume?.lesson_id && resumeStep < lesson.moves.length ? resumeStep : 0}
      prefs={prefs} setPrefs={setPrefs} onProgress={(step) => onProgress(lesson.id, step)} onMemory={onMemory}
      onDone={onLessonDone} onNext={next ? () => setLessonId(next.id) : null} onPractice={() => onPractice(lesson.id)} />
  );
}

function LessonPicker({ course, current, onPick }: { course: CourseDetail; current: string; onPick: (id: string) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">
        Lessons {course.lessons_source === "generated" && <span className="normal-case tracking-normal text-[#8E8A82]">· built from the ECO dataset</span>}
      </p>
      <ol className="flex flex-col gap-0.5">
        {course.lessons.map((l, i) => (
          <li key={l.id}>
            <button type="button" onClick={() => onPick(l.id)} aria-current={l.id === current}
              className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] transition ${
                l.id === current ? "bg-[#81B64C]/20 font-bold text-[#F2F0EB]" : "text-[#D9D6CF] hover:bg-[#3A3935]"}`}>
              <span className={`grid h-5 w-5 flex-none place-items-center rounded-full text-[10px] font-bold ${
                l.completed ? "bg-[#81B64C] text-[#141311]" : "bg-[#3A3935] text-[#A39F97]"}`}>
                {l.completed ? <Icon d={I.check} size={11} /> : i + 1}
              </span>
              <span className="min-w-0 flex-1 truncate">{l.title}</span>
              <span className="text-[10px] text-[#7C786F]">{l.user_moves} moves</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

type Feedback = { tone: "bad" | "info"; text: string } | null;

function LessonRunner({ course, lesson, render, picker, onDone, onNext, onPractice, onMemory, initialStep, prefs, setPrefs, onProgress }: {
  course: CourseDetail;
  lesson: Lesson;
  render: RenderShell;
  picker: React.ReactNode;
  onDone: (lessonId: string, learned: number, pct: number) => void;
  onNext: (() => void) | null;
  onPractice: () => void;
  onMemory: () => void;
  initialStep: number;
  prefs: TrainerPrefs;
  setPrefs: (p: Partial<TrainerPrefs>) => void;
  onProgress: (step: number) => void;
}) {
  const moves = lesson.moves;
  const allUcis = lessonUcis(lesson);
  const [started, setStarted] = useState(initialStep > 0);
  const [step, setStep] = useState(initialStep); // lesson moves played
  const [view, setView] = useState<number | null>(null); // reviewing an earlier move
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [hint, setHint] = useState(0);
  const [mistakes, setMistakes] = useState(0);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const reported = useRef(false);

  const finished = step >= moves.length;
  const expected = finished ? null : moves[step];
  // "Play every move myself": the user also plays the opponent's moves.
  const userTurn = started && view === null && !!expected && (expected.by === "user" || prefs.bothSides);

  // Remember the position so the lesson can be resumed later.
  useEffect(() => {
    if (started) onProgress(step);
  }, [started, step]); // eslint-disable-line react-hooks/exhaustive-deps

  // The opponent's moves play themselves (unless the user plays both sides).
  useEffect(() => {
    if (prefs.bothSides || !started || view !== null || !expected || expected.by !== "opponent") return;
    const t = setTimeout(() => { setStep((s) => s + 1); setHint(0); }, OPPONENT_DELAY);
    return () => clearTimeout(t);
  }, [started, view, expected, prefs.bothSides]);

  // Record completion once, when the last move has been played.
  useEffect(() => {
    if (!started || !finished || reported.current) return;
    reported.current = true;
    openingsApi.completeLesson(course.slug, lesson.id)
      .then((r) => { setSaved("saved"); onDone(lesson.id, r.lessons_learned, r.progress_pct); })
      .catch(() => setSaved("error"));
  }, [started, finished, course.slug, lesson.id, onDone]);

  function onMove(from: string, to: string) {
    if (!expected || !userTurn) return;
    const fen = step === 0 ? lesson.start_fen : moves[step - 1].fen;
    const uci = toUci(fen, from, to);
    if (!uci) return;
    if (uci === expected.uci) {
      setStep((s) => s + 1);
      setFeedback(null);
      setHint(0);
      return;
    }
    setMistakes((m) => m + 1);
    const known = expected.wrong.find((w) => w.uci === uci);
    setFeedback(known
      ? { tone: "bad", text: `${known.san}? ${known.why}` }
      : { tone: "info", text: "That's not the move this lesson teaches. Try again, or use a hint." });
  }

  function restart() {
    setStep(0);
    setView(null);
    setFeedback(null);
    setHint(0);
    setMistakes(0);
    setStarted(true);
  }

  function showMove() {
    if (!expected) return;
    setStep((s) => s + 1);
    setFeedback({ tone: "info", text: `The lesson move was ${expected.san}.` });
    setHint(0);
    setMistakes((m) => m + 1);
  }

  // What is on the board: `shown` lesson moves.
  const shown = view ?? step;
  const at = shown === 0 ? null : moves[shown - 1];
  const fen = at ? at.fen : lesson.start_fen;
  const marks = at ? { arrows: at.arrows, squares: at.squares } : { arrows: lesson.intro.arrows, squares: lesson.intro.squares };
  const hintArrows = userTurn && expected && hint >= 2
    ? [{ from: expected.uci.slice(0, 2), to: expected.uci.slice(2, 4), color: "b" as const }] : [];
  const hintSquares = userTurn && expected && hint >= 1 ? [expected.uci.slice(0, 2)] : undefined;

  const board = {
    fen,
    lastMove: at ? [at.uci.slice(0, 2), at.uci.slice(2, 4)] as [string, string] : null,
    interactive: userTurn,
    free: prefs.bothSides,
    onMove,
    arrows: [...marks.arrows, ...hintArrows],
    squares: marks.squares,
    highlight: hintSquares,
    history: {
      sans: lesson.sans.slice(0, lesson.pre_ply + step),
      current: lesson.pre_ply + shown,
      onSelect: (ply: number) => {
        if (ply < lesson.pre_ply) return;
        const i = ply - lesson.pre_ply;
        setView(i >= step ? null : i);
      },
    },
    nav: { index: shown, max: step, go: (i: number) => setView(i >= step ? null : Math.max(0, i)) },
    onReset: restart,
    caption: finished ? "Lesson complete" : userTurn ? "Your move" : started ? "Watch" : "Lesson",
  };

  const sideName = course.side === "white" ? "White" : "Black";
  const panel = (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5 rounded-[10px] bg-[#1F1E1B] p-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-extrabold text-[#F2F0EB]">{lesson.title}</h2>
          <span className="text-[11px] text-[#7C786F]">{Math.min(step, moves.length)}/{moves.length}</span>
        </div>
        <ProgressBar pct={(100 * step) / Math.max(1, moves.length)} />

        <p className="mt-1 text-[13px] leading-relaxed text-[#E9E7E2]">
          {at
            ? <><b className="font-mono text-[#F2F0EB]">{formatMove(at.ply, at.san)}</b> {prefs.explain ? at.text : <span className="text-[#7C786F]">Turn on “Show the reason after each move” to see why.</span>}</>
            : lesson.intro.text || "Follow the moves of this line."}
        </p>
        {at && prefs.explain && at.text_source !== "authored" && (
          <p className="text-[10px] text-[#7C786F]">
            {at.text_source === "theory" ? "Note from the ChessLens theory notes." : "Description generated from the position."}
          </p>
        )}
        {view !== null && (
          <button type="button" onClick={() => setView(null)} className="self-start text-[11px] font-semibold text-[#9CCB6A] hover:underline">
            Back to the current move →
          </button>
        )}
      </div>

      {started && !finished && userTurn && expected && (
        <p className="text-[12px] text-[#A39F97]">
          {expected.by === "user" ? `Your move as ${sideName}.` : `Now play the opponent's move (${sideName === "White" ? "Black" : "White"}).`}
        </p>
      )}

      {feedback && (
        <p className={`rounded-[8px] px-3 py-2 text-[12.5px] leading-relaxed ${
          feedback.tone === "bad" ? "bg-[#FA412D]/12 text-[#FA8A7A]" : "bg-[#3A3935] text-[#E9E7E2]"}`}>
          {feedback.text}
        </p>
      )}

      {!started && (
        <button type="button" className={`${btnPrimary} py-2.5 text-sm`} onClick={() => setStarted(true)}>
          <Icon d={I.play} size={14} /> Start lesson
        </button>
      )}

      {started && !finished && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`mr-auto text-xs font-semibold ${userTurn ? "text-[#9CCB6A]" : "text-[#A39F97]"}`}>
            {view !== null ? "Reviewing an earlier move" : userTurn ? (expected?.by === "opponent" ? "Play the reply" : `Play ${sideName}'s move`) : "Opponent is replying…"}
          </span>
          <button type="button" className={btn} disabled={!userTurn || hint >= 2} onClick={() => setHint((h) => h + 1)}>
            <Icon d={I.bulb} size={13} /> {hint === 0 ? "Hint" : "More"}
          </button>
          <button type="button" className={btn} disabled={!userTurn} onClick={showMove}>Show move</button>
        </div>
      )}

      {finished && (
        <div className="flex flex-col gap-3 rounded-[10px] border border-[#81B64C]/40 bg-[#81B64C]/10 p-3">
          <div className="flex items-center gap-2">
            <span className="grid h-7 w-7 place-items-center rounded-full bg-[#81B64C] text-[#141311]"><Icon d={I.check} size={15} /></span>
            <div>
              <p className="text-sm font-extrabold text-[#F2F0EB]">Lesson complete</p>
              <p className="text-[11px] text-[#A39F97]">
                {mistakes === 0 ? "No mistakes." : `${mistakes} mistake${mistakes === 1 ? "" : "s"} or revealed moves.`}
                {saved === "saved" && " Progress saved."}
                {saved === "error" && " Could not save progress."}
              </p>
            </div>
          </div>
          {lesson.summary && <p className="text-[13px] leading-relaxed text-[#E9E7E2]">{lesson.summary}</p>}
          <div className="flex flex-wrap gap-1.5">
            {onNext && <button type="button" className={btnPrimary} onClick={onNext}>Next lesson <Icon d={I.next} size={13} /></button>}
            <button type="button" className={btn} onClick={onPractice}><Icon d={I.target} size={13} /> Practice this line</button>
            <button type="button" className={btn} onClick={onMemory}><Icon d={I.book} size={13} /> Memory test</button>
            <button type="button" className={btn} onClick={restart}><Icon d={I.reset} size={13} /> Replay</button>
          </div>
        </div>
      )}

      {at && <CoachPanel moves={allUcis.slice(0, lesson.pre_ply + shown)} />}

      <PrefToggles prefs={prefs} onChange={setPrefs} />

      {(finished || !started) && (
        <>
          {lesson.strategic.length > 0 && <Block title="Strategic ideas" items={lesson.strategic} />}
          {lesson.tactical.length > 0 && <Block title="Tactical ideas" items={lesson.tactical} />}
          {lesson.mistakes.length > 0 && <Block title="Common mistakes" items={lesson.mistakes} />}
        </>
      )}

      {picker}
    </div>
  );

  return render(board, panel);
}

function Block({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">{title}</p>
      <Bullets items={items} />
    </div>
  );
}

function formatMove(ply: number, san: string): string {
  const n = Math.ceil(ply / 2);
  return ply % 2 === 1 ? `${n}.${san}` : `${n}...${san}`;
}
