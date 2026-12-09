"""US-001 connect + US-002 sync + game library."""

from datetime import date, datetime, time, timedelta, timezone
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.db.base import get_db
from app.models.account import ConnectedAccount
from app.models.game import Game
from app.models.user import User
from app.schemas.sync import (
    AccountOut,
    ConnectIn,
    GameDetailOut,
    GamesPage,
    GameSummaryOut,
    SyncOut,
)
from app.services import chesscom, library, lichess
from app.services.ownership import library_query
from app.services.store import relink_orphan_games, upsert_games

router = APIRouter(prefix="/api", tags=["sync"])


def _client() -> httpx.Client:
    return httpx.Client(timeout=20.0, follow_redirects=True)


def _validate(platform: str, username: str, client: httpx.Client) -> str | None:
    if platform == "chesscom":
        return chesscom.validate_chesscom_user(username, client)
    return lichess.validate_lichess_user(username, client)


# Refresh ("only new games"): how far back to overlap the last stored game
# (Lichess filters by start time, Chess.com by end time; duplicates in the
# overlap are skipped by the external-id check), and the per-refresh cap.
REFRESH_OVERLAP = timedelta(hours=6)
REFRESH_MAX_GAMES = 500


def _fetch(
    platform: str, username: str, max_games: int, client: httpx.Client,
    since: datetime | None = None,
) -> list[dict]:
    if platform == "chesscom":
        if since is not None:
            return chesscom.fetch_chesscom_games(username, max_games, client, since=since)
        return chesscom.fetch_chesscom_games(username, max_games, client)
    if since is not None:
        return lichess.fetch_lichess_games(username, max_games, client, since_ms=int(since.timestamp() * 1000))
    return lichess.fetch_lichess_games(username, max_games, client)


def _out(account: ConnectedAccount) -> AccountOut:
    return AccountOut(
        id=account.id,
        platform=account.platform,
        username=account.platform_username,
        status=account.status,
        game_count=account.game_count,
        last_synced_at=account.last_synced_at,
        created_at=account.created_at,
    )


def _remove_account(db: Session, account: ConnectedAccount) -> None:
    """Disconnect: the imported games are kept (with their analysis) but
    unlinked, which removes them from the library; reconnecting the same
    username re-links them.

    SQLite FK cascades are not enforced, so games are unlinked explicitly
    (they must never resolve to a disconnected account).
    """
    db.query(Game).filter(Game.account_id == account.id).update(
        {Game.account_id: None}, synchronize_session=False
    )
    db.delete(account)


def _label(platform: str) -> str:
    return "Chess.com" if platform == "chesscom" else "Lichess"


