"""AI Chess Coach + forced re-analysis tests (provider mocked, no network).

Covers: force=true fresh runs, version bumps, pending dedupe, live progress
fields, explanation caching/invalidation, LLM failure isolation, grounding
validation (hallucinated moves rejected), summary caching per analysis
version, and engine/PGN error surfacing.
"""

import json
import threading
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app.db.base import SessionLocal
from app.models.analysis import GameAnalysis, MoveAnalysis, MoveExplanation
from app.models.game import Game
from app.services import coaching
from app.services import engine as engine_svc
from app.services import review_coach, stockfish

PGN = "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1/2-1/2"

RESULT = {
    "moves": [
        {
            "ply": 1, "played_san": "e4", "played_uci": "e2e4",
            "best_san": "e4", "best_uci": "e2e4", "pv_sans": ["e4"],
            "eval_before_cp": 30, "mate_before": None,
            "eval_after_cp": 35, "mate_after": None,
            "cp_loss": -5, "classification": "BEST", "is_user_move": True,
        },
        {
            "ply": 2, "played_san": "e5", "played_uci": "e7e5",
            "best_san": "e5", "best_uci": "e7e5", "pv_sans": ["e5"],
            "eval_before_cp": 35, "mate_before": None,
            "eval_after_cp": 30, "mate_after": None,
            "cp_loss": 5, "classification": "BEST", "is_user_move": False,
        },
        {
            "ply": 3, "played_san": "Nf3", "played_uci": "g1f3",
            "best_san": "d4", "best_uci": "d2d4", "pv_sans": ["d4", "exd4", "Nxd4"],
            "eval_before_cp": 25, "mate_before": None,
            "eval_after_cp": -310, "mate_after": None,
            "cp_loss": 335, "classification": "BLUNDER", "is_user_move": True,
        },
    ],
    "counts": {"BLUNDER": 1, "MISTAKE": 0, "INACCURACY": 0},
    "engine_version": "Stockfish 19 (mock)",
    "depth": 12,
    "method": "ep-v4",
}

COACH_REPLY = {
    "what_happened": "You developed the knight with Nf3 while the center stayed tense.",
    "why": "The evaluation swung from about +0.2 to -3.1, so this move dropped roughly three pawns.",
    "opponent_next": "The engine line continues with exd4, opening the center.",
    "better_move": "d4 strikes the center first and keeps the balance.",
    "lesson": "Check your opponent's strongest reply before committing a piece.",
}

SUMMARY_REPLY = {
    "overall": "White started well but one big slip decided the game.",
    "biggest_mistake_white": "White's worst move was Nf3, losing about three pawns.",
    "biggest_mistake_black": "Black played accurately throughout.",
    "best_tactic": "The engine's d4 strike was the key resource.",
    "critical_moment": "The critical moment was move 2 for White.",
    "opening": "The opening was handled solidly by both sides.",
    "middlegame": "The middlegame was never really reached.",
    "endgame": "The endgame was not reached in this game.",
    "lessons": ["Check forcing replies first.", "Fight for the center early.", "Stay calm after a mistake."],
    "improvements": "Train the flagged center positions from this game.",
}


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


def _seed(user_id: int, ext: str, pgn: str = PGN, done: bool = True) -> int:
    """Game + (optionally completed) analysis with the mocked verdicts."""
    db = SessionLocal()
    try:
        g = Game(user_id=user_id, platform="chesscom", external_id=ext,
                 pgn=pgn, user_color="white", white_username="CoachUser",
                 black_username="Opp", opening_name="Ruy Lopez")
        db.add(g)
        db.flush()
        if done:
            a = GameAnalysis(game_id=g.id, user_id=user_id, status="done", depth=12, method="ep-v4",
                             blunder_count=1, version=1, progress_stage="done",
                             progress_ply=3, total_plies=3)
            db.add(a)
            db.flush()
            for m in RESULT["moves"]:
                db.add(MoveAnalysis(game_id=g.id, analysis_id=a.id, **m))
        db.commit()
        return g.id
    finally:
        db.close()


