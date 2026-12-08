"""US-005: Stockfish analysis over saved games (async: 202 pending -> poll)."""

import logging
import queue
import threading
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.config import ANALYSIS_DEFAULT_DEPTH, ANALYSIS_MAX_DEPTH, STOCKFISH_PATH
from app.db.base import SessionLocal, get_db
from app.models.analysis import GameAnalysis, MoveAnalysis, MoveExplanation
from app.models.game import Game
from app.models.user import User
from app.schemas.analysis import (
    AnalysisOut,
    AnalysisStatusOut,
    GameSummaryOut,
    MoveAnalysisOut,
    MoveExplanationOut,
)
from app.services import classification, engine, review_coach, stockfish

router = APIRouter(prefix="/api", tags=["analysis"])

logger = logging.getLogger("chesslens.analysis")

# Game analyses run on ONE dedicated worker thread fed by an in-memory queue:
# - one Stockfish at a time (each is ~250 MB; see services/engine_slots), so
#   "analyze every game" queues instead of OOM-killing the container;
# - a queued job holds no DB connection and no threadpool thread. (FastAPI
#   BackgroundTasks keep the request's DB session open until the task ends,
#   so 15+ queued games exhausted the pool and broke every other request.)
# The queue is lost on restart; reset_interrupted_analyses() covers that.
_jobs: "queue.Queue[tuple[int, str, int, str | None]]" = queue.Queue()
_worker: threading.Thread | None = None
_worker_lock = threading.Lock()


INTERRUPTED_ERROR = "Analysis was interrupted because the server restarted. Click Retry."


def reset_interrupted_analyses() -> int:
    """Startup hook: 'pending' rows left by a crash/redeploy can never finish
    (the in-memory queue is gone), so mark them failed so the UI offers Retry
    instead of spinning forever."""
    with SessionLocal() as db:
        n = (
            db.query(GameAnalysis)
            .filter(GameAnalysis.status == "pending")
            .update(
                {"status": "failed", "error": INTERRUPTED_ERROR, "progress_stage": "failed"},
                synchronize_session=False,
            )
        )
        db.commit()
    return n


def _status_of(a: GameAnalysis) -> AnalysisStatusOut:
    return AnalysisStatusOut(
        status=a.status,
        engine_name=a.engine_name,
        engine_version=a.engine_version,
        depth=a.depth,
        blunder_count=a.blunder_count,
        mistake_count=a.mistake_count,
        inaccuracy_count=a.inaccuracy_count,
        error=a.error,
        completed_at=a.completed_at,
        version=a.version or 1,
        progress_stage=a.progress_stage or "queued",
        progress_ply=a.progress_ply or 0,
        total_plies=a.total_plies or 0,
        method=a.method,
        engine_settings=a.engine_settings,
    )


def _set_progress(analysis_id: int, stage: str, ply: int | None = None, total: int | None = None) -> None:
    """Publish live progress in a short-lived session (worker thread safe)."""
    with SessionLocal() as db:
        values: dict = {"progress_stage": stage}
        if ply is not None:
            values["progress_ply"] = ply
        if total is not None:
            values["total_plies"] = total
        db.query(GameAnalysis).filter(GameAnalysis.id == analysis_id).update(
            values, synchronize_session=False
        )
        db.commit()


def _get_game(game_id: int, user_id: int, db: Session) -> Game:
    game = db.query(Game).filter(Game.id == game_id, Game.user_id == user_id).first()
    if game is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Game not found.")
    return game


