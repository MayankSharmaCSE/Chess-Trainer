"""My Games = only the connected account's own games; PGN uploads stay separate.

TEST 1  only games played by the connected Chess.com username appear
TEST 2  Refresh fetches only new games of that username
TEST 3  uploaded PGNs (even of other players) are analysable but never in My Games
TEST 4  a second user may connect the same username with an independent library
TEST 5  Lichess: only games of the connected Lichess username appear
TEST 6  refreshing repeatedly never duplicates games
TEST 7  disconnecting never exposes another user's games
"""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

import app.api.routes_sync as routes_sync
from app.db.base import SessionLocal
from app.models.game import Game
from app.services import pgn_upload
from app.services.ownership import UPLOAD_PLATFORM, excluded_report, plays_in

T0 = datetime(2026, 5, 1, 12, 0, tzinfo=timezone.utc)
KNOWN = {"one_piece_45": "One_Piece_45", "example_user": "Example_User"}

# What the fake platforms "have": a mix of the user's games and games that do
# not involve them at all (the bug: Hikaru's games in the library).
FEED: dict[str, list[dict]] = {}


def _g(white: str, black: str, ext: str, hours: int = 0, platform: str = "chesscom") -> dict:
    item = {
        "external_id": f"{platform}-{ext}", "url": None,
        "pgn": f'[White "{white}"]\n[Black "{black}"]\n\n1. e4 e5 2. Nf3 Nc6 1-0',
        "white_username": white, "black_username": black,
        "white_rating": 1500, "black_rating": 1500,
        "white_result": "win", "black_result": "checkmated",
        "time_control": "600", "rated": True, "played_at": T0 + timedelta(hours=hours),
    }
    if platform == "lichess":
        item["_winner"] = "white"
    return item


@pytest.fixture()
def platforms(monkeypatch):
    FEED.clear()
    FEED["one_piece_45"] = [
        _g("One_Piece_45", "rival1", "a1", 0),
        _g("rival2", "one_piece_45", "a2", 1),   # case differs: still the user's
        _g("Hikaru", "MagnusCarlsen", "h1", 2),   # not the user's game
    ]
    FEED["example_user"] = [
        _g("Example_User", "lrival", "l1", 0, "lichess"),
        _g("DrNykterstein", "Hikaru", "l2", 1, "lichess"),
    ]
    calls: list[tuple[str, datetime | None]] = []

    def fetch(u, m, c, since=None, since_ms=None):
        calls.append((u, since))
        return list(FEED.get(u.lower(), []))

    for mod, prefix in ((routes_sync.chesscom, "chesscom"), (routes_sync.lichess, "lichess")):
        monkeypatch.setattr(mod, f"validate_{prefix}_user", lambda u, c: KNOWN.get(u.lower()))
        monkeypatch.setattr(mod, f"fetch_{prefix}_games", fetch)
    return calls


def _signup(client: TestClient, name: str) -> tuple[int, str]:
    r = client.post("/api/auth/signup",
                    json={"username": name, "email": f"{name}@example.com", "password": "password123"})
    assert r.status_code == 201, r.text
    return r.json()["user"]["id"], r.json()["access_token"]


def _h(t: str) -> dict:
    return {"Authorization": f"Bearer {t}"}


def _connect(client, token, platform, name) -> int:
    r = client.post("/api/accounts/connect", json={"platform": platform, "username": name}, headers=_h(token))
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _library(client, token) -> dict:
    r = client.get("/api/games?limit=100", headers=_h(token))
    assert r.status_code == 200, r.text
    return r.json()


def _players(page) -> list[set[str]]:
    return [{(g["white_username"] or "").lower(), (g["black_username"] or "").lower()} for g in page["games"]]


