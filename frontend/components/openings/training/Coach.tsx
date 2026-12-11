"use client";

import { useEffect, useState } from "react";
import { ApiError } from "@/lib/bff";
import { openingsApi, type CoachOut } from "@/lib/openings";
import { Icon, I, Spinner, btn } from "../ui";

/* ----------------------------- learning toggles ---------------------------- */

const PREFS_KEY = "chesslens.openings.prefs";

export interface TrainerPrefs {
  /** E. Play every move myself: the user also plays the opponent's moves. */
  bothSides: boolean;
  /** F. Show the reason after each move. */
  explain: boolean;
}

const DEFAULT_PREFS: TrainerPrefs = { bothSides: false, explain: true };

function readPrefs(): TrainerPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? { ...DEFAULT_PREFS, ...JSON.parse(raw) } : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

export function useTrainerPrefs(): [TrainerPrefs, (patch: Partial<TrainerPrefs>) => void] {
  const [prefs, setPrefs] = useState<TrainerPrefs>(DEFAULT_PREFS);
  useEffect(() => {
    // Read after mount: localStorage is not available during server rendering.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPrefs(readPrefs());
  }, []);
  const update = (patch: Partial<TrainerPrefs>) =>
    setPrefs((p) => {
      const next = { ...p, ...patch };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* private mode: the toggle still works for this visit */
      }
      return next;
    });
  return [prefs, update];
}

export function Toggle({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-[8px] px-1 py-1 text-[12px] text-[#D9D6CF]" title={hint}>
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={() => onChange(!on)}
        className={`relative h-5 w-9 flex-none rounded-full transition ${on ? "bg-[#81B64C]" : "bg-[#3A3935]"}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
      </button>
    </label>
  );
}

export function PrefToggles({ prefs, onChange }: { prefs: TrainerPrefs; onChange: (p: Partial<TrainerPrefs>) => void }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-[10px] bg-[#1F1E1B] px-2.5 py-1.5">
      <Toggle label="Play every move myself" hint="You play both White's and Black's moves."
        on={prefs.bothSides} onChange={(v) => onChange({ bothSides: v })} />
      <Toggle label="Show the reason after each move" hint="Explain the purpose of every move as it is played."
        on={prefs.explain} onChange={(v) => onChange({ explain: v })} />
    </div>
  );
}

/* ---------------------------------- coach --------------------------------- */

const SECTIONS: { key: keyof CoachOut["explanation"]; title: string }[] = [
  { key: "why", title: "Why this move" },
  { key: "threats", title: "What it threatens" },
  { key: "opponent_idea", title: "Opponent's idea" },
  { key: "plan", title: "Strategic plan" },
  { key: "mistakes", title: "Common mistakes" },
  { key: "tactics", title: "Tactical opportunities" },
  { key: "alternatives", title: "Alternative variations" },
];

function evalText(o: CoachOut): string {
  const ev = o.engine.eval_after;
  if (!ev) return "—";
  return o.engine.eval_after_text;
}

/**
 * Opening Coach for the last move of `moves`: Stockfish evaluates, the book
 * says what is theory, the AI coach explains (or the facts are shown alone).
 * Loads on demand; results are cached server-side per move sequence.
 */
export function CoachPanel({ moves, onPlayBook }: { moves: string[]; onPlayBook?: (uci: string) => void }) {
  const key = moves.join(",");
  const [state, setState] = useState<{ key: string; data?: CoachOut; error?: string; loading?: boolean } | null>(null);
  const current = state?.key === key ? state : null;

  async function ask() {
    setState({ key, loading: true });
    try {
      const data = await openingsApi.coach(moves);
      setState((s) => (s?.key === key ? { key, data } : s));
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : "The coach is unavailable.";
      setState((s) => (s?.key === key ? { key, error: msg } : s));
    }
  }

  if (moves.length === 0) return null;
  if (!current) {
    return (
      <button type="button" className={`${btn} self-start`} onClick={ask}>
        <Icon d={I.bulb} size={13} /> Ask the coach about this move
      </button>
    );
  }
  if (current.loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-[#A39F97]">
        <Spinner /> Stockfish is evaluating the position…
      </div>
    );
  }
  if (current.error || !current.data) {
    return (
      <div className="flex flex-col gap-1.5">
        <p className="rounded-[8px] bg-[#FA412D]/12 px-3 py-2 text-[12px] text-[#FA8A7A]">{current.error}</p>
        <button type="button" className={`${btn} self-start`} onClick={ask}>Retry</button>
      </div>
    );
  }
  const d = current.data;
  return (
    <section aria-label="Opening coach" className="flex flex-col gap-2.5 rounded-[10px] border border-[#3A3935] bg-[#1F1E1B] p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-sm font-extrabold text-[#F2F0EB]">{d.san}</span>
        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${d.in_book ? "bg-[#81B64C]/15 text-[#9CCB6A]" : "bg-[#F7C631]/15 text-[#E8C766]"}`}>
          {d.in_book ? "Book move" : "Out of book"}
        </span>
        <span className="rounded-full bg-[#3A3935] px-2 py-0.5 font-mono text-[10px] font-bold text-[#E9E7E2]" title="Stockfish evaluation after the move (White's view)">
          {evalText(d)}
        </span>
        {d.engine.best_before && (
          <span className="text-[11px] text-[#A39F97]">
            {d.engine.played_is_best ? "Stockfish's top choice" : <>Engine preferred <b className="font-mono text-[#E9E7E2]">{d.engine.best_before.san}</b></>}
          </span>
        )}
      </div>
      {d.opening && <p className="text-[11px] text-[#A39F97]">{d.opening.eco} · {d.opening.name}</p>}
      <dl className="flex flex-col gap-2">
        {SECTIONS.map((s) => (
          <div key={s.key}>
            <dt className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">{s.title}</dt>
            <dd className="text-[12.5px] leading-relaxed text-[#E9E7E2]">{d.explanation[s.key]}</dd>
          </div>
        ))}
      </dl>
      {d.next_book_replies.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[10px] font-bold uppercase tracking-wide text-[#7C786F]">Book replies:</span>
          {d.next_book_replies.map((r) => (
            <button key={r.uci} type="button" disabled={!onPlayBook} onClick={() => onPlayBook?.(r.uci)}
              title={r.name ?? undefined}
              className="rounded-[4px] bg-[#3A3935] px-1.5 py-0.5 font-mono text-[11px] text-[#E9E7E2] hover:bg-[#4A4840] disabled:cursor-default disabled:hover:bg-[#3A3935]">
              {r.san}
            </button>
          ))}
        </div>
      )}
      <p className="text-[10px] text-[#7C786F]">
        {d.source === "llm"
          ? "Explained by the AI coach from Stockfish's evaluation and the opening database. Moves are checked against that evidence."
          : "Built from Stockfish's evaluation and the opening database (AI coach not available)."}
        {d.engine.depth ? ` Depth ${d.engine.depth}.` : ""}
      </p>
    </section>
  );
}
