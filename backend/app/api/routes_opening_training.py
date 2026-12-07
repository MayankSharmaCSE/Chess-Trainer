"""Opening Training API: the course library, lessons with progress, bookmarks
and the Practice / Arena / Streak drills.

Course content is reference data (courses.json -> opening_courses, built by
app.services.openings.courses). Everything a user does here is stored per
user: lesson completion, drill answers, bookmarks and personal bests.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import chess
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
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
from app.services.openings import courses as course_svc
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


# --------------------------------------------------------------- serialise
def _card(idx: OpeningIndex, c: Course, learned: set[str], bookmarked: bool, rep: list[int]) -> dict:
    total = len(c.lessons)
    done = len(learned & set(c.lesson_ids))
    last = c.root_ucis[-1] if c.root_ucis else None
    return {
        "slug": c.slug,
        "name": c.name,
        "side": c.side,
        "description": c.description,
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
    return out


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
