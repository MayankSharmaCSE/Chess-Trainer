"""Opening Training API: the course library, lessons with progress, bookmarks
and the Practice / Arena / Streak drills.

Course content is reference data (courses.json -> opening_courses, built by
app.services.openings.courses). Everything a user does here is stored per
user: lesson completion, drill answers, bookmarks and personal bests.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import chess
import chess.engine
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from typing import Literal

from pydantic import BaseModel, Field

from app.api.deps import get_current_user
from app.core.config import STOCKFISH_PATH
from app.api.routes_openings import brief, moves_text
from app.db.base import get_db
from app.models.opening import (
    OpeningBookmark,
    OpeningDrillSession,
    OpeningLessonProgress,
    RepertoireEntry,
)
from app.models.user import User
from app.schemas.openings import DrillAnswerIn, DrillStartIn
from app.services.engine_slots import EngineBusyError
from app.services.openings import coach as coach_svc
from app.services.openings import courses as course_svc
from app.services.openings import memory as memory_svc
from app.services.openings import overview as overview_svc
from app.services.stockfish import StockfishError
from app.services.openings.courses import Challenge, Course
from app.services.openings.index import OpeningIndex, get_index

router = APIRouter(prefix="/api/openings", tags=["opening-training"])

ARENA_SECONDS = 180
SEEN_MEMORY = 8  # recent positions a drill avoids repeating
DRILL_MODES = ("practice", "arena", "streak")


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


def _course(slug: str) -> Course:
    c = course_svc.get_courses().get(slug)
    if c is None:
        raise HTTPException(status_code=404, detail="Course not found")
    return c


def _course_by_id(course_id: int) -> Course:
    for c in course_svc.get_courses().values():
        if c.id == course_id:
            return c
    raise HTTPException(status_code=404, detail="Course no longer exists")


# ------------------------------------------------------------- user state
def _progress_rows(db: Session, user: User, course_id: int | None = None) -> list[OpeningLessonProgress]:
    q = db.query(OpeningLessonProgress).filter(OpeningLessonProgress.user_id == user.id)
    if course_id is not None:
        q = q.filter(OpeningLessonProgress.course_id == course_id)
    return q.all()


def _repertoire_courses(idx: OpeningIndex, db: Session, user: User, courses: list[Course]) -> dict[str, list[int]]:
    """Course slug -> ids of the user's repertoire entries inside that course
    (same colour, line starting with the course's root moves)."""
    out: dict[str, list[int]] = {}
    entries = db.query(RepertoireEntry).filter(RepertoireEntry.user_id == user.id).all()
    for e in entries:
        line = idx.lines.get(e.opening_id)
        if line is None:
            continue
        for c in courses:
            roots = [c.root_ucis] + ([c.line.ucis] if c.line else [])
            if e.color == c.side and any(line.ucis[: len(r)] == r for r in roots):
                out.setdefault(c.slug, []).append(e.id)
    return out


def _bests(db: Session, user: User, course_id: int) -> dict:
    arena = (db.query(func.max(OpeningDrillSession.score))
             .filter(OpeningDrillSession.user_id == user.id, OpeningDrillSession.course_id == course_id,
                     OpeningDrillSession.mode == "arena").scalar())
    streak = (db.query(func.max(OpeningDrillSession.best_streak))
              .filter(OpeningDrillSession.user_id == user.id, OpeningDrillSession.course_id == course_id,
                      OpeningDrillSession.mode == "streak").scalar())
    prac = (db.query(func.sum(OpeningDrillSession.correct), func.sum(OpeningDrillSession.incorrect))
            .filter(OpeningDrillSession.user_id == user.id, OpeningDrillSession.course_id == course_id,
                    OpeningDrillSession.mode == "practice").one())
    answered = (prac[0] or 0) + (prac[1] or 0)
    return {
        "arena_best": arena or 0,
        "streak_best": streak or 0,
        "practice_answered": answered,
        "practice_accuracy": round(100 * (prac[0] or 0) / answered, 1) if answered else None,
    }


# ------------------------------------------------------------ classification
# Editorial ChessLens labels derived from the course data (root moves, name,
# style ratings, difficulty) — shown as guidance, not statistics.
RATING_RANGES = {"beginner": "600–1400", "intermediate": "1200–1900", "advanced": "1700+"}


def classify(c: Course) -> dict:
    ucis = c.root_ucis
    first, reply = (ucis + [None, None])[:2]
    if first == "e2e4":
        category = "open" if reply == "e7e5" else "semi-open"
    elif first == "d2d4":
        category = "indian" if reply == "g8f6" else "closed"
    else:
        category = "flank"
    style = c.style or {}
    aggressive, tactical = style.get("aggressive", 50), style.get("tactical", 50)
    if aggressive >= 65:
        character = "aggressive"
    elif c.side == "black" and aggressive < 45:
        character = "defensive"
    else:
        character = "positional" if tactical < 65 else "aggressive"
    gambit = "gambit" in c.name.lower() or any("gambit" in t.lower() for t in c.tags)
    return {
        "category": category,
        "character": character,
        "gambit": gambit,
        "rating_range": RATING_RANGES.get(c.difficulty, "all levels"),
    }


# --------------------------------------------------------------- serialise
def _card(idx: OpeningIndex, c: Course, learned: set[str], bookmarked: bool, rep: list[int]) -> dict:
    total = len(c.lessons)
    done = len(learned & set(c.lesson_ids))
    last = c.root_ucis[-1] if c.root_ucis else None
    cls = classify(c)
    group = overview_svc.group_of(c)
    return {
        "slug": c.slug,
        "name": c.name,
        "side": c.side,
        "description": c.description,
        "pitch": c.pitch,
        "group": group,
        "group_label": overview_svc.GROUPS[group],
        "tag": overview_svc.tag_of(c, cls["gambit"]),
        "lines": sum(1 for ls in c.lessons if ls["id"] != "introduction") or len(c.lessons),
        "difficulty": c.difficulty,
        "tags": c.tags,
        "style": c.style,
        "eco": c.line.eco if c.line else None,
        "opening": brief(idx, c.line),
        "moves": moves_text(c.root_sans),
        "fen": c.root_fen,
        "last_move": [last[:2], last[2:4]] if last else None,
        "variations": c.variations,
        "lessons_total": total,
        "lessons_learned": done,
        "progress_pct": round(100 * done / total) if total else 0,
        "lessons_source": c.lessons_source,
        "bookmarked": bookmarked,
        "in_repertoire": bool(rep),
        "repertoire_entry_ids": rep,
        **cls,
    }


def _lesson_out(ls: dict, prog: OpeningLessonProgress | None) -> dict:
    out = {k: v for k, v in ls.items() if k not in ("ucis",)}
    out["moves"] = [{k: v for k, v in m.items()} for m in ls["moves"]]
    out["completed"] = bool(prog and prog.completed)
    out["attempts"] = prog.attempts if prog else 0
    out["correct"] = prog.correct if prog else 0
    return out


# ----------------------------------------------------------------- library
@router.get("/courses")
def list_courses(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    idx = get_index()
    courses = list(course_svc.get_courses().values())
    learned: dict[int, set[str]] = {}
    for p in _progress_rows(db, user):
        if p.completed:
            learned.setdefault(p.course_id, set()).add(p.lesson_id)
    marks = {b.course_id for b in db.query(OpeningBookmark).filter(OpeningBookmark.user_id == user.id)}
    rep = _repertoire_courses(idx, db, user, courses)
    return [_card(idx, c, learned.get(c.id, set()), c.id in marks, rep.get(c.slug, [])) for c in courses]


@router.get("/courses/{slug}")
def course_detail(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    idx = get_index()
    c = _course(slug)
    progress = {p.lesson_id: p for p in _progress_rows(db, user, c.id)}
    learned = {lid for lid, p in progress.items() if p.completed}
    bookmarked = db.query(OpeningBookmark).filter_by(user_id=user.id, course_id=c.id).first() is not None
    rep = _repertoire_courses(idx, db, user, [c]).get(c.slug, [])
    out = _card(idx, c, learned, bookmarked, rep)
    out["lessons"] = [_lesson_out(ls, progress.get(ls["id"])) for ls in c.lessons]
    out["variation_roots"] = [brief(idx, idx.lines[i]) for i in idx.named_children.get(c.line.id, [])] if c.line else []
    out["theory_line"] = brief(idx, c.line)
    out["challenges"] = len(c.challenges)
    out["max_level"] = course_svc.max_level(c)
    out["bests"] = _bests(db, user, c.id)
    reviews = {r.lesson_id: r for r in db.query(memory_svc.OpeningLineReview)
               .filter_by(user_id=user.id, course_id=c.id)}
    now = memory_svc.utcnow()
    for ls in out["lessons"]:
        ls["review"] = memory_svc.review_out(reviews.get(ls["id"]), now)
    out["resume"] = memory_svc.resume_for(db, user.id, c)
    return out


# ------------------------------------------------- memory test, review, resume
class AnswerIn(BaseModel):
    ply: int = Field(ge=1, le=200)
    uci: str | None = Field(default=None, max_length=5)  # None = revealed / not found


class AttemptIn(BaseModel):
    mode: Literal["memory", "review"] = "memory"
    answers: list[AnswerIn] = Field(default_factory=list, max_length=200)


class ResumeIn(BaseModel):
    mode: Literal["learn", "practice", "memory", "review", "variations", "arena", "streak"]
    lesson_id: str | None = Field(default=None, max_length=128)
    ply: int = Field(default=0, ge=0, le=400)


class CoachIn(BaseModel):
    moves: list[str] = Field(min_length=1, max_length=60)


def _lesson(c: Course, lesson_id: str) -> dict:
    ls = next((x for x in c.lessons if x["id"] == lesson_id), None)
    if ls is None:
        raise HTTPException(status_code=404, detail="Lesson not found")
    return ls


@router.post("/courses/{slug}/lessons/{lesson_id}/attempt")
def record_attempt(slug: str, lesson_id: str, body: AttemptIn, user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)) -> dict:
    """Score a Memory Test / Review run. The client reports what it played at
    each of its plies (first try); correctness is decided from the course."""
    c = _course(slug)
    ls = _lesson(c, lesson_id)
    user_plies = {m["ply"] for m in ls["moves"] if m["by"] == "user"}
    answers = {a.ply: a.uci for a in body.answers if a.ply in user_plies}
    scored, row = memory_svc.record_attempt(db, user.id, c, ls, body.mode, answers)
    learned = {p.lesson_id for p in _progress_rows(db, user, c.id) if p.completed} & set(c.lesson_ids)
    return {
        "lesson_id": lesson_id,
        "mode": body.mode,
        "total": scored.total,
        "correct": scored.correct,
        "accuracy": scored.accuracy,
        "forgotten": scored.forgotten,
        "review": memory_svc.review_out(row),
        "lessons_learned": len(learned),
        "progress_pct": round(100 * len(learned) / len(c.lessons)) if c.lessons else 0,
    }


@router.get("/review/queue")
def review_queue(course: str | None = None, user: User = Depends(get_current_user),
                 db: Session = Depends(get_db)) -> list[dict]:
    """Lines due for spaced-repetition review (optionally one course's)."""
    return memory_svc.review_queue(db, user.id, course_svc.get_courses(), course)


@router.get("/training/progress")
def training_progress(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return memory_svc.progress(db, user.id, course_svc.get_courses())


@router.post("/courses/{slug}/resume")
def save_resume(slug: str, body: ResumeIn, user: User = Depends(get_current_user),
                db: Session = Depends(get_db)) -> dict:
    c = _course(slug)
    if body.lesson_id is not None:
        _lesson(c, body.lesson_id)
    memory_svc.save_resume(db, user.id, c, body.mode, body.lesson_id, body.ply)
    return {"ok": True}


def _replay(moves: str | None) -> chess.Board:
    board = chess.Board()
    for i, u in enumerate([m for m in (moves or "").split(",") if m][:40]):
        try:
            move = chess.Move.from_uci(u)
        except ValueError:
            move = None
        if move is None or move not in board.legal_moves:
            raise HTTPException(status_code=422, detail=f"Move {i + 1} ({u}) is illegal in that position.")
        board.push(move)
    return board


# ------------------------------------------------------------ course overview
@router.get("/courses/{slug}/overview")
def course_overview(slug: str, user: User = Depends(get_current_user)) -> dict:
    """The opening page before training: main line, plans per opponent reply."""
    c = _course(slug)
    lines = [ls for ls in c.lessons if ls["id"] != "introduction"] or c.lessons
    main = lines[0] if lines else None
    intro = next((ls for ls in c.lessons if ls["id"] == "introduction"), None)
    return {
        "slug": c.slug,
        "intro": {"text": intro["intro"]["text"], "summary": intro["summary"],
                  "points": list(intro.get("strategic") or [])[:4]} if intro else None,
        "root_ucis": c.root_ucis,
        "mainline": {
            "lesson_id": main["id"], "title": main["title"],
            "ucis": main["ucis"], "sans": main["sans"], "summary": main["summary"],
        } if main else None,
        "plans": overview_svc.plans(c),
        "lessons_source": c.lessons_source,
    }


@router.get("/rating-bands")
def rating_bands(moves: str | None = None, course: str | None = None,
                 user: User = Depends(get_current_user)) -> dict:
    """What players at each rating play in a position (Lichess explorer).
    With ``course``, each move also says whether the course covers it and
    what the course answers."""
    board = _replay(moves)
    book = overview_svc.Book(_course(course)) if course else None
    out = overview_svc.rating_bands(board.fen(), book)
    out["moves_played"] = [m for m in (moves or "").split(",") if m]
    return out


@router.get("/courses/{slug}/mistakes")
def course_mistakes(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """Tempting moves in this course's positions, measured by Stockfish."""
    return overview_svc.mistakes(db, _course(slug), STOCKFISH_PATH)


@router.get("/courses/{slug}/my-games")
def course_my_games(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """The user's own games that reached this course, and where they left it."""
    return overview_svc.my_games(db, user.id, _course(slug))


@router.post("/coach")
def opening_coach(body: CoachIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """Why the last move of ``moves`` is played: Stockfish facts + book facts,
    explained by the AI coach (grounded) or by the facts alone."""
    try:
        return coach_svc.explain(db, body.moves, STOCKFISH_PATH)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except (StockfishError, EngineBusyError, OSError, chess.engine.EngineError) as e:
        raise HTTPException(status_code=503, detail=f"Stockfish is unavailable: {e}") from e


def _get_progress(db: Session, user: User, course_id: int, lesson_id: str) -> OpeningLessonProgress:
    row = db.query(OpeningLessonProgress).filter_by(user_id=user.id, course_id=course_id, lesson_id=lesson_id).first()
    if row is None:
        row = OpeningLessonProgress(user_id=user.id, course_id=course_id, lesson_id=lesson_id,
                                    completed=False, attempts=0, correct=0)
        db.add(row)
    return row


@router.post("/courses/{slug}/lessons/{lesson_id}/complete")
def complete_lesson(slug: str, lesson_id: str, user: User = Depends(get_current_user),
                    db: Session = Depends(get_db)) -> dict:
    c = _course(slug)
    if lesson_id not in c.lesson_ids:
        raise HTTPException(status_code=404, detail="Lesson not found")
    row = _get_progress(db, user, c.id, lesson_id)
    if not row.completed:
        row.completed = True
        row.completed_at = _utcnow()
    row.updated_at = _utcnow()
    db.commit()
    learned = {p.lesson_id for p in _progress_rows(db, user, c.id) if p.completed} & set(c.lesson_ids)
    return {"lesson_id": lesson_id, "completed": True, "lessons_learned": len(learned),
            "lessons_total": len(c.lessons),
            "progress_pct": round(100 * len(learned) / len(c.lessons)) if c.lessons else 0}


@router.post("/courses/{slug}/progress/reset")
def reset_progress(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    c = _course(slug)
    db.query(OpeningLessonProgress).filter_by(user_id=user.id, course_id=c.id).delete()
    db.commit()
    return {"ok": True}


@router.post("/courses/{slug}/bookmark", status_code=status.HTTP_201_CREATED)
def add_bookmark(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    c = _course(slug)
    db.add(OpeningBookmark(user_id=user.id, course_id=c.id))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()  # already bookmarked: idempotent
    return {"slug": slug, "bookmarked": True}


@router.delete("/courses/{slug}/bookmark")
def remove_bookmark(slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    c = _course(slug)
    db.query(OpeningBookmark).filter_by(user_id=user.id, course_id=c.id).delete()
    db.commit()
    return {"slug": slug, "bookmarked": False}


# ------------------------------------------------------------------ drills
def _lesson_titles(c: Course) -> dict[str, str]:
    return {ls["id"]: ls["title"] for ls in c.lessons}


def _pool_ids(c: Course, s: OpeningDrillSession, db: Session) -> set[str] | None:
    if s.mode != "practice":
        return None
    if s.pool.startswith("lesson:"):
        return {s.pool[len("lesson:"):]}
    if s.pool == "learned":
        rows = db.query(OpeningLessonProgress).filter_by(user_id=s.user_id, course_id=c.id, completed=True)
        return {p.lesson_id for p in rows}
    return None


def _level_for(c: Course, s: OpeningDrillSession) -> int | None:
    top = course_svc.max_level(c)
    if s.mode == "arena":
        return min(top, 1 + s.correct // 3)
    if s.mode == "streak":
        return min(top, 1 + s.streak // 4)
    return None


def _next_challenge(c: Course, s: OpeningDrillSession, db: Session) -> None:
    level = _level_for(c, s)
    ch = course_svc.pick_challenge(c, lesson_ids=_pool_ids(c, s, db), level=level, avoid=list(s.seen or []))
    if ch is None:
        s.challenge = None
        s.status = "finished"
        s.finished_at = _utcnow()
        return
    s.level = ch.level
    s.challenge = {"key": ch.key, "hint": 0}
    s.seen = ([*(s.seen or []), ch.key])[-SEEN_MEMORY:]


def _time_left(s: OpeningDrillSession) -> int | None:
    if s.ends_at is None:
        return None
    return max(0, int((_as_utc(s.ends_at) - _utcnow()).total_seconds()))


def _expire(s: OpeningDrillSession) -> bool:
    """Finish an arena run whose clock ran out. Returns True if it did."""
    if s.status == "active" and s.mode == "arena" and _time_left(s) == 0:
        s.status = "finished"
        s.finished_at = _utcnow()
        s.challenge = None
        return True
    return False


def _challenge_out(c: Course, ch: Challenge, hint: int) -> dict:
    board = chess.Board(ch.fen)
    titles = _lesson_titles(c)
    return {
        "fen": ch.fen,
        "turn": "white" if board.turn == chess.WHITE else "black",
        "last_move": ch.last_move,
        "history": ch.history,
        "moves": moves_text(ch.history),
        "ply": ch.ply,
        "level": ch.level,
        "lesson_id": ch.lesson_id,
        "lesson_title": titles.get(ch.lesson_id, ""),
        "hint_level": hint,
    }


def _drill_out(db: Session, user: User, c: Course, s: OpeningDrillSession, last: dict | None = None) -> dict:
    answered = s.correct + s.incorrect
    ch = c.challenges.get((s.challenge or {}).get("key", "")) if s.challenge else None
    return {
        "id": s.id,
        "course": c.slug,
        "mode": s.mode,
        "status": s.status,
        "pool": s.pool,
        "score": s.score,
        "correct": s.correct,
        "incorrect": s.incorrect,
        "hints": s.hints,
        "accuracy": round(100 * s.correct / answered, 1) if answered else None,
        "streak": s.streak,
        "best_streak": s.best_streak,
        "level": s.level,
        "max_level": course_svc.max_level(c),
        "time_left": _time_left(s),
        "duration": ARENA_SECONDS if s.mode == "arena" else None,
        "challenge": _challenge_out(c, ch, (s.challenge or {}).get("hint", 0)) if ch and s.status == "active" else None,
        "last": last,
        "bests": _bests(db, user, c.id),
    }


def _own_drill(db: Session, user: User, drill_id: int) -> OpeningDrillSession:
    s = db.get(OpeningDrillSession, drill_id)
    if s is None or s.user_id != user.id:
        raise HTTPException(status_code=404, detail="Drill not found")
    return s


@router.post("/courses/{slug}/drills", status_code=status.HTTP_201_CREATED)
def start_drill(slug: str, body: DrillStartIn, user: User = Depends(get_current_user),
                db: Session = Depends(get_db)) -> dict:
    c = _course(slug)
    if not c.challenges:
        raise HTTPException(status_code=409, detail="This course has no positions to drill yet.")
    pool = "all"
    if body.mode == "practice":
        if body.lesson_id:
            if body.lesson_id not in c.lesson_ids:
                raise HTTPException(status_code=404, detail="Lesson not found")
            pool = f"lesson:{body.lesson_id}"
        else:
            learned = {p.lesson_id for p in _progress_rows(db, user, c.id) if p.completed} & set(c.lesson_ids)
            pool = "learned" if learned else "all"
    # One active run per course and mode: close the previous one.
    for old in db.query(OpeningDrillSession).filter_by(user_id=user.id, course_id=c.id, mode=body.mode,
                                                        status="active"):
        old.status = "finished"
        old.finished_at = _utcnow()
        old.challenge = None
    s = OpeningDrillSession(user_id=user.id, course_id=c.id, mode=body.mode, pool=pool, status="active",
                            score=0, correct=0, incorrect=0, hints=0, streak=0, best_streak=0, level=1, seen=[])
    if body.mode == "arena":
        s.ends_at = _utcnow() + timedelta(seconds=ARENA_SECONDS)
    db.add(s)
    db.flush()
    _next_challenge(c, s, db)
    db.commit()
    db.refresh(s)
    return _drill_out(db, user, c, s)


@router.get("/drills/{drill_id}")
def get_drill(drill_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    s = _own_drill(db, user, drill_id)
    c = _course_by_id(s.course_id)
    if _expire(s):
        db.commit()
    return _drill_out(db, user, c, s)


@router.post("/drills/{drill_id}/answer")
def answer_drill(drill_id: int, body: DrillAnswerIn, user: User = Depends(get_current_user),
                 db: Session = Depends(get_db)) -> dict:
    s = _own_drill(db, user, drill_id)
    c = _course_by_id(s.course_id)
    if _expire(s):
        db.commit()
        return _drill_out(db, user, c, s, last={"expired": True})
    if s.status != "active" or not s.challenge:
        raise HTTPException(status_code=409, detail="This drill has finished.")
    ch = c.challenges.get(s.challenge["key"])
    if ch is None:  # course content changed under a running drill
        _next_challenge(c, s, db)
        db.commit()
        return _drill_out(db, user, c, s, last={"skipped": True})
    board = chess.Board(ch.fen)
    try:
        move = chess.Move.from_uci(body.uci)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid move")
    if move not in board.legal_moves:
        raise HTTPException(status_code=400, detail="Illegal move")
    uci = move.uci()
    ok = uci in ch.accepted
    hint = s.challenge.get("hint", 0)
    titles = _lesson_titles(c)
    answer = chess.Move.from_uci(ch.answer if not ok else uci)
    after = board.copy()
    after.push(answer)
    last = {
        "ok": ok,
        "played": {"uci": uci, "san": board.san(move)},
        "answer": {"uci": answer.uci(), "san": board.san(answer)},
        "accepted": [{"uci": u, "san": board.san(chess.Move.from_uci(u)), "lesson": titles.get(lid, "")}
                     for u, lid in ch.accepted.items()],
        "explanation": ch.text,
        "why_wrong": None if ok else ch.wrong.get(uci),
        "fen_before": ch.fen,
        "fen_after": after.fen(),
        "lesson_id": ch.accepted.get(uci, ch.lesson_id),
        "lesson_title": titles.get(ch.accepted.get(uci, ch.lesson_id), ""),
        "points": 0,
    }
    if ok:
        s.correct += 1
        s.streak += 1
        s.best_streak = max(s.best_streak, s.streak)
        if s.mode == "arena":
            points = 10 * ch.level // (2 if hint else 1)
        else:
            points = 1
        s.score += points
        last["points"] = points
    else:
        s.incorrect += 1
        s.streak = 0
    prog = _get_progress(db, user, c.id, last["lesson_id"])
    prog.attempts = (prog.attempts or 0) + 1
    prog.correct = (prog.correct or 0) + (1 if ok else 0)
    prog.updated_at = _utcnow()
    if s.mode == "streak" and not ok:
        s.status = "finished"
        s.finished_at = _utcnow()
        s.challenge = None
    else:
        _next_challenge(c, s, db)
    db.commit()
    return _drill_out(db, user, c, s, last=last)


@router.post("/drills/{drill_id}/hint")
def drill_hint(drill_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    s = _own_drill(db, user, drill_id)
    c = _course_by_id(s.course_id)
    if _expire(s) or s.status != "active" or not s.challenge:
        db.commit()
        raise HTTPException(status_code=409, detail="This drill has finished.")
    ch = c.challenges.get(s.challenge["key"])
    if ch is None:
        raise HTTPException(status_code=409, detail="Position no longer available")
    level = min(2, s.challenge.get("hint", 0) + 1)
    if s.challenge.get("hint", 0) == 0:
        s.hints += 1
    s.challenge = {**s.challenge, "hint": level}
    db.commit()
    move = chess.Move.from_uci(ch.answer)
    board = chess.Board(ch.fen)
    piece = board.piece_at(move.from_square)
    out = {"level": level, "from": chess.square_name(move.from_square),
           "piece": chess.piece_name(piece.piece_type) if piece else None}
    if level >= 2:
        out.update({"to": chess.square_name(move.to_square), "san": board.san(move), "uci": ch.answer})
    return out


@router.post("/drills/{drill_id}/finish")
def finish_drill(drill_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    s = _own_drill(db, user, drill_id)
    c = _course_by_id(s.course_id)
    if s.status == "active":
        s.status = "finished"
        s.finished_at = _utcnow()
        s.challenge = None
        db.commit()
    return _drill_out(db, user, c, s)
