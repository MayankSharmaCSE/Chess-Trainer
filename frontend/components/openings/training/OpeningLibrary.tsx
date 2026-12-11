"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ApiError } from "@/lib/bff";
import { openingsApi, type CourseCard, type ReviewItem, type TrainingProgress } from "@/lib/openings";
import { Icon, I, ErrorLine, Spinner } from "../ui";
import { DifficultyPill, ECO_VOLUMES, MiniBoard, ProgressBar, QUICK, SideBadge, StyleScales, matchesQuick } from "./shared";
import { TagPill } from "./CourseOverview";
import RatingBandsTable from "./RatingBands";

const GROUP_ORDER: CourseCard["group"][] = ["white", "vs-e4", "vs-d4", "vs-other"];
const GROUP_SUB: Record<CourseCard["group"], string> = {
  white: "Openings you start with 1.e4, 1.d4 or a flank move.",
  "vs-e4": "Your answer when White opens 1.e4.",
  "vs-d4": "Your answer when White opens 1.d4 (and usually 2.c4).",
  "vs-other": "Answers to other first moves.",
};
const BAND_TABS = [
  { id: "first", label: "White's first move", moves: [] as string[] },
  { id: "e4", label: "Against 1.e4", moves: ["e2e4"] },
  { id: "d4", label: "Against 1.d4", moves: ["d2d4"] },
];

type Sort = "recommended" | "name" | "progress" | "easiest" | "hardest";
const LEVEL_ORDER: Record<string, number> = { beginner: 0, intermediate: 1, advanced: 2 };
const toolbarCtl =
  "h-11 rounded-[10px] border border-[#3A3935] bg-[#262421] text-[#E9E7E2] transition hover:border-[#4A4840] focus:border-[#81B64C] focus:outline-none";
const select = "min-w-0 cursor-pointer px-3 text-[13px] font-semibold";

