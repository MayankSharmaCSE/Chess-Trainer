"""Request bodies for the Opening Explorer API (responses are plain dicts)."""

from typing import Literal

from pydantic import BaseModel, Field


class IdentifyIn(BaseModel):
    moves: list[str] | None = None  # UCI or SAN, from the start position
    pgn: str | None = None


class EngineMoveIn(BaseModel):
    fen: str
    level: int = Field(default=8, ge=1, le=20)


class RepertoireIn(BaseModel):
    opening_id: int
    color: Literal["white", "black"]
    folder: str | None = Field(default=None, max_length=64)
    notes: str | None = Field(default=None, max_length=5000)
    favorite: bool = False


class RepertoireUpdateIn(BaseModel):
    folder: str | None = Field(default=None, max_length=64)
    notes: str | None = Field(default=None, max_length=5000)
    favorite: bool | None = None
    color: Literal["white", "black"] | None = None


class PracticeStartIn(BaseModel):
    opening_id: int
    color: Literal["white", "black"]


class PracticeMoveIn(BaseModel):
    uci: str = Field(min_length=4, max_length=5)


class DrillStartIn(BaseModel):
    mode: Literal["practice", "arena", "streak"]
    # Practice only: restrict to one lesson (None = learned lessons, else all).
    lesson_id: str | None = Field(default=None, max_length=128)


class DrillAnswerIn(BaseModel):
    uci: str = Field(min_length=4, max_length=5)
