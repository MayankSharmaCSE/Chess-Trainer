from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(30), unique=True, index=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    hashed_password: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    password_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Bumped on password reset. Every session token carries the version it was
    # issued under; a mismatch means "signed out". NULL (older rows) == 0.
    session_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Profile picture as a small data URL (the client resizes it to 256px
    # before upload). NULL = initials avatar.
    avatar_data: Mapped[str | None] = mapped_column(Text, nullable=True)

    @property
    def avatar_url(self) -> str | None:
        return self.avatar_data


class PasswordResetToken(Base):
    """One-time password reset link. Only the SHA-256 of the token is stored,
    so a database leak can't be used to reset anyone's password."""

    __tablename__ = "password_reset_tokens"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Set once the email actually went out. Failed sends never count toward
    # the hourly rate limit (they'd lock the user out for an hour).
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