export default function OpeningLibrary() {
  const [cards, setCards] = useState<CourseCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [quick, setQuick] = useState<string[]>([]);
  const [side, setSide] = useState<"" | "white" | "black">("");
  const [eco, setEco] = useState("");
  const [sort, setSort] = useState<Sort>("recommended");
  const [progress, setProgress] = useState<TrainingProgress | null>(null);
  const [due, setDue] = useState<ReviewItem[]>([]);
  const [showFilters, setShowFilters] = useState(false);

  useEffect(() => {
    openingsApi.courses()
      .then(setCards)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the opening courses."));
    openingsApi.progress().then(setProgress).catch(() => {});
    openingsApi.reviewQueue().then(setDue).catch(() => {});
  }, []);

  const shown = useMemo(() => {
    if (!cards) return [];
    const needle = q.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    let list = cards.filter((c) =>
      (!needle || fold(`${c.name} ${c.opening?.name ?? ""} ${c.eco ?? ""} ${c.moves} ${c.tags.join(" ")}`).includes(needle))
      && (!side || c.side === side)
      && (!eco || (c.eco ?? "").startsWith(eco))
      && matchesQuick(c, quick));
    if (sort === "name") list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "progress") list = [...list].sort((a, b) => b.progress_pct - a.progress_pct);
    if (sort === "easiest") list = [...list].sort((a, b) => LEVEL_ORDER[a.difficulty] - LEVEL_ORDER[b.difficulty]);
    if (sort === "hardest") list = [...list].sort((a, b) => LEVEL_ORDER[b.difficulty] - LEVEL_ORDER[a.difficulty]);
    return list;
  }, [cards, q, side, eco, quick, sort]);

  function toggleQuick(id: string) {
    setQuick((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  async function toggleBookmark(card: CourseCard) {
    const on = !card.bookmarked;
    setCards((cur) => cur?.map((c) => (c.slug === card.slug ? { ...c, bookmarked: on } : c)) ?? cur);
    try {
      await openingsApi.bookmark(card.slug, on);
    } catch {
      setCards((cur) => cur?.map((c) => (c.slug === card.slug ? { ...c, bookmarked: !on } : c)) ?? cur);
    }
  }

  const filtersActive = quick.length > 0 || side || eco || q;

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5 px-4 py-5 lg:px-6">
      {/* ------------------------------ header ------------------------------ */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-extrabold tracking-tight text-[#F2F0EB]">Opening Training</h1>
          <p className="text-xs text-[#A39F97]">
            Learn an opening line by line, test it from memory, and review it before you forget.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/openings/explorer" className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#3A3935] px-3 py-2 text-xs font-semibold text-[#E9E7E2] hover:bg-[#4A4840]">
            <Icon d={I.search} size={13} /> Opening Explorer
          </Link>
          <Link href="/openings/explorer?tab=repertoire" className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#3A3935] px-3 py-2 text-xs font-semibold text-[#E9E7E2] hover:bg-[#4A4840]">
            <Icon d={I.book} size={13} /> My Repertoire
          </Link>
        </div>
      </header>

      {cards && <Dashboard progress={progress} due={due} courses={cards.length} />}

      {/* ----------------------------- controls ----------------------------- */}
      <section className="flex flex-col gap-3" aria-label="Search and filter openings">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <div className="relative col-span-2 min-w-0 sm:min-w-[240px] sm:flex-1">
            <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#7C786F]"><Icon d={I.search} size={15} /></span>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search openings, ECO codes or moves…"
              className={`${toolbarCtl} w-full pl-10 font-medium placeholder:text-[#7C786F]`} aria-label="Search openings" />
          </div>
          <select value={side} onChange={(e) => setSide(e.target.value as "" | "white" | "black")} className={`${toolbarCtl} ${select}`} aria-label="Color">
            <option value="">White &amp; Black</option>
            <option value="white">Play as White</option>
            <option value="black">Play as Black</option>
          </select>
          <select value={eco} onChange={(e) => setEco(e.target.value)} className={`${toolbarCtl} ${select}`} aria-label="ECO code">
            <option value="">All ECO codes</option>
            {ECO_VOLUMES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={`${toolbarCtl} ${select}`} aria-label="Sort">
            <option value="recommended">Sort: Recommended</option>
            <option value="name">Sort: Name</option>
            <option value="progress">Sort: My progress</option>
            <option value="easiest">Sort: Easiest first</option>
            <option value="hardest">Sort: Hardest first</option>
          </select>
          <button type="button" onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters} aria-controls="opening-quick-filters"
            className={`${toolbarCtl} inline-flex items-center justify-center gap-2 px-4 text-[13px] font-semibold ${
              showFilters || quick.length ? "border-[#81B64C]/60 text-[#F2F0EB]" : "text-[#D9D6CF] hover:text-[#F2F0EB]"}`}>
            <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true">
              <path d="M4 6h16M7 12h10M10 18h4" />
            </svg>
            Filters
            {quick.length > 0 && (
              <span className="grid h-5 min-w-5 place-items-center rounded-full bg-[#81B64C] px-1.5 text-[10.5px] font-extrabold text-[#141311]">{quick.length}</span>
            )}
          </button>
        </div>
        {showFilters && (
          <div id="opening-quick-filters" className="flex flex-wrap items-center gap-1.5 rounded-[12px] border border-[#3A3935]/70 bg-[#262421] p-3"
            role="group" aria-label="Quick categories">
            <Chip active={quick.length === 0} onClick={() => setQuick([])}>All</Chip>
            {QUICK.map((c, i) => (
              <span key={c.id} className="contents">
                {i > 0 && QUICK[i - 1].group !== c.group && <span className="mx-1 h-5 w-px bg-[#3A3935]" aria-hidden="true" />}
                <Chip active={quick.includes(c.id)} onClick={() => toggleQuick(c.id)}>{c.label}</Chip>
              </span>
            ))}
          </div>
        )}
        {cards && (
          <div className="flex items-center justify-between gap-2 text-xs text-[#A39F97]">
            <span>{shown.length} of {cards.length} openings</span>
            {filtersActive && (
              <button type="button" onClick={() => { setQuick([]); setSide(""); setEco(""); setQ(""); }}
                className="font-semibold text-[#A39F97] hover:text-[#F2F0EB]">
                Clear filters
              </button>
            )}
          </div>
        )}
      </section>

      {/* ------------------------------- grid ------------------------------- */}
      <ErrorLine message={error} />
      {!cards && !error && <div className="flex justify-center py-16"><Spinner /></div>}
      {cards && shown.length === 0 && (
        <p className="rounded-[10px] bg-[#262421] px-4 py-10 text-center text-sm text-[#A39F97]">
          No opening matches these filters.
          {quick.includes("repertoire") && " Save lines from a course page to build your repertoire."}
        </p>
      )}
      {GROUP_ORDER.map((g) => {
        const list = shown.filter((c) => c.group === g);
        if (list.length === 0) return null;
        return (
          <section key={g} className="flex flex-col gap-2.5" aria-labelledby={`group-${g}`}>
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <h2 id={`group-${g}`} className="text-[17px] font-extrabold tracking-tight text-[#F2F0EB]">{list[0].group_label}</h2>
                <p className="text-[11.5px] text-[#A39F97]">{GROUP_SUB[g]}</p>
              </div>
              <span className="text-[11px] text-[#7C786F]">{list.length} course{list.length === 1 ? "" : "s"}</span>
            </div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {list.map((c) => <Card key={c.slug} c={c} onBookmark={() => toggleBookmark(c)} />)}
            </div>
          </section>
        );
      })}

      {cards && <AtYourRating />}
      {cards && <HowToLearn />}

      <footer className="pb-4 text-[11px] leading-relaxed text-[#7C786F]">
        Solid / Sharp / Gambit and difficulty are ChessLens editorial labels, not statistics; each course page explains its rating.
        Opening names &amp; ECO codes: lichess-org/chess-openings (CC0).
      </footer>
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
        active ? "bg-[#81B64C] text-[#141311]" : "bg-[#3A3935] text-[#D9D6CF] hover:bg-[#4A4840]"}`}>
      {children}
    </button>
  );
}

function Card({ c, onBookmark }: { c: CourseCard; onBookmark: () => void }) {
  return (
    <article className="group relative min-w-0 rounded-[14px] border border-[#3A3935]/70 bg-[#262421] transition duration-200 hover:-translate-y-0.5 hover:border-[#81B64C]/45 hover:bg-[#2A2926] hover:shadow-[0_10px_28px_rgba(0,0,0,0.4)]">
      <Link href={`/openings/${c.slug}`}
        className="flex h-full gap-3.5 rounded-[14px] p-3.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#81B64C] sm:gap-5 sm:p-4"
        aria-label={`${c.name}: open course`}>
        <div className="w-[112px] flex-none self-start sm:w-[176px] lg:w-[168px] xl:w-[188px]">
          <MiniBoard fen={c.fen} orientation={c.side} lastMove={c.last_move} className="rounded-[8px]" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex min-w-0 flex-col gap-1.5 pr-9">
            <h3 className="text-[15.5px] font-extrabold leading-tight text-[#F2F0EB] group-hover:text-white sm:text-[16.5px]">{c.name}</h3>
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#A39F97]">
              <SideBadge side={c.side} />
              <TagPill tag={c.tag} />
              {c.difficulty === "beginner" && <DifficultyPill level={c.difficulty} />}
              {c.eco && <span className="font-mono font-semibold text-[#8B877E]">{c.eco}</span>}
              {c.in_repertoire && <span className="font-semibold text-[#9CCB6A]">In repertoire</span>}
            </div>
          </div>
          <p className="line-clamp-2 text-[12.5px] leading-snug text-[#B9B5AC]">{c.pitch}</p>
          <div className="pt-0.5">
            <StyleScales style={c.style} compact />
          </div>
          <div className="mt-auto flex flex-col gap-1.5 pt-1.5">
            <div className="flex items-center justify-between gap-2 text-[11.5px]">
              <span className="font-semibold text-[#D9D6CF]">
                {c.lessons_learned}/{c.lessons_total} learned
              </span>
              <span className="text-[#8B877E]">{c.lines} line{c.lines === 1 ? "" : "s"}</span>
            </div>
            <ProgressBar pct={c.progress_pct} />
          </div>
        </div>
      </Link>
      <button type="button" onClick={onBookmark} aria-pressed={c.bookmarked}
        aria-label={c.bookmarked ? `Remove ${c.name} bookmark` : `Bookmark ${c.name}`}
        className={`absolute right-2.5 top-2.5 grid h-8 w-8 place-items-center rounded-full transition ${
          c.bookmarked ? "bg-[#F7C631]/15 text-[#F7C631]" : "text-[#7C786F] hover:bg-[#3A3935] hover:text-[#F2F0EB]"}`}>
        <svg width={15} height={15} viewBox="0 0 24 24" fill={c.bookmarked ? "currentColor" : "none"} stroke="currentColor" strokeWidth={2.2} strokeLinejoin="round" aria-hidden="true">
          <path d="M6 3h12v18l-6-4-6 4z" />
        </svg>
      </button>
    </article>
  );
}

/* --------------------------- at your rating / learn ---------------------- */

function AtYourRating() {
  const [tab, setTab] = useState(BAND_TABS[0].id);
  const t = BAND_TABS.find((x) => x.id === tab) ?? BAND_TABS[0];
  return (
    <section className="flex flex-col gap-3 rounded-[14px] bg-[#262421] p-4 sm:p-5" aria-labelledby="at-your-rating">
      <div>
        <h2 id="at-your-rating" className="text-[17px] font-extrabold tracking-tight text-[#F2F0EB]">What players at your rating open with</h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-[#A39F97]">
          Real rated games split by rating band: how often each move is played and how White scores with it.
          Click a move to go one move deeper.
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5" role="tablist">
        {BAND_TABS.map((b) => (
          <button key={b.id} type="button" role="tab" aria-selected={tab === b.id} onClick={() => setTab(b.id)}
            className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
              tab === b.id ? "bg-[#81B64C] text-[#141311]" : "bg-[#3A3935] text-[#D9D6CF] hover:bg-[#4A4840]"}`}>
            {b.label}
          </button>
        ))}
      </div>
      <RatingBandsTable key={t.id} moves={t.moves} drill />
    </section>
  );
}