def _save_analysis(analysis_id: int, result: dict | None = None, error: str | None = None) -> None:
    """Write the outcome in one short-lived session (runs in a worker thread)."""
    with SessionLocal() as db:
        analysis = db.get(GameAnalysis, analysis_id)
        if analysis is None:
            return
        if error is not None or result is None:
            analysis.status = "failed"
            analysis.error = error or "Analysis failed."
            analysis.progress_stage = "failed"
            db.commit()
            return
        analysis.progress_stage = "saving"
        db.commit()
        # SQLite FK cascades are not enabled, so cached explanations must be
        # removed explicitly: they belong to the OLD analysis version.
        old_ids = [
            row.id
            for row in db.query(MoveAnalysis.id).filter(MoveAnalysis.analysis_id == analysis.id)
        ]
        if old_ids:
            db.query(MoveExplanation).filter(MoveExplanation.move_analysis_id.in_(old_ids)).delete(
                synchronize_session=False
            )
        db.query(MoveAnalysis).filter(MoveAnalysis.analysis_id == analysis.id).delete()
        for m in result["moves"]:
            db.add(MoveAnalysis(game_id=analysis.game_id, analysis_id=analysis.id, **m))
        counts = result["counts"]
        analysis.status = "done"
        analysis.error = None
        analysis.engine_version = result.get("engine_version")
        analysis.method = result.get("method")
        analysis.engine_settings = result.get("settings")
        analysis.blunder_count = counts.get("BLUNDER", 0)
        analysis.mistake_count = counts.get("MISTAKE", 0)
        analysis.inaccuracy_count = counts.get("INACCURACY", 0)
        analysis.completed_at = datetime.now(timezone.utc)
        analysis.progress_stage = "done"
        analysis.progress_ply = analysis.total_plies = len(result["moves"])
        db.commit()


def _process(
    analysis_id: int, pgn: str, depth: int, user_color: str | None,
    ratings: tuple[int | None, int | None] = (None, None),
) -> None:
    def on_progress(done: int, total: int) -> None:
        # `total` counts positions (plies + 1); the UI wants "move X of Y".
        plies = max(0, total - 1)
        _set_progress(analysis_id, "analyzing", ply=min(done + 1, plies), total=plies)

    _set_progress(analysis_id, "loading_pgn", ply=0)
    try:
        _set_progress(analysis_id, "initializing")
        result = engine.analyze_game(
            pgn, depth, user_color, STOCKFISH_PATH, progress=on_progress, ratings=ratings,
        )
    except stockfish.StockfishError as e:
        # Binary missing (StockfishNotFoundError) or engine failed to start
        # (StockfishStartError): the resolver's message already tells the user
        # what to install and where to configure it.
        _save_analysis(analysis_id, error=str(e))
        return
    except (OSError, FileNotFoundError) as e:
        _save_analysis(
            analysis_id,
            error=f"Stockfish could not be executed at '{STOCKFISH_PATH}': {e}. "
            "Point STOCKFISH_PATH in backend/.env to a Stockfish 16+ binary "
            "and restart the backend.",
        )
        return
    except Exception as e:  # noqa: BLE001 - surfaced as failed status
        _save_analysis(analysis_id, error=f"Analysis failed: {e}")
        return
    _save_analysis(analysis_id, result=result)


def _worker_loop() -> None:
    while True:
        job = _jobs.get()
        try:
            _process(*job)
        except Exception:  # noqa: BLE001 - never let one job kill the worker
            logger.exception("Analysis job %s crashed", job[0])
        finally:
            _jobs.task_done()


def _enqueue(
    analysis_id: int, pgn: str, depth: int, user_color: str | None,
    ratings: tuple[int | None, int | None] = (None, None),
) -> None:
    global _worker
    with _worker_lock:
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_worker_loop, name="analysis-worker", daemon=True)
            _worker.start()
    _jobs.put((analysis_id, pgn, depth, user_color, ratings))


