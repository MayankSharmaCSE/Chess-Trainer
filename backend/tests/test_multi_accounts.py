"""Multi-account isolation: per-account sync stats, filtered library,
disconnect safety, legacy re-linking and account-scoped weakness queries.

A user has at most one account per platform, so the two accounts here are
one Chess.com account (MultiAcctA) and one Lichess account (MultiAcctB).

Uses unique usernames/emails — the suite shares one SQLite file.
"""

from datetime import datetime, timezone

from fastapi.testclient import TestClient

import app.api.routes_sync as routes_sync
from app.db.base import SessionLocal
from app.models.analysis import GameAnalysis
from app.models.game import Game

PLAYED = datetime(2026, 1, 10, 18, 0, tzinfo=timezone.utc)


def _signup(client: TestClient, username: str, email: str) -> str:
    r = client.post(
        "/api/auth/signup",
        json={"username": username, "email": email, "password": "password123"},
    )
    assert r.status_code == 201, r.text
    return r.json()["access_token"]


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _game(owner: str, ext: str, opponent: str) -> dict:
    return {
        "external_id": f"https://www.chess.com/game/live/{ext}",
        "url": f"https://www.chess.com/game/live/{ext}",
        "pgn": f'[White "{owner}"]\n\n1. e4 e5 1-0',
        "white_username": owner,
        "black_username": opponent,
        "white_rating": 1500,
        "black_rating": 1450,
        "white_result": "win",
        "black_result": "checkmated",
        "time_control": "600",
        "rated": True,
        "opening_eco": "C50",
        "opening_name": "Italian Game",
        "played_at": PLAYED,
    }


ACCOUNT_GAMES = {
    "MultiAcctA": [_game("MultiAcctA", "a1", "OppA1"), _game("MultiAcctA", "a2", "OppA2")],
    "MultiAcctB": [_game("MultiAcctB", "b1", "OppB1"), _game("MultiAcctB", "b2", "OppB2")],
}


def _mock_platform(monkeypatch):
    monkeypatch.setattr(
        routes_sync.chesscom,
        "validate_chesscom_user",
        lambda username, c: username if username in ACCOUNT_GAMES else None,
    )
    monkeypatch.setattr(
        routes_sync.chesscom,
        "fetch_chesscom_games",
        lambda username, max_games, c: list(ACCOUNT_GAMES[username]),
    )
    monkeypatch.setattr(
        routes_sync.lichess,
        "validate_lichess_user",
        lambda username, c: username if username in ACCOUNT_GAMES else None,
    )
    monkeypatch.setattr(
        routes_sync.lichess,
        "fetch_lichess_games",
        lambda username, max_games, c: list(ACCOUNT_GAMES[username]),
    )


