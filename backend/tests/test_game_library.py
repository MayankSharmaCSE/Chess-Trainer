"""Game library: filters, sort, per-game numbers from stored analyses, and the
Refresh Games mode (only new games, no duplicates, nothing re-analysed)."""

from datetime import datetime, timedelta, timezone

import httpx
from fastapi.testclient import TestClient

import app.api.routes_sync as routes_sync
from app.db.base import SessionLocal
from app.models.analysis import GameAnalysis, MoveAnalysis
from app.models.game import Game
from app.services import chesscom, library

T0 = datetime(2026, 5, 1, 12, 0, tzinfo=timezone.utc)


def _signup(client: TestClient, name: str) -> tuple[int, str]:
    r = client.post("/api/auth/signup", json={
        "username": name, "email": f"{name}@example.com", "password": "password123"})
    assert r.status_code == 201, r.text
    return r.json()["user"]["id"], r.json()["access_token"]


def _h(t: str) -> dict:
    return {"Authorization": f"Bearer {t}"}


def _item(owner, ext, opp, *, win=True, tc="600", opening="Italian Game", when=T0):
    return {
        "external_id": f"https://www.chess.com/game/live/{ext}", "url": None,
        "pgn": f'[White "{owner}"]\n[Black "{opp}"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 1-0',
        "white_username": owner, "black_username": opp,
        "white_rating": 1500, "black_rating": 1480,
        "white_result": "win" if win else "resigned", "black_result": "resigned" if win else "win",
        "time_control": tc, "rated": True, "opening_name": opening, "played_at": when,
    }


def _connect_and_sync(client, monkeypatch, token, name, items):
    monkeypatch.setattr(routes_sync.chesscom, "validate_chesscom_user", lambda u, c: name)
    monkeypatch.setattr(routes_sync.chesscom, "fetch_chesscom_games", lambda u, m, c, **k: list(items))
    acct = client.post("/api/accounts/connect", json={"platform": "chesscom", "username": name},
                       headers=_h(token)).json()["id"]
    client.post(f"/api/accounts/{acct}/sync", headers=_h(token))
    return acct


def test_library_filters_and_sort(client, monkeypatch):
    _, token = _signup(client, "lib_filters")
    items = [
        _item("LibMe", "f1", "Magnus", tc="60", when=T0),
        _item("LibMe", "f2", "Hikaru", win=False, tc="180+2", opening="Sicilian Defense", when=T0 + timedelta(days=1)),
        _item("LibMe", "f3", "magnusfan", tc="900+10", when=T0 + timedelta(days=2)),
        _item("LibMe", "f4", "Bob", tc="1/86400", opening="Sicilian Defense", when=T0 + timedelta(days=10)),
    ]
    _connect_and_sync(client, monkeypatch, token, "LibMe", items)

    def get(qs=""):
        r = client.get(f"/api/games?limit=50{qs}", headers=_h(token))
        assert r.status_code == 200, r.text
        return r.json()

    page = get()
    assert page["total"] == 4 and page["openings"] == ["Italian Game", "Sicilian Defense"]
    assert [g["opponent"] for g in page["games"]] == ["Bob", "magnusfan", "Hikaru", "Magnus"]
    assert [g["time_class"] for g in page["games"]] == ["daily", "rapid", "blitz", "bullet"]
    assert all(g["move_count"] == 3 for g in page["games"])
    assert [g["opponent"] for g in get("&sort=oldest")["games"]][0] == "Magnus"
    assert {g["opponent"] for g in get("&q=MAGNUS")["games"]} == {"Magnus", "magnusfan"}
    assert [g["opponent"] for g in get("&result=loss")["games"]] == ["Hikaru"]
    tc = get("&time_class=blitz&limit=1")
    assert tc["total"] == 1 and tc["games"][0]["opponent"] == "Hikaru"
    assert get("&opening=Sicilian%20Defense")["total"] == 2
    assert get("&date_from=2026-05-02&date_to=2026-05-03")["total"] == 2
    assert client.get("/api/games?result=maybe", headers=_h(token)).status_code == 422


def test_library_shows_numbers_from_existing_analysis_only(client, monkeypatch):
    uid, token = _signup(client, "lib_numbers")
    _connect_and_sync(client, monkeypatch, token, "NumMe", [_item("NumMe", "n1", "Opp1"), _item("NumMe", "n2", "Opp2")])
    games = client.get("/api/games", headers=_h(token)).json()["games"]
    analysed = next(g for g in games if g["opponent"] == "Opp1")
    db = SessionLocal()
    try:
        a = GameAnalysis(game_id=analysed["id"], user_id=uid, status="done", depth=12)
        db.add(a)
        db.flush()
        # White (the user) plays ply 1 and 3: one best move, one blunder.
        for ply, cls, eb, ea, best in ((1, "BEST", 20, 20, "e2e4"), (2, "BEST", 20, 20, "e7e5"),
                                        (3, "BLUNDER", 20, -400, "g1f3")):
            db.add(MoveAnalysis(game_id=analysed["id"], analysis_id=a.id, ply=ply,
                                played_san="x", played_uci=best if cls == "BEST" else "a2a3",
                                best_uci=best, eval_before_cp=eb, eval_after_cp=ea,
                                cp_loss=0, classification=cls))
        db.commit()
    finally:
        db.close()
    games = {g["opponent"]: g for g in client.get("/api/games", headers=_h(token)).json()["games"]}
    a1, a2 = games["Opp1"], games["Opp2"]
    assert a1["analysis_status"] == "done" and a1["blunders"] == 1 and a1["mistakes"] == 0
    assert 0 < a1["accuracy"] < 100
    assert a2["analysis_status"] is None and a2["accuracy"] is None


