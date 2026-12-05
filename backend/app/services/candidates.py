"""MultiPV candidate analysis for single positions (Detailed Summary Modules 3+5).

Every candidate, evaluation and PV comes from real Stockfish output — nothing
is invented or hardcoded. Results are cached per (fen, depth, multipv) in the
position_analyses table so the explorer and re-builds never recompute.

Uses the shared engine_slots discipline: an interactive evaluation takes a
slot with a bounded timeout (EngineBusyError -> 503 at the route) and never
holds one while queued behind a full-game analysis.

Live analysis channels: the analysis board sends a `channel` id. Each request
on a channel supersedes the previous one, which then stops wherever it is
(queued for the slot, or mid-search between Stockfish `info` lines) and raises
SearchSuperseded instead of finishing. With one engine slot, this keeps a
burst of board moves from queueing a search per intermediate position: only
the latest position ever gets the engine.
"""

import hashlib
import threading
from collections import OrderedDict
from typing import Callable

import chess
import chess.engine
from sqlalchemy.orm import Session

from app.core.config import ANALYSIS_MAX_DEPTH, STOCKFISH_PATH
from app.models.analysis import PositionAnalysis
from app.services import stockfish
from app.services.engine_slots import slots

# How many PV moves to keep per candidate (SAN, from the position itself).
PV_PLY = 6

# Terminal and near-terminal evals reuse the analysis pipeline's convention.
MATE_CP = 100_000


class SearchSuperseded(Exception):
    """A newer request on the same live-analysis channel replaced this one."""


class _Channels:
    """Latest request generation per live-analysis channel (bounded LRU)."""

    MAX = 2000

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._gen: OrderedDict[str, int] = OrderedDict()

    def claim(self, channel: str) -> int:
        with self._lock:
            gen = self._gen.pop(channel, 0) + 1
            self._gen[channel] = gen
            while len(self._gen) > self.MAX:
                self._gen.popitem(last=False)
            return gen

    def is_current(self, channel: str, gen: int) -> bool:
        with self._lock:
            return self._gen.get(channel) == gen


CHANNELS = _Channels()


def cache_key(fen: str, depth: int, multipv: int) -> str:
    return hashlib.sha256(f"{fen}|{depth}|{multipv}".encode()).hexdigest()


def parse_board(fen: str) -> chess.Board:
    """Validate a FEN strictly enough for engine use. Raises ValueError."""
    try:
        board = chess.Board(fen)
    except ValueError as e:
        raise ValueError(f"Invalid FEN: {e}") from e
    if board.is_game_over():
        # Engine has nothing to say about a finished position; callers surface
        # the result instead (kept separate from real evaluations).
        return board
    return board


def _candidate_entry(board: chess.Board, info: dict, rank: int) -> dict:
    pv = info.get("pv") or []
    score = info["score"].pov(chess.WHITE)
    san = None
    if pv:
        try:
            san = board.san(pv[0])
        except (ValueError, chess.InvalidMoveError):
            san = None
    # Replay the PV for readable SANs (legality can break mid-line in
    # fuzzy engine variants; keep whatever prefix replayed cleanly).
    probe = board.copy()
    pv_sans: list[str] = []
    for m in pv[:PV_PLY]:
        try:
            pv_sans.append(probe.san(m))
            probe.push(m)
        except (ValueError, chess.InvalidMoveError, chess.AmbiguousError):
            break
    mate = score.mate() if score.is_mate() else None
    cp = None if mate is not None else score.score()
    return {
        "rank": rank,
        "uci": pv[0].uci() if pv else None,
        "san": san,
        "cp": cp,
        "mate": mate,
        "pv_sans": pv_sans,
    }


def _game_over_payload(board: chess.Board, depth: int, multipv: int) -> dict:
    over = {
        "fen": board.fen(),
        "depth": depth,
        "multipv": multipv,
        "candidates": [],
        "game_over": True,
        "result_note": (
            "Checkmate" if board.is_checkmate()
            else "Stalemate — draw" if board.is_stalemate()
            else f"Game over: {board.result()}"
        ),
    }
    if board.is_checkmate():
        # White delivered mate iff the loser was the side to move.
        white_wins = board.turn == chess.BLACK
        over["evaluation"] = {"cp": None, "mate": 0,
                              "side": "white" if white_wins else "black"}
    else:
        over["evaluation"] = None
    return over


def _search_cancellable(board: chess.Board, depth: int, multipv: int, engine_path: str,
                        cancelled: Callable[[], bool]) -> list[dict]:
    """MultiPV search that stops (raising SearchSuperseded) once `cancelled()`."""
    if not slots.acquire_unless(cancelled):
        raise SearchSuperseded()
    try:
        engine = stockfish.popen_engine(engine_path)
        try:
            with engine.analysis(board, chess.engine.Limit(depth=depth), multipv=multipv) as an:
                for _info in an:
                    if cancelled():
                        an.stop()
                        raise SearchSuperseded()
                return [dict(i) for i in an.multipv if i.get("score") is not None]
        finally:
            try:
                engine.quit()
            except chess.engine.EngineError:
                pass
    finally:
        slots.release()


def run_engine(fen: str, depth: int, multipv: int, engine_path: str = STOCKFISH_PATH,
               cancelled: Callable[[], bool] | None = None) -> dict:
    """One Stockfish MultiPV pass over a position. Raises on engine failures
    (and SearchSuperseded when `cancelled` turns true before it finishes)."""
    depth = max(1, min(ANALYSIS_MAX_DEPTH, depth))
    multipv = max(1, min(5, multipv))
    board = parse_board(fen)
    if board.is_game_over():
        return _game_over_payload(board, depth, multipv)

    if cancelled is not None:
        infos = _search_cancellable(board, depth, multipv, engine_path, cancelled)
    else:
        with slots.slot():
            engine = stockfish.popen_engine(engine_path)
            try:
                infos = engine.analyse(board, chess.engine.Limit(depth=depth), multipv=multipv)
            finally:
                try:
                    engine.quit()
                except chess.engine.EngineError:
                    pass
    if isinstance(infos, dict):  # terminal-ish positions come back as one info
        infos = [infos]
    candidates = [_candidate_entry(board, info, i + 1) for i, info in enumerate(infos)]
    top = candidates[0] if candidates else None
    return {
        "fen": board.fen(),
        "depth": depth,
        "multipv": multipv,
        "candidates": candidates,
        "game_over": False,
        "result_note": None,
        "evaluation": None if top is None else {"cp": top["cp"], "mate": top["mate"]},
    }


def evaluate_position(db: Session, fen: str, depth: int, multipv: int,
                      engine_path: str = STOCKFISH_PATH, channel: str | None = None) -> dict:
    """Cache-first position evaluation. Adds `cached` to the engine payload.

    With `channel`, this request supersedes any earlier one on that channel
    (see module doc); a superseded search raises SearchSuperseded and is
    never cached.
    """
    gen = CHANNELS.claim(channel) if channel else None
    key = cache_key(fen, depth, multipv)
    row = db.query(PositionAnalysis).filter(PositionAnalysis.cache_key == key).first()
    if row is not None:
        return {**row.result, "cached": True}
    if channel and gen is not None:
        result = run_engine(fen, depth, multipv, engine_path,
                            cancelled=lambda: not CHANNELS.is_current(channel, gen))
    else:
        result = run_engine(fen, depth, multipv, engine_path)
    if db is not None:
        db.add(PositionAnalysis(cache_key=key, fen=result["fen"],
                                depth=result["depth"], multipv=result["multipv"],
                                result=result))
        db.commit()
    return {**result, "cached": False}
