"""Manual PGN upload for one-off analysis — never part of My Games.

POST /uploads/parse     validate a PGN file and list the games in it (nothing stored)
POST /uploads           store one game temporarily so the existing review can analyse it
GET  /uploads           the user's recent uploads (expire after UPLOAD_TTL)
DELETE /uploads/{id}    remove an upload and its analysis
"""

import re
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.db.base import get_db
from app.models.analysis import GameAnalysis
from app.models.game import Game
from app.models.user import User
from app.services import pgn_upload
from app.services.library import move_count
from app.services.ownership import UPLOAD_PLATFORM

router = APIRouter(prefix="/api/uploads", tags=["uploads"])

_MAX_CHARS = pgn_upload.MAX_PGN_BYTES


class PgnIn(BaseModel):
    pgn: str = Field(max_length=_MAX_CHARS)


class UploadIn(PgnIn):
    index: int = Field(default=0, ge=0)
    perspective: str = Field(default="white", pattern="^(white|black)$")


class ParsedGameOut(BaseModel):
    index: int
    white: str | None
    black: str | None
    white_elo: int | None
    black_elo: int | None
    result: str | None
    event: str | None
    date: str | None
    eco: str | None
    opening: str | None
    time_control: str | None
    move_count: int
    valid: bool
    error: str | None


class ParseOut(BaseModel):
    games: list[ParsedGameOut]
    valid: int


class UploadOut(BaseModel):
    id: int
    white: str | None
    black: str | None
    result: str | None
    opening: str | None
    perspective: str | None
    move_count: int | None = None
    analysis_status: str | None = None
    created_at: datetime
    expires_at: datetime


def _parse(text: str) -> list[pgn_upload.ParsedGame]:
    try:
        return pgn_upload.parse_pgn(text)
    except pgn_upload.PgnError as e:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(e))


def _result_of(g: Game) -> str | None:
    m = re.search(r'\[Result "([^"]+)"\]', g.pgn or "")
    return m.group(1) if m else None


def _out(g: Game, status_by_game: dict[int, str]) -> UploadOut:
    created = g.created_at
    return UploadOut(
        id=g.id,
        white=g.white_username,
        black=g.black_username,
        result=_result_of(g),
        opening=g.opening_name,
        perspective=g.user_color,
        move_count=move_count(g.pgn),
        analysis_status=status_by_game.get(g.id),
        created_at=created,
        expires_at=created + pgn_upload.UPLOAD_TTL,
    )


def _statuses(db: Session, user_id: int, ids: list[int]) -> dict[int, str]:
    if not ids:
        return {}
    return {
        gid: st
        for gid, st in db.query(GameAnalysis.game_id, GameAnalysis.status).filter(
            GameAnalysis.user_id == user_id, GameAnalysis.game_id.in_(ids)
        )
    }


@router.post("/parse", response_model=ParseOut)
def parse(body: PgnIn, user: User = Depends(get_current_user)):
    """Validate a PGN and list its games. Nothing is stored."""
    games = _parse(body.pgn)
    return ParseOut(
        games=[ParsedGameOut(**{k: v for k, v in g.__dict__.items() if k != "pgn"}) for g in games],
        valid=sum(1 for g in games if g.valid),
    )


@router.post("", response_model=UploadOut, status_code=status.HTTP_201_CREATED)
def create(body: UploadIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Store one game of the PGN for temporary analysis (not added to My Games)."""
    games = _parse(body.pgn)
    if body.index >= len(games):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="No game with that number in this PGN.")
    chosen = games[body.index]
    if not chosen.valid:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=chosen.error or "Invalid game.")
    pgn_upload.purge_expired(db)
    row = pgn_upload.store_upload(db, user.id, chosen, body.perspective)
    return _out(row, _statuses(db, user.id, [row.id]))


@router.get("", response_model=list[UploadOut])
def list_uploads(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    pgn_upload.purge_expired(db)
    rows = (
        db.query(Game)
        .filter(Game.user_id == user.id, Game.platform == UPLOAD_PLATFORM)
        .order_by(Game.created_at.desc(), Game.id.desc())
        .limit(50)
        .all()
    )
    st = _statuses(db, user.id, [g.id for g in rows])
    return [_out(g, st) for g in rows]


@router.delete("/{game_id}")
def delete(game_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    row = (
        db.query(Game)
        .filter(Game.id == game_id, Game.user_id == user.id, Game.platform == UPLOAD_PLATFORM)
        .first()
    )
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Upload not found.")
    pgn_upload.delete_games(db, [row.id])
    db.commit()
    return {"ok": True}
