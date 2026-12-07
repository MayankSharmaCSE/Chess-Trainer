"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import BackButton from "@/components/nav/BackButton";
import { ApiError } from "@/lib/bff";
import { openingsApi, type CourseCard } from "@/lib/openings";
import { Icon, I, ErrorLine, Spinner, input } from "../ui";
import {
  DifficultyPill, ECO_VOLUMES, MiniBoard, ProgressBar, QUICK, SideBadge, StyleScales, matchesQuick,
} from "./shared";

type Sort = "recommended" | "name" | "progress" | "easiest" | "hardest";
const LEVEL_ORDER: Record<string, number> = { beginner: 0, intermediate: 1, advanced: 2 };
const select =
  "rounded-[6px] border border-[#3A3935] bg-[#1A1917] px-2.5 py-2 text-xs font-semibold text-[#E9E7E2] focus:border-[#81B64C] focus:outline-none";

export default function OpeningLibrary() {
  const [cards, setCards] = useState<CourseCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [quick, setQuick] = useState<string[]>([]);
  const [side, setSide] = useState<"" | "white" | "black">("");
  const [eco, setEco] = useState("");
  const [sort, setSort] = useState<Sort>("recommended");

  useEffect(() => {
    openingsApi.courses()
      .then(setCards)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the opening courses."));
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

  const totals = useMemo(() => {
    const list = cards ?? [];
    return {
      started: list.filter((c) => c.lessons_learned > 0).length,
      learned: list.reduce((n, c) => n + c.lessons_learned, 0),
      lessons: list.reduce((n, c) => n + c.lessons_total, 0),
      bookmarked: list.filter((c) => c.bookmarked).length,
    };
  }, [cards]);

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
        <div className="flex min-w-0 items-center gap-3">
          <BackButton tone="dark" size="sm" fallbackHref="/dashboard" />
          <div className="min-w-0">
            <h1 className="text-xl font-extrabold tracking-tight text-[#F2F0EB]">Opening Training</h1>
            <p className="text-xs text-[#A39F97]">
              Learn an opening lesson by lesson, then drill it in Practice, Arena and Streak modes.
            </p>
          </div>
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

      {cards && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ["Courses", String(cards.length)],
            ["Started", String(totals.started)],
            ["Lines learned", `${totals.learned} / ${totals.lessons}`],
            ["Bookmarked", String(totals.bookmarked)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-[10px] bg-[#262421] px-3 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">{k}</p>
              <p className="text-lg font-extrabold text-[#F2F0EB]">{v}</p>
            </div>
          ))}
        </div>
      )}

      {/* ----------------------------- controls ----------------------------- */}
      <section className="flex flex-col gap-3 rounded-[12px] bg-[#262421] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7C786F]"><Icon d={I.search} size={14} /></span>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search openings, ECO codes or moves…"
              className={`${input} pl-9`} aria-label="Search openings" />
          </div>
          <select value={side} onChange={(e) => setSide(e.target.value as "" | "white" | "black")} className={select} aria-label="Side">
            <option value="">White &amp; Black</option>
            <option value="white">Play as White</option>
            <option value="black">Play as Black</option>
          </select>
          <select value={eco} onChange={(e) => setEco(e.target.value)} className={select} aria-label="ECO volume">
            <option value="">All ECO codes</option>
            {ECO_VOLUMES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={select} aria-label="Sort">
            <option value="recommended">Sort: Recommended</option>
            <option value="name">Sort: Name</option>
            <option value="progress">Sort: My progress</option>
            <option value="easiest">Sort: Easiest first</option>
            <option value="hardest">Sort: Hardest first</option>
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Quick categories">
          <Chip active={quick.length === 0} onClick={() => setQuick([])}>All</Chip>
          {QUICK.map((c) => (
            <Chip key={c.id} active={quick.includes(c.id)} onClick={() => toggleQuick(c.id)}>{c.label}</Chip>
          ))}
          {filtersActive && (
            <button type="button" onClick={() => { setQuick([]); setSide(""); setEco(""); setQ(""); }}
              className="ml-auto text-[11px] font-semibold text-[#A39F97] hover:text-[#F2F0EB]">
              Clear filters
            </button>
          )}
        </div>
      </section>

      {/* ------------------------------- grid ------------------------------- */}
      <ErrorLine message={error} />
      {!cards && !error && <div className="flex justify-center py-16"><Spinner /></div>}
      {cards && (
        <p className="-mb-2 text-xs text-[#A39F97]">
          {shown.length} of {cards.length} openings
        </p>
      )}
      {cards && shown.length === 0 && (
        <p className="rounded-[10px] bg-[#262421] px-4 py-10 text-center text-sm text-[#A39F97]">
          No opening matches these filters.
          {quick.includes("repertoire") && " Save lines from a course page to build your repertoire."}
        </p>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {shown.map((c) => <Card key={c.slug} c={c} onBookmark={() => toggleBookmark(c)} />)}
      </div>

      <footer className="pb-4 text-[11px] leading-relaxed text-[#7C786F]">
        Style scales and difficulty are ChessLens editorial ratings, not statistics; each course page explains its rating.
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
    <article className="group relative rounded-[12px] bg-[#2A2926] transition hover:bg-[#302E2A] hover:shadow-[0_4px_18px_rgba(0,0,0,0.35)]">
      <Link href={`/openings/${c.slug}`} className="flex gap-4 p-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#81B64C]"
        aria-label={`${c.name}: open course`}>
        <div className="w-[128px] flex-none sm:w-[150px]">
          <MiniBoard fen={c.fen} orientation={c.side} lastMove={c.last_move} />
          <p className="mt-1.5 truncate text-center font-mono text-[10px] text-[#8E8A82]" title={c.moves}>{c.moves}</p>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="pr-8">
            <div className="flex flex-wrap items-center gap-1.5">
              <SideBadge side={c.side} />
              {c.eco && <span className="rounded-[4px] bg-[#1A1917] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#C9C5BC]">{c.eco}</span>}
              <DifficultyPill level={c.difficulty} />
            </div>
            <h2 className="mt-1.5 truncate text-[15px] font-extrabold text-[#F2F0EB] group-hover:text-white">{c.name}</h2>
            <p className="line-clamp-2 text-xs leading-relaxed text-[#A39F97]">{c.description}</p>
          </div>
          <StyleScales style={c.style} compact />
          {c.style.varies && (
            <p className="text-[10.5px] italic leading-snug text-[#8E8A82]">Style depends on the variation.</p>
          )}
          <div className="mt-auto flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-[#D9D6CF]">
                {c.lessons_learned}/{c.lessons_total} lines learned
              </span>
              <span className="text-[#7C786F]">{c.progress_pct}% · {c.variations} variations</span>
            </div>
            <ProgressBar pct={c.progress_pct} />
          </div>
        </div>
      </Link>
      <button type="button" onClick={onBookmark} aria-pressed={c.bookmarked}
        aria-label={c.bookmarked ? `Remove ${c.name} bookmark` : `Bookmark ${c.name}`}
        className={`absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-full transition ${
          c.bookmarked ? "bg-[#F7C631]/15 text-[#F7C631]" : "text-[#7C786F] hover:bg-[#3A3935] hover:text-[#F2F0EB]"}`}>
        <svg width={16} height={16} viewBox="0 0 24 24" fill={c.bookmarked ? "currentColor" : "none"} stroke="currentColor" strokeWidth={2.2} strokeLinejoin="round" aria-hidden="true">
          <path d="M6 3h12v18l-6-4-6 4z" />
        </svg>
      </button>
      {c.in_repertoire && (
        <span className="pointer-events-none absolute bottom-3 right-3 hidden rounded-full bg-[#81B64C]/15 px-2 py-0.5 text-[10px] font-bold text-[#9CCB6A] sm:inline">
          In repertoire
        </span>
      )}
    </article>
  );
}
