"""Opening academy: classification, variation-tree navigation, Memory Test,
spaced-repetition Review, progress/resume and the grounded Opening Coach."""

import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.db.base import SessionLocal, init_db
from app.models.opening import OpeningLineReview
from app.services import coaching
from app.services.openings import coach as coach_svc
from app.services.openings import courses as course_svc
from app.services.openings import memory as memory_svc

REQUESTED = {
    "sicilian-defense", "french-defense", "caro-kann", "pirc-defense", "scandinavian-defense",
    "kings-indian-defense", "queens-indian-defense", "nimzo-indian-defense", "grunfeld-defense",
    "ruy-lopez", "italian-game", "scotch-game", "vienna-game", "kings-gambit", "queens-gambit",
    "english-opening", "reti-opening", "dutch-defense", "slav-defense", "modern-defense",
}


def _signup(client: TestClient) -> dict:
    tag = uuid.uuid4().hex[:10]
    r = client.post("/api/auth/signup",
                    json={"username": f"oa_{tag}", "email": f"oa_{tag}@example.com", "password": "password123"})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture(scope="module")
def courses():
    init_db()
    return course_svc.get_courses()


def _lesson(courses, slug="sicilian-defense", i=0):
    return courses[slug].lessons[i]


def _answers(lesson, wrong_plies=()):
    out = []
    for m in lesson["moves"]:
        if m["by"] != "user":
            continue
        out.append({"ply": m["ply"], "uci": "a2a3" if m["ply"] in wrong_plies else m["uci"]})
    return out


# ------------------------------------------------------------ explorer data
def test_requested_openings_have_detailed_cards(client):
    h = _signup(client)
    cards = {c["slug"]: c for c in client.get("/api/openings/courses", headers=h).json()}
    assert REQUESTED <= set(cards)
    for slug in REQUESTED:
        c = cards[slug]
        assert c["eco"] and c["description"] and c["moves"], slug
        assert c["category"] in ("open", "semi-open", "closed", "indian", "flank"), slug
        assert c["character"] in ("aggressive", "positional", "defensive"), slug
        assert c["rating_range"] and c["difficulty"], slug
        assert c["variations"] >= 0 and c["lessons_total"] >= 1, slug
    assert cards["ruy-lopez"]["category"] == "open"
    assert cards["sicilian-defense"]["category"] == "semi-open"
    assert cards["queens-gambit"]["category"] == "closed"
    assert cards["kings-indian-defense"]["category"] == "indian"
    assert cards["english-opening"]["category"] == "flank"
    assert cards["kings-gambit"]["gambit"] is True


def test_variation_tree_branches_and_unexplored_positions(client):
    """Every book reply is offered at each position, following a reply moves
    to its branch, and leaving the database is reported (never invented)."""
    h = _signup(client)
    pos = client.get("/api/openings/position?moves=e2e4,c7c5", headers=h).json()
    replies = {c["uci"]: c for c in pos["continuations"]}
    assert {"g1f3", "b1c3", "c2c3"} <= set(replies)  # Open, Closed, Alapin
    assert "Alapin" in replies["c2c3"]["opening"]["name"]
    najdorf = "e2e4,c7c5,g1f3,d7d6,d2d4,c5d4,f3d4,g8f6,b1c3,a7a6"
    pos = client.get(f"/api/openings/position?moves={najdorf}", headers=h).json()
    assert "Najdorf" in pos["opening"]["name"] and pos["in_book"]
    assert len(pos["continuations"]) >= 3  # 6.Bg5, 6.Be3, 6.Be2 ...
    out = client.get(f"/api/openings/position?moves={najdorf},h2h4,h7h5", headers=h).json()
    assert out["in_book"] is False and out["deviation"] is not None


# -------------------------------------------------------- memory and review
def test_memory_test_scoring_is_server_side(client, courses):
    h = _signup(client)
    lesson = _lesson(courses)
    user_plies = [m["ply"] for m in lesson["moves"] if m["by"] == "user"]
    # Perfect run (opponent plies in the payload are ignored).
    answers = _answers(lesson) + [{"ply": 1, "uci": "h2h4"}]
    r = client.post(f"/api/openings/courses/sicilian-defense/lessons/{lesson['id']}/attempt",
                    json={"mode": "memory", "answers": answers}, headers=h).json()
    assert (r["total"], r["correct"], r["accuracy"]) == (len(user_plies), len(user_plies), 100.0)
    assert r["forgotten"] == [] and r["review"]["interval_days"] == 1.0 and not r["review"]["due"]
    assert r["lessons_learned"] >= 1  # passing a memory test completes the line

    detail = client.get("/api/openings/courses/sicilian-defense", headers=h).json()
    reviewed = next(ls for ls in detail["lessons"] if ls["id"] == lesson["id"])
    assert reviewed["completed"] and reviewed["review"]["reps"] == 1


