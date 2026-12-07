"""Opening Training: course data validity, lessons, progress, bookmarks and
the Practice / Arena / Streak drills."""

import json
import re
import uuid
from datetime import datetime, timedelta, timezone

import chess
import pytest
from fastapi.testclient import TestClient

from app.db.base import SessionLocal, init_db
from app.models.opening import OpeningDrillSession
from app.services.openings import courses as course_svc
from app.services.openings.importer import DATA_DIR
from app.services.openings.index import get_index

RAW = json.loads((DATA_DIR / "courses.json").read_text(encoding="utf-8"))["courses"]
MARK = re.compile(r"^([a-h][1-8])([a-h][1-8])?(?::[grby])?$")


def _signup(client: TestClient) -> dict:
    tag = uuid.uuid4().hex[:10]
    r = client.post("/api/auth/signup",
                    json={"username": f"oc_{tag}", "email": f"oc_{tag}@example.com", "password": "password123"})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture(scope="module")
def courses():
    init_db()
    return course_svc.get_courses()


# ------------------------------------------------------------ data validity
def test_course_file_is_valid():
    slugs = [c["slug"] for c in RAW]
    assert len(slugs) == len(set(slugs)) >= 40
    for c in RAW:
        assert c["side"] in ("white", "black"), c["slug"]
        assert c["difficulty"] in ("beginner", "intermediate", "advanced"), c["slug"]
        assert c["description"] and c["style"]["rationale"], c["slug"]
        for k in ("tactical", "aggressive", "bookworm"):
            assert 0 <= c["style"][k] <= 100, (c["slug"], k)
        board = chess.Board()
        for san in c["moves"].split():
            board.push_san(san)  # raises on an illegal root


@pytest.mark.parametrize("course", [c for c in RAW if c.get("lessons")], ids=lambda c: c["slug"])
def test_authored_lessons_replay_legally(course):
    ids = set()
    for lesson in course["lessons"]:
        assert lesson["id"] not in ids
        ids.add(lesson["id"])
        board = chess.Board()
        for san in lesson["pre"].split():
            board.push_san(san)
        for m in (lesson.get("intro") or {}).get("arrows", []) + (lesson.get("intro") or {}).get("squares", []):
            assert MARK.match(m), (lesson["id"], m)
        for step in lesson["steps"]:
            for w in step.get("wrong", []):
                wrong = board.parse_san(w["san"])
                assert board.san(wrong) != step["san"] and w["why"]
            board.push_san(step["san"])
            for m in step.get("arrows", []) + step.get("squares", []):
                assert MARK.match(m), (lesson["id"], step["san"], m)


def test_every_course_resolves_and_builds(courses):
    idx = get_index()
    assert len(courses) == len(RAW)
    for c in courses.values():
        assert c.line is not None, c.slug
        board = chess.Board()
        for u in c.root_ucis:
            board.push_uci(u)
        assert c.line.epd == board.epd(), f"{c.slug} root position is not a named dataset line"
        assert c.lessons, c.slug
        assert c.challenges, c.slug
        for ls in c.lessons:
            assert ls["user_moves"] > 0
            board = chess.Board()
            for u in ls["ucis"]:
                mv = chess.Move.from_uci(u)
                assert mv in board.legal_moves
                board.push(mv)
            for m in ls["moves"]:
                assert m["text"], (c.slug, ls["id"], m["san"])
        for ch in c.challenges.values():
            board = chess.Board(ch.fen)
            turn = "white" if board.turn else "black"
            assert turn == c.side, (c.slug, ch.key)
            assert all(chess.Move.from_uci(u) in board.legal_moves for u in ch.accepted)
            assert ch.answer in ch.accepted
            assert not set(ch.wrong) & set(ch.accepted)
    assert idx is get_index()


def test_generated_lessons_are_labelled(courses):
    gen = [c for c in courses.values() if c.lessons_source == "generated"]
    assert gen
    for c in gen:
        assert c.lessons[0]["id"] == "introduction"
        assert chess.Board(c.lessons[0]["final_fen"]).epd() == chess.Board(c.root_fen).epd()
        assert all(m["text_source"] in ("theory", "generated") for ls in c.lessons for m in ls["moves"])


