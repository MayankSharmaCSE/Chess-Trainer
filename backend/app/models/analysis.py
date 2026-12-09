from datetime import datetime, timezone

from sqlalchemy import JSON, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class GameAnalysis(Base):
    """One Stockfish run over a game (US-005). Engine version/config recorded."""

    __tablename__ = "game_analyses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    game_id: Mapped[int] = mapped_column(
        ForeignKey("games.id", ondelete="CASCADE"), unique=True, index=True
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    engine_name: Mapped[str] = mapped_column(String(64), default="Stockfish")
    engine_version: Mapped[str | None] = mapped_column(String(64), nullable=True)
    depth: Mapped[int] = mapped_column(Integer, default=15)
    status: Mapped[str] = mapped_column(String(16), default="pending")  # pending|done|failed
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    blunder_count: Mapped[int] = mapped_column(Integer, default=0)
    mistake_count: Mapped[int] = mapped_column(Integer, default=0)
    inaccuracy_count: Mapped[int] = mapped_column(Integer, default=0)
    # Bumped on every fresh run so caches (explanations, AI summary) and the
    # frontend can tell which analysis version a result belongs to.
    version: Mapped[int] = mapped_column(Integer, default=1)
    # Live progress for the review UI: queued | loading_pgn | initializing |
    # analyzing | saving | done | failed, plus "move X of Y" counters.
    progress_stage: Mapped[str] = mapped_column(String(16), default="queued")
    progress_ply: Mapped[int] = mapped_column(Integer, default=0)
    total_plies: Mapped[int] = mapped_column(Integer, default=0)
    # Classification/accuracy method that produced the rows (services/classification
    # METHOD) and the exact engine settings, so results are reproducible and an
    # older-method analysis can be recognised and refreshed.
    method: Mapped[str | None] = mapped_column(String(16), nullable=True)
    engine_settings: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class MoveAnalysis(Base):
    """Per-ply engine verdict. Evals are White-POV (cp, or mate in moves)."""

    __tablename__ = "move_analyses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    game_id: Mapped[int] = mapped_column(
        ForeignKey("games.id", ondelete="CASCADE"), index=True
    )
    analysis_id: Mapped[int] = mapped_column(
        ForeignKey("game_analyses.id", ondelete="CASCADE"), index=True
    )
    ply: Mapped[int] = mapped_column(Integer)  # 1 = White's first move
    played_san: Mapped[str] = mapped_column(String(16))
    played_uci: Mapped[str] = mapped_column(String(16))
    best_san: Mapped[str | None] = mapped_column(String(16), nullable=True)
    best_uci: Mapped[str | None] = mapped_column(String(16), nullable=True)
    pv_sans: Mapped[list | None] = mapped_column(JSON, nullable=True)
    eval_before_cp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    mate_before: Mapped[int | None] = mapped_column(Integer, nullable=True)
    eval_after_cp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    mate_after: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Mover-POV loss on the clamped +/-1000 scale (0 when the engine move was played).
    cp_loss: Mapped[int] = mapped_column(Integer, default=0)
    # Mover-POV expected points lost (0..1): what the classification is based on.
    ep_loss: Mapped[float | None] = mapped_column(Float, nullable=True)
    depth: Mapped[int | None] = mapped_column(Integer, nullable=True)  # depth reached for the position before
    phase: Mapped[str | None] = mapped_column(String(16), nullable=True)  # Opening | Middlegame | Endgame
    classification: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Brilliant detector checklist (services/brilliant.py) for moves that offered material.
    brilliant: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    is_user_move: Mapped[bool] = mapped_column(default=False)


class MoveExplanation(Base):
    """Cached rule-based explanation for one analyzed user move (US-008).

    Keyed 1:1 to MoveAnalysis; cascade-deleted when a game is re-analyzed.
    `source` is "rules-v1" today, reserving room for an LLM pass later that
    must still cite the same Stockfish evidence.
    """

    __tablename__ = "move_explanations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    move_analysis_id: Mapped[int] = mapped_column(
        ForeignKey("move_analyses.id", ondelete="CASCADE"), unique=True, index=True
    )
    game_id: Mapped[int] = mapped_column(
        ForeignKey("games.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    ply: Mapped[int] = mapped_column(Integer)
    explanation: Mapped[str] = mapped_column(Text)
    source: Mapped[str] = mapped_column(String(16), default="rules-v1")
    # SHA-256 of the full engine context + prompt version: a cached explanation
    # is only served while every input it was generated from is unchanged.
    context_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    prompt_version: Mapped[int] = mapped_column(Integer, default=1)
    # Structured coach sections (what went wrong / better move / lesson / ...).
    coach: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class GameSummary(Base):
    """Cached AI game summary, keyed to one analysis version of a game."""

    __tablename__ = "game_summaries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    game_id: Mapped[int] = mapped_column(
        ForeignKey("games.id", ondelete="CASCADE"), unique=True, index=True
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    analysis_version: Mapped[int] = mapped_column(Integer, default=1)
    source: Mapped[str] = mapped_column(String(16), default="rules-v1")
    sections: Mapped[dict] = mapped_column(JSON)
    # Server-computed highlights (worst moves, critical moment) — never LLM-generated.
    highlights: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class PositionAnalysis(Base):
    """MultiPV engine output cached for ONE position (Detailed Summary candidates
    and the variation explorer share this cache).

    Keyed by fen+depth+multipv so identical positions are never recomputed.
    Only ever written from real Stockfish output; nothing user-owned, so it
    survives game deletion and never touches original analysis rows.
    """

    __tablename__ = "position_analyses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    cache_key: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    fen: Mapped[str] = mapped_column(String(96), index=True)
    depth: Mapped[int] = mapped_column(Integer)
    multipv: Mapped[int] = mapped_column(Integer)
    result: Mapped[dict] = mapped_column(JSON)
    # Grounded per-position AI explanation (position_coach), cached alongside
    # the engine result so board navigation never re-spends LLM calls.
    coaching: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class DetailedSummary(Base):
    """Async 'Detailed Summary' build for one analysis version of a game.

    data holds {overview, moves[], critical[], meta} built from stored engine
    rows + cached LLM explanations + cached MultiPV candidates. Progress is
    persisted between steps so an interrupted build resumes where it stopped.
    """

    __tablename__ = "game_detaileds"
    __table_args__ = (UniqueConstraint("game_id", name="uq_game_detailed"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    game_id: Mapped[int] = mapped_column(
        ForeignKey("games.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    analysis_version: Mapped[int] = mapped_column(Integer, default=1)
    # pending | building | done | partial | failed
    status: Mapped[str] = mapped_column(String(16), default="pending")
    progress_stage: Mapped[str] = mapped_column(String(24), default="queued")
    progress_ply: Mapped[int] = mapped_column(Integer, default=0)
    total_plies: Mapped[int] = mapped_column(Integer, default=0)
    data: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
