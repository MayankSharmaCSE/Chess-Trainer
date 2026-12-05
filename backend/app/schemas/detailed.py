from datetime import datetime

from pydantic import BaseModel, Field


class PositionEvalIn(BaseModel):
    """Live MultiPV request for the variation explorer (never mutates game data)."""

    fen: str = Field(min_length=20, max_length=120)
    depth: int = Field(default=12, ge=1, le=24)
    multipv: int = Field(default=3, ge=1, le=5)
    # Live-analysis channel (one per open analysis board): a newer request on
    # the same channel cancels the older one's search. Optional.
    channel: str | None = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class CandidateOut(BaseModel):
    rank: int
    uci: str | None
    san: str | None
    cp: int | None
    mate: int | None
    pv_sans: list[str] = []


class PositionEvalOut(BaseModel):
    fen: str
    depth: int
    multipv: int
    cached: bool
    game_over: bool = False
    result_note: str | None = None
    evaluation: dict | None = None
    candidates: list[CandidateOut] = []


class PositionExplainIn(BaseModel):
    """On-demand grounded AI explanation for one board position (workspace)."""

    fen: str = Field(min_length=20, max_length=120)
    depth: int = Field(default=12, ge=1, le=24)
    multipv: int = Field(default=3, ge=1, le=5)


class PositionExplainOut(BaseModel):
    cached: bool
    source: str  # "llm" | "rules-v1"
    importance: str = ""
    best_move: str = ""
    alternatives: str = ""
    threats: str = ""
    plan: str = ""
    opponent_reply: str = ""


class DetailedOut(BaseModel):
    game_id: int
    analysis_version: int
    status: str  # pending | building | done | partial | failed
    progress_stage: str = "queued"
    progress_ply: int = 0
    total_plies: int = 0
    error: str | None = None
    # {overview, moves[], critical[], meta} — None until the first steps finish.
    # PARTIAL while status is pending/building (or after an interrupted build):
    # only finished sections are present (e.g. {moves, meta} with
    # meta.complete=False, no overview/critical). Clients must validate each
    # section before reading it; `meta.complete` marks a finished payload.
    data: dict | None = None
    created_at: datetime | None = None
    completed_at: datetime | None = None
