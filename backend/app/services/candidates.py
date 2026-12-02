"""MultiPV candidate analysis for single positions (Detailed Summary Modules 3+5).

Every candidate, evaluation and PV comes from real Stockfish output — nothing
is invented or hardcoded. Results are cached per (fen, depth, multipv) in the
position_analyses table so the explorer and re-builds never recompute.

Uses the shared engine_slots discipline: an interactive evaluation takes a
slot with a bounded timeout (EngineBusyError -> 503 at the route) and never
holds one while queued behind a full-game analysis.
"""

import hashlib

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


def run_engine(fen: str, depth: int, multipv: int, engine_path: str = STOCKFISH_PATH) -> dict:
    """One Stockfish MultiPV pass over a position. Raises on engine failures."""
    depth = max(1, min(ANALYSIS_MAX_DEPTH, depth))
    multipv = max(1, min(5, multipv))
    board = parse_board(fen)
    if board.is_game_over():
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
                      engine_path: str = STOCKFISH_PATH) -> dict:
    """Cache-first position evaluation. Adds `cached` to the engine payload."""
    key = cache_key(fen, depth, multipv)
    row = db.query(PositionAnalysis).filter(PositionAnalysis.cache_key == key).first()
    if row is not None:
        return {**row.result, "cached": True}
    result = run_engine(fen, depth, multipv, engine_path)
    if db is not None:
        db.add(PositionAnalysis(cache_key=key, fen=result["fen"],
                                depth=result["depth"], multipv=result["multipv"],
                                result=result))
        db.commit()
    return {**result, "cached": False}
