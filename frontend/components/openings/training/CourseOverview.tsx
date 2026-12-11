"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { Chess } from "chess.js";
import InteractiveBoard from "@/components/arena/InteractiveBoard";
import BackButton from "@/components/nav/BackButton";
import { ApiError } from "@/lib/bff";
import {
  TAG_LABEL, openingsApi, replay,
  type CourseDetail, type CourseMistakes, type CourseMyGames, type CourseOverview as Overview,
} from "@/lib/openings";
import { Icon, I, MoveList, Spinner, btn, btnPrimary } from "../ui";
import { DifficultyPill, MiniBoard, ProgressBar } from "./shared";
import RatingBandsTable from "./RatingBands";
import type { Mode } from "./CourseTrainer";

function moveLabel(ply: number, san: string): string {
  const n = Math.ceil(ply / 2);
  return ply % 2 === 1 ? `${n}.${san}` : `${n}...${san}`;
}

const TAG_STYLE: Record<string, string> = {
  solid: "bg-[#3E5C76]/30 text-[#9CC3E4]",
  sharp: "bg-[#F7C631]/15 text-[#E8C766]",
  gambit: "bg-[#FA412D]/15 text-[#FA8A7A]",
};

export function TagPill({ tag }: { tag: "solid" | "sharp" | "gambit" }) {
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${TAG_STYLE[tag]}`}>{TAG_LABEL[tag]}</span>;
}

function Block({ title, sub, children, id }: { title: string; sub?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="flex scroll-mt-20 flex-col gap-3 rounded-[14px] bg-[#262421] p-4 sm:p-5">
      <div>
        <h2 className="text-[17px] font-extrabold tracking-tight text-[#F2F0EB]">{title}</h2>
        {sub && <p className="mt-1 text-[12.5px] leading-relaxed text-[#A39F97]">{sub}</p>}
      </div>
      {children}
    </section>
  );
}

/** The opening page: what the opening is, what opponents really play against
 *  it, the plans, the mistakes that lose games, and how the user's own games go.
 *  Training starts from here. */
export default function CourseOverview({ course, onMode }: { course: CourseDetail; onMode: (m: Mode) => void }) {
  const [ov, setOv] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    openingsApi.overview(course.slug).then(setOv)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load this opening."));
  }, [course.slug]);

  const opponent = course.side === "white" ? "Black" : "White";
  const forWhom = course.group === "white" ? "for White"
    : course.group === "vs-e4" ? "for Black against 1.e4"
    : course.group === "vs-d4" ? "for Black against 1.d4" : "for Black";
  const started = course.lessons_learned > 0;
  const due = course.lessons.filter((l) => l.review?.due).length;

  return (
    <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 px-3 py-4 sm:px-5 lg:py-6">
      {/* --------------------------------- hero -------------------------------- */}
      <div className="grid gap-5 rounded-[16px] bg-[#262421] p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,400px)]">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex items-center gap-2.5">
            <BackButton tone="dark" size="sm" fallbackHref="/openings" />
            <p className="text-[11px] font-bold uppercase tracking-wide text-[#9CCB6A]">Opening · {forWhom}</p>
          </div>
          <h1 className="text-[28px] font-extrabold leading-tight tracking-tight text-[#F2F0EB] sm:text-[34px]">{course.name}</h1>
          <p className="text-[15px] leading-relaxed text-[#E9E7E2]">{course.pitch}</p>
          <p className="text-[13px] leading-relaxed text-[#A39F97]">{course.description}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {course.eco && <span className="rounded-[4px] bg-[#1A1917] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#C9C5BC]">{course.eco}</span>}
            <TagPill tag={course.tag} />
            <DifficultyPill level={course.difficulty} />
            <span className="text-[11px] text-[#A39F97]">{course.rating_range} rating · {course.lines} lines · {course.variations} named variations</span>
          </div>

          <div className="mt-1 flex flex-col gap-2 rounded-[12px] bg-[#1F1E1B] p-3">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-semibold text-[#D9D6CF]">{course.lessons_learned}/{course.lessons_total} lines learned</span>
              <span className="text-[#7C786F]">{course.progress_pct}%</span>
            </div>
            <ProgressBar pct={course.progress_pct} />
            <div className="mt-1 flex flex-wrap gap-1.5">
              <button type="button" className={`${btnPrimary} px-4`} onClick={() => onMode("learn")}>
                <Icon d={I.play} size={13} /> {started ? "Continue learning" : "Start learning"}
              </button>
              <button type="button" className={btn} onClick={() => onMode("practice")}><Icon d={I.target} size={13} /> Practise</button>
              <button type="button" className={btn} onClick={() => onMode("memory")}><Icon d={I.bulb} size={13} /> Memory test</button>
              <button type="button" className={btn} onClick={() => onMode("review")}>
                <Icon d={I.reset} size={13} /> Review{due > 0 ? ` · ${due} due` : ""}
              </button>
              <button type="button" className={btn} onClick={() => onMode("variations")}><Icon d={I.search} size={13} /> Variation tree</button>
            </div>
          </div>
          <ol className="grid gap-1.5 text-[12px] text-[#C9C5BC] sm:grid-cols-3">
            {[
              ["Learn", "the coach explains each move, then you play it."],
              ["Practise", "the same positions again, from memory."],
              ["Review", "lines come back right before you would forget them."],
            ].map(([k, v], i) => (
              <li key={k} className="flex gap-2 rounded-[8px] bg-[#1F1E1B] px-2.5 py-2">
                <span className="grid h-5 w-5 flex-none place-items-center rounded-full bg-[#81B64C] text-[10px] font-extrabold text-[#141311]">{i + 1}</span>
                <span><b className="text-[#F2F0EB]">{k}:</b> {v}</span>
              </li>
            ))}
          </ol>
        </div>
        <MainLine course={course} ov={ov} />
      </div>

      {error && <p className="text-sm text-[#FA8A7A]">{error}</p>}

      <nav className="flex flex-wrap gap-1.5 text-[11.5px] font-semibold" aria-label="On this page">
        {[["ratings", "At your rating"], ["plans", "The plans"], ["mistakes", "Mistakes that lose games"], ["mine", "Your games"]].map(([id, label]) => (
          <a key={id} href={`#${id}`} className="rounded-full bg-[#262421] px-3 py-1.5 text-[#C9C5BC] hover:bg-[#3A3935] hover:text-[#F2F0EB]">{label}</a>
        ))}
      </nav>

      <Block id="ratings" title={`What ${opponent} plays against it at your rating`}
        sub={<>Share of games for each reply, by rating band, and how White scores with it. Click a move to see what is played next; the course&apos;s own answer is filled in for you.</>}>
        {ov ? (
          <RatingBandsTable moves={ov.root_ucis} course={course.slug} drill
            title={(_path, turn) => (turn ? `${turn === "white" ? "White" : "Black"}’s move` : "Moves")} />
        ) : <Spinner />}
      </Block>

      <Block id="plans" title="The plans, in short" sub="One plan for each way the opponent can go. Every line is a lesson in the course.">
        {!ov ? <Spinner /> : ov.plans.length === 0 ? (
          <p className="text-[12.5px] text-[#A39F97]">This course has no separate lines yet.</p>
        ) : (
          <>
            {ov.intro?.summary && <p className="text-[13px] leading-relaxed text-[#D9D6CF]">{ov.intro.summary}</p>}
            <div className="grid gap-2 md:grid-cols-2">
              {ov.plans.map((p) => (
                <article key={p.lesson_id} className="flex flex-col gap-1.5 rounded-[10px] bg-[#1F1E1B] p-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-[13.5px] font-extrabold text-[#F2F0EB]">{p.title}</h3>
                    {p.against && <span className="flex-none font-mono text-[11px] text-[#A39F97]">against {p.against}</span>}
                  </div>
                  {p.summary && <p className="text-[12.5px] leading-relaxed text-[#C9C5BC]">{p.summary}</p>}
                  {p.points.length > 0 && (
                    <ul className="flex list-disc flex-col gap-0.5 pl-4 text-[12px] text-[#A39F97]">
                      {p.points.map((x) => <li key={x}>{x}</li>)}
                    </ul>
                  )}
                  {p.watch_out.length > 0 && (
                    <p className="text-[11.5px] text-[#E8C766]">Watch out: {p.watch_out.join(" ")}</p>
                  )}
                </article>
              ))}
            </div>
            {ov.lessons_source === "generated" && (
              <p className="text-[10.5px] text-[#7C786F]">Lines of this course are built from the opening database; notes come from the theory file or describe the move on the board.</p>
            )}
          </>
        )}
      </Block>

      <Mistakes course={course} />
      <MyGames course={course} />
    </div>
  );
}

