"""Detailed Summary API: async build (202 -> poll) + live position evaluation.

The build runs on its own worker thread/queue (same pattern as
routes_analysis): it holds no request session, and every Stockfish pass goes
through engine_slots so it never stacks processes on top of a game analysis.

Experimental/explorer positions only READ the engine cache — games,
move_analyses and the original PGN are never modified here.
"""

import logging
import queue
import threading
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

import chess
import chess.engine

from app.api.deps import get_current_user
from app.core.config import STOCKFISH_PATH
from app.db.base import SessionLocal, get_db
from app.models.analysis import DetailedSummary, GameAnalysis
from app.models.game import Game
from app.models.user import User
from app.schemas.detailed import (
    DetailedOut,
    PositionEvalIn,
    PositionEvalOut,
    PositionExplainIn,
    PositionExplainOut,
)
from app.services import candidates, detailed, position_coach
from app.services.engine_slots import EngineBusyError
from app.services.stockfish import StockfishError

router = APIRouter(prefix="/api", tags=["detailed"])

logger = logging.getLogger("chesslens.detailed")

_jobs: "queue.Queue[int]" = queue.Queue()
_worker: threading.Thread | None = None
_worker_lock = threading.Lock()

INTERRUPTED_ERROR = (
    "The detailed summary build was interrupted (server restarted). "
    "Generate it again — finished steps are reused, nothing restarts from zero."
)


def reset_interrupted_detailed() -> int:
    """Startup hook: queued/running builds die with the in-memory queue."""
    with SessionLocal() as db:
        n = (
            db.query(DetailedSummary)
            .filter(DetailedSummary.status.in_(["pending", "building"]))
            .update(
                {"status": "failed", "error": INTERRUPTED_ERROR, "progress_stage": "failed"},
                synchronize_session=False,
            )
        )
        db.commit()
    return n


def _out(row: DetailedSummary) -> DetailedOut:
    return DetailedOut(
        game_id=row.game_id,
        analysis_version=row.analysis_version,
        status=row.status,
        progress_stage=row.progress_stage or "queued",
        progress_ply=row.progress_ply or 0,
        total_plies=row.total_plies or 0,
        error=row.error,
        data=row.data,
        created_at=row.created_at,
        completed_at=row.completed_at,
    )


def _process(detailed_id: int) -> None:
    with SessionLocal() as db:
        row = db.get(DetailedSummary, detailed_id)
        if row is None:
            return
        game = db.get(Game, row.game_id)
        analysis = (
            db.query(GameAnalysis).filter(GameAnalysis.game_id == row.game_id).first()
            if game
            else None
        )
        if game is None or analysis is None or analysis.status != "done":
            row.status = "failed"
            row.error = "The underlying Stockfish analysis is missing or was re-run."
            row.progress_stage = "failed"
            db.commit()
            return

        def on_progress(stage: str, ply: int, total: int) -> None:
            row.progress_stage = stage
            row.progress_ply = ply
            row.total_plies = total
            db.commit()

        row.status = "building"
        row.error = None
        on_progress("preparing", 0, 0)
        try:
            data = detailed.build(db, game, analysis, row, on_progress)
        except (ValueError, StockfishError, EngineBusyError, OSError) as e:
            row.status = "failed"
            row.error = str(e)
            row.progress_stage = "failed"
            db.commit()
            logger.warning("Detailed build %s failed: %s", detailed_id, e)
            return
        except Exception as e:  # noqa: BLE001 - surfaced as failed status
            row.status = "failed"
            row.error = f"Detailed build failed: {e}"
            row.progress_stage = "failed"
            db.commit()
            logger.exception("Detailed build %s crashed", detailed_id)
            return
        row.data = data
        complete = bool((data.get("meta") or {}).get("complete", True))
        row.status = "done" if complete else "partial"
        row.error = None if complete else "Some candidate positions could not be computed (engine issues); the rest is complete."
        row.progress_stage = "done"
        row.completed_at = datetime.now(timezone.utc)
        db.commit()


def _worker_loop() -> None:
    while True:
        job = _jobs.get()
        try:
            _process(job)
        except Exception:  # noqa: BLE001 - never let one job kill the worker
            logger.exception("Detailed job %s crashed", job)
        finally:
            _jobs.task_done()


