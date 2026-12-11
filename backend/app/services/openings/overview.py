"""Opening overview: what a learner sees before starting a course.

Every number here comes from real data and says where it comes from:

* ``rating_bands``  how often each move is played, and how White scores, per
                    rating band, from the Lichess opening explorer (needs
                    ``LICHESS_API_TOKEN``; reports itself unavailable without).
* ``mistakes``      tempting moves measured by Stockfish: the course's authored
                    mistakes, plus (with Lichess data) moves players under 2000
                    actually choose in the course's positions that lose
                    material or position against the engine's best move.
* ``my_games``      the user's own library and bot games that reached the
                    course, their score, and where each game left the course.
* ``plans``         one entry per lesson (= per opponent reply / variation),
                    from the course content itself.
"""

from __future__ import annotations

import io
import logging
import threading
import time
from collections import Counter, OrderedDict

import chess
import chess.pgn
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.config import LICHESS_API_TOKEN
from app.models.game import Game
from app.services.engine_slots import EngineBusyError
from app.services.openings import coach as coach_svc
from app.services.openings import stats as stats_svc
from app.services.openings.courses import Course
from app.services.ownership import personal_condition
from app.services.stockfish import StockfishError

logger = logging.getLogger("chesslens.opening_overview")

# ------------------------------------------------------------- classification
GROUPS = {
    "white": "As White",
    "vs-e4": "Against 1.e4",
    "vs-d4": "Against 1.d4",
    "vs-other": "Against other first moves",
}


def group_of(c: Course) -> str:
    if c.side == "white":
        return "white"
    first = c.root_ucis[0] if c.root_ucis else None
    return "vs-e4" if first == "e2e4" else "vs-d4" if first == "d2d4" else "vs-other"


def tag_of(c: Course, gambit: bool) -> str:
    """One word for the card: Gambit (material for play), Sharp (tactical or
    aggressive by the editorial style ratings) or Solid."""
    if gambit:
        return "gambit"
    style = c.style or {}
    if style.get("tactical", 50) >= 60 or style.get("aggressive", 50) >= 65:
        return "sharp"
    return "solid"


# ------------------------------------------------------------------ book maps
class Book:
    """The course's lines as positions: what the learner plays from each of
    their positions, and which opponent replies the course covers."""

    def __init__(self, c: Course):
        self.side = chess.WHITE if c.side == "white" else chess.BLACK
        self.mine: dict[str, dict[str, str]] = {}  # epd -> {uci: san} learner moves
        self.theirs: dict[str, dict[str, str]] = {}  # epd -> {uci: san} covered opponent moves
        board = chess.Board()
        for u in c.root_ucis:
            self._add(board, chess.Move.from_uci(u))
            board.push(chess.Move.from_uci(u))
        self.root_epd = board.epd()
        self.root_ply = len(c.root_ucis)
        for ls in c.lessons:
            for m in ls["moves"]:
                b = chess.Board(m["before_fen"])
                self._add(b, chess.Move.from_uci(m["uci"]))

    def _add(self, board: chess.Board, move: chess.Move) -> None:
        target = self.mine if board.turn == self.side else self.theirs
        target.setdefault(board.epd(), {})[move.uci()] = board.san(move)

    def answer_after(self, board: chess.Board) -> list[str]:
        """Learner book moves (SAN) in this position."""
        return list(self.mine.get(board.epd(), {}).values())


# --------------------------------------------------------------- rating bands
BANDS = [
    ("u1200", "Under 1200", None, 1199),
    ("1200", "1200–1599", 1200, 1599),
    ("1600", "1600–1999", 1600, 1999),
    ("2000", "2000+", 2000, None),
]
BAND_SPEEDS = ["blitz", "rapid", "classical"]
MIN_BAND_GAMES = 200  # a band with fewer games at the position is shown as "too few games"
MIN_SCORE_GAMES = 50  # a move needs this many games in a band before its score is shown
MAX_ROWS = 8