@router.post("/games/{game_id}/analyze", response_model=AnalysisOut, status_code=202)
def analyze(
    game_id: int,
    depth: int = Query(default=ANALYSIS_DEFAULT_DEPTH, ge=1, le=ANALYSIS_MAX_DEPTH),
    force: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> AnalysisOut:
    game = _get_game(game_id, user.id, db)
    existing = db.query(GameAnalysis).filter(GameAnalysis.game_id == game.id).first()
    if existing and existing.status == "pending":
        # Already queued/running: a second click (even Re-analyze) must not
        # queue the same game twice. AnalysisOut (moves defaults to []) matches
        # what the review UI types this response as.
        return AnalysisOut(**_status_of(existing).model_dump())
    if (
        existing and existing.status == "done" and existing.depth == depth and not force
        and existing.method == classification.METHOD
    ):
        # First analyze on an already-analyzed game: serve the stored result.
        # Re-analyze sends force=true and ALWAYS gets a fresh Stockfish run.
        # A result from an older classification method is re-run once.
        return AnalysisOut(**_status_of(existing).model_dump())
    if existing is None:
        existing = GameAnalysis(game_id=game.id, user_id=user.id, depth=depth)
        db.add(existing)
    else:
        existing.status = "pending"
        existing.error = None
        existing.depth = depth
        existing.blunder_count = existing.mistake_count = existing.inaccuracy_count = 0
        existing.completed_at = None
        # New version invalidates every version-keyed cache (AI summary) and
        # lets the frontend discard stale responses from the previous run.
        existing.version = (existing.version or 1) + 1
        existing.progress_stage = "queued"
        existing.progress_ply = 0
        existing.total_plies = 0
    db.commit()
    db.refresh(existing)
    _enqueue(existing.id, game.pgn, depth, game.user_color, (game.white_rating, game.black_rating))
    return AnalysisOut(**_status_of(existing).model_dump())


@router.get("/games/{game_id}/analysis", response_model=AnalysisOut)
def get_analysis(
    game_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)
) -> AnalysisOut:
    game = _get_game(game_id, user.id, db)
    analysis = db.query(GameAnalysis).filter(GameAnalysis.game_id == game.id).first()
    if analysis is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No analysis yet.")
    out = AnalysisOut(**_status_of(analysis).model_dump())
    if analysis.status == "done":
        moves = (
            db.query(MoveAnalysis)
            .filter(MoveAnalysis.analysis_id == analysis.id)
            .order_by(MoveAnalysis.ply)
            .all()
        )
        out.moves = [MoveAnalysisOut.model_validate(m) for m in moves]
    return out


@router.get("/games/{game_id}/moves/{ply}/explanation", response_model=MoveExplanationOut)
def get_explanation(
    game_id: int,
    ply: int,
    refresh: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> MoveExplanationOut:
    """AI coach explanation for one analyzed move (LLM for important moves,
    grounded rules text otherwise). `refresh=true` is the Retry button: it
    bypasses the cache and calls the provider again after a failure."""
    game = _get_game(game_id, user.id, db)
    analysis = db.query(GameAnalysis).filter(GameAnalysis.game_id == game.id).first()
    if analysis is None or analysis.status != "done":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No completed analysis yet. Analyze this game first.",
        )
    move = (
        db.query(MoveAnalysis)
        .filter(MoveAnalysis.analysis_id == analysis.id, MoveAnalysis.ply == ply)
        .first()
    )
    if move is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Move not found.")
    # Game Review explains EVERY move (both sides), not just the user's own.
    data = review_coach.get_explanation(db, game, move, refresh=refresh)
    return MoveExplanationOut(
        ply=move.ply, played_san=move.played_san, classification=move.classification,
        best_san=move.best_san, pv_sans=move.pv_sans, **data,
    )


@router.get("/games/{game_id}/summary", response_model=GameSummaryOut)
def get_summary(
    game_id: int,
    refresh: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> GameSummaryOut:
    """AI post-game summary grounded in the stored analysis (cached per
    analysis version; re-analysis invalidates it automatically)."""
    game = _get_game(game_id, user.id, db)
    analysis = db.query(GameAnalysis).filter(GameAnalysis.game_id == game.id).first()
    if analysis is None or analysis.status != "done":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No completed analysis yet. Analyze this game first.",
        )
    moves = (
        db.query(MoveAnalysis)
        .filter(MoveAnalysis.analysis_id == analysis.id)
        .order_by(MoveAnalysis.ply)
        .all()
    )
    data = review_coach.get_summary(db, game, analysis, moves, refresh=refresh)
    return GameSummaryOut(game_id=game.id, analysis_version=analysis.version, **data)
