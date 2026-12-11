"""Opening Training: courses, lessons and drill challenges.

A course (one library card) is reference data from ``courses.json`` (imported
into ``opening_courses``). Its lessons are either authored in that file or,
when a course has none, generated from the ECO dataset: an introduction along
the course's root moves plus one lesson per main named sub-variation. Text
for a generated move is the hand-written note from ``theory.json`` when one
exists, otherwise a factual description computed from the board
(``describe_move``) — nothing is invented. Every lesson reports its source.

Drill challenges (Practice / Arena / Streak) are the positions in a course's
lessons where the learner's side is to move. The same position reached in
several lessons is one challenge, and every lesson move from it is accepted.
"""

from __future__ import annotations

import random
import threading
from dataclasses import dataclass, field

import chess

from app.db.base import SessionLocal
from app.models.opening import OpeningCourse
from app.services.openings.describe import describe_move
from app.services.openings.index import Line, OpeningIndex, get_index

MAX_GENERATED = 7  # variation lessons per generated course (plus the introduction)
MAX_LESSON_PLIES = 12  # generated lessons follow the main named path this far past the root
LEVEL_PLIES = (6, 12)  # challenge level 1: ply <= 6, level 2: <= 12, level 3: deeper
COLOURS = {"g", "r", "b", "y"}


def _mark(raw: str) -> dict:
    """'e2e4:r' -> {'from':'e2','to':'e4','color':'r'}; 'd5:y' -> {'square':'d5','color':'y'}."""
    body, _, colour = raw.partition(":")
    colour = colour if colour in COLOURS else "g"
    if len(body) == 4:
        return {"from": body[:2], "to": body[2:], "color": colour}
    return {"square": body, "color": colour}


def _marks(d: dict | None) -> tuple[list[dict], list[dict]]:
    d = d or {}
    return [_mark(a) for a in d.get("arrows", [])], [_mark(s) for s in d.get("squares", [])]


@dataclass
class Challenge:
    key: str  # position EPD
    lesson_id: str
    ply: int  # ply of the answer move (1-based)
    fen: str
    last_move: list[str] | None
    history: list[str]  # SAN moves before the position
    answer: str  # main answer UCI (the lesson move)
    accepted: dict[str, str] = field(default_factory=dict)  # uci -> lesson id it comes from
    text: str = ""
    wrong: dict[str, str] = field(default_factory=dict)  # uci -> why it is a mistake

    @property
    def level(self) -> int:
        return 1 if self.ply <= LEVEL_PLIES[0] else 2 if self.ply <= LEVEL_PLIES[1] else 3


@dataclass
class Course:
    id: int
    slug: str
    name: str
    side: str
    root_ucis: list[str]
    root_sans: list[str]
    root_fen: str
    line: Line | None
    description: str
    pitch: str
    difficulty: str
    tags: list[str]
    style: dict
    position: int
    variations: int
    lessons: list[dict]
    lessons_source: str  # authored | generated
    challenges: dict[str, Challenge]

    @property
    def lesson_ids(self) -> list[str]:
        return [ls["id"] for ls in self.lessons]


# --------------------------------------------------------------------- notes
def _all_notes(idx: OpeningIndex) -> dict[str, str]:
    """Hand-written move notes from theory.json, keyed by SAN sequence."""
    notes: dict[str, str] = {}
    for src in list(idx.family_theory.values()) + list(idx.line_theory.values()):
        notes.update((src or {}).get("notes") or {})
    return notes