@router.post("/accounts/connect", response_model=AccountOut, status_code=status.HTTP_201_CREATED)
def connect(body: ConnectIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Link a public Chess.com / Lichess username to the logged-in user.

    Rules: one account per platform per user (UNIQUE(user_id, platform));
    the same external username may be linked by any number of users, so
    other users' links are never looked at here.
    """
    username = body.username.strip()
    label = _label(body.platform)
    existing = (
        db.query(ConnectedAccount)
        .filter(ConnectedAccount.user_id == user.id, ConnectedAccount.platform == body.platform)
        .first()
    )
    same = existing is not None and existing.platform_username_norm == username.lower()
    if existing is not None and not same and not body.replace:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"You already have a {label} account connected ({existing.platform_username}). "
                f"Disconnect it or replace it to connect a different {label} account."
            ),
        )
    try:
        with _client() as client:
            canonical = _validate(body.platform, username, client)
    except httpx.HTTPError:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Platform API is unreachable. Retry in a bit.",
        )
    if canonical is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No {label} user named '{username}'. Check the spelling.",
        )
    norm = canonical.lower()
    if existing is not None and existing.platform_username_norm == norm:
        # Reconnecting the account already linked: refresh it, no duplicate.
        existing.platform_username = canonical
        existing.status = "connected"
        account = existing
    else:
        if existing is not None:
            _remove_account(db, existing)  # replace: only after the new name checked out
            db.flush()
        account = ConnectedAccount(
            user_id=user.id,
            platform=body.platform,
            platform_username=canonical,
            platform_username_norm=norm,
        )
        db.add(account)
    try:
        db.commit()
    except IntegrityError:
        # A concurrent request linked another account for this platform first.
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"You already have a {label} account connected. Refresh the page.",
        )
    db.refresh(account)
    return _out(account)


@router.get("/accounts", response_model=list[AccountOut])
def list_accounts(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    accounts = (
        db.query(ConnectedAccount)
        .filter(ConnectedAccount.user_id == user.id)
        .order_by(ConnectedAccount.created_at)
        .all()
    )
    return [_out(a) for a in accounts]


@router.delete("/accounts/{account_id}")
def disconnect(account_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    account = (
        db.query(ConnectedAccount)
        .filter(ConnectedAccount.id == account_id, ConnectedAccount.user_id == user.id)
        .first()
    )
    if account is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found.")
    _remove_account(db, account)  # imported games are kept
    db.commit()
    return {"ok": True}


@router.post("/accounts/{account_id}/sync", response_model=SyncOut)
def sync(
    account_id: int,
    max_games: int = Query(default=50, ge=1, le=200),
    only_new: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Import the account's games; existing games are never re-imported or re-analysed.

    only_new=true (the Refresh Games button): ask the platform only for games
    played after the newest game already stored for this account (minus a
    small overlap), up to REFRESH_MAX_GAMES, instead of the newest max_games.
    """
    account = (
        db.query(ConnectedAccount)
        .filter(ConnectedAccount.id == account_id, ConnectedAccount.user_id == user.id)
        .first()
    )
    if account is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found.")
    platform_label = "Chess.com" if account.platform == "chesscom" else "Lichess"
    try:
        with _client() as client:
            since = None
            if only_new and account.last_synced_played_at is not None:
                last = account.last_synced_played_at
                if last.tzinfo is None:  # SQLite returns naive UTC
                    last = last.replace(tzinfo=timezone.utc)
                since = last - REFRESH_OVERLAP
            limit = REFRESH_MAX_GAMES if since is not None else max_games
            items = _fetch(account.platform, account.platform_username, limit, client, since)
    except httpx.HTTPStatusError as e:
        # Persist the failure so the account card can show "Sync failed".
        account.status = "sync_failed"
        db.commit()
        code = e.response.status_code
        if code == 429:
            detail = f"{platform_label} rate limit reached (HTTP 429). Wait a minute and sync again."
        elif code == 404:
            detail = (
                f"{platform_label} returned 404 for '{account.platform_username}'. "
                "The account may have been renamed or closed."
            )
        else:
            detail = f"{platform_label} API error (HTTP {code}). Retry in a bit."
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=detail)
    except httpx.HTTPError:
        account.status = "sync_failed"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"{platform_label} API is unreachable. Retry in a bit.",
        )
    imported, skipped, failed, rejected = upsert_games(db, user.id, account, items)
    # Re-attach legacy/orphaned games (NULL or dead account_id) that this
    # account actually played — including rows outside the current fetch
    # window. Games linked to other live accounts are never touched.
    relinked = relink_orphan_games(db, user.id, account)
    db.commit()
    # Per-account stats: count/last-played must reflect THIS account only,
    # never games imported through other connected accounts.
    account.game_count = (
        db.query(Game)
        .filter(Game.user_id == user.id, Game.account_id == account.id)
        .count()
    )
    account.last_synced_at = datetime.now(timezone.utc)
    account.status = "connected"
    newest = (
        db.query(Game.played_at)
        .filter(
            Game.user_id == user.id,
            Game.account_id == account.id,
            Game.played_at.isnot(None),
        )
        .order_by(Game.played_at.desc())
        .first()
    )
    if newest:
        account.last_synced_played_at = newest[0]
    db.commit()
    total = library_query(db, user.id).count()  # My Games size, never uploads/stale games
    # Honest status: never report success when nothing usable came back.
    if not items:
        sync_status = "no_games"
    elif imported or relinked:
        sync_status = "synced"
    elif skipped:
        sync_status = "up_to_date"
    else:
        sync_status = "failed"  # every fetched item was unusable
    return SyncOut(
        imported=imported,
        skipped=skipped,
        total=total,
        last_synced_at=account.last_synced_at,
        status=sync_status,
        failed=failed,
        relinked=relinked,
        rejected=rejected,
    )