def _wait(client: TestClient, gid: int, h: dict, want: str) -> dict:
    body = None
    for _ in range(200):
        r = client.get(f"/api/games/{gid}/analysis", headers=h)
        assert r.status_code == 200, r.text
        body = r.json()
        if body["status"] == want:
            return body
        time.sleep(0.05)
    raise AssertionError(f"analysis never reached {want}: {body}")


def _mock_engine(monkeypatch, result=None, error=None, gate=None, progress=False):
    calls = []

    def fake(pgn, depth, user_color, path="x", progress_cb=None):
        calls.append(1)
        if gate is not None:
            gate.wait(10)
        if progress and progress_cb is not None:
            for i in range(len(result["moves"]) + 1):
                progress_cb(i, len(result["moves"]) + 1)
        if error is not None:
            raise error
        return result

    # routes passes progress as a keyword; accept both spellings.
    def adapter(pgn, depth, user_color, path="x", progress=None, ratings=None):
        return fake(pgn, depth, user_color, path, progress_cb=progress)

    monkeypatch.setattr(engine_svc, "analyze_game", adapter)
    return calls


def _configure(monkeypatch, reply=None, error=None):
    """Enable the provider with a scripted reply; returns the call list."""
    calls = []

    def fake_complete(system, user, max_tokens=None):
        calls.append({"system": system, "user": user, "max_tokens": max_tokens})
        if error is not None:
            raise error
        return json.dumps(reply), "mock-model"

    monkeypatch.setattr(coaching, "LLM_API_KEY", "test-key")
    monkeypatch.setattr(coaching, "complete", fake_complete)
    return calls


# ------------------------------------------------------- forced re-analysis

