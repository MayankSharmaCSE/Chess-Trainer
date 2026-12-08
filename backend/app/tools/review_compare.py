"""Same-game comparison report for Game Review.

Runs (or reads) the review of ONE game and prints a Markdown report: totals,
accuracy, phase accuracy, per-side classification counts and a per-move table.
With --ref it also compares against reference numbers copied from another
site's review of the same PGN (e.g. Chess.com) and marks every difference.

Usage (from backend/):
  python -m app.tools.review_compare --pgn game.pgn [--depth 15] [--ref ref.json] [--out report.md]
  python -m app.tools.review_compare --game-id 413 --stored      # rows already in the DB
  python -m app.tools.review_compare --game-id 413                # fresh engine run

Reference file (every key optional):
  {
    "source": "Chess.com Game Review",
    "accuracy": {"white": 79.7, "black": 83.6},
    "counts": {"white": {"BEST": 18, "BLUNDER": 3}, "black": {...}},
    "moves": {"23": "BLUNDER", "24": "BEST"}          # ply -> class
  }
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from types import SimpleNamespace

from app.core.config import ANALYSIS_DEFAULT_DEPTH
from app.services import accuracy, classification, engine
from app.services.phases import PHASES


def _ev(cp, mate) -> str:
    if mate is not None:
        return "#" if mate == 0 else f"{'+' if mate > 0 else '-'}M{abs(mate)}"
    return "—" if cp is None else f"{cp / 100:+.2f}"


def summarize(rows: list[dict]) -> dict:
    """Accuracy, phase accuracy and counts from per-move rows (same maths as the app)."""
    objs = [SimpleNamespace(**r) for r in rows]
    scores = accuracy.score_stored_moves(objs)
    out: dict = {"moves": len(rows), "accuracy": {}, "acpl": {}, "phases": {}, "counts": {}}
    for side, white in (("white", True), ("black", False)):
        mine = [s for s in scores if s.white == white]
        out["accuracy"][side] = accuracy.aggregate(mine)
        out["acpl"][side] = accuracy.acpl(mine)
        out["phases"][side] = {
            p: {"moves": len([s for s in mine if s.phase == p]),
                "accuracy": accuracy.aggregate([s for s in mine if s.phase == p])}
            for p in PHASES
        }
        counts = {c: 0 for c in classification.CLASSES}
        for r in rows:
            if (r["ply"] % 2 == 1) == white and r.get("classification"):
                counts[r["classification"]] = counts.get(r["classification"], 0) + 1
        out["counts"][side] = counts
    return out


def report(rows: list[dict], meta: dict, ref: dict | None = None) -> str:
    s = summarize(rows)
    ref = ref or {}
    rmoves = {int(k): v.upper() for k, v in (ref.get("moves") or {}).items()}
    L: list[str] = []
    L.append("# Game Review comparison report\n")
    L.append(f"- Engine: {meta.get('engine_version') or '?'}; settings: `{json.dumps(meta.get('settings') or {})}`")
    L.append(f"- Classification method: {meta.get('method')}; accuracy model: {accuracy.MODEL_VERSION}")
    L.append(f"- Total plies: {s['moves']}")
    if ref.get("source"):
        L.append(f"- Reference: {ref['source']}")
    L.append("")
    L.append("## Accuracy\n")
    L.append("| Side | Ours | Reference | Diff | ACPL (clamped) |")
    L.append("|---|---|---|---|---|")
    for side in ("white", "black"):
        ours = s["accuracy"][side]
        theirs = (ref.get("accuracy") or {}).get(side)
        diff = f"{ours - theirs:+.1f}" if ours is not None and theirs is not None else ""
        L.append(f"| {side.title()} | {ours} | {theirs if theirs is not None else ''} | {diff} | {s['acpl'][side]} |")
    L.append("\n## Phase accuracy (phases from the board, Lichess Divider rules)\n")
    L.append("| Phase | White moves | White acc | Black moves | Black acc |")
    L.append("|---|---|---|---|---|")
    for p in PHASES:
        w, b = s["phases"]["white"][p], s["phases"]["black"][p]
        L.append(f"| {p} | {w['moves']} | {w['accuracy']} | {b['moves']} | {b['accuracy']} |")
    L.append("\n## Classification counts\n")
    L.append("| Class | White ours | White ref | Black ours | Black ref |")
    L.append("|---|---|---|---|---|")
    rc = ref.get("counts") or {}
    for c in classification.CLASSES:
        wr = (rc.get("white") or {}).get(c, "")
        br = (rc.get("black") or {}).get(c, "")
        L.append(f"| {c.title()} | {s['counts']['white'][c]} | {wr} | {s['counts']['black'][c]} | {br} |")
    L.append("\n## Moves\n")
    L.append("| Move | Player | Played | Best | Eval before | Eval after | CPL | EP loss | Depth | Phase | Ours | Ref |")
    L.append("|---|---|---|---|---|---|---|---|---|---|---|---|")
    diffs = 0
    for r in rows:
        ply = r["ply"]
        theirs = rmoves.get(ply, "")
        flag = ""
        if theirs and theirs != r["classification"]:
            flag, diffs = " ≠", diffs + 1
        L.append(
            f"| {(ply + 1) // 2}{'.' if ply % 2 else '...'} | {'White' if ply % 2 else 'Black'} | {r['played_san']} "
            f"| {r.get('best_san') or ''} | {_ev(r['eval_before_cp'], r['mate_before'])} "
            f"| {_ev(r['eval_after_cp'], r['mate_after'])} | {r['cp_loss']} | {r.get('ep_loss') if r.get('ep_loss') is not None else ''} "
            f"| {r.get('depth') or ''} | {r.get('phase') or ''} | {r['classification']} | {theirs}{flag} |"
        )
    if rmoves:
        L.append(f"\n{diffs} of {len(rmoves)} reference moves classified differently.")
    offers = [r for r in rows if r.get("brilliant")]
    L.append("\n## Brilliant checks (every move that offered material)\n")
    if not offers:
        L.append("No move offered material.")
    for r in offers:
        b = r["brilliant"]
        ply = r["ply"]
        L.append(f"- **{(ply + 1) // 2}{'.' if ply % 2 else '...'} {r['played_san']}** "
                 f"({r['classification']}, tier {b['tier']}): {b['summary']}")
        for c in b["checks"]:
            L.append(f"  - {'✓' if c['passed'] else '✗'} {c['name']}: {c['detail']}")
        comp = b.get("compensation") or {}
        if comp.get("line"):
            L.append(f"  - engine line: {' '.join(comp['line'])} ({comp['kind']})")
    return "\n".join(L) + "\n"


def _stored_rows(game_id: int) -> tuple[list[dict], dict, str]:
    from app.db.base import SessionLocal
    from app.models.analysis import GameAnalysis, MoveAnalysis
    from app.models.game import Game

    with SessionLocal() as db:
        game = db.get(Game, game_id)
        if game is None:
            raise SystemExit(f"game {game_id} not found")
        a = db.query(GameAnalysis).filter(GameAnalysis.game_id == game_id).first()
        rows = []
        if a is not None:
            for m in db.query(MoveAnalysis).filter(MoveAnalysis.analysis_id == a.id).order_by(MoveAnalysis.ply):
                rows.append({c: getattr(m, c) for c in (
                    "ply", "played_san", "played_uci", "best_san", "best_uci", "pv_sans",
                    "eval_before_cp", "mate_before", "eval_after_cp", "mate_after",
                    "cp_loss", "ep_loss", "depth", "phase", "classification", "brilliant", "is_user_move",
                )})
        meta = {"engine_version": a.engine_version if a else None,
                "settings": a.engine_settings if a else None, "method": a.method if a else None}
        return rows, meta, game.pgn


def _ratings(game_id: int) -> tuple[int | None, int | None]:
    from app.db.base import SessionLocal
    from app.models.game import Game

    with SessionLocal() as db:
        g = db.get(Game, game_id)
        return (g.white_rating, g.black_rating) if g else (None, None)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--pgn", type=Path)
    src.add_argument("--game-id", type=int)
    ap.add_argument("--stored", action="store_true", help="use the rows saved in the DB (with --game-id)")
    ap.add_argument("--depth", type=int, default=ANALYSIS_DEFAULT_DEPTH)
    ap.add_argument("--ref", type=Path)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--json", type=Path, help="also write the raw rows + summary as JSON")
    a = ap.parse_args(argv)

    if a.game_id is not None and a.stored:
        rows, meta, _ = _stored_rows(a.game_id)
    else:
        ratings: tuple[int | None, int | None] = (None, None)
        if a.pgn:
            pgn = a.pgn.read_text(encoding="utf-8")
        else:
            pgn, ratings = _stored_rows(a.game_id)[2], _ratings(a.game_id)
        result = engine.analyze_game(pgn, a.depth, ratings=ratings)
        rows = result["moves"]
        meta = {k: result.get(k) for k in ("engine_version", "settings", "method")}
    ref = json.loads(a.ref.read_text(encoding="utf-8")) if a.ref else None
    text = report(rows, meta, ref)
    if a.out:
        a.out.write_text(text, encoding="utf-8")
    else:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        sys.stdout.write(text)
    if a.json:
        a.json.write_text(json.dumps({"meta": meta, "summary": summarize(rows), "moves": rows}, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