@router.get("/games", response_model=GamesPage)
def list_games(
    platform: str | None = Query(default=None),
    account_id: int | None = Query(default=None),
    q: str | None = Query(default=None, max_length=64, description="opponent username contains"),
    result: Literal["win", "loss", "draw"] | None = Query(default=None),
    time_class: Literal["bullet", "blitz", "rapid", "classical", "daily"] | None = Query(default=None),
    opening: str | None = Query(default=None, max_length=255),
    date_from: date | None = Query(default=None),
    date_to: date | None = Query(default=None),
    sort: Literal["newest", "oldest"] = Query(default="newest"),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """The user's game library ("My Games"), filtered and paged.

    Scoped on the server to games of the authenticated user's currently
    connected accounts that those usernames actually played (see
    services/ownership.py). Games kept after a disconnect, bot games and
    manual PGN uploads never appear here; filters only narrow that set.
    """
    base = library_query(db, user.id)
    if account_id is not None:
        # Scope the library to one connected account; reject foreign ids.
        owned = (
            db.query(ConnectedAccount)
            .filter(ConnectedAccount.id == account_id, ConnectedAccount.user_id == user.id)
            .first()
        )
        if owned is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found.")
        base = base.filter(Game.account_id == account_id)
    if platform:
        base = base.filter(Game.platform == platform)
    openings = sorted(
        {o for (o,) in base.with_entities(Game.opening_name).distinct() if o},
        key=str.lower,
    )
    qy = base
    if q and q.strip():
        qy = qy.filter(Game.opponent.ilike(f"%{q.strip()}%"))
    if result:
        qy = qy.filter(Game.user_result == result)
    if opening:
        qy = qy.filter(Game.opening_name == opening)
    if date_from:
        qy = qy.filter(Game.played_at >= datetime.combine(date_from, time.min))
    if date_to:
        qy = qy.filter(Game.played_at < datetime.combine(date_to + timedelta(days=1), time.min))
    order = (
        (Game.played_at.desc().nullslast(), Game.id.desc())
        if sort == "newest"
        else (Game.played_at.asc().nullslast(), Game.id.asc())
    )
    qy = qy.order_by(*order)
    if time_class:
        # Time class is derived from the stored string, so filter in Python
        # over (id, time_control) only, then load just the requested page.
        ids = [gid for gid, tc in qy.with_entities(Game.id, Game.time_control)
               if library.time_class(tc) == time_class]
        total = len(ids)
        page_ids = ids[offset:offset + limit]
        by_id = {g.id: g for g in db.query(Game).filter(Game.id.in_(page_ids))} if page_ids else {}
        games = [by_id[i] for i in page_ids]
    else:
        total = qy.count()
        games = qy.offset(offset).limit(limit).all()
    extras = library.review_numbers(db, games)
    out = []
    for g in games:
        row = GameSummaryOut.model_validate(g)
        row.time_class = library.time_class(g.time_control)
        row.move_count = library.move_count(g.pgn)
        for k, v in extras.get(g.id, {}).items():
            setattr(row, k, v)
        out.append(row)
    return GamesPage(games=out, total=total, openings=openings)


@router.get("/games/{game_id}", response_model=GameDetailOut)
def game_detail(game_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    game = (
        db.query(Game).filter(Game.id == game_id, Game.user_id == user.id).first()
    )
    if game is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Game not found.")
    return GameDetailOut.model_validate(game)
