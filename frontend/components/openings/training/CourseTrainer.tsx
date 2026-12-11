"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import InteractiveBoard from "@/components/arena/InteractiveBoard";
import BackButton from "@/components/nav/BackButton";
import { ApiError } from "@/lib/bff";
import { CATEGORY_LABEL, inCheck, openingsApi, type Arrow, type CourseDetail, type SquareMark } from "@/lib/openings";
import { Icon, I, MoveList, ErrorLine, Spinner } from "../ui";
import { DifficultyPill, ProgressBar, SideBadge, StyleScales } from "./shared";
import LearnMode from "./LearnMode";
import DrillMode from "./DrillMode";
import VariationsMode from "./VariationsMode";
import MemoryMode from "./MemoryMode";
import CourseOverview from "./CourseOverview";
import { useTrainerPrefs } from "./Coach";
import "../openings.css";

/** What a mode wants the board to show. */
export interface BoardSpec {
  fen: string;
  lastMove?: [string, string] | null;
  interactive?: boolean;
  /** Either colour may move (Play every move myself, variation explorer). */
  free?: boolean;
  onMove?: (from: string, to: string) => void;
  arrows?: Arrow[];
  squares?: SquareMark[];
  highlight?: string[];
  /** Moves shown under the board; `current` = plies on the board. */
  history?: { sans: string[]; current: number; onSelect?: (ply: number) => void };
  nav?: { index: number; max: number; go: (i: number) => void };
  onReset?: () => void;
  /** Small status chip above the board. */
  caption?: ReactNode;
}

export type RenderShell = (board: BoardSpec, panel: ReactNode) => ReactNode;

export type Mode = "overview" | "learn" | "practice" | "memory" | "review" | "variations" | "arena" | "streak";
const MODES: { id: Mode; label: string; title: string }[] = [
  { id: "overview", label: "Overview", title: "What the opening is, what opponents play, plans and mistakes" },
  { id: "learn", label: "Learn", title: "Learn the moves with explanations" },
  { id: "practice", label: "Practice", title: "Find the right move in positions from the lessons" },
  { id: "memory", label: "Memory", title: "Play a whole line from memory" },
  { id: "review", label: "Review", title: "Spaced-repetition review of lines you learned" },
  { id: "variations", label: "Variations", title: "Explore every book variation and alternative reply" },
  { id: "arena", label: "Arena", title: "Timed drill" },
  { id: "streak", label: "Streak", title: "How many in a row?" },
];

/** Remember where the user is in a course (debounced) so it can be resumed. */
export type SaveResume = (mode: Mode, lessonId: string | null, ply: number) => void;
function useResumeSaver(slug: string): SaveResume {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return useMemo(() => (mode: Mode, lessonId: string | null, ply: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      openingsApi.saveResume(slug, { mode, lesson_id: lessonId, ply }).catch(() => {});
    }, 800);
  }, [slug]);
}