def _enqueue(detailed_id: int) -> None:
    global _worker
    with _worker_lock:
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_worker_loop, name="detailed-worker", daemon=True)
            _worker.start()
    _jobs.put(detailed_id)


def _get_game(game_id: int, user_id: int, db: Session) -> Game:
    game = db.query(Game).filter(Game.id == game_id, Game.user_id == user_id).first()
    if game is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Game not found.")
    return game


@router.post("/games/{game_id}/detailed", response_model=DetailedOut, status_code=202)
def start_detailed(
    game_id: int,
    force: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> DetailedOut:
    """Queue (or resume) the Detailed Summary build for one analyzed game.

    The game already belongs to exactly one connected account, so the
    selected account determines which game — and only that game's data — is
    used. Partial/failed builds resume where they stopped; `force=true`
    rebuilds everything from the current analysis version.
    """
    game = _get_game(game_id, user.id, db)
    analysis = db.query(GameAnalysis).filter(GameAnalysis.game_id == game.id).first()
    if analysis is None or analysis.status != "done":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Run the Stockfish analysis first — the detailed summary builds on it.",
        )
    row = db.query(DetailedSummary).filter(DetailedSummary.game_id == game.id).first()
    if row is not None and row.status in ("pending", "building"):
        return _out(row)  # dedupe double clicks while a build runs
    if (
        row is not None
        and not force
        and row.analysis_version == analysis.version
        and row.status == "done"
    ):
        return _out(row)
    if row is None:
        row = DetailedSummary(game_id=game.id, user_id=user.id)
        db.add(row)
    stale_version = row.analysis_version != analysis.version
    # partial/failed keep their resumable data; only a stale version (or an
    # explicit force) invalidates the stored steps.
    if force or stale_version:
        row.data = None
    row.analysis_version = analysis.version
    row.status = "pending"
    row.progress_stage = "queued"
    row.progress_ply = 0
    row.total_plies = 0
    row.error = None
    row.completed_at = None
    db.commit()
    db.refresh(row)
    _enqueue(row.id)
    return _out(row)


@router.get("/games/{game_id}/detailed", response_model=DetailedOut)
def get_detailed(
    game_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> DetailedOut:
    game = _get_game(game_id, user.id, db)
    row = db.query(DetailedSummary).filter(DetailedSummary.game_id == game.id).first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No detailed summary yet.")
    return _out(row)


@router.post("/engine/evaluate", response_model=PositionEvalOut)
def evaluate_position_route(
    body: PositionEvalIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PositionEvalOut:
    """Live MultiPV evaluation of ANY legal position (variation explorer).

    Real Stockfish output only, cached by (fen, depth, multipv). Never writes
    to games, analyses or explanations — experiments cannot damage the record.
    """
    try:
        chess.Board(body.fen)  # reject malformed FENs before touching the engine
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Invalid FEN: {e}") from e
    channel = f"{user.id}:{body.channel}" if body.channel else None
    try:
        res = candidates.evaluate_position(db, body.fen, body.depth, body.multipv, STOCKFISH_PATH,
                                           channel=channel)
    except candidates.SearchSuperseded as e:
        # The board moved on; the client discards this response anyway.
        raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                            detail="Superseded by a newer position.") from e
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    except (StockfishError, EngineBusyError, OSError, chess.engine.EngineError) as e:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Stockfish could not evaluate this position: {e}",
        ) from e
    return PositionEvalOut(**res)


@router.post("/engine/explain", response_model=PositionExplainOut)
def explain_position_route(
    body: PositionExplainIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PositionExplainOut:
    """On-demand grounded AI explanation of the position currently on the board.

    Same engine cache as /engine/evaluate; the prose is cached on the same
    PositionAnalysis row, so revisiting a position never re-spends LLM calls.
    LLM failures degrade to engine-cited rules text; engine failures are 503.
    """
    try:
        chess.Board(body.fen)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Invalid FEN: {e}") from e
    try:
        res = position_coach.explain_position(db, body.fen, body.depth, body.multipv, STOCKFISH_PATH)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    except (StockfishError, EngineBusyError, OSError, chess.engine.EngineError) as e:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Stockfish could not analyze this position: {e}",
        ) from e
    return PositionExplainOut(**res)