def test_1_2_6_only_own_games_and_refresh_without_duplicates(client, platforms):
    uid, a = _signup(client, "own_a")
    acct = _connect(client, a, "chesscom", "one_piece_45")

    # A stale game of a previously linked username sits in the DB already.
    with SessionLocal() as db:
        db.add(Game(user_id=uid, platform="chesscom", external_id="stale-hikaru", pgn="1. e4 *",
                    white_username="Hikaru", black_username="Nepo", account_id=None))
        db.commit()

    r = client.post(f"/api/accounts/{acct}/sync", headers=_h(a)).json()
    assert (r["imported"], r["rejected"], r["total"]) == (2, 1, 2)
    page = _library(client, a)
    assert page["total"] == 2
    assert all("one_piece_45" in p for p in _players(page))  # TEST 1
    assert {g["user_color"] for g in page["games"]} == {"white", "black"}

    # TEST 2: refresh asks only for games after the newest stored one.
    FEED["one_piece_45"].append(_g("One_Piece_45", "rival3", "a3", 5))
    FEED["one_piece_45"].append(_g("Hikaru", "Firouzja", "h2", 6))
    r = client.post(f"/api/accounts/{acct}/sync?only_new=true", headers=_h(a)).json()
    assert (r["imported"], r["rejected"], r["total"], r["status"]) == (1, 2, 3, "synced")
    assert platforms[-1][1] == T0 + timedelta(hours=1) - routes_sync.REFRESH_OVERLAP

    # TEST 6: refresh again and again — no duplicates.
    for _ in range(3):
        r = client.post(f"/api/accounts/{acct}/sync?only_new=true", headers=_h(a)).json()
        assert r["imported"] == 0 and r["status"] == "up_to_date"
    assert _library(client, a)["total"] == 3
    with SessionLocal() as db:
        assert db.query(Game).filter(Game.user_id == uid, Game.platform == "chesscom").count() == 4  # 3 + stale
        assert db.query(Game).filter(Game.white_username.in_(["Hikaru"]), Game.account_id.isnot(None)).count() == 0
        rep = excluded_report(db, uid)
    assert rep == {"synced_total": 4, "in_library": 3, "unlinked": 1, "not_owned": 0}


def test_4_7_same_username_two_users_independent(client, platforms):
    _, a = _signup(client, "own_shared_a")
    _, b = _signup(client, "own_shared_b")
    acct_a = _connect(client, a, "chesscom", "one_piece_45")
    acct_b = _connect(client, b, "chesscom", "One_Piece_45")  # TEST 4: allowed
    client.post(f"/api/accounts/{acct_a}/sync", headers=_h(a))
    client.post(f"/api/accounts/{acct_b}/sync", headers=_h(b))
    lib_a, lib_b = _library(client, a), _library(client, b)
    assert lib_a["total"] == lib_b["total"] == 2
    ids_a = {g["id"] for g in lib_a["games"]}
    ids_b = {g["id"] for g in lib_b["games"]}
    assert ids_a.isdisjoint(ids_b)  # separate rows per user

    # TEST 7: A disconnects -> A's library empties, B's is untouched,
    # and A still cannot open B's games.
    assert client.delete(f"/api/accounts/{acct_a}", headers=_h(a)).status_code == 200
    assert _library(client, a)["total"] == 0
    assert _library(client, b)["total"] == 2
    for gid in ids_b:
        assert client.get(f"/api/games/{gid}", headers=_h(a)).status_code == 404
    assert client.get(f"/api/games?account_id={acct_b}", headers=_h(a)).status_code == 404


def test_5_lichess_only_connected_username(client, platforms):
    _, a = _signup(client, "own_li")
    acct = _connect(client, a, "lichess", "example_user")
    r = client.post(f"/api/accounts/{acct}/sync", headers=_h(a)).json()
    assert (r["imported"], r["rejected"]) == (1, 1)
    page = _library(client, a)
    assert page["total"] == 1 and "example_user" in _players(page)[0]


HIKARU_PGN = """[Event "Titled Arena"]
[Date "2024.01.05"]
[White "Hikaru"]
[Black "MagnusCarlsen"]
[WhiteElo "3200"]
[BlackElo "3250"]
[Result "1-0"]
[Opening "Ruy Lopez"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0

[Event "Blitz"]
[White "Hikaru"]
[Black "Firouzja"]
[Result "1/2-1/2"]

1. d4 d5 2. c4 e6 1/2-1/2

[Event "Broken"]
[White "A"]
[Black "B"]
[Result "*"]

1. e4 e5 2. Ke3 Qh4 *
"""


