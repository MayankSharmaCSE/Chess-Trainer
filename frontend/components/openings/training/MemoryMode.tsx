"use client";

import { useEffect, useRef, useState } from "react";
import { Chess } from "chess.js";
import { ApiError } from "@/lib/bff";
import { openingsApi, toUci, type AttemptResult, type CourseDetail, type Lesson, type ReviewItem } from "@/lib/openings";
import { Icon, I, Spinner, btn, btnPrimary } from "../ui";
import { ProgressBar } from "./shared";
import type { RenderShell } from "./CourseTrainer";
import { PrefToggles, type TrainerPrefs } from "./Coach";

const OPPONENT_DELAY = 550;
const MAX_TRIES = 2; // wrong tries before the move is revealed

function moveLabel(ply: number, san: string): string {
  const n = Math.ceil(ply / 2);
  return ply % 2 === 1 ? `${n}.${san}` : `${n}...${san}`;
}

function when(iso: string | null): string {
  if (!iso) return "—";
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 60_000) return "now";
  const min = Math.round(ms / 60_000);
  if (min < 60) return `in ${min} min`;
  const h = Math.round(min / 60);
  if (h < 36) return `in ${h} h`;
  return `in ${Math.round(h / 24)} days`;
}

/**
 * C. Memory Test and D. Review: replay a whole line with the move list
 * hidden. The server scores the first try at every move of the learner's
 * side, records forgotten moves and schedules the next review (SM-2).
 */
export default function MemoryMode({ course, mode, render, prefs, setPrefs, onAttempt, onProgress }: {
  course: CourseDetail;
  mode: "memory" | "review";
  render: RenderShell;
  prefs: TrainerPrefs;
  setPrefs: (p: Partial<TrainerPrefs>) => void;
  onAttempt: (lessonId: string, r: AttemptResult) => void;
  onProgress: (lessonId: string) => void;
}) {
  const [lessonId, setLessonId] = useState<string | null>(null);
  const [queue, setQueue] = useState<ReviewItem[] | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (mode !== "review") return;
    openingsApi.reviewQueue(course.slug).then(setQueue).catch(() => setQueue([]));
  }, [mode, course.slug, nonce]);

  const lesson = course.lessons.find((l) => l.id === lessonId) ?? null;
  if (lesson) {
    const focus = mode === "review" ? new Set((lesson.review?.forgotten ?? []).map((f) => f.ply)) : new Set<number>();
    return (
      <Runner key={`${lesson.id}-${nonce}`} course={course} lesson={lesson} mode={mode} render={render} focus={focus}
        prefs={prefs} setPrefs={setPrefs}
        onAttempt={(r) => onAttempt(lesson.id, r)}
        onRetry={() => setNonce((n) => n + 1)}
        onBack={() => { setLessonId(null); setNonce((n) => n + 1); }} />
    );
  }

  const pick = (id: string) => { setLessonId(id); onProgress(id); };
  const panel = mode === "memory"
    ? <MemoryPicker course={course} onPick={pick} />
    : <ReviewPicker course={course} queue={queue} onPick={pick} />;
  return render({ fen: course.fen }, panel);
}

/* -------------------------------- pickers -------------------------------- */

function LineStatus({ l }: { l: Lesson }) {
  const r = l.review;
  if (!r) return <span className="text-[10px] text-[#7C786F]">{l.completed ? "learned" : "not tested"}</span>;
  return (
    <span className={`text-[10px] font-semibold ${r.mastered ? "text-[#9CCB6A]" : r.due ? "text-[#E8C766]" : "text-[#A39F97]"}`}>
      {r.mastered ? "mastered" : r.due ? "due" : `review ${when(r.due_at)}`} · {Math.round(r.last_accuracy ?? 0)}%
    </span>
  );
}