export default function CourseTrainer({ slug, initialMode }: { slug: string; initialMode: Mode }) {
  const [course, setCourse] = useState<CourseDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [practiceLesson, setPracticeLesson] = useState<{ id: string; nonce: number } | null>(null);
  const [prefs, setPrefs] = useTrainerPrefs();
  const saveResume = useResumeSaver(slug);

  const reload = useCallback(() => {
    openingsApi.course(slug)
      .then(setCourse)
      .catch((e) => setError(e instanceof ApiError ? (e.status === 404 ? "This opening course does not exist." : e.message) : "Could not load the course."));
  }, [slug]);
  useEffect(() => { reload(); }, [reload]);

  // Keep the URL shareable (?mode=...).
  useEffect(() => {
    const url = `${window.location.pathname}${mode !== "overview" ? `?mode=${mode}` : ""}`;
    window.history.replaceState(window.history.state, "", url);
    if (mode !== "overview" && mode !== "learn" && mode !== "memory" && mode !== "review") saveResume(mode, null, 0);
  }, [mode, saveResume]);

  if (!course) {
    return (
      <div className="mx-auto flex min-h-dvh max-w-xl flex-col items-center justify-center gap-4 p-6 text-center">
        {error ? (
          <>
            <ErrorLine message={error} />
            <Link href="/openings" className="text-sm font-semibold text-[#9CCB6A] hover:underline">← Back to Opening Training</Link>
          </>
        ) : <Spinner />}
      </div>
    );
  }

  const header = <CourseHeader course={course} onChange={setCourse} />;
  const tabs = (
    <div className="grid grid-cols-4 gap-1 rounded-[8px] bg-[#1F1E1B] p-1 sm:grid-cols-8 lg:grid-cols-4 xl:grid-cols-8" role="tablist" aria-label="Training modes">
      {MODES.map((m) => (
        <button key={m.id} type="button" role="tab" title={m.title} aria-selected={mode === m.id} onClick={() => setMode(m.id)}
          className={`rounded-[6px] px-1 py-1.5 text-[11.5px] font-bold transition ${
            mode === m.id ? "bg-[#81B64C] text-[#141311]" : "text-[#C9C5BC] hover:bg-[#3A3935]"}`}>
          {m.label}
        </button>
      ))}
    </div>
  );
  const render: RenderShell = (board, panel) => (
    <Shell key={mode} course={course} board={board} header={header} tabs={tabs}>{panel}</Shell>
  );

  const onLessonDone = (lessonId: string, learned: number, pct: number) =>
    setCourse((c) => c && {
      ...c, lessons_learned: learned, progress_pct: pct,
      lessons: c.lessons.map((l) => (l.id === lessonId ? { ...l, completed: true } : l)),
    });

  if (mode === "overview") {
    return (
      <div className="flex flex-col">
        <div className="sticky top-0 z-10 border-b border-[#3A3935] bg-[#1A1917]/95 px-3 py-2 backdrop-blur sm:px-5">
          <div className="mx-auto max-w-[1180px]">{tabs}</div>
        </div>
        <CourseOverview course={course} onMode={(m) => { setMode(m); window.scrollTo({ top: 0 }); }} />
      </div>
    );
  }
  if (mode === "learn") {
    return (
      <LearnMode course={course} render={render} onLessonDone={onLessonDone} prefs={prefs} setPrefs={setPrefs}
        onProgress={(lessonId, ply) => saveResume("learn", lessonId, ply)}
        onMemory={() => setMode("memory")}
        onPractice={(id) => { setPracticeLesson({ id, nonce: Date.now() }); setMode("practice"); }} />
    );
  }
  if (mode === "memory" || mode === "review") {
    return (
      <MemoryMode key={mode} course={course} mode={mode} render={render} prefs={prefs} setPrefs={setPrefs}
        onProgress={(lessonId) => saveResume(mode, lessonId, 0)}
        onAttempt={(lessonId, r) => setCourse((c) => c && {
          ...c, lessons_learned: r.lessons_learned, progress_pct: r.progress_pct,
          lessons: c.lessons.map((l) => (l.id === lessonId ? { ...l, completed: l.completed || r.accuracy >= 60, review: r.review } : l)),
        })} />
    );
  }
  if (mode === "variations") return <VariationsMode course={course} render={render} />;
  return (
    <DrillMode key={`${mode}-${practiceLesson?.nonce ?? 0}`} course={course} mode={mode} render={render}
      initialLesson={mode === "practice" ? practiceLesson?.id ?? null : null} onFinished={reload} />
  );
}

/* --------------------------------- shell -------------------------------- */