/* -------------------------------- main line ------------------------------- */

function MainLine({ course, ov }: { course: CourseDetail; ov: Overview | null }) {
  const ucis = useMemo(() => ov?.mainline?.ucis ?? ov?.root_ucis ?? [], [ov]);
  const line = useMemo(() => replay(ucis), [ucis]);
  const [ply, setPly] = useState<number | null>(null);
  const at = ply ?? line.sans.length;
  const last = at > 0 ? ucis[at - 1] : null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <InteractiveBoard fen={line.fens[at] ?? line.fens[0]} orientation={course.side} interactive={false}
        lastMove={last ? [last.slice(0, 2), last.slice(2, 4)] : null} />
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-[11px] font-bold uppercase tracking-wide text-[#7C786F]">
          {ov?.mainline ? `Main line · ${ov.mainline.title}` : "Starting moves"}
        </p>
        <div className="flex gap-1">
          {[[I.first, 0], [I.prev, at - 1], [I.next, at + 1], [I.last, line.sans.length]].map(([d, to], i) => (
            <button key={i} type="button" onClick={() => setPly(Math.max(0, Math.min(line.sans.length, to as number)))}
              className="grid h-8 w-8 place-items-center rounded-[6px] bg-[#3A3935] text-[#E9E7E2] hover:bg-[#4A4840]"
              aria-label={["First move", "Previous move", "Next move", "Last move"][i]}>
              <Icon d={d as string} size={14} />
            </button>
          ))}
        </div>
      </div>
      <MoveList sans={line.sans} current={at} onSelect={setPly} />
      {ov?.mainline?.summary && <p className="text-[12.5px] leading-relaxed text-[#C9C5BC]">{ov.mainline.summary}</p>}
    </div>
  );
}