function HowToLearn() {
  const steps = [
    ["Pick three openings", "One for White, one answer to 1.e4 and one to 1.d4 is plenty below 1600. Add more only when you keep meeting something they don't cover."],
    ["Learn the main line with its reasons", "In Learn, the coach explains each move before you play it, so you remember the idea, not just the move."],
    ["Practise and test it from memory", "Practice drills the positions; the Memory test hides the moves and scores you on every move of the line."],
    ["Review before you forget", "Review brings back each line on a schedule, sooner when you miss moves."],
    ["Check your real games", "Each course page shows where your own games left the course and what you should have played."],
  ];
  return (
    <section className="flex flex-col gap-3 rounded-[14px] bg-[#262421] p-4 sm:p-5" aria-labelledby="how-to-learn">
      <h2 id="how-to-learn" className="text-[17px] font-extrabold tracking-tight text-[#F2F0EB]">How to learn an opening so it sticks</h2>
      <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {steps.map(([k, v], i) => (
          <li key={k} className="flex flex-col gap-1 rounded-[10px] bg-[#1F1E1B] p-3">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-[#81B64C] text-[11px] font-extrabold text-[#141311]">{i + 1}</span>
            <b className="text-[13px] text-[#F2F0EB]">{k}</b>
            <span className="text-[12px] leading-relaxed text-[#A39F97]">{v}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ------------------------------- dashboard ------------------------------- */

const MODE_LABEL: Record<string, string> = {
  learn: "Learn", practice: "Practice", memory: "Memory test", review: "Review", variations: "Variations", arena: "Arena", streak: "Streak",
};

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-[10px] bg-[#262421] px-3 py-2.5" title={hint}>
      <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">{label}</p>
      <p className="text-lg font-extrabold text-[#F2F0EB]">{value}</p>
    </div>
  );
}

function Dashboard({ progress: p, due, courses }: { progress: TrainingProgress | null; due: ReviewItem[]; courses: number }) {
  if (!p) {
    return (
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => <div key={i} className="h-[62px] animate-pulse rounded-[10px] bg-[#262421]" />)}
      </div>
    );
  }
  const firstDue = due[0];
  const cta = "flex min-w-0 flex-1 items-center gap-3 rounded-[10px] px-3 py-2.5 transition";
  return (
    <section className="flex flex-col gap-2" aria-label="Your opening progress">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Openings started" value={`${p.openings_started} / ${courses}`} />
        <Stat label="Completed" value={String(p.openings_completed)} hint="Every line of the course learned" />
        <Stat label="Lines mastered" value={`${p.variations_mastered} / ${p.lines_learned}`} hint="Remembered well enough to be scheduled a week or more ahead" />
        <Stat label="Practice accuracy" value={p.practice_accuracy == null ? "—" : `${Math.round(p.practice_accuracy)}%`}
          hint={`${p.moves_answered} moves answered in memory tests, reviews and practice`} />
        <Stat label="Forgotten moves" value={String(p.forgotten_total)} />
        <Stat label="Streak" value={`${p.streak_days} day${p.streak_days === 1 ? "" : "s"}`} />
      </div>

      {(p.resume || firstDue || p.recommended) && (
        <div className="flex flex-col gap-2 md:flex-row">
          {p.resume && (
            <Link href={`/openings/${p.resume.course_slug}?mode=${p.resume.mode}`}
              className={`${cta} bg-[#81B64C]/15 hover:bg-[#81B64C]/25`}>
              <Icon d={I.book} size={16} />
              <span className="min-w-0">
                <span className="block text-[10px] font-bold uppercase tracking-wide text-[#9CCB6A]">Resume</span>
                <span className="block truncate text-[13px] font-bold text-[#F2F0EB]">
                  {p.resume.course_name} · {MODE_LABEL[p.resume.mode] ?? p.resume.mode}
                  {p.resume.lesson_title ? ` · ${p.resume.lesson_title}` : ""}
                </span>
              </span>
            </Link>
          )}
          {firstDue && (
            <Link href={`/openings/${firstDue.course_slug}?mode=review`} className={`${cta} bg-[#F7C631]/10 hover:bg-[#F7C631]/20`}>
              <Icon d={I.reset} size={16} />
              <span className="min-w-0">
                <span className="block text-[10px] font-bold uppercase tracking-wide text-[#E8C766]">
                  {p.reviews_due} review{p.reviews_due === 1 ? "" : "s"} due
                </span>
                <span className="block truncate text-[13px] font-bold text-[#F2F0EB]">{firstDue.course_name} · {firstDue.lesson_title}</span>
              </span>
            </Link>
          )}
          {p.recommended && (
            <Link href={`/openings/${p.recommended.slug}`} className={`${cta} bg-[#262421] hover:bg-[#302E2A]`}>
              <Icon d={I.plus} size={16} />
              <span className="min-w-0">
                <span className="block text-[10px] font-bold uppercase tracking-wide text-[#A39F97]">
                  {p.recommended.reason === "continue" ? `Recommended · ${p.recommended.progress_pct}% done` : "Recommended next"}
                </span>
                <span className="block truncate text-[13px] font-bold text-[#F2F0EB]">{p.recommended.name}</span>
              </span>
            </Link>
          )}
        </div>
      )}

      {p.forgotten_moves.length > 0 && (
        <details className="rounded-[10px] bg-[#262421] px-3 py-2">
          <summary className="cursor-pointer text-[11px] font-bold uppercase tracking-wide text-[#A39F97]">
            Moves you keep forgetting ({p.forgotten_total})
          </summary>
          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
            {p.forgotten_moves.map((f) => (
              <li key={`${f.course_slug}-${f.lesson_id}-${f.ply}`}>
                <Link href={`/openings/${f.course_slug}?mode=review`}
                  className="flex items-center gap-2 rounded-[6px] px-2 py-1 text-[12px] text-[#D9D6CF] hover:bg-[#3A3935]">
                  <b className="w-16 flex-none font-mono text-[#F2F0EB]">
                    {Math.ceil(f.ply / 2)}{f.ply % 2 ? "." : "..."}{f.san}
                  </b>
                  <span className="min-w-0 flex-1 truncate">{f.course_name} · {f.lesson_title}</span>
                  <span className="text-[10.5px] text-[#FA8A7A]">×{f.misses}</span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