function MemoryPicker({ course, onPick }: { course: CourseDetail; onPick: (id: string) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-[10px] bg-[#1F1E1B] p-3">
        <h2 className="text-sm font-extrabold text-[#F2F0EB]">Memory test</h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-[#C9C5BC]">
          The move list is hidden. Play every {course.side === "white" ? "White" : "Black"} move of a line from memory;
          the opponent replies automatically. Your first try at each move is scored, and missed moves are saved for review.
        </p>
      </div>
      <ol className="flex flex-col gap-0.5">
        {course.lessons.map((l, i) => (
          <li key={l.id}>
            <button type="button" onClick={() => onPick(l.id)}
              className="flex w-full items-center gap-2 rounded-[6px] px-2 py-2 text-left text-[12.5px] text-[#D9D6CF] transition hover:bg-[#3A3935]">
              <span className={`grid h-5 w-5 flex-none place-items-center rounded-full text-[10px] font-bold ${
                l.review?.mastered ? "bg-[#81B64C] text-[#141311]" : "bg-[#3A3935] text-[#A39F97]"}`}>{i + 1}</span>
              <span className="min-w-0 flex-1 truncate">{l.title}</span>
              <LineStatus l={l} />
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ReviewPicker({ course, queue, onPick }: { course: CourseDetail; queue: ReviewItem[] | null; onPick: (id: string) => void }) {
  const scheduled = course.lessons.filter((l) => l.review && !l.review.due)
    .sort((a, b) => (a.review!.due_at ?? "").localeCompare(b.review!.due_at ?? ""));
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-[10px] bg-[#1F1E1B] p-3">
        <h2 className="text-sm font-extrabold text-[#F2F0EB]">Review</h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-[#C9C5BC]">
          Spaced repetition: lines come back just before you would forget them, sooner when you miss moves.
          Moves you forgot last time are marked during the run.
        </p>
      </div>
      {queue === null ? <Spinner /> : queue.length === 0 ? (
        <p className="rounded-[8px] bg-[#3A3935] px-3 py-2 text-[12.5px] text-[#E9E7E2]">
          Nothing is due in this course right now.
          {scheduled.length === 0 && " Take a Memory test first — every tested line is scheduled for review."}
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">Due now ({queue.length})</p>
          {queue.map((q) => (
            <button key={q.lesson_id} type="button" onClick={() => onPick(q.lesson_id)}
              className="flex items-center gap-2 rounded-[8px] bg-[#F7C631]/10 px-2.5 py-2 text-left text-[12.5px] text-[#F2F0EB] hover:bg-[#F7C631]/20">
              <Icon d={I.reset} size={13} />
              <span className="min-w-0 flex-1 truncate font-semibold">{q.lesson_title}</span>
              {q.forgotten.length > 0 && (
                <span className="text-[10px] font-bold text-[#FA8A7A]">{q.forgotten.length} forgotten</span>
              )}
            </button>
          ))}
        </div>
      )}
      {scheduled.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">Scheduled · review early</p>
          {scheduled.map((l) => (
            <button key={l.id} type="button" onClick={() => onPick(l.id)}
              className="flex items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12.5px] text-[#D9D6CF] hover:bg-[#3A3935]">
              <span className="min-w-0 flex-1 truncate">{l.title}</span>
              <LineStatus l={l} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* --------------------------------- runner -------------------------------- */

type Feedback = { tone: "bad" | "info" | "good"; text: string } | null;

function Runner({ course, lesson, mode, render, focus, prefs, setPrefs, onAttempt, onRetry, onBack }: {
  course: CourseDetail;
  lesson: Lesson;
  mode: "memory" | "review";
  render: RenderShell;
  focus: Set<number>;
  prefs: TrainerPrefs;
  setPrefs: (p: Partial<TrainerPrefs>) => void;
  onAttempt: (r: AttemptResult) => void;
  onRetry: () => void;
  onBack: () => void;
}) {
  const moves = lesson.moves;
  const [step, setStep] = useState(0);
  const [tries, setTries] = useState(0);
  const [hint, setHint] = useState(0);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [answers, setAnswers] = useState<Record<number, string | null>>({}); // first try per user ply
  const [result, setResult] = useState<AttemptResult | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const sent = useRef(false);

  const finished = step >= moves.length;
  const expected = finished ? null : moves[step];
  const userTurn = !!expected && (expected.by === "user" || prefs.bothSides);
  const scored = expected?.by === "user";

  // Opponent replies play themselves.
  useEffect(() => {
    if (prefs.bothSides || !expected || expected.by !== "opponent") return;
    const t = setTimeout(() => setStep((s) => s + 1), OPPONENT_DELAY);
    return () => clearTimeout(t);
  }, [expected, prefs.bothSides]);

  // Score the run once, on the server.
  useEffect(() => {
    if (!finished || sent.current) return;
    sent.current = true;
    const payload = moves.filter((m) => m.by === "user").map((m) => ({ ply: m.ply, uci: answers[m.ply] ?? null }));
    openingsApi.attempt(course.slug, lesson.id, mode, payload)
      .then((r) => { setResult(r); onAttempt(r); })
      .catch((e) => setSaveError(e instanceof ApiError ? e.message : "Could not save this attempt."));
  }, [finished]); // eslint-disable-line react-hooks/exhaustive-deps

  function firstTry(ply: number, uci: string | null) {
    setAnswers((prev) => (ply in prev ? prev : { ...prev, [ply]: uci }));
  }

  function advance(text: Feedback) {
    setStep((s) => s + 1);
    setTries(0);
    setHint(0);
    setFeedback(text);
  }

  function onMove(from: string, to: string) {
    if (!expected || !userTurn) return;
    const fen = step === 0 ? lesson.start_fen : moves[step - 1].fen;
    const uci = toUci(fen, from, to);
    if (!uci) return;
    if (scored) firstTry(expected.ply, uci);
    if (uci === expected.uci) {
      advance(tries === 0 && hint === 0 ? null : { tone: "info", text: `${expected.san} — found it.` });
      return;
    }
    const n = tries + 1;
    if (n >= MAX_TRIES) {
      advance({ tone: "bad", text: `The move was ${moveLabel(expected.ply, expected.san)}. It is saved for review.` });
      return;
    }
    setTries(n);
    const known = expected.wrong.find((w) => w.uci === uci);
    setFeedback(known
      ? { tone: "bad", text: `${known.san}? ${known.why} Try again.` }
      : { tone: "bad", text: "That's not the move of this line. One more try." });
  }

  function useHint() {
    if (!expected) return;
    if (scored) firstTry(expected.ply, null);
    setHint((h) => h + 1);
  }

  function reveal() {
    if (!expected) return;
    if (scored) firstTry(expected.ply, null);
    advance({ tone: "info", text: `The move was ${moveLabel(expected.ply, expected.san)}.` });
  }

  const at = step === 0 ? null : moves[step - 1];
  const fen = at ? at.fen : lesson.start_fen;
  const userTotal = moves.filter((m) => m.by === "user").length;
  const userDone = moves.slice(0, step).filter((m) => m.by === "user").length;
  const flagged = !!expected && scored && focus.has(expected.ply);

  const board = {
    fen,
    lastMove: at ? [at.uci.slice(0, 2), at.uci.slice(2, 4)] as [string, string] : null,
    interactive: userTurn && !finished,
    free: prefs.bothSides,
    onMove,
    highlight: userTurn && expected && hint >= 1 ? [expected.uci.slice(0, 2)] : undefined,
    arrows: userTurn && expected && hint >= 2 ? [{ from: expected.uci.slice(0, 2), to: expected.uci.slice(2, 4), color: "b" as const }] : [],
    onReset: onRetry,
    caption: finished ? (mode === "review" ? "Review done" : "Test done") : userTurn ? "From memory" : "Opponent",
    // No `history`: the move sequence stays hidden in a memory test.
  };

  const panel = (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5 rounded-[10px] bg-[#1F1E1B] p-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="truncate text-sm font-extrabold text-[#F2F0EB]">
            {mode === "review" ? "Review" : "Memory test"} · {lesson.title}
          </h2>
          <span className="text-[11px] text-[#7C786F]">{userDone}/{userTotal}</span>
        </div>
        <ProgressBar pct={(100 * userDone) / Math.max(1, userTotal)} />
        {lesson.pre_sans.length > 0 && (
          <p className="text-[11px] text-[#A39F97]">Starts after {lesson.pre_sans.length} moves of the main line.</p>
        )}
        {!finished && (
          <p className="mt-1 text-[13px] text-[#E9E7E2]">
            {userTurn
              ? scored ? `Play ${course.side === "white" ? "White" : "Black"}'s move from memory.` : "Play the opponent's reply."
              : "Opponent is replying…"}
          </p>
        )}
        {flagged && (
          <p className="rounded-[6px] bg-[#F7C631]/10 px-2 py-1 text-[11.5px] text-[#E8C766]">
            You forgot this move last time — take your time.
          </p>
        )}
      </div>

      {feedback && (
        <p className={`rounded-[8px] px-3 py-2 text-[12.5px] leading-relaxed ${
          feedback.tone === "bad" ? "bg-[#FA412D]/12 text-[#FA8A7A]" : feedback.tone === "good" ? "bg-[#81B64C]/15 text-[#9CCB6A]" : "bg-[#3A3935] text-[#E9E7E2]"}`}>
          {feedback.text}
        </p>
      )}

      {!finished && userTurn && (
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={btn} disabled={hint >= 2} onClick={useHint}>
            <Icon d={I.bulb} size={13} /> {hint === 0 ? "Hint" : "More"}
          </button>
          <button type="button" className={btn} onClick={reveal}>I don&apos;t remember</button>
          <button type="button" className={`${btn} ml-auto`} onClick={onBack}>Choose another line</button>
        </div>
      )}

      {finished && (
        <div className="flex flex-col gap-3 rounded-[10px] border border-[#3A3935] bg-[#1F1E1B] p-3">
          {!result && !saveError && <div className="flex items-center gap-2 text-xs text-[#A39F97]"><Spinner /> Scoring…</div>}
          {saveError && <p className="text-[12.5px] text-[#FA8A7A]">{saveError}</p>}
          {result && (
            <>
              <div className="flex items-end gap-3">
                <p className={`font-mono text-4xl font-extrabold leading-none ${
                  result.accuracy >= 90 ? "text-[#9CCB6A]" : result.accuracy >= 60 ? "text-[#E8C766]" : "text-[#FA8A7A]"}`}>
                  {Math.round(result.accuracy)}%
                </p>
                <p className="pb-0.5 text-[12px] text-[#A39F97]">
                  {result.correct} of {result.total} moves at the first try
                </p>
              </div>
              {result.forgotten.length > 0 ? (
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">Forgotten moves</p>
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {result.forgotten.map((f) => (
                      <li key={f.ply} className="text-[12.5px] text-[#E9E7E2]">
                        <b className="font-mono">{moveLabel(f.ply, f.san)}</b>
                        <span className="text-[#A39F97]">
                          {f.played ? ` — you played ${moveLabel(f.ply, sanOf(lesson, f.ply, f.played))}` : " — revealed"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-[12.5px] text-[#9CCB6A]">Every move from memory. Excellent.</p>
              )}
              <p className="text-[11.5px] text-[#A39F97]">
                {result.review.mastered ? "Mastered. " : ""}Next review {when(result.review.due_at)}. Progress saved.
              </p>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={btnPrimary} onClick={onRetry}><Icon d={I.reset} size={13} /> Try again</button>
                <button type="button" className={btn} onClick={onBack}>Choose another line</button>
              </div>
            </>
          )}
        </div>
      )}

      <PrefToggles prefs={prefs} onChange={setPrefs} />
    </div>
  );

  return render(board, panel);
}

/** SAN of a played UCI move at `ply` of the lesson (for the results list). */
function sanOf(lesson: Lesson, ply: number, uci: string): string {
  const i = lesson.moves.findIndex((m) => m.ply === ply);
  if (i < 0) return uci;
  try {
    const g = new Chess(lesson.moves[i].before_fen);
    return g.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined }).san;
  } catch {
    return uci;
  }
}