# ------------------------------------------------------------------- lessons
def _build_lesson(raw: dict, side: str, notes: dict[str, str], source: str) -> dict:
    board = chess.Board()
    sans: list[str] = []
    ucis: list[str] = []
    for san in raw.get("pre", "").split():
        move = board.parse_san(san)
        sans.append(board.san(move))
        ucis.append(move.uci())
        board.push(move)
    pre_ply = len(ucis)
    start_fen = board.fen()
    user_colour = chess.WHITE if side == "white" else chess.BLACK
    moves = []
    for step in raw["steps"]:
        wrong = []
        for w in step.get("wrong", []):
            wm = board.parse_san(w["san"])
            wrong.append({"san": board.san(wm), "uci": wm.uci(), "why": w["why"]})
        move = board.parse_san(step["san"])
        san = board.san(move)
        by_user = board.turn == user_colour
        text, text_source = step.get("text"), "authored"
        if not text:
            note = notes.get(" ".join(sans + [san]))
            if note:
                text, text_source = note, "theory"
            else:
                text, text_source = describe_move(board, move), "generated"
        before_fen = board.fen()
        sans.append(san)
        ucis.append(move.uci())
        board.push(move)
        arrows, squares = _marks(step)
        moves.append({
            "ply": len(ucis), "san": san, "uci": move.uci(), "fen": board.fen(), "before_fen": before_fen,
            "by": "user" if by_user else "opponent", "text": text, "text_source": text_source,
            "arrows": arrows, "squares": squares, "wrong": wrong,
        })
    intro_arrows, intro_squares = _marks(raw.get("intro"))
    return {
        "id": raw["id"],
        "title": raw["title"],
        "source": source,
        "pre_ply": pre_ply,
        "pre_sans": sans[:pre_ply],
        "start_fen": start_fen,
        "intro": {"text": (raw.get("intro") or {}).get("text", ""), "arrows": intro_arrows, "squares": intro_squares},
        "moves": moves,
        "ucis": ucis,
        "sans": sans,
        "final_fen": board.fen(),
        "summary": raw.get("summary", ""),
        "strategic": raw.get("strategic", []),
        "tactical": raw.get("tactical", []),
        "mistakes": raw.get("mistakes", []),
        "user_moves": sum(1 for m in moves if m["by"] == "user"),
    }


def _theory_lists(idx: OpeningIndex, line: Line) -> tuple[str, list, list, list]:
    t, _ = idx.theory_for(line)
    t = t or {}
    strategic = list(t.get("plans") or t.get("ideas") or [])
    return t.get("summary", ""), strategic, list(t.get("tactics") or []), list(t.get("mistakes") or [])


def _generated_lessons(idx: OpeningIndex, root: Line, side: str, description: str) -> list[dict]:
    """Introduction along the root line + one lesson per main named sub-variation."""
    user_turn = 0 if side == "white" else 1
    summary, strategic, tactical, mistakes = _theory_lists(idx, root)
    raws = [{
        "id": "introduction", "title": "Introduction", "pre": "",
        "intro": {"text": description},
        "steps": [{"san": s} for s in root.sans],
        "summary": summary or f"{root.name} ({root.eco}): the starting position of this course.",
        "strategic": strategic, "tactical": tactical, "mistakes": mistakes,
    }]
    # Main sub-variations first: ones with hand-written theory, then the
    # biggest subtrees of the dataset; one-off leaf lines only to fill up.
    kids = idx.named_children.get(root.id, [])

    def weight(cid: int) -> tuple:
        ln = idx.lines[cid]
        has_theory = ln.name in idx.line_theory
        return (not has_theory, -idx.nodes[ln.node_id].lines_below, ln.ply)

    kids = sorted(kids, key=weight)
    substantial = [k for k in kids if idx.lines[k].name in idx.line_theory
                   or idx.nodes[idx.lines[k].node_id].lines_below > 1]
    if len(substantial) < 3:
        substantial += [k for k in kids if k not in substantial][: 3 - len(substantial)]
    for cid in substantial:
        if len(raws) > MAX_GENERATED:
            break
        child = idx.lines[cid]
        # Follow the main named path below the variation (biggest subtree
        # first) so the lesson shows how the line usually continues.
        deepest = child
        while len(deepest.sans) < root.ply + MAX_LESSON_PLIES:
            below = [k for k in idx.named_children.get(deepest.id, [])
                     if len(idx.lines[k].sans) <= root.ply + MAX_LESSON_PLIES]
            if not below:
                break
            deepest = idx.lines[below[0]]
        sans = list(deepest.sans)
        # Make sure the learner has at least one move to play: extend along the
        # main book continuation (most named lines below) when needed.
        board = chess.Board()
        for s in sans:
            board.push_san(s)
        extra = 0
        while not any(i % 2 == user_turn for i in range(root.ply, len(sans))) and extra < 2:
            conts = idx.continuations(board.epd())
            if not conts:
                break
            board.push_uci(conts[0]["uci"])
            sans.append(conts[0]["san"])
            extra += 1
        if not any(i % 2 == user_turn for i in range(root.ply, len(sans))):
            continue
        c_summary, c_strategic, c_tactical, c_mistakes = _theory_lists(idx, child)
        title = child.name.split(":", 1)[1].strip() if ":" in child.name else child.name
        if any(r["title"] == title for r in raws):
            title = f"{title} ({child.eco})"
        intro = f"{child.name} ({child.eco})."
        if deepest is not child:
            intro += f" The lesson follows the main line on to {deepest.name} ({deepest.eco})."
        raws.append({
            "id": f"line-{'-'.join(child.ucis[root.ply:])}",
            "title": title,
            "pre": " ".join(root.sans),
            "intro": {"text": intro},
            "steps": [{"san": s} for s in sans[root.ply:]],
            "summary": c_summary or f"{child.name} ({child.eco}).",
            "strategic": c_strategic, "tactical": c_tactical, "mistakes": c_mistakes,
        })
    return raws


