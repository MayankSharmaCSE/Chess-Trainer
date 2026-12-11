"""Opening Explorer models.

Two separate groups of tables:

* Reference data (imported from app/data/openings, identical for every user):
  ``opening_families``, ``opening_nodes`` (the move tree), ``openings`` (named
  lines pointing at a tree node), ``opening_annotations`` and ``opening_traps``.
  ``opening_dataset_meta`` records which version of the files was imported.
* User data: ``opening_repertoire`` and ``opening_practice_sessions``.
* Opening Training: ``opening_courses`` (reference data from courses.json)
  and per-user ``opening_lesson_progress``, ``opening_bookmarks`` and
  ``opening_drill_sessions`` (Practice / Arena / Streak runs).

The move tree is a trie of moves from the start position: one row per distinct
move sequence, so variations that share their first moves share their nodes.
Transpositions are handled through the indexed ``epd`` position key.
"""

from datetime import datetime, timezone

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class OpeningDatasetMeta(Base):
    __tablename__ = "opening_dataset_meta"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str] = mapped_column(Text)


class OpeningFamily(Base):
    __tablename__ = "opening_families"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    slug: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    category: Mapped[str] = mapped_column(String(64), index=True)
    eco_min: Mapped[str] = mapped_column(String(3))
    eco_max: Mapped[str] = mapped_column(String(3))
    line_count: Mapped[int] = mapped_column(Integer, default=0)
    # Editorial labels from theory.json (not statistics).
    common: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    difficulty: Mapped[str | None] = mapped_column(String(16), nullable=True, index=True)