def rating_bands(fen: str, book: Book | None = None) -> dict:
    """Move shares and White's score per rating band at ``fen``."""
    source = ("Lichess opening explorer: rated blitz, rapid and classical games; "
              "a game counts for a band by the players' average rating.")
    if not LICHESS_API_TOKEN:
        return {"available": False, "source": source,
                "reason": "Rating-band numbers come from the Lichess opening explorer, which needs an API token. "
                          "Add LICHESS_API_TOKEN to backend/.env (a free personal token from "
                          "lichess.org/account/oauth/token) and restart the backend."}
    board = chess.Board(fen)
    per_band = []
    for _bid, _label, lo, hi in BANDS:
        out = stats_svc.lichess_stats("lichess", fen, BAND_SPEEDS, lo, hi, MIN_SCORE_GAMES)
        if not out.get("available"):
            return {"available": False, "source": source, "reason": out.get("reason")}
        per_band.append(out)
    totals = [b["total"] for b in per_band]
    by_move: dict[str, dict] = {}
    for i, out in enumerate(per_band):
        for m in out.get("moves", []):
            row = by_move.setdefault(m["uci"], {"uci": m["uci"], "san": m["san"], "cells": [None] * len(BANDS)})
            if totals[i] < MIN_BAND_GAMES or not m["total"]:
                continue
            score = None
            if m["total"] >= MIN_SCORE_GAMES:
                score = round(100 * (m["white"] + 0.5 * m["draws"]) / m["total"])
            row["cells"][i] = {"share": round(100 * m["total"] / totals[i], 1), "games": m["total"],
                               "white_score": score}
    rows = sorted(by_move.values(), key=lambda r: -sum(c["share"] for c in r["cells"] if c))
    rows = [r for r in rows if any(c and c["share"] >= 1.5 for c in r["cells"])][:MAX_ROWS]
    for r in rows:
        r["in_course"] = False
        r["course_answer"] = []
        if book is not None:
            r["in_course"] = r["uci"] in book.theirs.get(board.epd(), {}) or r["uci"] in book.mine.get(board.epd(), {})
            after = board.copy()
            after.push(chess.Move.from_uci(r["uci"]))
            r["course_answer"] = book.answer_after(after)
    return {
        "available": True,
        "source": source,
        "fen": fen,
        "turn": "white" if board.turn == chess.WHITE else "black",
        "bands": [{"id": bid, "label": label, "games": totals[i], "enough": totals[i] >= MIN_BAND_GAMES}
                  for i, (bid, label, _lo, _hi) in enumerate(BANDS)],
        "moves": rows,
    }


# ------------------------------------------------------------------- mistakes
MISTAKE_LOSS_CP = 80  # a move is listed when Stockfish rates it this much worse than best
POPULAR_SHARE = 5.0  # % of games under 2000 for a non-book move to be checked
MAX_POSITIONS = 6
MAX_MISTAKES = 8
TIME_BUDGET = 40.0  # seconds of engine work per request; the rest is cached for next time
_mistake_cache: "OrderedDict[tuple, dict]" = OrderedDict()
_mistake_lock = threading.Lock()


def _line_to(c: Course, before_fen: str) -> list[str] | None:
    """UCI moves from the start that reach ``before_fen`` in one of the lessons."""
    for ls in c.lessons:
        ucis = list(ls.get("ucis") or [])
        if not ucis:
            continue
        for i, m in enumerate(ls["moves"]):
            if m["before_fen"] == before_fen:
                return ucis[: ls["pre_ply"] + i]
    return None


def _measure(db: Session, ucis: list[str], engine_path: str) -> dict | None:
    f = coach_svc.facts(db, ucis, engine_path)
    eng = f["engine"]
    mover_white = f["mover"] == "white"
    ev = eng.get("eval_after") or {}
    allows_mate = ev.get("mate") is not None and ((ev["mate"] < 0) if mover_white else (ev["mate"] > 0))
    loss = eng.get("loss_cp")
    if not allows_mate and (loss is None or loss < MISTAKE_LOSS_CP):
        return None
    return {
        "moves": f["moves"],
        "ply": f["ply"],
        "san": f["san"],
        "uci": f["uci"],
        "loss_pawns": round(loss / 100, 1) if loss is not None else None,
        "allows_mate": allows_mate,
        "mate_in": abs(ev["mate"]) if allows_mate else None,
        "best": eng.get("best_before"),
        "refutation": (eng.get("candidates_after") or [{}])[0].get("pv", [])[:4],
        "fen_before": f["fen_before"],
        "depth": eng.get("depth"),
    }


