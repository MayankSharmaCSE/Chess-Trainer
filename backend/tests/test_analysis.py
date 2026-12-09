"""US-005 tests: classification math (no engine) + analyze endpoint flow (mocked)."""

from fastapi.testclient import TestClient

from app.services import engine as engine_svc
from app.services import classification


def _signup(client: TestClient, username: str, email: str) -> str:
    r = client.post(
        "/api/auth/signup",
        json={"username": username, "email": email, "password": "password123"},
    )
    assert r.status_code == 201, r.text
    return r.json()["access_token"]


# Classification maths lives in tests/test_review_classification.py.


FAKE_RESULT = {
    "moves": [
        {
            "ply": 1,
            "played_san": "e4",
            "played_uci": "e2e4",
            "best_san": "e4",
            "best_uci": "e2e4",
            "pv_sans": ["e4"],
            "eval_before_cp": 30,
            "mate_before": None,
            "eval_after_cp": 35,
            "mate_after": None,
            "cp_loss": -5,
            "classification": None,
            "is_user_move": True,
        },
        {
            "ply": 2,
            "played_san": "Nc6",
            "played_uci": "b8c6",
            "best_san": "e5",
            "best_uci": "e7e5",
            "pv_sans": ["e5"],
            "eval_before_cp": 35,
            "mate_before": None,
            "eval_after_cp": -320,
            "mate_after": None,
            "cp_loss": 355,
            "classification": "BLUNDER",
            "is_user_move": False,
        },
    ],
    "counts": {"BLUNDER": 1, "MISTAKE": 0, "INACCURACY": 0},
    "engine_version": "Stockfish 19 (mock)",
    "depth": 12,
    "method": classification.METHOD,
    "settings": {"depth": 12, "verify_depth": 20, "threads": 1, "hash_mb": 64, "multipv": 1},
}


def _seed_game(client: TestClient, token: str) -> int:
    # Seed via sync mock: reuse the sync test's approach with a tiny inline game.
    import app.api.routes_sync as routes_sync

    orig_validate = routes_sync.chesscom.validate_chesscom_user
    orig_fetch = routes_sync.chesscom.fetch_chesscom_games
    routes_sync.chesscom.validate_chesscom_user = lambda u, c: "EngineUser"
    routes_sync.chesscom.fetch_chesscom_games = lambda u, m, c: [
        {
            "external_id": "https://www.chess.com/game/live/engine1",
            "url": "https://www.chess.com/game/live/engine1",
            "pgn": '[White "EngineUser"]\n\n1. e4 e5 1-0',
            "white_username": "EngineUser",
            "black_username": "Opp",
            "white_rating": 1200,
            "black_rating": 1100,
            "white_result": "win",
            "black_result": "checkmated",
            "time_control": "600",
            "rated": True,
            "opening_eco": None,
            "opening_name": None,
            "played_at": None,
        }
    ]
    try:
        h = {"Authorization": f"Bearer {token}"}
        r = client.post(
            "/api/accounts/connect",
            json={"platform": "chesscom", "username": "engineuser"},
            headers=h,
        )
        assert r.status_code == 201, r.text
        s = client.post(f"/api/accounts/{r.json()['id']}/sync?max_games=5", headers=h)
        assert s.status_code == 200, s.text
    finally:
        routes_sync.chesscom.validate_chesscom_user = orig_validate
        routes_sync.chesscom.fetch_chesscom_games = orig_fetch
    lib = client.get(
        "/api/games", headers={"Authorization": f"Bearer {token}"}
    )
    return lib.json()["games"][0]["id"]


def test_analyze_flow(client: TestClient, monkeypatch):
    token = _signup(client, "engine_user", "engine@example.com")
    h = {"Authorization": f"Bearer {token}"}
    game_id = _seed_game(client, token)

    assert client.get(f"/api/games/{game_id}/analysis", headers=h).status_code == 404

    monkeypatch.setattr(
        engine_svc, "analyze_game",
        lambda pgn, depth, user_color, path="x", progress=None, ratings=None: FAKE_RESULT,
    )
    r = client.post(f"/api/games/{game_id}/analyze?depth=12", headers=h)
    assert r.status_code == 202, r.text
    # Background analysis completes asynchronously: poll until done.
    import time

    body = None
    for _ in range(100):
        g = client.get(f"/api/games/{game_id}/analysis", headers=h)
        assert g.status_code == 200, g.text
        body = g.json()
        if body["status"] == "done":
            break
        time.sleep(0.1)
    assert body is not None and body["status"] == "done", body
    assert body["blunder_count"] == 1
    assert len(body["moves"]) == 2
    assert body["moves"][1]["classification"] == "BLUNDER"
    assert body["moves"][1]["best_san"] == "e5"

    assert body["method"] == classification.METHOD
    assert body["engine_settings"]["multipv"] == 1

    # repeat same depth: no re-run, still done
    r2 = client.post(f"/api/games/{game_id}/analyze?depth=12", headers=h)
    assert r2.json()["status"] == "done"

    # bad depth rejected
    assert client.post(f"/api/games/{game_id}/analyze?depth=99", headers=h).status_code == 422
    # unknown game
    assert client.post("/api/games/999999/analyze", headers=h).status_code == 404
    # isolation
    token2 = _signup(client, "engine_other", "engine2@example.com")
    h2 = {"Authorization": f"Bearer {token2}"}
    assert client.get(f"/api/games/{game_id}/analysis", headers=h2).status_code == 404
    assert client.get(f"/api/games/{game_id}/analysis").status_code == 401
