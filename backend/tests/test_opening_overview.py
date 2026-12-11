"""Opening overview: library grouping, plans per reply, rating-band tables
(Lichess, token-gated), Stockfish-measured mistakes and the user's own games."""

import uuid

import chess
import pytest
from fastapi.testclient import TestClient

from app.db.base import SessionLocal, init_db
from app.models.game import Game
from app.models.user import User
from app.services.openings import coach as coach_svc
from app.services.openings import overview as overview_svc
from app.services.openings import stats as stats_svc


def _signup(client: TestClient) -> tuple[dict, int]:
    tag = uuid.uuid4().hex[:10]
    r = client.post("/api/auth/signup",
                    json={"username": f"ov_{tag}", "email": f"ov_{tag}@example.com", "password": "password123"})
    assert r.status_code == 201, r.text
    h = {"Authorization": f"Bearer {r.json()['access_token']}"}
    with SessionLocal() as db:
        uid = db.query(User.id).filter(User.username == f"ov_{tag}").scalar()
    return h, uid


@pytest.fixture(scope="module", autouse=True)
def _db():
    init_db()


# ------------------------------------------------------------------ library
def test_cards_are_grouped_tagged_and_pitched(client):
    h, _ = _signup(client)
    cards = {c["slug"]: c for c in client.get("/api/openings/courses", headers=h).json()}
    for c in cards.values():
        assert c["pitch"], c["slug"]
        assert c["group"] in ("white", "vs-e4", "vs-d4", "vs-other")
        assert c["tag"] in ("solid", "sharp", "gambit")
        assert c["lines"] >= 1
    assert cards["italian-game"]["group"] == "white"
    assert cards["caro-kann"]["group"] == "vs-e4" and cards["caro-kann"]["tag"] == "solid"
    assert cards["nimzo-indian-defense"]["group"] == "vs-d4"
    assert cards["kings-gambit"]["tag"] == "gambit"
    assert cards["caro-kann"]["group_label"] == "Against 1.e4"


def test_overview_plans_per_opponent_reply(client):
    h, _ = _signup(client)
    r = client.get("/api/openings/courses/caro-kann/overview", headers=h)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["intro"] and out["intro"]["summary"]
    titles = [p["title"] for p in out["plans"]]
    assert "Advance Variation" in titles and "Introduction" not in titles
    advance = next(p for p in out["plans"] if p["title"] == "Advance Variation")
    assert advance["against"] == "3.e5" and advance["summary"]
    # the main line replays legally
    board = chess.Board()
    for u in out["mainline"]["ucis"]:
        board.push(chess.Move.from_uci(u))
    assert client.get("/api/openings/courses/nope/overview", headers=h).status_code == 404


# ------------------------------------------------------------- rating bands
def test_rating_bands_need_a_lichess_token(client, monkeypatch):
    monkeypatch.setattr(overview_svc, "LICHESS_API_TOKEN", "")
    h, _ = _signup(client)
    out = client.get("/api/openings/rating-bands?moves=e2e4", headers=h).json()
    assert out["available"] is False and "LICHESS_API_TOKEN" in out["reason"]
    assert client.get("/api/openings/rating-bands?moves=e2e5", headers=h).status_code == 422