def test_forgotten_moves_lapse_and_review_queue(client, courses):
    h = _signup(client)
    slug = "najdorf"
    lesson = max(courses[slug].lessons, key=lambda ls: ls["user_moves"])
    user_plies = [m["ply"] for m in lesson["moves"] if m["by"] == "user"]
    assert len(user_plies) >= 2
    missed = set(user_plies)  # forget everything
    r = client.post(f"/api/openings/courses/{slug}/lessons/{lesson['id']}/attempt",
                    json={"mode": "memory", "answers": _answers(lesson, missed)}, headers=h).json()
    assert r["accuracy"] == 0.0 and len(r["forgotten"]) == len(user_plies)
    assert r["forgotten"][0]["played"] == "a2a3"
    assert r["review"]["lapses"] == 1 and r["review"]["interval_days"] == 0.0

    # Due after the relearn delay -> appears in the review queue.
    with SessionLocal() as db:
        row = db.query(OpeningLineReview).filter_by(lesson_id=lesson["id"]).order_by(OpeningLineReview.id.desc()).first()
        row.due_at = datetime.now(timezone.utc) - timedelta(minutes=1)
        db.commit()
    q = client.get(f"/api/openings/review/queue?course={slug}", headers=h).json()
    assert [x["lesson_id"] for x in q] == [lesson["id"]]
    assert len(q[0]["forgotten"]) == len(user_plies)
    assert client.get("/api/openings/review/queue", headers=_signup(client)).json() == []  # private

    # Remembering a move in review clears it from "forgotten".
    r = client.post(f"/api/openings/courses/{slug}/lessons/{lesson['id']}/attempt",
                    json={"mode": "review", "answers": _answers(lesson, {user_plies[-1]})}, headers=h).json()
    assert [f["ply"] for f in r["review"]["forgotten"]] == [user_plies[-1]]

    bad = client.post(f"/api/openings/courses/{slug}/lessons/nope/attempt", json={"answers": []}, headers=h)
    assert bad.status_code == 404


def test_sm2_schedule_grows_and_lapses():
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    row = OpeningLineReview(reps=0, lapses=0, ease=2.5, interval_days=0.0, due_at=now, forgotten={})
    intervals = []
    for _ in range(4):
        memory_svc.schedule(row, 100, now)
        intervals.append(row.interval_days)
    assert intervals[:2] == [1.0, 3.0] and intervals[2] > 3.0 and intervals[3] > intervals[2]
    assert intervals[3] >= memory_svc.MASTERED_DAYS
    memory_svc.schedule(row, 40, now)
    assert row.reps == 0 and row.lapses == 1 and row.due_at == now + memory_svc.RELEARN
    ease = row.ease
    memory_svc.schedule(row, 75, now)
    assert row.ease < ease and row.interval_days == 0.5


def test_streak():
    today = date(2026, 3, 10)
    days = {today, today - timedelta(days=1), today - timedelta(days=2), today - timedelta(days=5)}
    assert memory_svc.streak(days, today) == 3
    assert memory_svc.streak({today - timedelta(days=1)}, today) == 1  # yesterday still counts
    assert memory_svc.streak({today - timedelta(days=2)}, today) == 0
    assert memory_svc.streak(set(), today) == 0