def _connect(client: TestClient, token: str, name: str) -> int:
    platform = "lichess" if name == "MultiAcctB" else "chesscom"
    r = client.post(
        "/api/accounts/connect",
        json={"platform": platform, "username": name},
        headers=_auth(token),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_accounts_keep_independent_counts_and_filters(client: TestClient, monkeypatch):
    _mock_platform(monkeypatch)
    token = _signup(client, "multi_iso", "multi_iso@example.com")
    id_a = _connect(client, token, "MultiAcctA")
    id_b = _connect(client, token, "MultiAcctB")

    assert client.post(f"/api/accounts/{id_a}/sync", headers=_auth(token)).json()["imported"] == 2
    assert client.post(f"/api/accounts/{id_b}/sync", headers=_auth(token)).json()["imported"] == 2

    # game_count must be per account, not the user-wide total
    accounts = {a["id"]: a for a in client.get("/api/accounts", headers=_auth(token)).json()}
    assert accounts[id_a]["game_count"] == 2
    assert accounts[id_b]["game_count"] == 2

    # unfiltered keeps legacy behaviour: everything, newest first
    allpage = client.get("/api/games?limit=50", headers=_auth(token)).json()
    assert allpage["total"] == 4

    # account-filtered requests return only that account's games
    only_a = client.get(f"/api/games?limit=50&account_id={id_a}", headers=_auth(token)).json()
    assert only_a["total"] == 2
    assert {g["account_id"] for g in only_a["games"]} == {id_a}
    assert all(g["white_username"] == "MultiAcctA" for g in only_a["games"])

    only_b = client.get(f"/api/games?limit=50&account_id={id_b}", headers=_auth(token)).json()
    assert only_b["total"] == 2
    assert all(g["white_username"] == "MultiAcctB" for g in only_b["games"])


def test_games_account_filter_rejects_foreign_account(client: TestClient, monkeypatch):
    _mock_platform(monkeypatch)
    token = _signup(client, "multi_foreign", "multi_foreign@example.com")
    id_a = _connect(client, token, "MultiAcctA")
    client.post(f"/api/accounts/{id_a}/sync", headers=_auth(token))

    token2 = _signup(client, "multi_intruder", "multi_intruder@example.com")
    r = client.get(f"/api/games?account_id={id_a}", headers=_auth(token2))
    assert r.status_code == 404

    # a valid-but-unknown id also 404s, not an empty 200
    assert client.get("/api/games?account_id=999999", headers=_auth(token)).status_code == 404


def test_disconnect_unlinks_games_but_keeps_them(client: TestClient, monkeypatch):
    _mock_platform(monkeypatch)
    token = _signup(client, "multi_disc", "multi_disc@example.com")
    id_a = _connect(client, token, "MultiAcctA")
    id_b = _connect(client, token, "MultiAcctB")
    client.post(f"/api/accounts/{id_a}/sync", headers=_auth(token))
    client.post(f"/api/accounts/{id_b}/sync", headers=_auth(token))

    assert client.delete(f"/api/accounts/{id_b}", headers=_auth(token)).status_code == 200

    # account A untouched
    only_a = client.get(f"/api/games?account_id={id_a}", headers=_auth(token)).json()
    assert only_a["total"] == 2

    # B's games leave My Games: the library shows only live accounts' games
    allpage = client.get("/api/games?limit=50", headers=_auth(token)).json()
    assert allpage["total"] == 2
    assert all(g["account_id"] == id_a for g in allpage["games"])

    # filtering by the disconnected account now 404s
    assert client.get(f"/api/games?account_id={id_b}", headers=_auth(token)).status_code == 404

    # ...but the rows (and any analysis) are kept, unlinked, not deleted
    db = SessionLocal()
    try:
        assert db.query(Game).filter(Game.account_id == id_b).count() == 0
        kept = db.query(Game).filter(Game.white_username == "MultiAcctB", Game.account_id.is_(None)).count()
        assert kept == 2
    finally:
        db.close()

    # reconnecting the same username brings them back
    id_b2 = _connect(client, token, "MultiAcctB")
    client.post(f"/api/accounts/{id_b2}/sync", headers=_auth(token))
    assert client.get("/api/games?limit=50", headers=_auth(token)).json()["total"] == 4


def test_resync_relinks_legacy_null_account_games(client: TestClient, monkeypatch):
    _mock_platform(monkeypatch)
    uid_r = client.post(  # grab user id via signup body
        "/api/auth/signup",
        json={"username": "multi_legacy", "email": "multi_legacy@example.com",
              "password": "password123"},
    )
    assert uid_r.status_code == 201
    user_id = uid_r.json()["user"]["id"]
    token = uid_r.json()["access_token"]

    # legacy import: game exists with account_id NULL (pre-dating the link)
    db = SessionLocal()
    try:
        legacy = Game(
            user_id=user_id, platform="chesscom",
            external_id="https://www.chess.com/game/live/a1",
            pgn='[White "MultiAcctA"]\n\n1. e4 e5 1-0',
            white_username="MultiAcctA", black_username="OppA1",
            user_color="white", user_result="win", opponent="OppA1",
            played_at=PLAYED, created_at=datetime.now(timezone.utc),
        )
        db.add(legacy)
        db.commit()
    finally:
        db.close()

    id_a = _connect(client, token, "MultiAcctA")
    s = client.post(f"/api/accounts/{id_a}/sync", headers=_auth(token)).json()
    assert s["imported"] == 1 and s["skipped"] == 1  # a1 skipped (exists), a2 imported

    only_a = client.get(f"/api/games?account_id={id_a}", headers=_auth(token)).json()
    assert only_a["total"] == 2  # legacy row re-linked to the account that played it


def test_weakness_endpoints_accept_account_scope(client: TestClient, monkeypatch):
    _mock_platform(monkeypatch)
    resp = client.post(
        "/api/auth/signup",
        json={"username": "multi_weak", "email": "multi_weak@example.com",
              "password": "password123"},
    )
    assert resp.status_code == 201
    user_id = resp.json()["user"]["id"]
    token = resp.json()["access_token"]
    id_a = _connect(client, token, "MultiAcctA")
    id_b = _connect(client, token, "MultiAcctB")
    client.post(f"/api/accounts/{id_a}/sync", headers=_auth(token))
    client.post(f"/api/accounts/{id_b}/sync", headers=_auth(token))

    # mark one analyzed game per account as done (the newest row per account)
    db = SessionLocal()
    try:
        games = (
            db.query(Game)
            .filter(Game.user_id == user_id)
            .order_by(Game.id)
            .all()
        )
        by_acct = {g.account_id: g for g in games}
        for acct in (id_a, id_b):
            db.add(GameAnalysis(game_id=by_acct[acct].id, user_id=user_id,
                                status="done", depth=12))
        db.commit()
    finally:
        db.close()

    list_a = client.get(f"/api/weaknesses/games?account_id={id_a}", headers=_auth(token))
    assert list_a.status_code == 200
    assert [g["opponent"] for g in list_a.json()] == ["OppA2"]

    list_b = client.get(f"/api/weaknesses/games?account_id={id_b}", headers=_auth(token))
    assert [g["opponent"] for g in list_b.json()] == ["OppB2"]

    unscoped = client.get("/api/weaknesses/games", headers=_auth(token))
    assert len(unscoped.json()) == 2

    report = client.get(f"/api/weaknesses?account_id={id_a}", headers=_auth(token))
    assert report.status_code == 200 and report.json()["games_analyzed"] == 1

    token2 = _signup(client, "multi_weak_intruder", "multi_weak_intruder@example.com")
    bad = client.get(f"/api/weaknesses/games?account_id={id_a}", headers=_auth(token2))
    assert bad.status_code == 404
    assert client.get(f"/api/weaknesses?account_id={id_a}", headers=_auth(token2)).status_code == 404