function Shell({ course, board, header, tabs, children }: {
  course: CourseDetail; board: BoardSpec; header: ReactNode; tabs: ReactNode; children: ReactNode;
}) {
  const [flipped, setFlipped] = useState(false);
  const orientation = flipped ? (course.side === "white" ? "black" : "white") : course.side;
  const { check, mate } = inCheck(board.fen);
  const nav = board.nav;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      if (e.key === "f" || e.key === "F") setFlipped((v) => !v);
      if (!nav) return;
      if (e.key === "ArrowLeft" && nav.index > 0) { e.preventDefault(); nav.go(nav.index - 1); }
      if (e.key === "ArrowRight" && nav.index < nav.max) { e.preventDefault(); nav.go(nav.index + 1); }
      if (e.key === "Home") { e.preventDefault(); nav.go(0); }
      if (e.key === "End") { e.preventDefault(); nav.go(nav.max); }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav]);

  const ctl =
    "inline-flex h-9 items-center justify-center gap-1.5 rounded-[6px] bg-[#3A3935] px-3 text-xs font-semibold text-[#E9E7E2] transition hover:bg-[#4A4840] disabled:opacity-35 disabled:hover:bg-[#3A3935]";

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 p-3 lg:h-[calc(100dvh-4rem)] lg:flex-row lg:items-stretch lg:justify-center lg:gap-5 lg:overflow-hidden lg:p-4">
      <main className="op-board-col flex flex-none flex-col justify-center gap-2 lg:min-h-0">
        <div className="flex min-h-[44px] items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BackButton tone="dark" size="sm" fallbackHref="/openings" />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-[#F2F0EB]">{course.name}</p>
              <p className="truncate font-mono text-[11px] text-[#A39F97]">{course.eco} · {course.moves}</p>
            </div>
          </div>
          {board.caption && (
            <span className="inline-flex flex-none items-center gap-1.5 rounded-full bg-[#81B64C]/15 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-[#9CCB6A]">
              {board.caption}
            </span>
          )}
        </div>
        <InteractiveBoard
          fen={board.fen}
          orientation={orientation}
          playerColor={course.side}
          freeMovement={!!board.free}
          lastMove={board.lastMove ?? null}
          interactive={!!board.interactive}
          onMove={board.onMove}
          isCheck={check}
          isCheckmate={mate}
          highlightSquares={board.highlight}
          arrows={board.arrows?.map((a) => ({ from: a.from, to: a.to, color: a.color }))}
          squareMarks={board.squares?.map((s) => ({ square: s.square, color: s.color }))}
        />
        <div className="flex min-h-[40px] items-center justify-between gap-2">
          <div className="flex gap-1.5">
            <button type="button" className={ctl} onClick={() => setFlipped((v) => !v)} title="Flip board (F)" aria-label="Flip board">
              <Icon d={I.flip} size={15} />
            </button>
            {board.onReset && (
              <button type="button" className={ctl} onClick={board.onReset} title="Restart" aria-label="Restart">
                <Icon d={I.reset} size={15} />
              </button>
            )}
          </div>
          {nav && (
            <div className="flex gap-1.5">
              <button type="button" className={ctl} disabled={nav.index <= 0} onClick={() => nav.go(0)} aria-label="First move"><Icon d={I.first} size={15} /></button>
              <button type="button" className={ctl} disabled={nav.index <= 0} onClick={() => nav.go(nav.index - 1)} aria-label="Previous move"><Icon d={I.prev} size={15} /></button>
              <button type="button" className={ctl} disabled={nav.index >= nav.max} onClick={() => nav.go(nav.index + 1)} aria-label="Next move"><Icon d={I.next} size={15} /></button>
              <button type="button" className={ctl} disabled={nav.index >= nav.max} onClick={() => nav.go(nav.max)} aria-label="Last move"><Icon d={I.last} size={15} /></button>
            </div>
          )}
        </div>
      </main>

      <aside className="op-panel-w flex flex-col gap-3 rounded-[12px] bg-[#262421] p-3 lg:min-h-0">
        {header}
        {tabs}
        <div className="op-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
          {children}
          {board.history && board.history.sans.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">Moves</p>
              <MoveList sans={board.history.sans} current={board.history.current} onSelect={board.history.onSelect} />
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

/* ------------------------------ course header ---------------------------- */

function CourseHeader({ course, onChange }: { course: CourseDetail; onChange: (c: CourseDetail) => void }) {
  const [showStyle, setShowStyle] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function toggleBookmark() {
    const on = !course.bookmarked;
    onChange({ ...course, bookmarked: on });
    try {
      await openingsApi.bookmark(course.slug, on);
    } catch {
      onChange({ ...course, bookmarked: !on });
    }
  }

  async function saveRepertoire() {
    if (!course.opening) return;
    try {
      const e = await openingsApi.addRepertoire({ opening_id: course.opening.id, color: course.side, folder: course.name });
      onChange({ ...course, in_repertoire: true, repertoire_entry_ids: [...course.repertoire_entry_ids, e.id] });
      setMsg("Saved to your repertoire.");
    } catch (e) {
      setMsg(e instanceof ApiError && e.status === 409 ? "Already in your repertoire." : "Could not save to your repertoire.");
    }
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-start gap-3">
        <div className="grid h-12 w-12 flex-none place-items-center rounded-[10px] bg-[#1F1E1B]">
          <span className={`font-chesspieces text-[34px] leading-none ${course.side === "white" ? "text-white" : "text-[#9C978E]"}`}>
            {course.side === "white" ? "♔" : "♚"}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-extrabold text-[#F2F0EB]">{course.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <SideBadge side={course.side} />
            <DifficultyPill level={course.difficulty} />
            {course.eco && <span className="rounded-[4px] bg-[#1A1917] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#C9C5BC]">{course.eco}</span>}
          </div>
          <p className="mt-1 text-[10.5px] text-[#A39F97]">
            {CATEGORY_LABEL[course.category]} · <span className="capitalize">{course.character}</span>
            {course.gambit ? " · Gambit" : ""} · Suggested {course.rating_range} · {course.variations} variations
          </p>
        </div>
        <button type="button" onClick={toggleBookmark} aria-pressed={course.bookmarked}
          aria-label={course.bookmarked ? "Remove bookmark" : "Bookmark this opening"}
          className={`grid h-8 w-8 flex-none place-items-center rounded-full transition ${
            course.bookmarked ? "bg-[#F7C631]/15 text-[#F7C631]" : "text-[#A39F97] hover:bg-[#3A3935] hover:text-[#F2F0EB]"}`}>
          <svg width={16} height={16} viewBox="0 0 24 24" fill={course.bookmarked ? "currentColor" : "none"} stroke="currentColor" strokeWidth={2.2} strokeLinejoin="round" aria-hidden="true">
            <path d="M6 3h12v18l-6-4-6 4z" />
          </svg>
        </button>
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex justify-between text-[11px]">
          <span className="font-semibold text-[#D9D6CF]">{course.lessons_learned}/{course.lessons_total} lines learned</span>
          <span className="text-[#7C786F]">{course.progress_pct}%</span>
        </div>
        <ProgressBar pct={course.progress_pct} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => setShowStyle((v) => !v)} aria-expanded={showStyle}
          className="inline-flex items-center gap-1 rounded-[6px] bg-[#3A3935] px-2.5 py-1.5 text-[11px] font-semibold text-[#E9E7E2] hover:bg-[#4A4840]">
          <Icon d={I.chevron} size={12} className={showStyle ? "" : "-rotate-90"} /> Style
        </button>
        {course.in_repertoire ? (
          <Link href="/openings/explorer?tab=repertoire" className="inline-flex items-center gap-1 rounded-[6px] bg-[#81B64C]/15 px-2.5 py-1.5 text-[11px] font-bold text-[#9CCB6A] hover:bg-[#81B64C]/25">
            <Icon d={I.check} size={12} /> In my repertoire
          </Link>
        ) : (
          <button type="button" onClick={saveRepertoire} disabled={!course.opening}
            className="inline-flex items-center gap-1 rounded-[6px] bg-[#3A3935] px-2.5 py-1.5 text-[11px] font-semibold text-[#E9E7E2] hover:bg-[#4A4840] disabled:opacity-40">
            <Icon d={I.plus} size={12} /> Save to repertoire
          </button>
        )}
        <Link href={`/openings/explorer?line=${course.opening?.uci.join(",") ?? ""}`}
          className="inline-flex items-center gap-1 rounded-[6px] bg-[#3A3935] px-2.5 py-1.5 text-[11px] font-semibold text-[#E9E7E2] hover:bg-[#4A4840]">
          <Icon d={I.search} size={12} /> Explorer
        </Link>
      </div>
      {msg && <p className="text-[11px] font-semibold text-[#9CCB6A]">{msg}</p>}
      {showStyle && (
        <div className="flex flex-col gap-2.5 rounded-[8px] bg-[#1F1E1B] p-3">
          <p className="text-xs leading-relaxed text-[#C9C5BC]">{course.description}</p>
          <StyleScales style={course.style} />
          <p className="text-[11px] leading-relaxed text-[#A39F97]">{course.style.rationale}</p>
          {course.style.varies && (
            <p className="rounded-[6px] bg-[#F7C631]/10 px-2.5 py-2 text-[11px] leading-relaxed text-[#E8C766]">{course.style.varies}</p>
          )}
          <p className="text-[10px] text-[#7C786F]">Ratings are ChessLens editorial judgements, not statistics.</p>
        </div>
      )}
    </div>
  );
}