def mistakes(db: Session, c: Course, engine_path: str) -> dict:
    key = (c.slug, bool(LICHESS_API_TOKEN))
    with _mistake_lock:
        hit = _mistake_cache.get(key)
        if hit and hit.get("complete"):
            return hit
    started = time.monotonic()
    items: list[dict] = []
    complete = True
    seen: set[tuple[str, str]] = set()
    engine_error = None

    def run(ucis: list[str], extra: dict) -> None:
        nonlocal complete, engine_error
        if time.monotonic() - started > TIME_BUDGET:
            complete = False
            return
        try:
            m = _measure(db, ucis, engine_path)
        except (EngineBusyError, StockfishError) as e:
            complete, engine_error = False, str(e) or e.__class__.__name__
            return
        except ValueError:
            return
        if m:
            items.append({**m, **extra})

    # 1. Mistakes the course itself warns about.
    for ls in c.lessons:
        ucis = list(ls.get("ucis") or [])
        for i, mv in enumerate(ls["moves"]):
            for w in mv.get("wrong", []):
                k = (mv["before_fen"], w["uci"])
                if k in seen:
                    continue
                seen.add(k)
                run(ucis[: ls["pre_ply"] + i] + [w["uci"]], {"why": w["why"], "source": "course", "share": None})

    # 2. Popular non-book moves in the learner's early course positions.
    book = Book(c)
    lichess_note = None
    if LICHESS_API_TOKEN:
        positions: list[tuple[int, str]] = []
        for ls in c.lessons:
            for mv in ls["moves"]:
                if mv["by"] == "user" and mv["ply"] <= 14:
                    positions.append((mv["ply"], mv["before_fen"]))
        for _ply, fen in sorted(set(positions))[:MAX_POSITIONS]:
            out = stats_svc.lichess_stats("lichess", fen, BAND_SPEEDS, None, 1999, 10)
            if not out.get("available"):
                lichess_note = out.get("reason")
                break
            total = out.get("total") or 0
            if total < MIN_BAND_GAMES:
                continue
            epd = chess.Board(fen).epd()
            for m in out.get("moves", []):
                share = round(100 * m["total"] / total, 1)
                if share < POPULAR_SHARE or m["uci"] in book.mine.get(epd, {}) or (fen, m["uci"]) in seen:
                    continue
                seen.add((fen, m["uci"]))
                line = _line_to(c, fen)
                if line is not None:
                    run(line + [m["uci"]], {"why": None, "source": "lichess", "share": share, "games": total})
    else:
        lichess_note = "Add a Lichess API token to also check the moves players under 2000 really choose here."

    items.sort(key=lambda x: (not x["allows_mate"], -(x["loss_pawns"] or 0) * (1 + (x["share"] or 0) / 10)))
    out = {
        "items": items[:MAX_MISTAKES],
        "complete": complete,
        "engine_error": engine_error,
        "lichess_note": lichess_note,
        "source": "Stockfish, depth 14: loss is measured against the engine's best move in the same position.",
    }
    with _mistake_lock:
        _mistake_cache[key] = out
        while len(_mistake_cache) > 128:
            _mistake_cache.popitem(last=False)
    return out


# ------------------------------------------------------------------- my games
SCAN_PLIES = 40
MAX_SCAN = 1500
_games_cache: dict[tuple, dict] = {}
_games_lock = threading.Lock()


def _move_label(ply: int, san: str) -> str:
    n = (ply + 1) // 2
    return f"{n}.{san}" if ply % 2 == 1 else f"{n}...{san}"