def test_challenges_merge_transpositions(courses):
    # 1.e4 c5 is the first user move in several Sicilian lessons: one challenge.
    sic = courses["sicilian-defense"]
    after_e4 = chess.Board()
    after_e4.push_san("e4")
    ch = sic.challenges[after_e4.epd()]
    assert list(ch.accepted) == ["c7c5"]


# ------------------------------------------------------------------- API
def test_library_and_detail(client):
    h = _signup(client)
    cards = client.get("/api/openings/courses", headers=h).json()
    assert len(cards) == len(RAW)
    najdorf = next(c for c in cards if c["slug"] == "najdorf")
    assert najdorf["eco"] == "B90" and najdorf["side"] == "black"
    assert najdorf["lessons_learned"] == 0 and najdorf["lessons_total"] == 6
    assert najdorf["style"]["bookworm"] == 100 and not najdorf["bookmarked"]
    d = client.get("/api/openings/courses/najdorf", headers=h).json()
    titles = [ls["title"] for ls in d["lessons"]]
    assert titles[0] == "Starting Position" and "Poisoned Pawn" in titles
    assert d["variation_roots"] and d["bests"]["streak_best"] == 0
    assert client.get("/api/openings/courses/nope", headers=h).status_code == 404
    assert client.get("/api/openings/courses").status_code == 401


def test_lesson_completion_progress(client):
    h = _signup(client)
    r = client.post("/api/openings/courses/caro-kann/lessons/introduction/complete", headers=h)
    assert r.status_code == 200 and r.json()["lessons_learned"] == 1
    client.post("/api/openings/courses/caro-kann/lessons/introduction/complete", headers=h)  # idempotent
    card = next(c for c in client.get("/api/openings/courses", headers=h).json() if c["slug"] == "caro-kann")
    assert card["lessons_learned"] == 1 and card["progress_pct"] == round(100 / card["lessons_total"])
    assert client.post("/api/openings/courses/caro-kann/lessons/zzz/complete", headers=h).status_code == 404
    client.post("/api/openings/courses/caro-kann/progress/reset", headers=h)
    d = client.get("/api/openings/courses/caro-kann", headers=h).json()
    assert d["lessons_learned"] == 0


def test_bookmarks_and_repertoire_flag(client):
    h = _signup(client)
    assert client.post("/api/openings/courses/london-system/bookmark", headers=h).status_code == 201
    assert client.post("/api/openings/courses/london-system/bookmark", headers=h).status_code == 201
    d = client.get("/api/openings/courses/london-system", headers=h).json()
    assert d["bookmarked"] and not d["in_repertoire"]
    client.post("/api/openings/repertoire", headers=h, json={"opening_id": d["opening"]["id"], "color": "white"})
    d = client.get("/api/openings/courses/london-system", headers=h).json()
    assert d["in_repertoire"]
    # Wrong colour does not count as this course.
    other = client.get("/api/openings/courses/caro-kann", headers=h).json()
    client.post("/api/openings/repertoire", headers=h, json={"opening_id": other["opening"]["id"], "color": "white"})
    assert not client.get("/api/openings/courses/caro-kann", headers=h).json()["in_repertoire"]
    client.delete("/api/openings/courses/london-system/bookmark", headers=h)
    assert not client.get("/api/openings/courses/london-system", headers=h).json()["bookmarked"]


def _answer_for(courses, slug, drill) -> str:
    c = courses[slug]
    board = chess.Board(drill["challenge"]["fen"])
    return c.challenges[board.epd()].answer


def _wrong_for(drill) -> str:
    board = chess.Board(drill["challenge"]["fen"])
    for mv in board.legal_moves:
        if mv.uci() not in _accepted(drill):
            return mv.uci()
    raise AssertionError("no wrong move")


def _accepted(drill) -> set[str]:
    c = course_svc.get_courses()[drill["course"]]
    return set(c.challenges[chess.Board(drill["challenge"]["fen"]).epd()].accepted)


