"""Upsert normalized platform games into the DB (dedupe on platform+external_id)."""

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models.account import ConnectedAccount
from app.models.game import Game
from app.services.chesscom import DRAW_RESULTS
from app.services.ownership import plays_in

# Normalized game dict keys produced by services/chesscom.py and services/lichess.py.


def _perspective(item: dict, account_norm: str) -> tuple[str | None, str | None, str | None]:
    """Return (user_color, user_result, opponent) from the account owner's perspective."""
    w = (item.get("white_username") or "").lower()
    b = (item.get("black_username") or "").lower()
    if w == account_norm:
        color, mine = "white", item.get("white_result")
        opponent = item.get("black_username")
    elif b == account_norm:
        color, mine = "black", item.get("black_result")
        opponent = item.get("white_username")
    else:
        return None, None, None
    if "_winner" in item:  # lichess-style: winner is "white" | "black" | None (draw)
        winner = item.get("_winner")
        result = "draw" if winner is None else ("win" if winner == color else "loss")
    else:  # chess.com-style per-player result strings
        mine_s = str(mine or "").lower()
        result = "win" if mine_s == "win" else "draw" if mine_s in DRAW_RESULTS else "loss"
    return color, result, opponent


def upsert_games(
    db: Session, user_id: int, account: ConnectedAccount, items: list[dict]
) -> tuple[int, int, int, int]:
    """Return (imported, duplicates_skipped, failed, rejected) for one account's fetch.

    ``failed`` counts items the platform returned without a usable PGN or
    external id — they are reported, never silently treated as success.
    ``rejected`` counts games the connected username did not play: they are
    never stored, so another player's games cannot enter the library.
    """
    imported, duplicates, failed, rejected = 0, 0, 0, 0
    norm = (account.platform_username_norm or account.platform_username or "").lower()
    for item in items:
        if not item.get("external_id") or not item.get("pgn"):
            failed += 1
            continue
        if not plays_in(item, norm):
            rejected += 1
            continue
        exists = (
            db.query(Game)
            .filter(
                Game.user_id == user_id,
                Game.platform == account.platform,
                Game.external_id == item["external_id"],
            )
            .first()
        )
        if exists:
            # Duplicate: never re-import. Legacy/orphaned links are repaired
            # by relink_orphan_games() right after the upsert.
            duplicates += 1
            continue
        color, result, opponent = _perspective(item, norm)
        db.add(
            Game(
                user_id=user_id,
                account_id=account.id,
                platform=account.platform,
                external_id=item["external_id"],
                url=item.get("url"),
                pgn=item["pgn"],
                white_username=item.get("white_username"),
                black_username=item.get("black_username"),
                white_rating=item.get("white_rating"),
                black_rating=item.get("black_rating"),
                white_result=item.get("white_result"),
                black_result=item.get("black_result"),
                user_color=color,
                user_result=result,
                opponent=opponent,
                time_control=item.get("time_control"),
                rated=item.get("rated"),
                opening_eco=item.get("opening_eco"),
                opening_name=item.get("opening_name"),
                played_at=item.get("played_at"),
            )
        )
        imported += 1
    db.commit()
    return imported, duplicates, failed, rejected


def relink_orphan_games(db: Session, user_id: int, account: ConnectedAccount) -> int:
    """Re-attach this account's games whose link is missing or dead.

    Covers two legacy situations:
      * games imported before account linking existed (account_id NULL);
      * games kept after a disconnect whose account_id points at a deleted
        account row (reconnecting the same username creates a NEW id, and the
        dedupe in upsert_games would otherwise skip them forever).

    Only rows with no live account link are touched, and only when this
    account's username actually appears as a player — games belonging to
    other connected accounts are never moved. Returns the number re-linked.
    """
    live_ids = [
        row[0]
        for row in db.query(ConnectedAccount.id).filter(ConnectedAccount.user_id == user_id)
    ]
    orphan_filter = Game.account_id.is_(None)
    if live_ids:
        orphan_filter = or_(orphan_filter, Game.account_id.notin_(live_ids))
    norm = (account.platform_username_norm or account.platform_username or "").lower()
    relinked = 0
    for g in (
        db.query(Game)
        .filter(
            Game.user_id == user_id,
            Game.platform == account.platform,
            orphan_filter,
        )
        .all()
    ):
        players = {(g.white_username or "").lower(), (g.black_username or "").lower()}
        if norm in players:
            g.account_id = account.id
            relinked += 1
    return relinked
