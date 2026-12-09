"""Who owns a game — the single source of truth for "My Games".

A ChessLens user's game library is exactly the synced games that

  * belong to that user (``Game.user_id``),
  * are linked to one of that user's *currently connected* accounts on the
    same platform (``Game.account_id`` -> live ``ConnectedAccount``), and
  * were actually played by that account's username (white or black).

Everything else the ``games`` table may hold for the user is excluded:
games kept after a disconnect (``account_id`` NULL), games of a previously
linked username, bot-arena mirrors and manual PGN uploads. Nothing here
deletes rows — exclusion is a query rule, so a reconnect restores the
games (and their analysis) of that username.

Personal statistics (weaknesses, training drills, progress, opening stats)
use the library plus the user's own bot-arena games; manual PGN uploads
never count anywhere.
"""

from sqlalchemy import and_, exists, func, or_
from sqlalchemy.orm import Query, Session

from app.models.account import ConnectedAccount
from app.models.game import Game

SYNC_PLATFORMS = ("chesscom", "lichess")
BOT_PLATFORM = "bot"
UPLOAD_PLATFORM = "upload"


def plays_in(item: dict, username: str | None) -> bool:
    """True when ``username`` is white or black in a normalized platform game."""
    norm = (username or "").strip().lower()
    if not norm:
        return False
    return norm in {
        (item.get("white_username") or "").lower(),
        (item.get("black_username") or "").lower(),
    }


def _owned_by_live_account(user_id: int):
    """SQL condition: the game is linked to a live account of ``user_id`` whose
    username actually played it."""
    return exists().where(
        and_(
            ConnectedAccount.id == Game.account_id,
            ConnectedAccount.user_id == user_id,
            ConnectedAccount.platform == Game.platform,
            or_(
                func.lower(Game.white_username) == ConnectedAccount.platform_username_norm,
                func.lower(Game.black_username) == ConnectedAccount.platform_username_norm,
            ),
        )
    )


def library_condition(user_id: int):
    """SQL condition for the user's "My Games" library (connected-account games only)."""
    return and_(
        Game.user_id == user_id,
        Game.platform.in_(SYNC_PLATFORMS),
        _owned_by_live_account(user_id),
    )


def personal_condition(user_id: int):
    """SQL condition for games that feed personal statistics: the library plus
    the user's own bot-arena games. Uploads and stale/foreign games never count."""
    return and_(
        Game.user_id == user_id,
        or_(
            Game.platform == BOT_PLATFORM,
            and_(Game.platform.in_(SYNC_PLATFORMS), _owned_by_live_account(user_id)),
        ),
    )


def library_query(db: Session, user_id: int) -> Query:
    return db.query(Game).filter(library_condition(user_id))


def excluded_report(db: Session, user_id: int) -> dict[str, int]:
    """Counts of the user's synced games hidden from the library, by reason."""
    synced = db.query(Game).filter(Game.user_id == user_id, Game.platform.in_(SYNC_PLATFORMS))
    total = synced.count()
    in_library = synced.filter(_owned_by_live_account(user_id)).count()
    unlinked = synced.filter(Game.account_id.is_(None)).count()
    return {
        "synced_total": total,
        "in_library": in_library,
        "unlinked": unlinked,
        "not_owned": total - in_library - unlinked,
    }
