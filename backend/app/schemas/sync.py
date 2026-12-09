from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

Platform = Literal["chesscom", "lichess"]


class ConnectIn(BaseModel):
    """Connect the AUTHENTICATED user's account; the user id always comes from
    the token, never from the request body."""

    platform: Platform
    username: str = Field(min_length=2, max_length=64)
    # True: swap out the account already connected on this platform (if any).
    replace: bool = False


class AccountOut(BaseModel):
    id: int
    platform: str
    username: str
    status: str
    game_count: int
    last_synced_at: datetime | None
    created_at: datetime

    model_config = {"from_attributes": True}


class SyncOut(BaseModel):
    imported: int
    skipped: int
    total: int
    last_synced_at: datetime | None
    # Additive sync-status fields (older clients ignore them).
    status: str = "synced"  # synced | up_to_date | no_games | failed
    failed: int = 0  # platform items without a usable PGN / external id
    relinked: int = 0  # legacy/orphaned games re-attached to this account
    rejected: int = 0  # fetched games the connected username did not play (never stored)


class GameSummaryOut(BaseModel):
    id: int
    platform: str
    account_id: int | None = None
    url: str | None
    white_username: str | None
    black_username: str | None
    white_rating: int | None
    black_rating: int | None
    user_color: str | None
    user_result: str | None
    opponent: str | None
    time_control: str | None
    rated: bool | None
    opening_name: str | None
    played_at: datetime | None
    # Library extras (computed; nothing is analysed to produce them).
    time_class: str | None = None          # bullet | blitz | rapid | classical | daily
    move_count: int | None = None          # full moves
    analysis_status: str | None = None     # None (never analysed) | pending | done | failed
    accuracy: float | None = None          # the user's accuracy, when analysed
    blunders: int | None = None            # the user's own moves only
    mistakes: int | None = None            # includes Misses
    inaccuracies: int | None = None

    model_config = {"from_attributes": True}


class GamesPage(BaseModel):
    games: list[GameSummaryOut]
    total: int
    # Distinct opening names in the current account/platform scope (filter options).
    openings: list[str] = []


class GameDetailOut(GameSummaryOut):
    pgn: str