/* -------------------------------- mistakes -------------------------------- */

function afterMoves(sans: string[]): { fen: string; last: [string, string] | null } {
  const g = new Chess();
  let last: [string, string] | null = null;
  for (const s of sans) {
    const m = g.move(s);
    last = [m.from, m.to];
  }
  return { fen: g.fen(), last };
}

function Mistakes({ course }: { course: CourseDetail }) {
  const [data, setData] = useState<CourseMistakes | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    openingsApi.mistakes(course.slug).then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not check the mistakes."));
  }, [course.slug]);

  return (
    <Block id="mistakes" title="Mistakes that lose games, checked by Stockfish"
      sub="Moves that look natural in this opening but cost material or position. Each one is measured against the engine's best move in the same position.">
      {error && <p className="text-[12.5px] text-[#FA8A7A]">{error}</p>}
      {!data && !error && (
        <div className="flex items-center gap-2 text-[12px] text-[#A39F97]"><Spinner /> Stockfish is checking this course&apos;s positions…</div>
      )}
      {data && data.items.length === 0 && (
        <p className="text-[12.5px] text-[#A39F97]">
          {data.complete ? "No tempting move in this course loses more than 0.8 pawns against best play." : "Stockfish could not finish checking yet — try again in a moment."}
        </p>
      )}
      {data && data.items.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {data.items.map((m) => {
            const pos = afterMoves(m.moves);
            const label = moveLabel(m.ply, m.san);
            const best = m.best ? moveLabel(m.ply, m.best.san) : null;
            return (
              <article key={m.moves.join(" ")} className="flex gap-3 rounded-[10px] bg-[#1F1E1B] p-3">
                <div className="w-[112px] flex-none sm:w-[128px]">
                  <MiniBoard fen={pos.fen} orientation={course.side} lastMove={pos.last} />
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="font-mono text-[14px] font-extrabold text-[#FA8A7A]">{label}{m.allows_mate ? "??" : (m.loss_pawns ?? 0) >= 2 ? "?" : "?!"}</p>
                  <p className="text-[12px] font-semibold text-[#E9E7E2]">
                    {m.allows_mate
                      ? `Allows mate in ${m.mate_in}${m.refutation.length ? `: ${m.refutation[0]}` : ""}.`
                      : `${m.loss_pawns} pawns worse than ${best ?? "the best move"}.`}
                    {m.allows_mate && best ? ` ${best} is safe.` : ""}
                  </p>
                  {m.why && <p className="text-[12px] leading-relaxed text-[#C9C5BC]">{m.why}</p>}
                  {m.share != null && (
                    <p className="text-[11px] text-[#A39F97]">Chosen in {m.share}% of {m.games?.toLocaleString()} games under 2000 that reached the position.</p>
                  )}
                  {!m.allows_mate && m.refutation.length > 0 && (
                    <p className="font-mono text-[11px] text-[#7C786F]">Engine line: {m.refutation.join(" ")}</p>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {data && (
        <p className="text-[10.5px] leading-relaxed text-[#7C786F]">
          {data.source}{data.lichess_note ? ` ${data.lichess_note}` : ""}{!data.complete ? " Some positions are still being checked." : ""}
        </p>
      )}
    </Block>
  );
}

/* -------------------------------- my games -------------------------------- */

function MyGames({ course }: { course: CourseDetail }) {
  const [data, setData] = useState<CourseMyGames | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    openingsApi.myGames(course.slug).then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not read your games."));
  }, [course.slug]);
  const side = course.side === "white" ? "White" : "Black";

  return (
    <Block id="mine" title={`Do you play the ${course.name}? See how your games go`}
      sub={`Your connected Chess.com / Lichess games and bot games as ${side} that reached this opening, and the move where each one left the course.`}>
      {error && <p className="text-[12.5px] text-[#FA8A7A]">{error}</p>}
      {!data && !error && <Spinner />}
      {data && data.games === 0 && (
        <p className="text-[12.5px] text-[#A39F97]">
          None of your games as {side} reached this opening yet.{" "}
          <Link href="/games" className="font-semibold text-[#9CCB6A] hover:underline">Refresh your games</Link> or play it against a bot.
        </p>
      )}
      {data && data.games > 0 && (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ["Games", String(data.games)],
              ["Your score", data.score_pct == null ? "—" : `${data.score_pct}%`],
              ["W / D / L", `${data.wins} / ${data.draws} / ${data.losses}`],
              ["Moves in book", data.avg_book_plies == null ? "—" : `${data.avg_book_plies} plies`],
            ].map(([k, v]) => (
              <div key={k} className="rounded-[10px] bg-[#1F1E1B] px-3 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">{k}</p>
                <p className="text-lg font-extrabold text-[#F2F0EB]">{v}</p>
              </div>
            ))}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <h3 className="text-[12px] font-bold uppercase tracking-wide text-[#FA8A7A]">Where you left the course</h3>
              {data.you_left.length === 0 ? <p className="text-[12px] text-[#A39F97]">You always played the course move.</p> : data.you_left.map((d) => (
                <div key={`${d.moves.join(" ")}-${d.played}`} className="rounded-[8px] bg-[#1F1E1B] px-3 py-2 text-[12px]">
                  <p className="text-[#E9E7E2]">
                    <b className="font-mono">{d.label}</b> instead of <b className="font-mono text-[#9CCB6A]">{d.expected.join(" / ")}</b>
                    <span className="text-[#7C786F]"> · {d.count} game{d.count === 1 ? "" : "s"}</span>
                  </p>
                  <p className="truncate font-mono text-[10.5px] text-[#7C786F]">after {movesText(d.moves)}</p>
                </div>
              ))}
            </div>
            <div className="flex flex-col gap-1.5">
              <h3 className="text-[12px] font-bold uppercase tracking-wide text-[#E8C766]">Replies the course doesn&apos;t cover</h3>
              {data.they_left.length === 0 ? <p className="text-[12px] text-[#A39F97]">Your opponents stayed inside the course lines.</p> : data.they_left.map((d) => (
                <div key={`${d.moves.join(" ")}-${d.played}`} className="rounded-[8px] bg-[#1F1E1B] px-3 py-2 text-[12px]">
                  <p className="text-[#E9E7E2]">
                    <b className="font-mono">{d.label}</b> <span className="text-[#A39F97]">(course covers {d.covered.join(" / ")})</span>
                    <span className="text-[#7C786F]"> · {d.count} game{d.count === 1 ? "" : "s"}</span>
                  </p>
                  <p className="truncate font-mono text-[10.5px] text-[#7C786F]">after {movesText(d.moves)}</p>
                </div>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <h3 className="text-[12px] font-bold uppercase tracking-wide text-[#7C786F]">Recent games</h3>
            {data.recent.map((g) => (
              <Link key={g.id} href={`/games/${g.id}`}
                className="flex items-center gap-2 rounded-[6px] px-2 py-1.5 text-[12px] text-[#D9D6CF] hover:bg-[#3A3935]">
                <span className={`w-10 flex-none text-[10px] font-bold uppercase ${
                  g.result === "win" ? "text-[#9CCB6A]" : g.result === "loss" ? "text-[#FA8A7A]" : "text-[#A39F97]"}`}>{g.result ?? "—"}</span>
                <span className="min-w-0 flex-1 truncate">vs {g.opponent ?? "unknown"}</span>
                <span className="flex-none text-[11px] text-[#7C786F]">
                  {g.outcome === "you" ? `you left at ${g.label}` : g.outcome === "they" ? `opponent left at ${g.label}` : "followed the course"}
                </span>
                <span className="hidden w-20 flex-none text-right text-[10.5px] text-[#7C786F] sm:inline">
                  {g.played_at ? new Date(g.played_at).toLocaleDateString() : ""}
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}
    </Block>
  );
}

function movesText(sans: string[]): string {
  return sans.map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}.${s}` : s)).join(" ") || "the start";
}
