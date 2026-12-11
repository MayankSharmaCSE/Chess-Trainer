"""Memory Test, Review (spaced repetition) and progress for Opening Training.

A *line* is one lesson of a course. Memory Test and Review both replay a line
with the move list hidden: the user plays every move of their side and the
server scores the attempt against the lesson's moves (the client only says
what it played — correctness is decided here, from the course data).

Scheduling is SM-2 style per (user, course, lesson):
  accuracy >= 90%  -> success: interval grows (1d, 3d, then x ease), ease +0.05
  60% .. 90%       -> success with a short interval, ease -0.15
  < 60%            -> lapse: back to 10 minutes, ease -0.2 (min 1.3)
A line is *mastered* once its interval reaches MASTERED_DAYS.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

from sqlalchemy.orm import Session

from app.models.opening import (
    OpeningDrillSession,
    OpeningLessonProgress,
    OpeningLineReview,
    OpeningMemoryAttempt,
    OpeningResumeState,
)
from app.services.openings.courses import Course

MASTERED_DAYS = 7.0
MIN_EASE = 1.3
RELEARN = timedelta(minutes=10)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


# ------------------------------------------------------------------ scoring
@dataclass
class Scored:
    total: int
    correct: int
    accuracy: float
    forgotten: list[dict]  # {"ply", "san", "played"} for moves not found at the first try


def score_attempt(lesson: dict, answers: dict[int, str | None]) -> Scored:
    """Score first-try answers (ply -> played UCI, None = revealed/skipped)
    against every move of the learner's side in the lesson."""
    user_moves = [m for m in lesson["moves"] if m["by"] == "user"]
    forgotten = []
    correct = 0
    for m in user_moves:
        played = answers.get(m["ply"])
        if played == m["uci"]:
            correct += 1
        else:
            forgotten.append({"ply": m["ply"], "san": m["san"], "played": played})
    total = len(user_moves)
    return Scored(total, correct, round(100 * correct / total, 1) if total else 0.0, forgotten)


def schedule(row: OpeningLineReview, accuracy: float, now: datetime) -> None:
    """Update the SM-2 state of a line after an attempt."""
    if accuracy >= 90:
        row.reps = (row.reps or 0) + 1
        row.ease = (row.ease or 2.5) + 0.05
        if row.reps == 1:
            row.interval_days = 1.0
        elif row.reps == 2:
            row.interval_days = 3.0
        else:
            row.interval_days = round((row.interval_days or 1.0) * row.ease, 2)
        row.due_at = now + timedelta(days=row.interval_days)
    elif accuracy >= 60:
        row.ease = max(MIN_EASE, (row.ease or 2.5) - 0.15)
        row.interval_days = 1.0 if (row.reps or 0) else 0.5
        row.due_at = now + timedelta(days=row.interval_days)
    else:
        row.lapses = (row.lapses or 0) + 1
        row.reps = 0
        row.ease = max(MIN_EASE, (row.ease or 2.5) - 0.2)
        row.interval_days = 0.0
        row.due_at = now + RELEARN
    row.last_accuracy = accuracy
    row.best_accuracy = max(accuracy, row.best_accuracy or 0.0)
    row.last_reviewed_at = now


def record_attempt(db: Session, user_id: int, course: Course, lesson: dict, mode: str,
                   answers: dict[int, str | None]) -> tuple[Scored, OpeningLineReview]:
    now = utcnow()
    scored = score_attempt(lesson, answers)
    row = (db.query(OpeningLineReview)
           .filter_by(user_id=user_id, course_id=course.id, lesson_id=lesson["id"]).first())
    if row is None:
        row = OpeningLineReview(user_id=user_id, course_id=course.id, lesson_id=lesson["id"],
                                reps=0, lapses=0, ease=2.5, interval_days=0.0, due_at=now, forgotten={})
        db.add(row)
    schedule(row, scored.accuracy, now)
    forgotten = dict(row.forgotten or {})
    for f in scored.forgotten:
        key = str(f["ply"])
        entry = forgotten.get(key) or {"san": f["san"], "misses": 0}
        forgotten[key] = {"san": f["san"], "misses": int(entry.get("misses", 0)) + 1}
    # A move remembered now is no longer "forgotten".
    missed = {str(f["ply"]) for f in scored.forgotten}
    for m in lesson["moves"]:
        if m["by"] == "user" and str(m["ply"]) not in missed:
            forgotten.pop(str(m["ply"]), None)
    row.forgotten = forgotten
    db.add(OpeningMemoryAttempt(
        user_id=user_id, course_id=course.id, lesson_id=lesson["id"], mode=mode,
        total=scored.total, correct=scored.correct, accuracy=scored.accuracy,
        forgotten=scored.forgotten, created_at=now,
    ))
    # Passing a Memory Test also completes the lesson.
    if scored.accuracy >= 60:
        prog = (db.query(OpeningLessonProgress)
                .filter_by(user_id=user_id, course_id=course.id, lesson_id=lesson["id"]).first())
        if prog is None:
            prog = OpeningLessonProgress(user_id=user_id, course_id=course.id, lesson_id=lesson["id"],
                                         completed=False, attempts=0, correct=0)
            db.add(prog)
        if not prog.completed:
            prog.completed = True
            prog.completed_at = now
        prog.updated_at = now
    db.commit()
    db.refresh(row)
    return scored, row