def test_3_uploaded_pgn_never_enters_my_games(client, platforms):
    _, a = _signup(client, "own_up")
    acct = _connect(client, a, "chesscom", "one_piece_45")
    client.post(f"/api/accounts/{acct}/sync", headers=_h(a))
    before = _library(client, a)

    parsed = client.post("/api/uploads/parse", json={"pgn": HIKARU_PGN}, headers=_h(a)).json()
    assert [g["white"] for g in parsed["games"]] == ["Hikaru", "Hikaru", "A"]
    assert parsed["valid"] == 2
    assert parsed["games"][2]["valid"] is False and "Illegal" in parsed["games"][2]["error"]
    assert parsed["games"][0]["move_count"] == 3

    r = client.post("/api/uploads", json={"pgn": HIKARU_PGN, "index": 1, "perspective": "white"}, headers=_h(a))
    assert r.status_code == 201, r.text
    up = r.json()
    assert (up["white"], up["black"], up["result"]) == ("Hikaru", "Firouzja", "1/2-1/2")
    # Opens in the existing review (game detail works for the uploader only).
    detail = client.get(f"/api/games/{up['id']}", headers=_h(a)).json()
    assert detail["platform"] == UPLOAD_PLATFORM and detail["account_id"] is None
    _, other = _signup(client, "own_up_other")
    assert client.get(f"/api/games/{up['id']}", headers=_h(other)).status_code == 404

    # Never in My Games, the sync count or personal statistics.
    after = _library(client, a)
    assert after["total"] == before["total"]
    assert up["id"] not in {g["id"] for g in after["games"]}
    r = client.post(f"/api/accounts/{acct}/sync?only_new=true", headers=_h(a)).json()
    assert r["total"] == before["total"]
    assert client.get("/api/accounts", headers=_h(a)).json()[0]["game_count"] == before["total"]
    assert client.get("/api/weaknesses", headers=_h(a)).json()["games_analyzed"] == 0

    # Same game again: reused, not duplicated. Listed under uploads.
    again = client.post("/api/uploads", json={"pgn": HIKARU_PGN, "index": 1}, headers=_h(a)).json()
    assert again["id"] == up["id"]
    assert [u["id"] for u in client.get("/api/uploads", headers=_h(a)).json()] == [up["id"]]
    assert client.get("/api/uploads", headers=_h(other)).json() == []

    # Invalid choices are rejected with a clear message.
    assert client.post("/api/uploads", json={"pgn": HIKARU_PGN, "index": 2}, headers=_h(a)).status_code == 422
    assert client.post("/api/uploads/parse", json={"pgn": "hello"}, headers=_h(a)).status_code == 422
    assert client.post("/api/uploads/parse", json={"pgn": "  "}, headers=_h(a)).status_code == 422

    # Delete removes it; others cannot delete it.
    assert client.delete(f"/api/uploads/{up['id']}", headers=_h(other)).status_code == 404
    assert client.delete(f"/api/uploads/{up['id']}", headers=_h(a)).status_code == 200
    assert client.get(f"/api/games/{up['id']}", headers=_h(a)).status_code == 404


def test_uploads_expire(client):
    uid, a = _signup(client, "own_expire")
    up = client.post("/api/uploads", json={"pgn": HIKARU_PGN, "index": 0}, headers=_h(a)).json()
    with SessionLocal() as db:
        n = pgn_upload.purge_expired(db, now=datetime.now(timezone.utc) + pgn_upload.UPLOAD_TTL + timedelta(hours=1))
        assert n >= 1
        assert db.get(Game, up["id"]) is None


def test_plays_in():
    item = {"white_username": "One_Piece_45", "black_username": "x"}
    assert plays_in(item, "one_piece_45") and not plays_in(item, "hikaru")
    assert not plays_in(item, "") and not plays_in({}, "x")