class OpeningNode(Base):
    """One position reached by a specific move sequence from the start."""

    __tablename__ = "opening_nodes"
    __table_args__ = (UniqueConstraint("parent_id", "uci"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    parent_id: Mapped[int | None] = mapped_column(
        ForeignKey("opening_nodes.id", ondelete="CASCADE"), nullable=True, index=True
    )
    ply: Mapped[int] = mapped_column(Integer)
    san: Mapped[str | None] = mapped_column(String(16), nullable=True)
    uci: Mapped[str | None] = mapped_column(String(8), nullable=True)
    epd: Mapped[str] = mapped_column(String(100), index=True)


class Opening(Base):
    """A named line (one row of the ECO dataset)."""

    __tablename__ = "openings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    eco: Mapped[str] = mapped_column(String(3), index=True)
    name: Mapped[str] = mapped_column(String(255), index=True)
    family_id: Mapped[int] = mapped_column(ForeignKey("opening_families.id", ondelete="CASCADE"), index=True)
    variation: Mapped[str | None] = mapped_column(String(255), nullable=True)
    pgn: Mapped[str] = mapped_column(Text)
    # Space-separated UCI moves: the stable identity of a line across re-imports.
    uci: Mapped[str] = mapped_column(String(512), unique=True, index=True)
    ply_count: Mapped[int] = mapped_column(Integer, index=True)
    node_id: Mapped[int] = mapped_column(ForeignKey("opening_nodes.id", ondelete="CASCADE"), unique=True)
    epd: Mapped[str] = mapped_column(String(100), index=True)
    # Lower-cased, accent-free name + aliases + ECO + moves, for search.
    search_text: Mapped[str] = mapped_column(Text)


class OpeningAnnotation(Base):
    """Hand-written theory attached to a family or to one named line."""

    __tablename__ = "opening_annotations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    key: Mapped[str] = mapped_column(String(255), unique=True)  # "family:<name>" or "line:<name>"
    family_id: Mapped[int | None] = mapped_column(
        ForeignKey("opening_families.id", ondelete="CASCADE"), nullable=True, index=True
    )
    opening_name: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    content: Mapped[dict] = mapped_column(JSON)


class OpeningTrap(Base):
    __tablename__ = "opening_traps"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(128))
    opening_label: Mapped[str] = mapped_column(String(255))
    opening_id: Mapped[int | None] = mapped_column(
        ForeignKey("openings.id", ondelete="SET NULL"), nullable=True
    )
    winner: Mapped[str] = mapped_column(String(8))
    start_fen: Mapped[str] = mapped_column(String(100))
    moves: Mapped[list] = mapped_column(JSON)
    mistake_ply: Mapped[int] = mapped_column(Integer)
    explanation: Mapped[str] = mapped_column(Text)
    idea: Mapped[str] = mapped_column(Text)
    mistake: Mapped[str] = mapped_column(Text)
    correct_response: Mapped[str] = mapped_column(Text)
    position: Mapped[int] = mapped_column(Integer, default=0)


class RepertoireEntry(Base):
    __tablename__ = "opening_repertoire"
    __table_args__ = (UniqueConstraint("user_id", "opening_id", "color"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    opening_id: Mapped[int] = mapped_column(ForeignKey("openings.id", ondelete="CASCADE"), index=True)
    color: Mapped[str] = mapped_column(String(8))  # white | black
    folder: Mapped[str | None] = mapped_column(String(64), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    favorite: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class OpeningPracticeSession(Base):
    __tablename__ = "opening_practice_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    opening_id: Mapped[int] = mapped_column(ForeignKey("openings.id", ondelete="CASCADE"), index=True)
    # The line being followed now (changes when the user picks another book move).
    target_opening_id: Mapped[int] = mapped_column(ForeignKey("openings.id", ondelete="CASCADE"))
    color: Mapped[str] = mapped_column(String(8))
    moves: Mapped[list] = mapped_column(JSON, default=list)  # UCI moves played so far
    status: Mapped[str] = mapped_column(String(16), default="in_progress")  # in_progress|completed|abandoned
    correct: Mapped[int] = mapped_column(Integer, default=0)
    incorrect: Mapped[int] = mapped_column(Integer, default=0)
    accuracy: Mapped[float | None] = mapped_column(Float, nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


# ------------------------------------------------------------ Opening Training
class OpeningCourse(Base):
    """A training course (one card in the Opening Training library).

    Reference data imported from app/data/openings/courses.json. The style
    ratings and difficulty are editorial (ChessLens), not statistics.
    """

    __tablename__ = "opening_courses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    slug: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(128))
    side: Mapped[str] = mapped_column(String(8))  # white | black: the side the user learns
    root_uci: Mapped[str] = mapped_column(String(512))  # space-separated UCI moves
    opening_id: Mapped[int | None] = mapped_column(ForeignKey("openings.id", ondelete="SET NULL"), nullable=True)
    description: Mapped[str] = mapped_column(Text)
    # One line, addressed to the learner, for the library card ("Your bishop goes to c4...").
    pitch: Mapped[str | None] = mapped_column(Text, nullable=True)
    difficulty: Mapped[str] = mapped_column(String(16), index=True)
    tags: Mapped[list] = mapped_column(JSON, default=list)
    # {"tactical": 0-100, "aggressive": 0-100, "bookworm": 0-100, "rationale": str, "varies": str|None}
    style: Mapped[dict] = mapped_column(JSON)
    lessons: Mapped[list] = mapped_column(JSON, default=list)  # authored lessons (may be empty)
    position: Mapped[int] = mapped_column(Integer, default=0)


class OpeningLessonProgress(Base):
    __tablename__ = "opening_lesson_progress"
    __table_args__ = (UniqueConstraint("user_id", "course_id", "lesson_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    course_id: Mapped[int] = mapped_column(ForeignKey("opening_courses.id", ondelete="CASCADE"), index=True)
    lesson_id: Mapped[str] = mapped_column(String(128))
    completed: Mapped[bool] = mapped_column(Boolean, default=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Drill answers on positions from this lesson (practice / arena / streak).
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    correct: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class OpeningBookmark(Base):
    __tablename__ = "opening_bookmarks"
    __table_args__ = (UniqueConstraint("user_id", "course_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    course_id: Mapped[int] = mapped_column(ForeignKey("opening_courses.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class OpeningDrillSession(Base):
    """One Practice, Arena or Streak run on a course."""

    __tablename__ = "opening_drill_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    course_id: Mapped[int] = mapped_column(ForeignKey("opening_courses.id", ondelete="CASCADE"), index=True)
    mode: Mapped[str] = mapped_column(String(16), index=True)  # practice | arena | streak
    status: Mapped[str] = mapped_column(String(16), default="active")  # active | finished
    pool: Mapped[str] = mapped_column(String(16), default="all")  # learned | all
    score: Mapped[int] = mapped_column(Integer, default=0)
    correct: Mapped[int] = mapped_column(Integer, default=0)
    incorrect: Mapped[int] = mapped_column(Integer, default=0)
    hints: Mapped[int] = mapped_column(Integer, default=0)
    streak: Mapped[int] = mapped_column(Integer, default=0)
    best_streak: Mapped[int] = mapped_column(Integer, default=0)
    level: Mapped[int] = mapped_column(Integer, default=1)
    challenge: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # current position key + hint level
    seen: Mapped[list] = mapped_column(JSON, default=list)  # recent position keys (avoid repeats)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)  # arena clock
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


# ------------------------------------------------- memory, review and resume
class OpeningLineReview(Base):
    """Spaced-repetition state of one course line (lesson) for one user.

    Updated by every Memory Test / Review attempt (SM-2 style scheduling).
    ``forgotten`` keeps, per lesson ply, how often the user missed that move.
    """

    __tablename__ = "opening_line_reviews"
    __table_args__ = (UniqueConstraint("user_id", "course_id", "lesson_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    course_id: Mapped[int] = mapped_column(ForeignKey("opening_courses.id", ondelete="CASCADE"), index=True)
    lesson_id: Mapped[str] = mapped_column(String(128))
    reps: Mapped[int] = mapped_column(Integer, default=0)  # successful reviews in a row
    lapses: Mapped[int] = mapped_column(Integer, default=0)  # failed reviews
    ease: Mapped[float] = mapped_column(Float, default=2.5)
    interval_days: Mapped[float] = mapped_column(Float, default=0.0)
    due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)
    last_accuracy: Mapped[float | None] = mapped_column(Float, nullable=True)
    best_accuracy: Mapped[float | None] = mapped_column(Float, nullable=True)
    forgotten: Mapped[dict] = mapped_column(JSON, default=dict)  # {"<ply>": {"san": str, "misses": int}}
    last_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class OpeningMemoryAttempt(Base):
    """One Memory Test or Review run through a course line (history)."""

    __tablename__ = "opening_memory_attempts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    course_id: Mapped[int] = mapped_column(ForeignKey("opening_courses.id", ondelete="CASCADE"), index=True)
    lesson_id: Mapped[str] = mapped_column(String(128))
    mode: Mapped[str] = mapped_column(String(16))  # memory | review
    total: Mapped[int] = mapped_column(Integer)  # user moves in the line
    correct: Mapped[int] = mapped_column(Integer)  # right at the first try
    accuracy: Mapped[float] = mapped_column(Float)
    forgotten: Mapped[list] = mapped_column(JSON, default=list)  # [{"ply", "san", "played"}]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)


class OpeningResumeState(Base):
    """Where the user left a course (mode, lesson, ply) so it can be resumed."""

    __tablename__ = "opening_resume_states"
    __table_args__ = (UniqueConstraint("user_id", "course_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    course_id: Mapped[int] = mapped_column(ForeignKey("opening_courses.id", ondelete="CASCADE"), index=True)
    mode: Mapped[str] = mapped_column(String(16))
    lesson_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    ply: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)
