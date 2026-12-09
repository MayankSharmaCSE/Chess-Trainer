"""Opening statistics from real game data only.

Two sources, kept separate from opening identification:

* ``mine``    the user's own synced games in this database.
* ``lichess`` / ``masters``  the Lichess opening explorer API
              (https://explorer.lichess.ovh). Lichess requires an API token for
              it; without ``LICHESS_API_TOKEN`` the source reports itself as
              unavailable instead of returning anything made up.
"""

from __future__ import annotations

import io
import logging
import threading
import time
from dataclasses import dataclass

import chess
import chess.pgn
import httpx

from app.core.config import LICHESS_API_TOKEN
from app.db.base import SessionLocal
from app.services.ownership import personal_condition
from app.models.game import Game

logger = logging.getLogger(__name__)

SPEEDS = ["bullet", "blitz", "rapid", "classical", "daily"]
OPENING_PLIES = 30  # positions indexed per game
MAX_GAMES = 3000
LICHESS_RATINGS = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500]
EXPLORER_URL = "https://explorer.lichess.ovh"
_LICHESS_TTL = 600.0


def speed_of(platform: str | None, time_control: str | None) -> str | None:
    """Classify a stored time control into Lichess-style speed buckets."""
    if not time_control:
        return None
    tc = time_control.strip()
    low = tc.lower()
    if low in ("ultrabullet", "bullet"):
        return "bullet"
    if low in ("blitz", "rapid", "classical"):
        return low
    if low in ("correspondence", "daily") or "/" in tc:
        return "daily"
    try:
        base_s, _, inc_s = tc.partition("+")
        base, inc = float(base_s), float(inc_s or 0)
    except ValueError:
        return None
    if platform == "bot":  # bot games store minutes+increment
        base *= 60
    est = base + 40 * inc
    if est < 180:
        return "bullet"
    if est < 480:
        return "blitz"
    if est < 1500:
        return "rapid"
    return "classical"


@dataclass
class _GameInfo:
    result: str  # "white" | "black" | "draw"
    rating: float | None  # average of both players
    speed: str | None
    user_color: str | None


class _PersonalIndex:
    def __init__(self) -> None:
        self.games: list[_GameInfo] = []
        # epd -> list of (game index, next move uci or None, next move san or None)
        self.positions: dict[str, list[tuple[int, str | None, str | None]]] = {}


_personal_cache: dict[int, tuple[tuple, _PersonalIndex]] = {}
_personal_lock = threading.Lock()


def _result_of(game: Game, headers: chess.pgn.Headers) -> str | None:
    r = headers.get("Result")
    if r == "1-0":
        return "white"
    if r == "0-1":
        return "black"
    if r == "1/2-1/2":
        return "draw"
    if game.user_result and game.user_color:
        if game.user_result == "draw":
            return "draw"
        won = game.user_result == "win"
        return game.user_color if won else ("black" if game.user_color == "white" else "white")
    return None


def _build_personal(user_id: int) -> _PersonalIndex:
    idx = _PersonalIndex()
    with SessionLocal() as db:
        rows = (
            db.query(Game.id, Game.platform, Game.pgn, Game.time_control, Game.white_rating,
                     Game.black_rating, Game.user_color, Game.user_result)
            .filter(personal_condition(user_id))
            .order_by(Game.played_at.desc().nullslast(), Game.id.desc())
            .limit(MAX_GAMES)
            .all()
        )
    for row in rows:
        try:
            pg = chess.pgn.read_game(io.StringIO(row.pgn or ""))
        except Exception:  # malformed PGN: skip the game, never guess
            continue
        if pg is None:
            continue
        result = _result_of(row, pg.headers)
        if result is None:
            continue
        ratings = [r for r in (row.white_rating, row.black_rating) if r]
        gi = len(idx.games)
        idx.games.append(_GameInfo(
            result=result,
            rating=sum(ratings) / len(ratings) if ratings else None,
            speed=speed_of(row.platform, row.time_control),
            user_color=row.user_color,
        ))
        board = pg.board()
        if board.fen() != chess.STARTING_FEN:
            continue  # custom start positions are not openings
        moves = list(pg.mainline_moves())[:OPENING_PLIES]
        for mv in moves:
            idx.positions.setdefault(board.epd(), []).append((gi, mv.uci(), board.san(mv)))
            board.push(mv)
        idx.positions.setdefault(board.epd(), []).append((gi, None, None))
    return idx


def _personal_index(user_id: int) -> _PersonalIndex:
    with SessionLocal() as db:
        from sqlalchemy import func

        stamp = (
            db.query(func.count(Game.id), func.max(Game.id))
            .filter(personal_condition(user_id))
            .one()
        )
    key = tuple(stamp)
    with _personal_lock:
        hit = _personal_cache.get(user_id)
        if hit and hit[0] == key:
            return hit[1]
    built = _build_personal(user_id)
    with _personal_lock:
        _personal_cache[user_id] = (key, built)
    return built


def _summary(white: int, draws: int, black: int) -> dict:
    total = white + draws + black
    pct = (lambda n: round(100.0 * n / total, 1)) if total else (lambda n: None)
    return {"total": total, "white": white, "draws": draws, "black": black,
            "white_pct": pct(white), "draw_pct": pct(draws), "black_pct": pct(black)}


def _with_highlights(out: dict, white_to_move: bool, min_games: int) -> dict:
    moves = out["moves"]
    out["most_popular"] = moves[0]["san"] if moves else None
    best, best_score = None, -1.0
    for m in moves:
        if m["total"] < min_games:
            continue
        score = ((m["white"] if white_to_move else m["black"]) + 0.5 * m["draws"]) / m["total"]
        if score > best_score:
            best, best_score = m, score
    out["most_successful"] = best["san"] if best else None
    out["most_successful_score"] = round(100 * best_score, 1) if best else None
    out["min_games_for_success"] = min_games
    return out


