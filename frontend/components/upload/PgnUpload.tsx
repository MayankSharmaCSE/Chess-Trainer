"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowRight, FileUp, Info, Loader2, Trash2, Upload } from "lucide-react";
import { api, ApiError, type ParsedPgnGame, type UploadedGame } from "@/lib/bff";

const MAX_BYTES = 2_000_000;

function fmt(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function names(g: { white: string | null; black: string | null }) {
  return `${g.white ?? "?"} vs ${g.black ?? "?"}`;
}

/**
 * Manual PGN upload: pick a .pgn file (or paste PGN), choose one of its
 * games and open it in the normal review. Uploaded games are a separate,
 * temporary workflow — they never join My Games or personal statistics.
 */
export default function PgnUpload() {
  const router = useRouter();
  const [pgn, setPgn] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [games, setGames] = useState<ParsedPgnGame[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [perspective, setPerspective] = useState<"white" | "black">("white");
  const [busy, setBusy] = useState<"parse" | "open" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [recent, setRecent] = useState<UploadedGame[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadRecent = useCallback(() => {
    api<UploadedGame[]>("uploads")
      .then(setRecent)
      .catch(() => setRecent([]));
  }, []);
  useEffect(loadRecent, [loadRecent]);

  async function parse(text: string) {
    setError(null);
    setGames(null);
    setSelected(null);
    if (!text.trim()) {
      setError("Choose a .pgn file or paste PGN text first.");
      return;
    }
    setBusy("parse");
    try {
      const d = await api<{ games: ParsedPgnGame[]; valid: number }>("uploads/parse", {
        method: "POST",
        body: { pgn: text },
      });
      setGames(d.games);
      const first = d.games.find((g) => g.valid);
      setSelected(first ? first.index : null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not read this PGN.");
    } finally {
      setBusy(null);
    }
  }

  async function readFile(file: File) {
    setError(null);
    if (!/\.pgn$/i.test(file.name)) {
      setError("Please choose a .pgn file.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError("This file is larger than 2 MB. Split it into smaller PGN files.");
      return;
    }
    const text = await file.text();
    setFileName(file.name);
    setPgn(text);
    await parse(text);
  }

  async function open() {
    if (selected == null) return;
    setBusy("open");
    setError(null);
    try {
      const up = await api<UploadedGame>("uploads", {
        method: "POST",
        body: { pgn, index: selected, perspective },
      });
      router.push(`/games/${up.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not open this game.");
      setBusy(null);
    }
  }

  async function remove(id: number) {
    try {
      await api(`uploads/${id}`, { method: "DELETE" });
      setRecent((r) => (r ?? []).filter((u) => u.id !== id));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not delete this upload.");
    }
  }

  const chosen = games?.find((g) => g.index === selected) ?? null;

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-5 px-4 py-6 sm:px-6">
      <p className="flex items-start gap-2 rounded-[12px] border border-sky-400/25 bg-sky-400/[0.07] p-3 text-sm text-sky-100">
        <Info size={16} className="mt-0.5 shrink-0 text-sky-300" />
        <span>
          Analyse any game from a PGN file, even one you didn&apos;t play. Uploaded games are kept for 7 days and{" "}
          <strong>never appear in My Games</strong> or affect your statistics. Your own games come from your{" "}
          <Link href="/connect" className="font-semibold underline underline-offset-2">connected accounts</Link>.
        </span>
      </p>

      {/* Step 1: file */}
      <section className="rounded-[14px] border border-ct-border bg-ct-card p-4 sm:p-5">
        <h2 className="text-base font-bold">1. Choose a PGN file</h2>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void readFile(f);
          }}
          className={`mt-3 flex flex-col items-center justify-center gap-2 rounded-[12px] border-2 border-dashed px-4 py-8 text-center transition-colors ${
            dragging ? "border-ct-gold bg-ct-gold/5" : "border-ct-border"
          }`}
        >
          <FileUp size={28} className="text-ct-gold" />
          <p className="text-sm">
            Drag a <span className="font-semibold">.pgn</span> file here, or{" "}
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="font-semibold text-ct-gold underline-offset-2 hover:underline"
            >
              browse
            </button>
          </p>
          {fileName && <p className="text-xs text-ct-muted">{fileName}</p>}
          <input
            ref={inputRef}
            type="file"
            accept=".pgn,application/x-chess-pgn"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void readFile(f);
              e.target.value = "";
            }}
          />
        </div>
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-ct-muted hover:text-ct-text">…or paste PGN text</summary>
          <textarea
            value={pgn}
            onChange={(e) => {
              setPgn(e.target.value);
              setFileName(null);
            }}
            rows={7}
            spellCheck={false}
            placeholder={'[White "…"]\n[Black "…"]\n\n1. e4 e5 2. Nf3 …'}
            className="mt-2 w-full rounded-[10px] border border-ct-border bg-ct-bg p-3 font-mono text-xs text-ct-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-ct-gold"
          />
          <button
            type="button"
            onClick={() => void parse(pgn)}
            disabled={busy !== null}
            className="mt-2 inline-flex items-center gap-1.5 rounded-[10px] border border-ct-border px-4 py-2 text-sm font-semibold hover:border-ct-muted disabled:opacity-60"
          >
            <Upload size={15} /> Read PGN
          </button>
        </details>
        {busy === "parse" && (
          <p className="mt-3 inline-flex items-center gap-2 text-sm text-ct-muted">
            <Loader2 size={15} className="animate-spin" /> Reading games…
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 flex items-start gap-2 rounded-[10px] border border-ct-error/40 bg-ct-error/10 p-3 text-sm text-ct-error">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
          </p>
        )}
      </section>

      {/* Step 2: pick a game */}
      {games && (
        <section className="rounded-[14px] border border-ct-border bg-ct-card p-4 sm:p-5">
          <h2 className="text-base font-bold">
            2. Pick a game{" "}
            <span className="text-sm font-normal text-ct-muted">
              ({games.length} found{games.some((g) => !g.valid) ? `, ${games.filter((g) => !g.valid).length} unreadable` : ""})
            </span>
          </h2>
          <ul role="radiogroup" aria-label="Games in this PGN" className="mt-3 grid max-h-[360px] gap-1.5 overflow-y-auto pr-1">
            {games.map((g) => {
              const on = g.index === selected;
              return (
                <li key={g.index}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={!g.valid}
                    onClick={() => setSelected(g.index)}
                    className={`flex w-full items-center gap-3 rounded-[10px] border px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                      on ? "border-ct-gold bg-ct-gold/10" : "border-ct-border hover:border-ct-muted"
                    }`}
                  >
                    <span className="w-6 shrink-0 text-xs text-ct-muted">#{g.index + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">
                        {g.white ?? "?"}
                        {g.white_elo ? <span className="font-normal text-ct-muted"> ({g.white_elo})</span> : null}
                        {" vs "}
                        {g.black ?? "?"}
                        {g.black_elo ? <span className="font-normal text-ct-muted"> ({g.black_elo})</span> : null}
                      </span>
                      <span className="block truncate text-xs text-ct-muted">
                        {g.valid
                          ? [g.opening ?? g.eco, g.event, g.date, `${g.move_count} moves`].filter(Boolean).join(" · ")
                          : g.error}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-ct-surface px-2 py-0.5 text-[11px] font-bold">{g.result ?? "*"}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          {chosen && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-ct-border pt-4">
              <fieldset className="flex items-center gap-2 text-sm">
                <legend className="sr-only">Review from which side</legend>
                <span className="text-ct-muted">Review from</span>
                {(["white", "black"] as const).map((c) => (
                  <label
                    key={c}
                    className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold ${
                      perspective === c ? "border-ct-gold bg-ct-gold text-ct-bg" : "border-ct-border text-ct-muted hover:text-ct-text"
                    }`}
                  >
                    <input type="radio" name="side" value={c} checked={perspective === c} onChange={() => setPerspective(c)} className="sr-only" />
                    {c === "white" ? `White (${chosen.white ?? "?"})` : `Black (${chosen.black ?? "?"})`}
                  </label>
                ))}
              </fieldset>
              <button
                type="button"
                onClick={open}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 rounded-[10px] bg-ct-gold px-4 py-2 text-sm font-bold text-ct-bg hover:bg-ct-gold-hover disabled:opacity-60"
              >
                {busy === "open" ? <Loader2 size={15} className="animate-spin" /> : null}
                Analyze this game <ArrowRight size={15} />
              </button>
            </div>
          )}
        </section>
      )}

      {/* Recent uploads */}
      <section className="rounded-[14px] border border-ct-border bg-ct-card p-4 sm:p-5">
        <h2 className="text-base font-bold">Recent uploads</h2>
        <p className="mt-0.5 text-xs text-ct-muted">Deleted automatically 7 days after you last opened them.</p>
        {recent === null ? (
          <p className="mt-3 text-sm text-ct-muted">Loading…</p>
        ) : recent.length === 0 ? (
          <p className="mt-3 text-sm text-ct-muted">No uploaded games yet.</p>
        ) : (
          <ul className="mt-3 grid gap-1.5">
            {recent.map((u) => (
              <li key={u.id} className="flex items-center gap-3 rounded-[10px] border border-ct-border px-3 py-2 text-sm">
                <span className="shrink-0 rounded-full bg-sky-400/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-200">
                  PGN
                </span>
                <Link href={`/games/${u.id}`} className="min-w-0 flex-1 hover:underline">
                  <span className="block truncate font-semibold">{names(u)}</span>
                  <span className="block truncate text-xs text-ct-muted">
                    {[u.opening, u.result, u.move_count ? `${u.move_count} moves` : null, `uploaded ${fmt(u.created_at)}`]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </Link>
                <span className="hidden shrink-0 text-xs text-ct-muted sm:block">
                  {u.analysis_status === "done" ? "Analysed" : u.analysis_status === "pending" ? "Analysing…" : u.analysis_status === "failed" ? "Failed" : "Not analysed"}
                </span>
                <button
                  type="button"
                  onClick={() => void remove(u.id)}
                  aria-label={`Delete upload ${names(u)}`}
                  className="shrink-0 rounded-md p-1.5 text-ct-muted hover:bg-ct-error/10 hover:text-ct-error"
                >
                  <Trash2 size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
