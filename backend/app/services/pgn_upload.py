"""Manual PGN uploads — a temporary analysis workflow, separate from My Games.

An uploaded game is parsed and validated here. When the user picks one to
analyse it is stored as a ``games`` row with ``platform="upload"`` and no
account link, only so the existing Stockfish review, classifications,
evaluation graph and AI coaching (all keyed by game id) work unchanged.
The ownership rules in services/ownership.py keep these rows out of the
game library, sync counts and every personal statistic, and they expire
after UPLOAD_TTL (deleted together with their analysis).
"""

from __future__ import annotations

import hashlib
import io
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import chess
import chess.pgn
from sqlalchemy.orm import Session

from app.models.analysis import (
    DetailedSummary,
    GameAnalysis,
    GameSummary,
    MoveAnalysis,
    MoveExplanation,
)
from app.models.game import Game
from app.models.training import TrainingAttempt, TrainingDrill
from app.services.ownership import UPLOAD_PLATFORM

MAX_PGN_BYTES = 2_000_000
MAX_GAMES_PER_FILE = 200
UPLOAD_TTL = timedelta(days=7)


class PgnError(ValueError):
    """The PGN text cannot be used (empty, too large, or no valid game)."""


@dataclass
class ParsedGame:
    index: int
    white: str | None
    black: str | None
    white_elo: int | None
    black_elo: int | None
    result: str | None
    event: str | None
    date: str | None
    eco: str | None
    opening: str | None
    time_control: str | None
    move_count: int
    valid: bool
    error: str | None
    pgn: str  # this game alone, re-exported cleanly


def _header(h: chess.pgn.Headers, key: str) -> str | None:
    v = (h.get(key) or "").strip()
    return None if not v or v in {"?", "-", "????.??.??"} else v


def _elo(h: chess.pgn.Headers, key: str) -> int | None:
    try:
        return int(h.get(key, ""))
    except ValueError:
        return None


def parse_pgn(text: str) -> list[ParsedGame]:
    """Split a PGN file into games and validate each one.

    A game is valid when it parses without illegal moves and has at least
    one move (or a custom start position that python-chess accepts).
    """
    if len(text.encode("utf-8", errors="ignore")) > MAX_PGN_BYTES:
        raise PgnError("PGN file is too large (max 2 MB).")
    if not text.strip():
        raise PgnError("The PGN file is empty.")
    stream = io.StringIO(text)
    out: list[ParsedGame] = []
    while len(out) < MAX_GAMES_PER_FILE:
        try:
            game = chess.pgn.read_game(stream)
        except Exception as e:  # pragma: no cover - python-chess is lenient
            raise PgnError(f"Could not read the PGN: {e}") from e
        if game is None:
            break
        h = game.headers
        moves = list(game.mainline_moves())
        error = None
        if game.errors:
            error = f"Illegal or unreadable move: {game.errors[0]}"
        elif not moves:
            error = "This game has no moves."
        exporter = chess.pgn.StringExporter(headers=True, variations=False, comments=False)
        out.append(
            ParsedGame(
                index=len(out),
                white=_header(h, "White"),
                black=_header(h, "Black"),
                white_elo=_elo(h, "WhiteElo"),
                black_elo=_elo(h, "BlackElo"),
                result=_header(h, "Result"),
                event=_header(h, "Event"),
                date=_header(h, "UTCDate") or _header(h, "Date"),
                eco=_header(h, "ECO"),
                opening=_header(h, "Opening"),
                time_control=_header(h, "TimeControl"),
                move_count=(len(moves) + 1) // 2,
                valid=error is None,
                error=error,
                pgn=game.accept(exporter) if error is None else "",
            )
        )
    if not out or not any(g.valid for g in out):
        detail = f" ({out[0].error})" if len(out) == 1 and out[0].error else ""
        raise PgnError(f"No valid chess games were found in this file{detail}. Is it a PGN?")
    return out


def _played_at(date: str | None) -> datetime | None:
    if not date:
        return None
    try:
        return datetime.strptime(date, "%Y.%m.%d").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _user_result(result: str | None, color: str) -> str | None:
    if result == "1/2-1/2":
        return "draw"
    if result in ("1-0", "0-1"):
        won = (result == "1-0") == (color == "white")
        return "win" if won else "loss"
    return None


def store_upload(db: Session, user_id: int, game: ParsedGame, perspective: str) -> Game:
    """Create (or reuse) the temporary analysis row for one uploaded game.

    The same game uploaded again by the same user reuses its row (and any
    finished analysis); its expiry restarts.
    """
    digest = hashlib.sha256(game.pgn.encode("utf-8")).hexdigest()[:40]
    external_id = f"upload:{digest}"
    opponent = game.black if perspective == "white" else game.white
    row = (
        db.query(Game)
        .filter(Game.user_id == user_id, Game.platform == UPLOAD_PLATFORM, Game.external_id == external_id)
        .first()
    )
    now = datetime.now(timezone.utc)
    if row is None:
        row = Game(
            user_id=user_id,
            account_id=None,  # never linked to a connected account
            platform=UPLOAD_PLATFORM,
            external_id=external_id,
            url=None,
            pgn=game.pgn,
            white_username=game.white,
            black_username=game.black,
            white_rating=game.white_elo,
            black_rating=game.black_elo,
            user_color=perspective,
            user_result=_user_result(game.result, perspective),
            opponent=opponent,
            time_control=game.time_control,
            rated=None,
            opening_eco=game.eco,
            opening_name=game.opening,
            played_at=_played_at(game.date),
        )
        db.add(row)
    elif row.user_color != perspective:
        # Perspective changed: the stored review marks the other side's moves,
        # so drop it and let the user re-run the analysis.
        delete_games(db, [row.id], keep_games=True)
        row.user_color = perspective
        row.opponent = opponent
        row.user_result = _user_result(game.result, perspective)
    row.created_at = now  # restart the expiry clock
    db.commit()
    db.refresh(row)
    return row


def delete_games(db: Session, game_ids: list[int], keep_games: bool = False) -> None:
    """Delete games with everything derived from them (SQLite does not
    enforce the FK cascades, so this is explicit)."""
    if not game_ids:
        return
    drill_ids = [d for (d,) in db.query(TrainingDrill.id).filter(TrainingDrill.game_id.in_(game_ids))]
    if drill_ids:
        db.query(TrainingAttempt).filter(TrainingAttempt.drill_id.in_(drill_ids)).delete(synchronize_session=False)
        db.query(TrainingDrill).filter(TrainingDrill.id.in_(drill_ids)).delete(synchronize_session=False)
    for model in (MoveExplanation, MoveAnalysis, GameSummary, DetailedSummary, GameAnalysis):
        db.query(model).filter(model.game_id.in_(game_ids)).delete(synchronize_session=False)
    if not keep_games:
        db.query(Game).filter(Game.id.in_(game_ids)).delete(synchronize_session=False)
    db.flush()


def purge_expired(db: Session, now: datetime | None = None) -> int:
    """Delete uploads older than UPLOAD_TTL (all users). Returns the count."""
    cutoff = (now or datetime.now(timezone.utc)) - UPLOAD_TTL
    ids = [
        gid
        for (gid,) in db.query(Game.id).filter(
            Game.platform == UPLOAD_PLATFORM, Game.created_at < cutoff
        )
    ]
    delete_games(db, ids)
    db.commit()
    return len(ids)