def personal_stats(user_id: int, fen: str, color: str | None, speeds: list[str] | None,
                   rating_min: int | None, rating_max: int | None, min_games: int) -> dict:
    board = chess.Board(fen)
    idx = _personal_index(user_id)
    entries = idx.positions.get(board.epd(), [])
    counts = {"white": 0, "draw": 0, "black": 0}
    user_score = {"win": 0, "draw": 0, "loss": 0}
    ratings: list[float] = []
    per_move: dict[str, dict] = {}
    seen: set[int] = set()
    for gi, uci, san in entries:
        g = idx.games[gi]
        if color in ("white", "black") and g.user_color != color:
            continue
        if speeds and g.speed not in speeds:
            continue
        if rating_min is not None and (g.rating is None or g.rating < rating_min):
            continue
        if rating_max is not None and (g.rating is None or g.rating > rating_max):
            continue
        if gi in seen:  # a game can pass through the same position twice
            continue
        seen.add(gi)
        counts[g.result] += 1
        if g.rating is not None:
            ratings.append(g.rating)
        if g.user_color in ("white", "black"):
            if g.result == "draw":
                user_score["draw"] += 1
            else:
                user_score["win" if g.result == g.user_color else "loss"] += 1
        if uci is not None:
            m = per_move.setdefault(uci, {"uci": uci, "san": san, "white": 0, "draws": 0, "black": 0,
                                          "_ratings": []})
            m["white" if g.result == "white" else "draws" if g.result == "draw" else "black"] += 1
            if g.rating is not None:
                m["_ratings"].append(g.rating)
    moves = []
    for m in per_move.values():
        r = m.pop("_ratings")
        s = _summary(m["white"], m["draws"], m["black"])
        moves.append({**m, **s, "avg_rating": round(sum(r) / len(r)) if r else None})
    moves.sort(key=lambda m: -m["total"])
    out = {
        "source": "mine",
        "source_label": "Your synced games",
        "available": True,
        **_summary(counts["white"], counts["draw"], counts["black"]),
        "avg_rating": round(sum(ratings) / len(ratings)) if ratings else None,
        "moves": moves,
        "user_score": user_score,
        "games_indexed": len(idx.games),
    }
    return _with_highlights(out, board.turn == chess.WHITE, min_games)


_lichess_cache: dict[str, tuple[float, dict]] = {}


def _lichess_ratings(rmin: int | None, rmax: int | None) -> list[int]:
    lo = rmin if rmin is not None else 0
    hi = rmax if rmax is not None else 4000
    buckets = [b for i, b in enumerate(LICHESS_RATINGS)
               if b <= hi and (LICHESS_RATINGS[i + 1] if i + 1 < len(LICHESS_RATINGS) else 4000) > lo]
    return buckets or LICHESS_RATINGS


def lichess_stats(db_name: str, fen: str, speeds: list[str] | None, rating_min: int | None,
                  rating_max: int | None, min_games: int) -> dict:
    label = "Lichess masters database" if db_name == "masters" else "Lichess.org games"
    if not LICHESS_API_TOKEN:
        return {
            "source": db_name, "source_label": label, "available": False,
            "reason": "Lichess requires an API token for its opening explorer. Add LICHESS_API_TOKEN "
                      "(a personal token from lichess.org/account/oauth/token) to backend/.env and restart the backend.",
        }
    params: dict[str, str] = {"fen": fen, "moves": "15", "topGames": "0", "recentGames": "0"}
    if db_name == "lichess":
        params["variant"] = "standard"
        lichess_speeds = [s if s != "daily" else "correspondence" for s in (speeds or [])]
        if lichess_speeds:
            params["speeds"] = ",".join(lichess_speeds)
        params["ratings"] = ",".join(str(r) for r in _lichess_ratings(rating_min, rating_max))
    key = db_name + "?" + "&".join(f"{k}={v}" for k, v in sorted(params.items()))
    now = time.monotonic()
    hit = _lichess_cache.get(key)
    if hit and now - hit[0] < _LICHESS_TTL:
        data = hit[1]
    else:
        try:
            resp = httpx.get(f"{EXPLORER_URL}/{db_name}", params=params, timeout=8.0,
                             headers={"Authorization": f"Bearer {LICHESS_API_TOKEN}"})
        except httpx.HTTPError as e:
            return {"source": db_name, "source_label": label, "available": False,
                    "reason": f"Could not reach the Lichess explorer ({e.__class__.__name__})."}
        if resp.status_code != 200:
            reason = ("Lichess rejected the API token." if resp.status_code in (401, 403)
                      else "Lichess rate limit reached; try again in a minute." if resp.status_code == 429
                      else f"Lichess explorer answered HTTP {resp.status_code}.")
            return {"source": db_name, "source_label": label, "available": False, "reason": reason}
        data = resp.json()
        _lichess_cache[key] = (now, data)
    moves = []
    weighted, weight = 0.0, 0
    for m in data.get("moves", []):
        s = _summary(m.get("white", 0), m.get("draws", 0), m.get("black", 0))
        avg = m.get("averageRating")
        if avg and s["total"]:
            weighted += avg * s["total"]
            weight += s["total"]
        moves.append({"uci": m.get("uci"), "san": m.get("san"), **s, "avg_rating": avg})
    out = {
        "source": db_name, "source_label": label, "available": True,
        **_summary(data.get("white", 0), data.get("draws", 0), data.get("black", 0)),
        "avg_rating": round(weighted / weight) if weight else None,
        "moves": moves,
    }
    return _with_highlights(out, chess.Board(fen).turn == chess.WHITE, min_games)