def review_out(row: OpeningLineReview | None, now: datetime | None = None) -> dict | None:
    if row is None:
        return None
    now = now or utcnow()
    due = as_utc(row.due_at)
    return {
        "due_at": due.isoformat() if due else None,
        "due": bool(due and due <= now),
        "interval_days": row.interval_days,
        "reps": row.reps,
        "lapses": row.lapses,
        "last_accuracy": row.last_accuracy,
        "best_accuracy": row.best_accuracy,
        "mastered": (row.interval_days or 0) >= MASTERED_DAYS,
        "forgotten": sorted(
            ({"ply": int(k), **v} for k, v in (row.forgotten or {}).items()), key=lambda f: f["ply"]
        ),
    }


# ------------------------------------------------------------------ queues
def review_queue(db: Session, user_id: int, courses: dict[str, Course], course_slug: str | None = None,
                 limit: int = 50) -> list[dict]:
    """Lines due for review (and lines with forgotten moves), most urgent first."""
    by_id = {c.id: c for c in courses.values()}
    q = db.query(OpeningLineReview).filter(OpeningLineReview.user_id == user_id)
    if course_slug is not None:
        c = courses.get(course_slug)
        if c is None:
            return []
        q = q.filter(OpeningLineReview.course_id == c.id)
    now = utcnow()
    out = []
    for row in q.all():
        course = by_id.get(row.course_id)
        if course is None:
            continue
        lesson = next((ls for ls in course.lessons if ls["id"] == row.lesson_id), None)
        if lesson is None:
            continue
        info = review_out(row, now)
        if not info["due"]:
            continue
        out.append({
            "course_slug": course.slug, "course_name": course.name, "side": course.side,
            "lesson_id": lesson["id"], "lesson_title": lesson["title"], "user_moves": lesson["user_moves"],
            **info,
        })
    out.sort(key=lambda r: (-len(r["forgotten"]), r["due_at"] or ""))
    return out[:limit]


# ---------------------------------------------------------------- progress
def _activity_days(db: Session, user_id: int) -> set[date]:
    days: set[date] = set()
    for (dt,) in db.query(OpeningLessonProgress.updated_at).filter(OpeningLessonProgress.user_id == user_id):
        if dt:
            days.add(as_utc(dt).date())
    for (dt,) in db.query(OpeningMemoryAttempt.created_at).filter(OpeningMemoryAttempt.user_id == user_id):
        if dt:
            days.add(as_utc(dt).date())
    for (dt,) in db.query(OpeningDrillSession.started_at).filter(OpeningDrillSession.user_id == user_id):
        if dt:
            days.add(as_utc(dt).date())
    return days


def streak(days: set[date], today: date) -> int:
    """Consecutive days with opening activity, ending today (or yesterday)."""
    if not days:
        return 0
    cur = today if today in days else today - timedelta(days=1)
    n = 0
    while cur in days:
        n += 1
        cur -= timedelta(days=1)
    return n


DIFFICULTY_ORDER = {"beginner": 0, "intermediate": 1, "advanced": 2}


