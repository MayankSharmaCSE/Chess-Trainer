from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import ONE_ACCOUNT_PER_PLATFORM_INDEX, Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class ConnectedAccount(Base):
    """A Chess.com / Lichess username linked to a ChessLens user (US-001).

    No passwords or OAuth tokens: public APIs only need the username.

    One application user has at most ONE account per platform:
    UNIQUE(user_id, platform). The external username is deliberately NOT
    unique: any number of users may connect the same Chess.com or Lichess
    username (each gets their own row and their own copy of the games).
    Existing databases get this index from db.base.enforce_one_account_per_platform.
    """

    __tablename__ = "connected_accounts"
    __table_args__ = (
        Index(ONE_ACCOUNT_PER_PLATFORM_INDEX, "user_id", "platform", unique=True),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    platform: Mapped[str] = mapped_column(String(16))  # "chesscom" | "lichess"
    platform_username: Mapped[str] = mapped_column(String(64))  # canonical case from platform
    platform_username_norm: Mapped[str] = mapped_column(String(64))  # lowercased for matching
    status: Mapped[str] = mapped_column(String(16), default="connected")
    game_count: Mapped[int] = mapped_column(Integer, default=0)
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_synced_played_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
