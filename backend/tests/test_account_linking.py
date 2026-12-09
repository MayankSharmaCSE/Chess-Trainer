"""Account linking rules.

ONE application user = at most ONE Chess.com account + ONE Lichess account.
MANY application users may connect the SAME Chess.com / Lichess username.

Covers the API rules (scenarios 1-10 of the spec) and the migration that
brings existing databases to UNIQUE(user_id, platform).
"""

import time
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError

import app.api.routes_sync as routes_sync
from app.db.base import ONE_ACCOUNT_PER_PLATFORM_INDEX, enforce_one_account_per_platform
from app.services import engine as engine_svc

PLAYED = datetime(2026, 3, 1, 12, 0, tzinfo=timezone.utc)
KNOWN = {"One_Piece_45", "OtherChess", "Priyanshu123", "AnotherUser"}


def _signup(client: TestClient, name: str) -> str:
    r = client.post(
        "/api/auth/signup",
        json={"username": name, "email": f"{name}@example.com", "password": "password123"},
    )
    assert r.status_code == 201, r.text
    return r.json()["access_token"]


def _h(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _game(owner: str, ext: str) -> dict:
    return {
        "external_id": f"https://www.chess.com/game/live/{ext}", "url": None,
        "pgn": f'[White "{owner}"]\n[Black "Opp"]\n\n1. e4 e5 2. Nf3 Nc6 1-0',
        "white_username": owner, "black_username": "Opp",
        "white_result": "win", "black_result": "checkmated",
        "time_control": "600", "rated": True, "played_at": PLAYED,
    }


@pytest.fixture()
def platforms(monkeypatch):
    """Fake public APIs: canonical casing comes back from the platform."""
    canon = {n.lower(): n for n in KNOWN}
    for mod, prefix in ((routes_sync.chesscom, "chesscom"), (routes_sync.lichess, "lichess")):
        monkeypatch.setattr(mod, f"validate_{prefix}_user", lambda u, c: canon.get(u.lower()))
        monkeypatch.setattr(
            mod, f"fetch_{prefix}_games",
            lambda u, m, c: [_game(canon[u.lower()], f"{canon[u.lower()]}-1")],
        )


def _connect(client, token, platform, name, replace=False):
    return client.post(
        "/api/accounts/connect",
        json={"platform": platform, "username": name, "replace": replace},
        headers=_h(token),
    )


def _accounts(client, token) -> dict:
    return {a["platform"]: a for a in client.get("/api/accounts", headers=_h(token)).json()}


# ------------------------------------------------------------------ the spec's example

def test_three_users_share_the_same_external_accounts(client, platforms):
    a, b, c = (_signup(client, n) for n in ("link_a", "link_b", "link_c"))
    for token, li in ((a, "Priyanshu123"), (b, "Priyanshu123"), (c, "AnotherUser")):
        assert _connect(client, token, "chesscom", "One_Piece_45").status_code == 201
        assert _connect(client, token, "lichess", li).status_code == 201
    assert _accounts(client, a)["chesscom"]["username"] == "One_Piece_45"
    assert _accounts(client, b)["lichess"]["username"] == "Priyanshu123"
    assert _accounts(client, c)["lichess"]["username"] == "AnotherUser"


# ------------------------------------------------------------------ scenarios 1-9

def test_connect_rules_per_user(client, platforms):
    a, b = _signup(client, "rule_a"), _signup(client, "rule_b")
    # 1-2: same Chess.com account for two users
    ra = _connect(client, a, "chesscom", "One_Piece_45")
    rb = _connect(client, b, "chesscom", "one_piece_45")  # any casing
    assert ra.status_code == rb.status_code == 201
    assert ra.json()["id"] != rb.json()["id"]  # separate rows, one per user
    # 3: a second Chess.com account for A is rejected, and nothing changes
    r = _connect(client, a, "chesscom", "OtherChess")
    assert r.status_code == 409
    assert "already have a Chess.com account connected (One_Piece_45)" in r.json()["detail"]
    assert _accounts(client, a)["chesscom"]["username"] == "One_Piece_45"
    # Reconnecting the SAME account is fine (no duplicate row)
    again = _connect(client, a, "chesscom", "ONE_PIECE_45")
    assert again.status_code == 201 and again.json()["id"] == ra.json()["id"]
    assert len(client.get("/api/accounts", headers=_h(a)).json()) == 1
    # 4-5: same Lichess account for two users
    assert _connect(client, a, "lichess", "Priyanshu123").status_code == 201
    assert _connect(client, b, "lichess", "Priyanshu123").status_code == 201
    # 6: a second Lichess account for A is rejected
    assert _connect(client, a, "lichess", "AnotherUser").status_code == 409
    # 7: disconnect then connect a different account works
    assert client.delete(f"/api/accounts/{ra.json()['id']}", headers=_h(a)).status_code == 200
    r = _connect(client, a, "chesscom", "OtherChess")
    assert r.status_code == 201 and r.json()["username"] == "OtherChess"
    # 8: B is unaffected by A's disconnect
    assert _accounts(client, b)["chesscom"]["id"] == rb.json()["id"]
    assert _accounts(client, b)["chesscom"]["username"] == "One_Piece_45"
    # 9: each user sees only their own connections
    assert {p: x["username"] for p, x in _accounts(client, a).items()} == {
        "chesscom": "OtherChess", "lichess": "Priyanshu123"}
    assert {p: x["username"] for p, x in _accounts(client, b).items()} == {
        "chesscom": "One_Piece_45", "lichess": "Priyanshu123"}


def test_replace_swaps_the_account_in_one_step(client, platforms):
    a = _signup(client, "replace_a")
    old = _connect(client, a, "chesscom", "One_Piece_45").json()
    client.post(f"/api/accounts/{old['id']}/sync", headers=_h(a))
    r = _connect(client, a, "chesscom", "OtherChess", replace=True)
    assert r.status_code == 201 and r.json()["username"] == "OtherChess"
    assert list(_accounts(client, a)) == ["chesscom"]
    # Imported games of the replaced account stay in the library.
    games = client.get("/api/games", headers=_h(a)).json()
    assert games["total"] == 1 and games["games"][0]["account_id"] is None
    # A failed replace (unknown name) keeps the current account.
    assert _connect(client, a, "chesscom", "NoSuchName", replace=True).status_code == 404
    assert _accounts(client, a)["chesscom"]["username"] == "OtherChess"


def test_user_id_in_the_body_is_ignored(client, platforms):
    a, b = _signup(client, "spoof_a"), _signup(client, "spoof_b")
    b_id = client.get("/api/auth/me", headers=_h(b)).json()["id"]
    r = client.post(
        "/api/accounts/connect",
        json={"platform": "chesscom", "username": "One_Piece_45", "user_id": b_id},
        headers=_h(a),
    )
    assert r.status_code == 201
    assert "chesscom" in _accounts(client, a) and _accounts(client, b) == {}
    # And B cannot disconnect or sync A's account.
    acct = r.json()["id"]
    assert client.delete(f"/api/accounts/{acct}", headers=_h(b)).status_code == 404
    assert client.post(f"/api/accounts/{acct}/sync", headers=_h(b)).status_code == 404


def test_shared_account_games_are_separate_per_user(client, platforms):
    a, b = _signup(client, "share_a"), _signup(client, "share_b")
    ia = _connect(client, a, "chesscom", "One_Piece_45").json()["id"]
    ib = _connect(client, b, "chesscom", "One_Piece_45").json()["id"]
    assert client.post(f"/api/accounts/{ia}/sync", headers=_h(a)).json()["imported"] == 1
    assert client.post(f"/api/accounts/{ib}/sync", headers=_h(b)).json()["imported"] == 1
    ga = client.get("/api/games", headers=_h(a)).json()["games"][0]
    gb = client.get("/api/games", headers=_h(b)).json()["games"][0]
    assert ga["id"] != gb["id"]  # each user has their own copy
    assert client.get(f"/api/games/{gb['id']}", headers=_h(a)).status_code == 404


# ------------------------------------------------------------------ scenario 10

def test_games_and_analysis_work_after_disconnect(client, platforms, monkeypatch):
    a = _signup(client, "indep_a")
    acct = _connect(client, a, "chesscom", "One_Piece_45").json()["id"]
    client.post(f"/api/accounts/{acct}/sync", headers=_h(a))
    game_id = client.get("/api/games", headers=_h(a)).json()["games"][0]["id"]
    assert client.delete(f"/api/accounts/{acct}", headers=_h(a)).status_code == 200

    from test_analysis import FAKE_RESULT
    monkeypatch.setattr(engine_svc, "analyze_game", lambda *a, **k: FAKE_RESULT)
    assert client.get(f"/api/games/{game_id}", headers=_h(a)).status_code == 200
    assert client.post(f"/api/games/{game_id}/analyze?depth=10", headers=_h(a)).status_code == 202
    for _ in range(100):
        body = client.get(f"/api/games/{game_id}/analysis", headers=_h(a)).json()
        if body["status"] != "pending":
            break
        time.sleep(0.05)
    assert body["status"] == "done", body


# ------------------------------------------------------------------ migration

def _legacy_db(tmp_path):
    eng = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    with eng.begin() as c:
        c.execute(text(
            "CREATE TABLE connected_accounts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, "
            "platform VARCHAR(16) NOT NULL, platform_username VARCHAR(64) NOT NULL, "
            "platform_username_norm VARCHAR(64) NOT NULL, created_at DATETIME NOT NULL, "
            "UNIQUE (user_id, platform, platform_username_norm))"
        ))
        c.execute(text("CREATE TABLE games (id INTEGER PRIMARY KEY, user_id INTEGER, account_id INTEGER)"))
        rows = [
            (1, 3, "chesscom", "hikaru", "2026-01-01"),
            (2, 3, "chesscom", "One_Piece_45", "2026-02-01"),   # newer: kept
            (3, 7, "chesscom", "One_Piece_45", "2026-01-15"),   # other user, same name
            (4, 3, "lichess", "Priyanshu123", "2026-01-05"),
        ]
        for r in rows:
            c.execute(text(
                "INSERT INTO connected_accounts VALUES (:i, :u, :p, :n, lower(:n), :t)"
            ), dict(zip("iupnt", r)))
        c.execute(text("INSERT INTO games VALUES (10, 3, 1), (11, 3, 2), (12, 7, 3)"))
    return eng


def test_migration_keeps_newest_account_and_all_games(tmp_path):
    eng = _legacy_db(tmp_path)
    removed = enforce_one_account_per_platform(eng)
    assert removed == [{"user_id": 3, "platform": "chesscom", "username": "hikaru", "kept": "One_Piece_45"}]
    with eng.connect() as c:
        accts = c.execute(text("SELECT user_id, platform, platform_username FROM connected_accounts ORDER BY id")).all()
        assert accts == [(3, "chesscom", "One_Piece_45"), (7, "chesscom", "One_Piece_45"), (3, "lichess", "Priyanshu123")]
        # Every game kept; hikaru's game is unlinked, the others untouched.
        assert c.execute(text("SELECT id, account_id FROM games ORDER BY id")).all() == [(10, None), (11, 2), (12, 3)]
        names = [r[0] for r in c.execute(text("SELECT name FROM sqlite_master WHERE type='index'"))]
        assert ONE_ACCOUNT_PER_PLATFORM_INDEX in names
    # The constraint now holds...
    with pytest.raises(IntegrityError), eng.begin() as c:
        c.execute(text("INSERT INTO connected_accounts VALUES (9, 3, 'chesscom', 'x', 'x', '2026-03-01')"))
    # ...while another user can still link the same username.
    with eng.begin() as c:
        c.execute(text("INSERT INTO connected_accounts VALUES (9, 8, 'chesscom', 'One_Piece_45', 'one_piece_45', '2026-03-01')"))
    # Idempotent: a second run changes nothing.
    assert enforce_one_account_per_platform(eng) == []