def my_games(db: Session, user_id: int, c: Course) -> dict:
    stamp = db.query(func.count(Game.id), func.max(Game.id)).filter(personal_condition(user_id)).one()
    key = (user_id, c.slug, tuple(stamp))
    with _games_lock:
        if key in _games_cache:
            return _games_cache[key]
    book = Book(c)
    rows = (
        db.query(Game.id, Game.pgn, Game.played_at, Game.opponent, Game.user_result, Game.platform)
        .filter(personal_condition(user_id), Game.user_color == c.side)
        .order_by(Game.played_at.desc().nullslast(), Game.id.desc())
        .limit(MAX_SCAN)
        .all()
    )
    games: list[dict] = []
    you_left: Counter = Counter()
    you_left_info: dict[tuple, dict] = {}
    they_left: Counter = Counter()
    they_left_info: dict[tuple, dict] = {}
    for row in rows:
        try:
            pg = chess.pgn.read_game(io.StringIO(row.pgn or ""))
        except Exception:
            continue
        if pg is None or pg.board().fen() != chess.STARTING_FEN:
            continue
        moves = list(pg.mainline_moves())[:SCAN_PLIES]
        sans: list[str] = []
        probe = chess.Board()
        try:
            for mv in moves:
                sans.append(probe.san(mv))
                probe.push(mv)
        except (ValueError, AssertionError):
            continue
        board = chess.Board()
        reached = None
        for i, mv in enumerate(moves):
            if board.epd() == book.root_epd:
                reached = i
                break
            board.push(mv)
        else:
            if board.epd() == book.root_epd:
                reached = len(moves)
        if reached is None:
            continue
        outcome, at_ply, played, expected = "end", reached, None, []
        for i in range(reached, len(moves)):
            mv = moves[i]
            epd = board.epd()
            if board.turn == book.side:
                options = book.mine.get(epd)
                if not options:
                    break  # the course has nothing further here
                if mv.uci() not in options:
                    outcome, at_ply, played, expected = "you", i + 1, board.san(mv), list(options.values())
                    k = (epd, mv.uci())
                    you_left[k] += 1
                    you_left_info.setdefault(k, {"ply": i + 1, "played": played, "expected": expected,
                                                 "moves": sans[:i], "game_id": row.id})
                    break
            else:
                covered = book.theirs.get(epd)
                if covered and mv.uci() not in covered:
                    outcome, at_ply, played = "they", i + 1, board.san(mv)
                    k = (epd, mv.uci())
                    they_left[k] += 1
                    they_left_info.setdefault(k, {"ply": i + 1, "played": played,
                                                  "covered": list(covered.values()),
                                                  "moves": sans[:i], "game_id": row.id})
                    break
                if not covered:
                    break
            board.push(mv)
            at_ply = i + 1
        games.append({
            "id": row.id,
            "played_at": row.played_at.isoformat() if row.played_at else None,
            "opponent": row.opponent,
            "platform": row.platform,
            "result": row.user_result,
            "outcome": outcome,
            "ply": at_ply,
            "label": _move_label(at_ply, played) if played else None,
            "expected": expected,
        })
    n = len(games)
    res = Counter(g["result"] for g in games)
    scored = res["win"] + res["draw"] + res["loss"]
    out = {
        "games": n,
        "wins": res["win"], "draws": res["draw"], "losses": res["loss"],
        "score_pct": round(100 * (res["win"] + 0.5 * res["draw"]) / scored) if scored else None,
        "avg_book_plies": round(sum(g["ply"] for g in games) / n, 1) if n else None,
        "you_left": [
            {**you_left_info[k], "label": _move_label(you_left_info[k]["ply"], you_left_info[k]["played"]), "count": cnt}
            for k, cnt in you_left.most_common(5)
        ],
        "they_left": [
            {**they_left_info[k], "label": _move_label(they_left_info[k]["ply"], they_left_info[k]["played"]), "count": cnt}
            for k, cnt in they_left.most_common(5)
        ],
        "recent": games[:10],
        "side": c.side,
    }
    with _games_lock:
        if len(_games_cache) > 256:
            _games_cache.clear()
        _games_cache[key] = out
    return out


# ---------------------------------------------------------------------- plans
def plans(c: Course) -> list[dict]:
    """One entry per lesson: the opponent's choice it answers and its plan."""
    out = []
    for ls in c.lessons:
        if ls["id"] == "introduction" and len(c.lessons) > 1:
            continue
        first_opp = next((m for m in ls["moves"] if m["by"] == "opponent"), None)
        out.append({
            "lesson_id": ls["id"],
            "title": ls["title"],
            "against": _move_label(first_opp["ply"], first_opp["san"]) if first_opp else None,
            "summary": ls.get("summary") or "",
            "points": list(ls.get("strategic") or [])[:3],
            "watch_out": list(ls.get("mistakes") or [])[:2],
            "source": ls.get("source"),
        })
    return out
