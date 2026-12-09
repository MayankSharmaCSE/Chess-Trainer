"""Sync pipeline regressions: orphan re-linking (the reconnect-after-disconnect
bug), honest sync statuses, rate-limit/unreachable handling, Lichess isolation
and the startup data repair. Unique usernames/emails — shared SQLite file.
"""

from datetime import datetime, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

import app.api.routes_sync as routes_sync
from app.db.base import SessionLocal, init_db
from app.models.account import ConnectedAccount
from app.models.game import Game

PLAYED = datetime(2026, 2, 1, 12, 0, tzinfo=timezone.utc)


def _signup(client: TestClient, username: str, email: str) -> tuple[int, str]:
    r = client.post(
        "/api/auth/signup",
        json={"username": username, "email": email, "password": "password123"},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    return body["user"]["id"], body["access_token"]


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _item(owner: str, ext: str, opponent: str = "SomeOpponent") -> dict:
    return {
        "external_id": f"https://www.chess.com/game/live/{ext}",
        "url": f"https://www.chess.com/game/live/{ext}",
        "pgn": f'[White "{owner}"]\n\n1. e4 e5 1-0',
        "white_username": owner,
        "black_username": opponent,
        "white_result": "win",
        "black_result": "checkmated",
        "time_control": "600",
        "rated": True,
        "played_at": PLAYED,
    }


def _mock_chesscom(monkeypatch, games_by_user: dict):
    monkeypatch.setattr(
        routes_sync.chesscom,
        "validate_chesscom_user",
        lambda username, c: username if username in games_by_user else None,
    )
    monkeypatch.setattr(
        routes_sync.chesscom,
        "fetch_chesscom_games",
        lambda username, max_games, c: list(games_by_user[username]),
    )


def _connect(client, token, name, platform="chesscom") -> int:
    r = client.post(
        "/api/accounts/connect",
        json={"platform": platform, "username": name},
        headers=_auth(token),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _seed_game(user_id: int, account_id: int | None, owner: str, ext: str,
               platform: str = "chesscom") -> int:
    db = SessionLocal()
    try:
        g = Game(
            user_id=user_id, account_id=account_id, platform=platform,
            external_id=f"https://www.chess.com/game/live/{ext}",
            pgn=f'[White "{owner}"]\n\n1. e4 e5 1-0',
            white_username=owner, black_username="LegacyOpp",
            user_color="white", user_result="win", opponent="LegacyOpp",
            played_at=PLAYED, created_at=datetime.now(timezone.utc),
        )
        db.add(g)
        db.commit()
        return g.id
    finally:
        db.close()


def test_reconnect_after_disconnect_relinks_games(client: TestClient, monkeypatch):
    """The live bug: disconnect kept games, reconnect created a NEW account id,
    dedupe skipped every game and the account showed 'No games found'."""
    _mock_chesscom(monkeypatch, {"RelinkUser": [_item("RelinkUser", "r1"), _item("RelinkUser", "r2")]})
    _, token = _signup(client, "relink_user", "relink_user@example.com")
    old_id = _connect(client, token, "RelinkUser")
    client.post(f"/api/accounts/{old_id}/sync", headers=_auth(token))
    assert client.delete(f"/api/accounts/{old_id}", headers=_auth(token)).status_code == 200

    new_id = _connect(client, token, "RelinkUser")
    s = client.post(f"/api/accounts/{new_id}/sync", headers=_auth(token)).json()
    assert s["imported"] == 0 and s["skipped"] == 2
    assert s["relinked"] == 2 and s["status"] == "synced"

    page = client.get(f"/api/games?account_id={new_id}", headers=_auth(token)).json()
    assert page["total"] == 2
    accounts = {a["id"]: a for a in client.get("/api/accounts", headers=_auth(token)).json()}
    assert accounts[new_id]["game_count"] == 2


def test_relink_covers_dead_ids_and_out_of_window_games(client: TestClient, monkeypatch):
    _mock_chesscom(monkeypatch, {"DeadIdUser": [_item("DeadIdUser", "d1")]})
    uid, token = _signup(client, "deadid_user", "deadid_user@example.com")
    # legacy rows: one points at a deleted account id, one is NULL and older
    # than anything the current fetch window returns
    _seed_game(uid, 999999, "DeadIdUser", "d1")
    _seed_game(uid, None, "DeadIdUser", "old99")
    acct = _connect(client, token, "DeadIdUser")
    s = client.post(f"/api/accounts/{acct}/sync", headers=_auth(token)).json()
    assert s["imported"] == 0 and s["skipped"] == 1 and s["relinked"] == 2
    page = client.get(f"/api/games?account_id={acct}", headers=_auth(token)).json()
    assert page["total"] == 2  # both legacy rows now visible under the account


def test_relink_never_moves_other_accounts_games(client: TestClient, monkeypatch):
    games = {
        "ShieldA": [_item("ShieldA", "s1", opponent="ShieldB")],
        "ShieldB": [_item("ShieldB", "s2", opponent="ShieldA")],
    }
    _mock_chesscom(monkeypatch, games)
    # One account per platform: ShieldB is this user's Lichess account.
    monkeypatch.setattr(routes_sync.lichess, "validate_lichess_user", lambda u, c: u if u in games else None)
    monkeypatch.setattr(routes_sync.lichess, "fetch_lichess_games", lambda u, m, c: list(games[u]))
    uid, token = _signup(client, "shield_user", "shield_user@example.com")
    id_a = _connect(client, token, "ShieldA")
    id_b = _connect(client, token, "ShieldB", platform="lichess")
    client.post(f"/api/accounts/{id_a}/sync", headers=_auth(token))
    # a NULL game played by a DIFFERENT username must not be claimed by A or B
    _seed_game(uid, None, "UnrelatedName", "u1")

    s = client.post(f"/api/accounts/{id_b}/sync", headers=_auth(token)).json()
    assert s["relinked"] == 0  # s1 belongs to live account A; u1 is not B's game
    only_a = client.get(f"/api/games?account_id={id_a}", headers=_auth(token)).json()
    only_b = client.get(f"/api/games?account_id={id_b}", headers=_auth(token)).json()
    assert only_a["total"] == 1 and only_b["total"] == 1
    db = SessionLocal()
    try:
        assert db.query(Game).filter(Game.external_id.endswith("/u1")).first().account_id is None
    finally:
        db.close()


def test_sync_status_no_games_and_failed_items(client: TestClient, monkeypatch):
    _mock_chesscom(monkeypatch, {"EmptyUser": [], "BrokenUser": [{"external_id": "", "pgn": ""}]})
    _, token = _signup(client, "status_user", "status_user@example.com")
    empty = _connect(client, token, "EmptyUser")
    s1 = client.post(f"/api/accounts/{empty}/sync", headers=_auth(token)).json()
    assert s1["status"] == "no_games" and s1["imported"] == 0

    # one Chess.com account per user: the broken account belongs to a second user
    _, token2 = _signup(client, "status_user2", "status_user2@example.com")
    broken = _connect(client, token2, "BrokenUser")
    s2 = client.post(f"/api/accounts/{broken}/sync", headers=_auth(token2)).json()
    assert s2["status"] == "failed" and s2["failed"] == 1 and s2["imported"] == 0

    # second sync of a populated account reports up_to_date, not a fake success
    _mock_chesscom(monkeypatch, {"EmptyUser": [_item("EmptyUser", "e1")]})
    client.post(f"/api/accounts/{empty}/sync", headers=_auth(token))
    s3 = client.post(f"/api/accounts/{empty}/sync", headers=_auth(token)).json()
    assert s3["status"] == "up_to_date" and s3["skipped"] == 1


def _http_error(code: int) -> httpx.HTTPStatusError:
    req = httpx.Request("GET", "https://api.chess.com/pub/player/x/games/archives")
    return httpx.HTTPStatusError(
        f"HTTP {code}", request=req, response=httpx.Response(code, request=req)
    )


def test_sync_rate_limit_and_unreachable_mark_failed(client: TestClient, monkeypatch):
    _mock_chesscom(monkeypatch, {"RateUser": [_item("RateUser", "x1")]})
    _, token = _signup(client, "rate_user", "rate_user@example.com")
    acct = _connect(client, token, "RateUser")

    def raise_429(username, max_games, c):
        raise _http_error(429)

    monkeypatch.setattr(routes_sync.chesscom, "fetch_chesscom_games", raise_429)
    r = client.post(f"/api/accounts/{acct}/sync", headers=_auth(token))
    assert r.status_code == 502 and "rate limit" in r.json()["detail"].lower()
    accounts = {a["id"]: a for a in client.get("/api/accounts", headers=_auth(token)).json()}
    assert accounts[acct]["status"] == "sync_failed"

    def raise_connect(username, max_games, c):
        raise httpx.ConnectError("boom")

    monkeypatch.setattr(routes_sync.chesscom, "fetch_chesscom_games", raise_connect)
    r2 = client.post(f"/api/accounts/{acct}/sync", headers=_auth(token))
    assert r2.status_code == 502 and "unreachable" in r2.json()["detail"].lower()

    # recovery: a successful sync clears the failed badge
    _mock_chesscom(monkeypatch, {"RateUser": [_item("RateUser", "x1")]})
    ok = client.post(f"/api/accounts/{acct}/sync", headers=_auth(token))
    assert ok.status_code == 200 and ok.json()["status"] == "synced"
    accounts = {a["id"]: a for a in client.get("/api/accounts", headers=_auth(token)).json()}
    assert accounts[acct]["status"] == "connected"


def test_lichess_sync_separate_from_chesscom(client: TestClient, monkeypatch):
    _mock_chesscom(monkeypatch, {"MixChess": [_item("MixChess", "c1")]})
    lichess_games = [{
        "external_id": "li1", "url": "https://lichess.org/li1",
        "pgn": '[White "MixLichess"]\n\n1. d4 d5 1-0',
        "white_username": "MixLichess", "black_username": "LiOpp",
        "white_result": "mate", "black_result": "mate", "_winner": "white",
        "time_control": "300+0", "rated": True, "played_at": PLAYED,
    }]
    monkeypatch.setattr(routes_sync.lichess, "validate_lichess_user", lambda u, c: u)
    monkeypatch.setattr(
        routes_sync.lichess, "fetch_lichess_games", lambda u, m, c: list(lichess_games)
    )
    _, token = _signup(client, "mix_user", "mix_user@example.com")
    chess = _connect(client, token, "MixChess")
    li = _connect(client, token, "MixLichess", platform="lichess")
    client.post(f"/api/accounts/{chess}/sync", headers=_auth(token))
    s = client.post(f"/api/accounts/{li}/sync", headers=_auth(token)).json()
    assert s["imported"] == 1 and s["status"] == "synced"

    only_li = client.get(f"/api/games?account_id={li}", headers=_auth(token)).json()
    assert only_li["total"] == 1 and only_li["games"][0]["platform"] == "lichess"
    only_ch = client.get(f"/api/games?account_id={chess}", headers=_auth(token)).json()
    assert only_ch["total"] == 1 and only_ch["games"][0]["platform"] == "chesscom"
    # re-syncing lichess must not touch the chess.com account's games
    client.post(f"/api/accounts/{li}/sync", headers=_auth(token))
    assert client.get(f"/api/games?account_id={chess}", headers=_auth(token)).json()["total"] == 1


def test_startup_repair_relinks_legacy_orphans(client: TestClient, monkeypatch):
    _mock_chesscom(monkeypatch, {"RepairUser": [_item("RepairUser", "p1")]})
    uid, token = _signup(client, "repair_user", "repair_user@example.com")
    acct = _connect(client, token, "RepairUser")
    # simulate pre-fix damage: game points at a deleted account id
    gid = _seed_game(uid, 999999, "RepairUser", "p0")
    init_db()  # startup repair runs here
    db = SessionLocal()
    try:
        assert db.get(Game, gid).account_id == acct
    finally:
        db.close()
    page = client.get(f"/api/games?account_id={acct}", headers=_auth(token)).json()
    assert page["total"] == 1


def test_connect_invalid_username_meaningful_error(client: TestClient, monkeypatch):
    _mock_chesscom(monkeypatch, {})
    _, token = _signup(client, "invalid_user", "invalid_user@example.com")
    r = client.post(
        "/api/accounts/connect",
        json={"platform": "chesscom", "username": "NoSuchPerson"},
        headers=_auth(token),
    )
    assert r.status_code == 404 and "NoSuchPerson" in r.json()["detail"]