def test_refresh_imports_only_new_games(client, monkeypatch):
    uid, token = _signup(client, "lib_refresh")
    old = [_item("RefMe", f"r{i}", "Opp", when=T0 + timedelta(hours=i)) for i in range(3)]
    acct = _connect_and_sync(client, monkeypatch, token, "RefMe", old)
    assert client.get("/api/games", headers=_h(token)).json()["total"] == 3

    calls = []

    def fetch(u, m, c, since=None):
        calls.append((m, since))
        new = [_item("RefMe", f"n{i}", "Opp", when=T0 + timedelta(days=1, hours=i)) for i in range(3)]
        return new + old[-1:]  # the overlap window returns an already-stored game too

    monkeypatch.setattr(routes_sync.chesscom, "fetch_chesscom_games", fetch)
    r = client.post(f"/api/accounts/{acct}/sync?only_new=true", headers=_h(token)).json()
    assert (r["imported"], r["skipped"], r["total"], r["status"]) == (3, 1, 6, "synced")
    m, since = calls[0]
    assert m == routes_sync.REFRESH_MAX_GAMES
    assert since == T0 + timedelta(hours=2) - routes_sync.REFRESH_OVERLAP  # newest stored game
    # Nothing new: up to date, nothing imported, nothing analysed.
    monkeypatch.setattr(routes_sync.chesscom, "fetch_chesscom_games", lambda u, m, c, since=None: [])
    r = client.post(f"/api/accounts/{acct}/sync?only_new=true", headers=_h(token)).json()
    assert (r["imported"], r["status"], r["total"]) == (0, "no_games", 6)
    db = SessionLocal()
    try:
        assert db.query(Game).filter(Game.user_id == uid).count() == 6
        assert db.query(GameAnalysis).filter(GameAnalysis.user_id == uid).count() == 0
    finally:
        db.close()


def test_chesscom_since_skips_old_archives_and_stops_at_old_games():
    since = datetime(2026, 4, 20, tzinfo=timezone.utc)
    t = lambda d: int(datetime(2026, 4 if d < 31 else 5, d if d < 31 else d - 30, tzinfo=timezone.utc).timestamp())
    archives = {
        "https://api.chess.com/pub/player/x/games/2026/03": [{"url": "u0", "pgn": "p", "white": {"username": "X"}, "end_time": t(1)}],
        "https://api.chess.com/pub/player/x/games/2026/04": [
            {"url": "u1", "pgn": "p", "white": {"username": "X"}, "end_time": t(10)}, {"url": "u2", "pgn": "p", "white": {"username": "X"}, "end_time": t(25)}],
        "https://api.chess.com/pub/player/x/games/2026/05": [{"url": "u3", "pgn": "p", "white": {"username": "X"}, "end_time": t(33)}],
    }
    requested = []

    def handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        requested.append(url)
        if url.endswith("/archives"):
            return httpx.Response(200, json={"archives": list(archives)})
        return httpx.Response(200, json={"games": archives[url]})

    with httpx.Client(transport=httpx.MockTransport(handler)) as c:
        got = chesscom.fetch_chesscom_games("x", 500, c, since=since)
    assert [g["external_id"] for g in got] == ["u3", "u2"]
    # Ownership: a game the username did not play is never returned.
    archives["https://api.chess.com/pub/player/x/games/2026/05"].append(
        {"url": "u4", "pgn": "p", "end_time": t(34),
         "white": {"username": "Hikaru"}, "black": {"username": "MagnusCarlsen"}})
    with httpx.Client(transport=httpx.MockTransport(handler)) as c:
        got = chesscom.fetch_chesscom_games("x", 500, c, since=since)
    assert [g["external_id"] for g in got] == ["u3", "u2"]
    assert not any(u.endswith("/2026/03") for u in requested)  # older month never downloaded


def test_time_class_and_move_count():
    assert [library.time_class(x) for x in ("60", "180+2", "600", "1800", "1/86400", "300+0", None)] == [
        "bullet", "blitz", "rapid", "classical", "daily", "blitz", None]
    pgn = '[Event "x"]\n\n1. e4 {[%clk 0:02:59.9]} 1... e5 2. Nf3 (2. f4 exf4 3. Nf3) 2... Nc6 3. Bb5 1-0'
    assert library.move_count(pgn) == 3