def test_practice_mode(client, courses):
    h = _signup(client)
    d = client.post("/api/openings/courses/italian-game/drills", headers=h, json={"mode": "practice"}).json()
    assert d["pool"] == "all" and d["challenge"]["turn"] == "white"
    hint = client.post(f"/api/openings/drills/{d['id']}/hint", headers=h).json()
    assert hint["level"] == 1 and "to" not in hint
    hint = client.post(f"/api/openings/drills/{d['id']}/hint", headers=h).json()
    assert hint["level"] == 2 and hint["uci"] == _answer_for(courses, "italian-game", d)
    ok = client.post(f"/api/openings/drills/{d['id']}/answer", headers=h,
                     json={"uci": _answer_for(courses, "italian-game", d)}).json()
    assert ok["last"]["ok"] and ok["correct"] == 1 and ok["hints"] == 1 and ok["last"]["explanation"]
    bad = client.post(f"/api/openings/drills/{ok['id']}/answer", headers=h, json={"uci": _wrong_for(ok)}).json()
    assert not bad["last"]["ok"] and bad["incorrect"] == 1 and bad["accuracy"] == 50.0
    assert bad["status"] == "active" and bad["challenge"]
    illegal = client.post(f"/api/openings/drills/{bad['id']}/answer", headers=h, json={"uci": "a1a8"})
    assert illegal.status_code == 400
    # Practice after learning a lesson uses learned lines only.
    client.post("/api/openings/courses/italian-game/lessons/fried-liver/complete", headers=h)
    d2 = client.post("/api/openings/courses/italian-game/drills", headers=h, json={"mode": "practice"}).json()
    assert d2["pool"] == "learned"
    fin = client.post(f"/api/openings/drills/{d2['id']}/finish", headers=h).json()
    assert fin["status"] == "finished" and fin["challenge"] is None
    one = client.post("/api/openings/courses/italian-game/drills", headers=h,
                      json={"mode": "practice", "lesson_id": "evans-gambit"}).json()
    assert one["pool"] == "lesson:evans-gambit"


def test_wrong_move_explanation(client, courses):
    """The Caro-Kann trap lesson flags ...Ngf6?? with its specific refutation."""
    c = courses["caro-kann"]
    board = chess.Board()
    for san in "e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nd7 Qe2".split():
        board.push_san(san)
    ch = c.challenges[board.epd()]
    assert "Nd6#" in ch.wrong["g8f6"]
    assert "d7f6" in ch.accepted


def test_streak_mode_ends_on_first_mistake_and_saves_best(client, courses):
    h = _signup(client)
    d = client.post("/api/openings/courses/najdorf/drills", headers=h, json={"mode": "streak"}).json()
    for _ in range(3):
        d = client.post(f"/api/openings/drills/{d['id']}/answer", headers=h,
                        json={"uci": _answer_for(courses, "najdorf", d)}).json()
    assert d["streak"] == 3 and d["status"] == "active"
    d = client.post(f"/api/openings/drills/{d['id']}/answer", headers=h, json={"uci": _wrong_for(d)}).json()
    assert d["status"] == "finished" and d["challenge"] is None and d["best_streak"] == 3
    assert d["bests"]["streak_best"] == 3
    assert client.post(f"/api/openings/drills/{d['id']}/answer", headers=h, json={"uci": "e2e4"}).status_code == 409
    detail = client.get("/api/openings/courses/najdorf", headers=h).json()
    assert detail["bests"]["streak_best"] == 3


def test_arena_mode_scores_levels_and_times_out(client, courses):
    h = _signup(client)
    d = client.post("/api/openings/courses/ruy-lopez/drills", headers=h, json={"mode": "arena"}).json()
    assert d["duration"] == 180 and 170 <= d["time_left"] <= 180 and d["level"] == 1
    score = 0
    for _ in range(4):
        level = d["challenge"]["level"]
        d = client.post(f"/api/openings/drills/{d['id']}/answer", headers=h,
                        json={"uci": _answer_for(courses, "ruy-lopez", d)}).json()
        score += 10 * level
        assert d["score"] == score
    assert d["level"] >= 2  # difficulty progresses after 3 correct answers
    with SessionLocal() as db:
        row = db.get(OpeningDrillSession, d["id"])
        row.ends_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        db.commit()
    late = client.post(f"/api/openings/drills/{d['id']}/answer", headers=h, json={"uci": "e2e4"}).json()
    assert late["last"] == {"expired": True} and late["status"] == "finished"
    assert late["bests"]["arena_best"] == score


def test_drills_are_private(client):
    h1, h2 = _signup(client), _signup(client)
    d = client.post("/api/openings/courses/london-system/drills", headers=h1, json={"mode": "practice"}).json()
    assert client.get(f"/api/openings/drills/{d['id']}", headers=h2).status_code == 404
    assert client.post(f"/api/openings/drills/{d['id']}/hint", headers=h2).status_code == 404
