"""Game library helpers: time-control class, move count, and per-game review
numbers read from analyses that ALREADY exist (nothing is analysed here).
"""

from __future__ import annotations

import re
from collections import defaultdict
from typing import Sequence

from sqlalchemy.orm import Session

from app.models.analysis import GameAnalysis, MoveAnalysis
from app.models.game import Game
from app.services import accuracy

TIME_CLASSES = ("bullet", "blitz", "rapid", "classical", "daily")


def time_class(tc: str | None) -> str | None:
    """Bullet / blitz / rapid / classical / daily from a time-control string.

    Chess.com: "600", "180+2", "1/86400" (daily). Lichess: "300+0", or the
    speed name when there is no clock. Uses the Lichess estimate
    base + 40 * increment: < 3 min bullet, < 8 blitz, < 25 rapid, else classical.
    """
    if not tc:
        return None
    t = tc.strip().lower()
    if "/" in t or t in ("correspondence", "daily", "-"):
        return "daily"
    if t in TIME_CLASSES:
        return t
    if t == "ultrabullet":
        return "bullet"
    m = re.fullmatch(r"(\d+)(?:\+(\d+))?", t)
    if not m:
        return None
    est = int(m.group(1)) + 40 * int(m.group(2) or 0)
    if est < 180:
        return "bullet"
    if est < 480:
        return "blitz"
    if est < 1500:
        return "rapid"
    return "classical"


_COMMENT = re.compile(r"\{[^}]*\}|;[^\n]*")
_MOVE_NO = re.compile(r"(?<![\w.])(\d+)\.(?!\d)")


def move_count(pgn: str | None) -> int | None:
    """Full moves in the game: the last move number in the movetext."""
    if not pgn:
        return None
    body = "\n".join(line for line in pgn.splitlines() if not line.lstrip().startswith("["))
    body = _COMMENT.sub(" ", body)
    while "(" in body:  # drop (nested) variations
        nxt = re.sub(r"\([^()]*\)", " ", body)
        if nxt == body:
            break
        body = nxt
    nums = [int(n) for n in _MOVE_NO.findall(body)]
    return max(nums) if nums else None


def review_numbers(db: Session, games: Sequence[Game]) -> dict[int, dict]:
    """For each game with a finished analysis: the user's accuracy (the same
    Lichess-model maths as the review page) and their blunder/mistake/
    inaccuracy counts. Two queries for the whole page."""
    ids = [g.id for g in games]
    if not ids:
        return {}
    analyses = db.query(GameAnalysis).filter(GameAnalysis.game_id.in_(ids)).all()
    out: dict[int, dict] = {a.game_id: {"analysis_status": a.status} for a in analyses}
    done = {a.id: a.game_id for a in analyses if a.status == "done"}
    if not done:
        return out
    rows: dict[int, list[MoveAnalysis]] = defaultdict(list)
    for m in db.query(MoveAnalysis).filter(MoveAnalysis.analysis_id.in_(list(done))):
        rows[done[m.analysis_id]].append(m)
    colors = {g.id: g.user_color for g in games}
    for game_id, moves in rows.items():
        color = colors.get(game_id)
        if color not in ("white", "black"):
            continue
        white = color == "white"
        mine = [s for s in accuracy.score_stored_moves(moves) if s.white == white]
        counts = {"BLUNDER": 0, "MISTAKE": 0, "INACCURACY": 0, "MISS": 0}
        for m in moves:
            if (m.ply % 2 == 1) == white and m.classification in counts:
                counts[m.classification] += 1
        out[game_id].update(
            accuracy=accuracy.aggregate(mine),
            blunders=counts["BLUNDER"],
            mistakes=counts["MISTAKE"] + counts["MISS"],
            inaccuracies=counts["INACCURACY"],
        )
    return out