def progress(db: Session, user_id: int, courses: dict[str, Course]) -> dict:
    now = utcnow()
    by_id = {c.id: c for c in courses.values()}
    learned: dict[int, set[str]] = {}
    touched: set[int] = set()
    for p in db.query(OpeningLessonProgress).filter(OpeningLessonProgress.user_id == user_id):
        touched.add(p.course_id)
        if p.completed:
            learned.setdefault(p.course_id, set()).add(p.lesson_id)
    reviews = db.query(OpeningLineReview).filter(OpeningLineReview.user_id == user_id).all()
    for r in reviews:
        touched.add(r.course_id)
    for (cid,) in db.query(OpeningDrillSession.course_id).filter(OpeningDrillSession.user_id == user_id):
        touched.add(cid)
    touched &= set(by_id)
    completed = [cid for cid in touched
                 if by_id[cid].lessons and set(by_id[cid].lesson_ids) <= learned.get(cid, set())]
    mastered = sum(1 for r in reviews if (r.interval_days or 0) >= MASTERED_DAYS and r.course_id in by_id)

    attempts = db.query(OpeningMemoryAttempt).filter(OpeningMemoryAttempt.user_id == user_id).all()
    drills = (db.query(OpeningDrillSession.correct, OpeningDrillSession.incorrect)
              .filter(OpeningDrillSession.user_id == user_id).all())
    right = sum(a.correct for a in attempts) + sum(c or 0 for c, _ in drills)
    answered = sum(a.total for a in attempts) + sum((c or 0) + (i or 0) for c, i in drills)

    forgotten_counter: Counter = Counter()
    forgotten_where: dict[tuple, dict] = {}
    for r in reviews:
        course = by_id.get(r.course_id)
        if course is None:
            continue
        lesson = next((ls for ls in course.lessons if ls["id"] == r.lesson_id), None)
        if lesson is None:
            continue
        for ply, info in (r.forgotten or {}).items():
            key = (course.slug, r.lesson_id, int(ply))
            forgotten_counter[key] = int(info.get("misses", 1))
            forgotten_where[key] = {
                "course_slug": course.slug, "course_name": course.name,
                "lesson_id": r.lesson_id, "lesson_title": lesson["title"],
                "ply": int(ply), "san": info.get("san"), "misses": int(info.get("misses", 1)),
            }
    forgotten = [forgotten_where[k] for k, _ in forgotten_counter.most_common(8)]

    resume_row = (db.query(OpeningResumeState).filter(OpeningResumeState.user_id == user_id)
                  .order_by(OpeningResumeState.updated_at.desc()).first())
    resume = None
    if resume_row is not None and resume_row.course_id in by_id:
        c = by_id[resume_row.course_id]
        lesson = next((ls for ls in c.lessons if ls["id"] == resume_row.lesson_id), None)
        resume = {
            "course_slug": c.slug, "course_name": c.name, "mode": resume_row.mode,
            "lesson_id": resume_row.lesson_id, "lesson_title": lesson["title"] if lesson else None,
            "ply": resume_row.ply, "updated_at": as_utc(resume_row.updated_at).isoformat(),
        }

    return {
        "openings_started": len(touched),
        "openings_completed": len(completed),
        "variations_mastered": mastered,
        "lines_learned": sum(len(v & set(by_id[cid].lesson_ids)) for cid, v in learned.items() if cid in by_id),
        "practice_accuracy": round(100 * right / answered, 1) if answered else None,
        "moves_answered": answered,
        "forgotten_moves": forgotten,
        "forgotten_total": sum(len(r.forgotten or {}) for r in reviews if r.course_id in by_id),
        "streak_days": streak(_activity_days(db, user_id), now.date()),
        "reviews_due": len(review_queue(db, user_id, courses, limit=1000)),
        "resume": resume,
        "recommended": recommend(courses, learned, touched),
    }


def recommend(courses: dict[str, Course], learned: dict[int, set[str]], touched: set[int]) -> dict | None:
    """Next opening: finish the most advanced unfinished course first; otherwise
    the easiest course not started yet (library order breaks ties)."""
    def pct(c: Course) -> float:
        return len(learned.get(c.id, set()) & set(c.lesson_ids)) / len(c.lessons) if c.lessons else 1.0

    unfinished = [c for c in courses.values() if c.id in touched and c.lessons and pct(c) < 1.0]
    if unfinished:
        best = max(unfinished, key=lambda c: (pct(c), -c.position))
        return {"slug": best.slug, "name": best.name, "side": best.side, "reason": "continue",
                "progress_pct": round(100 * pct(best))}
    fresh = [c for c in courses.values() if c.id not in touched and c.lessons]
    if not fresh:
        return None
    best = min(fresh, key=lambda c: (DIFFICULTY_ORDER.get(c.difficulty, 1), c.position))
    return {"slug": best.slug, "name": best.name, "side": best.side, "reason": "new", "progress_pct": 0}


def save_resume(db: Session, user_id: int, course: Course, mode: str, lesson_id: str | None, ply: int) -> None:
    row = db.query(OpeningResumeState).filter_by(user_id=user_id, course_id=course.id).first()
    if row is None:
        row = OpeningResumeState(user_id=user_id, course_id=course.id, mode=mode)
        db.add(row)
    row.mode, row.lesson_id, row.ply, row.updated_at = mode, lesson_id, max(0, ply), utcnow()
    db.commit()


def resume_for(db: Session, user_id: int, course: Course) -> dict | None:
    row = db.query(OpeningResumeState).filter_by(user_id=user_id, course_id=course.id).first()
    if row is None:
        return None
    return {"mode": row.mode, "lesson_id": row.lesson_id, "ply": row.ply,
            "updated_at": as_utc(row.updated_at).isoformat()}