def test_force_reruns_engine_and_bumps_version(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_force", "force@example.com")
    h = _auth(token)
    gid = _seed(uid, "force1")
    calls = _mock_engine(monkeypatch, result=RESULT)

    # Without force the stored result is served and the engine never runs.
    r = client.post(f"/api/games/{gid}/analyze?depth=12", headers=h)
    assert r.status_code == 202
    assert r.json()["status"] == "done" and r.json()["version"] == 1
    assert calls == []

    # force=true ALWAYS starts a fresh run, even at the same depth.
    r2 = client.post(f"/api/games/{gid}/analyze?depth=12&force=true", headers=h)
    assert r2.status_code == 202
    assert r2.json()["status"] == "pending" and r2.json()["version"] == 2
    body = _wait(client, gid, h, "done")
    assert len(calls) == 1
    assert body["version"] == 2
    assert len(body["moves"]) == 3
    assert body["progress_stage"] == "done"
    assert body["progress_ply"] == body["total_plies"] == 3


def test_force_invalidates_cached_explanations(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_inval", "inval@example.com")
    h = _auth(token)
    gid = _seed(uid, "inval1")
    # Configure the provider so the explanation is actually cached (an
    # unconfigured provider serves uncached rules text by design).
    _configure(monkeypatch, reply=COACH_REPLY)
    # Prime a cached explanation on the old analysis.
    r = client.get(f"/api/games/{gid}/moves/3/explanation", headers=h)
    assert r.status_code == 200
    db = SessionLocal()
    try:
        assert db.query(MoveExplanation).filter(MoveExplanation.game_id == gid).count() == 1
    finally:
        db.close()

    _mock_engine(monkeypatch, result=RESULT)
    client.post(f"/api/games/{gid}/analyze?depth=12&force=true", headers=h)
    _wait(client, gid, h, "done")
    db = SessionLocal()
    try:
        # SQLite FK cascades are off: the route must delete them explicitly.
        assert db.query(MoveExplanation).filter(MoveExplanation.game_id == gid).count() == 0
    finally:
        db.close()


def test_pending_dedupe_even_with_force(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_dedupe", "dedupe@example.com")
    h = _auth(token)
    gid = _seed(uid, "dedupe1", done=False)
    gate = threading.Event()
    calls = _mock_engine(monkeypatch, result=RESULT, gate=gate)
    try:
        r1 = client.post(f"/api/games/{gid}/analyze?depth=12", headers=h)
        assert r1.json()["status"] == "pending"
        # Second click (even Re-analyze) while running must not queue again.
        r2 = client.post(f"/api/games/{gid}/analyze?depth=12&force=true", headers=h)
        assert r2.json()["status"] == "pending"
        assert r2.json()["version"] == r1.json()["version"]
    finally:
        gate.set()
    _wait(client, gid, h, "done")
    assert len(calls) == 1


def test_progress_counters_published(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_prog", "coachprog@example.com")
    h = _auth(token)
    gid = _seed(uid, "prog1", done=False)
    _mock_engine(monkeypatch, result=RESULT, progress=True)
    client.post(f"/api/games/{gid}/analyze?depth=12", headers=h)
    body = _wait(client, gid, h, "done")
    assert body["progress_stage"] == "done"
    assert body["total_plies"] == 3


def test_invalid_pgn_fails_cleanly(client: TestClient):
    uid, token = _signup(client, "coach_badpgn", "badpgn@example.com")
    h = _auth(token)
    gid = _seed(uid, "badpgn1", pgn="", done=False)
    # Real engine service: PGN parsing fails BEFORE any Stockfish is started.
    client.post(f"/api/games/{gid}/analyze?depth=12", headers=h)
    body = _wait(client, gid, h, "failed")
    assert "Could not parse PGN" in body["error"]
    assert body["progress_stage"] == "failed"
    # Retry is allowed after a failure.
    r = client.post(f"/api/games/{gid}/analyze?depth=12", headers=h)
    assert r.json()["status"] == "pending"
    _wait(client, gid, h, "failed")


def test_missing_stockfish_surfaces_error(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_nosf", "nosf@example.com")
    h = _auth(token)
    gid = _seed(uid, "nosf1", done=False)
    _mock_engine(monkeypatch, error=stockfish.StockfishNotFoundError("Stockfish not found. Set STOCKFISH_PATH."))
    client.post(f"/api/games/{gid}/analyze?depth=12", headers=h)
    body = _wait(client, gid, h, "failed")
    assert "Stockfish not found" in body["error"]


# ------------------------------------------------------------- explanations

def test_explanation_llm_success_and_cache(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_llm", "llm@example.com")
    h = _auth(token)
    gid = _seed(uid, "llm1")
    calls = _configure(monkeypatch, reply=COACH_REPLY)

    r = client.get(f"/api/games/{gid}/moves/3/explanation", headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "llm" and body["ai_available"] is True
    assert body["coach"]["better_move"] == COACH_REPLY["better_move"]
    assert body["coach"]["lesson"] == COACH_REPLY["lesson"]
    assert len(calls) == 1
    # Full engine context reached the provider.
    assert "FEN BEFORE:" in calls[0]["user"] and "FEN AFTER:" in calls[0]["user"]
    assert "CENTIPAWN LOSS" in calls[0]["user"] and "PRINCIPAL VARIATION" in calls[0]["user"]
    assert calls[0]["max_tokens"] == 4096

    # Cached: no second provider call.
    r2 = client.get(f"/api/games/{gid}/moves/3/explanation", headers=h)
    assert r2.json()["source"] == "llm" and len(calls) == 1
    # Retry (refresh) bypasses the cache.
    r3 = client.get(f"/api/games/{gid}/moves/3/explanation?refresh=true", headers=h)
    assert r3.json()["source"] == "llm" and len(calls) == 2


def test_explanation_llm_failure_isolated_and_retryable(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_down", "down@example.com")
    h = _auth(token)
    gid = _seed(uid, "down1")
    calls = _configure(monkeypatch, error=httpx.ConnectError("provider down"))

    r = client.get(f"/api/games/{gid}/moves/3/explanation", headers=h)
    assert r.status_code == 200  # LLM failure never breaks the endpoint
    body = r.json()
    assert body["source"] == "rules-v1" and body["ai_available"] is False
    assert body["ai_error"] == review_coach.UNAVAILABLE_MSG
    assert "Nf3" in body["explanation"] and body["coach"]["lesson"]
    # Engine analysis is untouched.
    a = client.get(f"/api/games/{gid}/analysis", headers=h).json()
    assert a["status"] == "done" and len(a["moves"]) == 3
    # Failure is NOT cached: retry hits the provider again.
    client.get(f"/api/games/{gid}/moves/3/explanation?refresh=true", headers=h)
    assert len(calls) == 2


def test_explanation_hallucinated_move_rejected(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_hall", "hall@example.com")
    h = _auth(token)
    gid = _seed(uid, "hall1")
    # Bb7 is illegal in BOTH the before and after positions (blocked/absent
    # bishop paths), so the grounding check must reject the reply.
    bad = dict(COACH_REPLY, why="You should have played Bb7 instead, winning at once.")
    _configure(monkeypatch, reply=bad)
    body = client.get(f"/api/games/{gid}/moves/3/explanation", headers=h).json()
    assert body["source"] == "rules-v1" and body["ai_available"] is False


def test_explanation_not_configured_is_honest(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_nokey", "nokey@example.com")
    h = _auth(token)
    gid = _seed(uid, "nokey1")
    monkeypatch.setattr(coaching, "LLM_API_KEY", "")
    body = client.get(f"/api/games/{gid}/moves/3/explanation", headers=h).json()
    assert body["source"] == "rules-v1" and body["ai_available"] is False
    assert "not configured" in body["ai_error"]
    # Stockfish analysis remains fully available.
    assert client.get(f"/api/games/{gid}/analysis", headers=h).json()["status"] == "done"


def test_ordinary_move_skips_provider(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_ord", "ord@example.com")
    h = _auth(token)
    gid = _seed(uid, "ord1")
    calls = _configure(monkeypatch, reply=COACH_REPLY)
    body = client.get(f"/api/games/{gid}/moves/1/explanation", headers=h).json()
    assert body["source"] == "rules-v1" and body["ai_available"] is True
    assert body["coach"]["lesson"]
    assert calls == []  # BEST moves get short rules text, no paid call


def test_context_hash_tracks_engine_inputs():
    db = SessionLocal()
    try:
        m = MoveAnalysis(**RESULT["moves"][2], game_id=0, analysis_id=0)
        h1 = review_coach.context_hash(m, "fenA", "fenB")
        m.eval_after_cp = -500
        h2 = review_coach.context_hash(m, "fenA", "fenB")
        assert h1 != h2  # changed engine result invalidates the cache key
    finally:
        db.close()


def test_square_references_are_not_hallucinations():
    legal = {"Nxd7", "Qb7", "e4"}
    # "on d7" / "the d7 square" refer to squares, not pawn moves.
    assert review_coach._hallucinated("the bishop on d7 is gone", legal) == []
    assert review_coach._hallucinated("control of the d7 square matters", legal) == []
    # A genuinely invented move is still rejected.
    assert review_coach._hallucinated("you should play Qh5 here", legal) == ["Qh5"]
    # Evidence moves (with check suffixes) pass.
    assert review_coach._hallucinated("Nxd7 keeps the balance; Qb7 follows", legal) == []


# ------------------------------------------------------------------ summary

def test_summary_llm_success_cache_and_version(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_sum", "sum@example.com")
    h = _auth(token)
    gid = _seed(uid, "sum1")
    calls = _configure(monkeypatch, reply=SUMMARY_REPLY)

    r = client.get(f"/api/games/{gid}/summary", headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "llm" and body["analysis_version"] == 1
    assert body["sections"]["best_tactic"] == SUMMARY_REPLY["best_tactic"]
    assert len(body["sections"]["lessons"]) == 3
    # Highlights are computed server-side from the engine data, not the LLM.
    assert body["highlights"]["white_worst"]["ply"] == 3
    assert body["highlights"]["white_worst"]["san"] == "Nf3"
    assert body["highlights"]["accuracy"]["white"] is not None
    assert len(calls) == 1
    assert calls[0]["max_tokens"] == 8192

    # Cached per analysis version.
    client.get(f"/api/games/{gid}/summary", headers=h)
    assert len(calls) == 1
    # A new analysis version invalidates the summary cache.
    db = SessionLocal()
    try:
        a = db.query(GameAnalysis).filter(GameAnalysis.game_id == gid).first()
        a.version = 2
        db.commit()
    finally:
        db.close()
    body2 = client.get(f"/api/games/{gid}/summary", headers=h).json()
    assert body2["analysis_version"] == 2 and len(calls) == 2


@pytest.mark.parametrize("case, tactic", [("missing", None), ("null", None), ("blank", "  "), ("number", 42)])
def test_summary_uses_rules_for_invalid_best_tactic(client: TestClient, monkeypatch, case, tactic):
    uid, token = _signup(client, f"coach_tactic_{case}", f"tactic_{case}@example.com")
    gid = _seed(uid, f"tactic_{case}")
    reply = dict(SUMMARY_REPLY)
    if case == "missing":
        del reply["best_tactic"]
    else:
        reply["best_tactic"] = tactic
    _configure(monkeypatch, reply=reply)

    response = client.get(f"/api/games/{gid}/summary", headers=_auth(token))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["source"] == "llm" and body["ai_available"] is True
    assert body["sections"] == dict(SUMMARY_REPLY, best_tactic="No brilliant or great move was found by the engine.")


@pytest.mark.parametrize("key", ["overall", "lessons"])
def test_summary_rejects_other_missing_fields(client: TestClient, monkeypatch, key):
    uid, token = _signup(client, f"coach_missing_{key}", f"missing_{key}@example.com")
    gid = _seed(uid, f"missing_{key}")
    reply = {field: value for field, value in SUMMARY_REPLY.items() if field not in {"best_tactic", key}}
    _configure(monkeypatch, reply=reply)

    response = client.get(f"/api/games/{gid}/summary", headers=_auth(token))
    assert response.status_code == 200, response.text
    assert response.json()["source"] == "rules-v1"


def test_summary_not_configured_falls_back(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_sumnk", "sumnk@example.com")
    h = _auth(token)
    gid = _seed(uid, "sumnk1")
    monkeypatch.setattr(coaching, "LLM_API_KEY", "")
    body = client.get(f"/api/games/{gid}/summary", headers=h).json()
    assert body["source"] == "rules-v1" and body["ai_available"] is False
    assert "not configured" in body["ai_error"]
    assert body["sections"]["overall"] and body["highlights"]["critical"]["ply"] == 3


def test_summary_requires_done_analysis(client: TestClient):
    uid, token = _signup(client, "coach_sum404", "sum404@example.com")
    h = _auth(token)
    gid = _seed(uid, "sum4041", done=False)
    assert client.get(f"/api/games/{gid}/summary", headers=h).status_code == 404


def test_summary_hallucination_rejected(client: TestClient, monkeypatch):
    uid, token = _signup(client, "coach_sumhall", "sumhall@example.com")
    h = _auth(token)
    gid = _seed(uid, "sumhall1")
    bad = dict(SUMMARY_REPLY, best_tactic="White missed the stunning Qh5 sacrifice.")
    _configure(monkeypatch, reply=bad)
    body = client.get(f"/api/games/{gid}/summary", headers=h).json()
    assert body["source"] == "rules-v1" and body["ai_available"] is False
    assert body["ai_error"] == review_coach.UNAVAILABLE_MSG