def test_rating_bands_shares_scores_and_course_answers(client, monkeypatch):
    calls = []

    def fake(db_name, fen, speeds, rmin, rmax, min_games):
        calls.append((rmin, rmax))
        # 1.e4 c6 2.d4 / 2.Nf3 / 2.Bc4: shares shift with rating
        lo = rmin or 0
        d4 = 300 + lo // 4
        return {"available": True, "total": 1000, "moves": [
            {"uci": "d2d4", "san": "d4", "total": d4, "white": d4 // 2, "draws": d4 // 10, "black": d4 - d4 // 2 - d4 // 10},
            {"uci": "g1f3", "san": "Nf3", "total": 300, "white": 150, "draws": 30, "black": 120},
            {"uci": "f1c4", "san": "Bc4", "total": 40, "white": 15, "draws": 5, "black": 20},
        ]}

    monkeypatch.setattr(overview_svc, "LICHESS_API_TOKEN", "test-token")
    monkeypatch.setattr(stats_svc, "lichess_stats", fake)
    h, _ = _signup(client)
    out = client.get("/api/openings/rating-bands?moves=e2e4,c7c6&course=caro-kann", headers=h).json()
    assert out["available"] is True and out["turn"] == "white"
    assert [b["id"] for b in out["bands"]] == ["u1200", "1200", "1600", "2000"]
    assert calls == [(None, 1199), (1200, 1599), (1600, 1999), (2000, None)]
    rows = {m["san"]: m for m in out["moves"]}
    assert rows["d4"]["cells"][0]["share"] == 30.0 and rows["d4"]["cells"][3]["share"] == 80.0
    assert rows["Nf3"]["cells"][1]["white_score"] == 55  # (150 + 15) / 300
    assert rows["Bc4"]["cells"][0]["white_score"] is None  # too few games for a score
    assert rows["d4"]["in_course"] is True and rows["d4"]["course_answer"] == ["d5"]
    assert rows["d4"]["cells"][0]["share"] >= rows["Bc4"]["cells"][0]["share"]


# ----------------------------------------------------------------- mistakes
def _losing_eval(db, fen, depth, multipv, engine_path):
    """Every move costs its mover 3 pawns: 0.00 with Black to move, +3.00 with White to move."""
    board = chess.Board(fen)
    mv = next(iter(board.legal_moves))
    cp = 300 if board.turn == chess.WHITE else 0
    return {"fen": fen, "depth": depth, "multipv": multipv,
            "candidates": [{"rank": 1, "san": board.san(mv), "uci": mv.uci(), "cp": cp, "mate": None,
                            "pv_sans": [board.san(mv)]}],
            "evaluation": {"cp": cp, "mate": None}}


def test_mistakes_are_measured_by_the_engine(client, monkeypatch):
    monkeypatch.setattr(coach_svc, "evaluate_position", _losing_eval)
    monkeypatch.setattr(overview_svc, "LICHESS_API_TOKEN", "")
    overview_svc._mistake_cache.clear()
    h, _ = _signup(client)
    out = client.get("/api/openings/courses/caro-kann/mistakes", headers=h).json()
    overview_svc._mistake_cache.clear()
    assert out["complete"] is True and out["items"]
    for it in out["items"]:
        assert it["source"] == "course" and it["why"]
        assert it["loss_pawns"] >= 0.8 or it["allows_mate"]
        board = chess.Board()
        for san in it["moves"]:
            board.push_san(san)  # every listed line is legal
    assert "Lichess" in out["lichess_note"]


# ----------------------------------------------------------------- my games
PGN = '[Event "t"]\n[Result "{res}"]\n\n{moves} {res}\n'


def _game(uid, moves, color="black", result="win", res="0-1"):
    return Game(user_id=uid, platform="bot", external_id=f"bot:{uuid.uuid4().hex}",
                pgn=PGN.format(moves=moves, res=res), user_color=color, user_result=result,
                opponent="Stockfish")


def test_my_games_score_and_where_the_course_was_left(client):
    h, uid = _signup(client)
    other_h, _ = _signup(client)
    with SessionLocal() as db:
        db.add_all([
            _game(uid, "1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5"),                     # followed the course
            _game(uid, "1. e4 c6 2. d4 e6 3. Nc3 d5", result="loss", res="1-0"),          # left at 2...e6
            _game(uid, "1. e4 c6 2. d4 e6 3. Nf3 d5", result="draw", res="1/2-1/2"),      # same mistake
            _game(uid, "1. e4 e5 2. Nf3 Nc6"),                                              # never reached
            _game(uid, "1. e4 c6 2. d4 d5", color="white", result="win", res="1-0"),       # wrong colour
        ])
        db.commit()
    out = client.get("/api/openings/courses/caro-kann/my-games", headers=h).json()
    assert out["games"] == 3
    assert (out["wins"], out["draws"], out["losses"]) == (1, 1, 1)
    assert out["score_pct"] == 50
    top = out["you_left"][0]
    assert top["label"] == "2...e6" and top["count"] == 2 and "d5" in top["expected"]
    assert top["moves"] == ["e4", "c6", "d4"]
    assert {g["outcome"] for g in out["recent"]} >= {"you"}
    # another user's view is empty
    assert client.get("/api/openings/courses/caro-kann/my-games", headers=other_h).json()["games"] == 0