def test_progress_dashboard_and_resume(client, courses):
    h = _signup(client)
    empty = client.get("/api/openings/training/progress", headers=h).json()
    assert empty["openings_started"] == 0 and empty["recommended"]["reason"] == "new"
    assert empty["resume"] is None and empty["streak_days"] == 0

    lesson = _lesson(courses, "italian-game")
    user_plies = [m["ply"] for m in lesson["moves"] if m["by"] == "user"]
    client.post(f"/api/openings/courses/italian-game/lessons/{lesson['id']}/attempt",
                json={"answers": _answers(lesson, {user_plies[0]})}, headers=h)
    r = client.post("/api/openings/courses/italian-game/resume",
                    json={"mode": "learn", "lesson_id": lesson["id"], "ply": 3}, headers=h)
    assert r.status_code == 200
    assert client.post("/api/openings/courses/italian-game/resume",
                       json={"mode": "learn", "lesson_id": "nope"}, headers=h).status_code == 404

    p = client.get("/api/openings/training/progress", headers=h).json()
    assert p["openings_started"] == 1 and p["streak_days"] == 1
    assert p["practice_accuracy"] is not None and p["moves_answered"] == len(user_plies)
    assert p["forgotten_moves"][0]["san"] == next(m["san"] for m in lesson["moves"] if m["ply"] == user_plies[0])
    assert p["resume"]["course_slug"] == "italian-game" and p["resume"]["ply"] == 3
    if len(courses["italian-game"].lessons) > 1:
        assert p["recommended"] == {**p["recommended"], "slug": "italian-game", "reason": "continue"}
    detail = client.get("/api/openings/courses/italian-game", headers=h).json()
    assert detail["resume"]["lesson_id"] == lesson["id"]
    # Another user sees none of it.
    other = client.get("/api/openings/training/progress", headers=_signup(client)).json()
    assert other["openings_started"] == 0 and other["resume"] is None


# ------------------------------------------------------------------- coach
def _fake_eval(db, fen, depth, multipv, engine_path):
    import chess

    board = chess.Board(fen)
    moves = list(board.legal_moves)[:2]
    cands = []
    for i, mv in enumerate(moves):
        san = board.san(mv)
        board.push(mv)
        reply = next(iter(board.legal_moves))
        reply_san = board.san(reply)
        board.pop()
        cands.append({"rank": i + 1, "san": san, "uci": mv.uci(), "cp": 30 - 10 * i, "mate": None,
                      "pv_sans": [san, reply_san]})
    return {"fen": fen, "depth": depth, "multipv": multipv, "candidates": cands,
            "evaluation": {"cp": 30, "mate": None}}


@pytest.fixture()
def fake_engine(monkeypatch):
    monkeypatch.setattr(coach_svc, "evaluate_position", _fake_eval)
    coach_svc._cache.clear()


def test_coach_facts_only_when_llm_off(client, fake_engine, monkeypatch):
    monkeypatch.setattr(coaching, "is_configured", lambda: False)
    h = _signup(client)
    r = client.post("/api/openings/coach", json={"moves": ["e2e4", "c7c5"]}, headers=h)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["source"] == "facts" and d["san"] == "c5" and d["in_book"] is True
    assert "Sicilian" in d["opening"]["name"]
    assert any(b["san"] == "e5" for b in d["book_replies"])  # alternatives from the database
    assert set(d["explanation"]) == set(coach_svc.KEYS) and all(d["explanation"].values())
    assert d["engine"]["best_before"] is not None


def test_coach_rejects_illegal_lines(client, fake_engine):
    h = _signup(client)
    assert client.post("/api/openings/coach", json={"moves": ["e2e4", "e2e4"]}, headers=h).status_code == 422
    assert client.post("/api/openings/coach", json={"moves": ["zz"]}, headers=h).status_code == 422
    assert client.post("/api/openings/coach", json={"moves": []}, headers=h).status_code == 422


def test_coach_llm_is_grounded(client, fake_engine, monkeypatch):
    monkeypatch.setattr(coaching, "is_configured", lambda: True)
    good = {k: "Black fights for d4 from the side; e5 was the other main book move." for k in coach_svc.KEYS}
    import json

    monkeypatch.setattr(coaching, "complete", lambda s, u, max_tokens=None: (json.dumps(good), "m"))
    h = _signup(client)
    d = client.post("/api/openings/coach", json={"moves": ["e2e4", "c7c5"]}, headers=h).json()
    assert d["source"] == "llm" and d["explanation"]["why"].startswith("Black fights")

    # An LLM reply naming a move outside the evidence is discarded.
    coach_svc._cache.clear()
    bad = {k: "Now Qxf7 wins on the spot." for k in coach_svc.KEYS}
    monkeypatch.setattr(coaching, "complete", lambda s, u, max_tokens=None: (json.dumps(bad), "m"))
    d = client.post("/api/openings/coach", json={"moves": ["e2e4", "c7c5"]}, headers=h).json()
    assert d["source"] == "facts" and "Qxf7" not in " ".join(d["explanation"].values())