def _challenges(lessons: list[dict]) -> dict[str, Challenge]:
    out: dict[str, Challenge] = {}
    for ls in lessons:
        for i, m in enumerate(ls["moves"]):
            if m["by"] != "user":
                continue
            board = chess.Board(m["before_fen"])
            key = board.epd()
            ch = out.get(key)
            if ch is None:
                ply = m["ply"]
                last = ls["ucis"][ply - 2] if ply >= 2 else None
                ch = Challenge(
                    key=key, lesson_id=ls["id"], ply=ply, fen=m["before_fen"],
                    last_move=[last[:2], last[2:4]] if last else None,
                    history=ls["sans"][: ply - 1], answer=m["uci"], text=m["text"],
                )
                out[key] = ch
            ch.accepted.setdefault(m["uci"], ls["id"])
            for w in m["wrong"]:
                ch.wrong.setdefault(w["uci"], w["why"])
    for ch in out.values():  # a move a lesson calls wrong can never be accepted elsewhere
        for u in list(ch.wrong):
            if u in ch.accepted:
                ch.wrong.pop(u)
    return out


def _build(idx: OpeningIndex, row: OpeningCourse, notes: dict[str, str]) -> Course:
    board = chess.Board()
    root_sans = []
    for u in row.root_uci.split():
        move = chess.Move.from_uci(u)
        root_sans.append(board.san(move))
        board.push(move)
    line = idx.lines.get(row.opening_id) if row.opening_id else None
    variations = 0
    if line is not None:
        variations = idx.nodes[line.node_id].lines_below - 1
    if row.lessons:
        raws, source = row.lessons, "authored"
    elif line is not None:
        raws, source = _generated_lessons(idx, line, row.side, row.description), "generated"
    else:
        raws, source = [], "generated"
    lessons = [_build_lesson(r, row.side, notes, source) for r in raws]
    lessons = [ls for ls in lessons if ls["user_moves"] > 0]
    return Course(
        id=row.id, slug=row.slug, name=row.name, side=row.side, root_ucis=row.root_uci.split(),
        root_sans=root_sans, root_fen=board.fen(), line=line, description=row.description,
        pitch=row.pitch or row.description,
        difficulty=row.difficulty, tags=list(row.tags or []), style=dict(row.style or {}),
        position=row.position, variations=variations, lessons=lessons, lessons_source=source,
        challenges=_challenges(lessons),
    )


# --------------------------------------------------------------------- cache
_lock = threading.Lock()
_courses: dict[str, Course] | None = None
_index_ref: OpeningIndex | None = None


def get_courses() -> dict[str, Course]:
    """All courses by slug, in library order. Rebuilt after a re-import."""
    global _courses, _index_ref
    idx = get_index()
    if _courses is None or _index_ref is not idx:
        with _lock:
            if _courses is None or _index_ref is not idx:
                notes = _all_notes(idx)
                with SessionLocal() as db:
                    rows = db.query(OpeningCourse).order_by(OpeningCourse.position).all()
                    built = {r.slug: _build(idx, r, notes) for r in rows}
                _courses, _index_ref = built, idx
    return _courses


def invalidate() -> None:
    global _courses
    with _lock:
        _courses = None


# -------------------------------------------------------------------- drills
def pick_challenge(course: Course, *, lesson_ids: set[str] | None, level: int | None,
                   avoid: list[str], rng: random.Random | None = None) -> Challenge | None:
    """A random challenge from the given lessons (None = all), preferring the
    requested level and positions not asked recently."""
    rng = rng or random
    pool = [c for c in course.challenges.values()
            if lesson_ids is None or any(lid in lesson_ids for lid in c.accepted.values())]
    if not pool:
        return None
    if level is not None:
        for lv in sorted({1, 2, 3}, key=lambda x: (abs(x - level), -x)):
            at = [c for c in pool if c.level == lv]
            if at:
                pool = at
                break
    fresh = [c for c in pool if c.key not in avoid]
    return rng.choice(fresh or pool)


def max_level(course: Course) -> int:
    return max((c.level for c in course.challenges.values()), default=1)
