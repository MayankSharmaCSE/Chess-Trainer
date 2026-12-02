"""Position explanation endpoint tests (/api/engine/explain).

No real Stockfish and no network: the MultiPV pass is monkeypatched at
candidates.run_engine, the LLM at coaching.complete. Covers: rules fallback,
grounded LLM success + per-position caching, hallucination rejection, shared
FEN cache with /engine/evaluate, terminal positions, error mapping, and
original-game immutability.
"""

import httpx
from fastapi.testclient import TestClient

from app.db.base import SessionLocal
from app.models.analysis import MoveAnalysis, PositionAnalysis
from app.models.game import Game
from app.services import stockfish
from app.services.engine_slots import EngineBusyError

from test_detailed import _patch_run_engine
from test_review_coach import _auth, _configure, _seed, _signup

FEN = "rnbqkbnr/pppppppp/8/8/8/P7/1PPPPPPP/RNBQKBNR b KQkq - 0 1"
# The temp DB is shared across the session: every test uses its OWN position
# so cached coaching from another test can never leak in.
FEN_LLM = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1"
FEN_HALL = "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1"
FEN_HTTP = "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1"
FEN_SHARE = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"
FEN_IMMUT = "rnbqkbnr/pppppppp/8/8/8/1P6/P1PPPPPP/RNBQKBNR b KQkq - 0 1"

# Every move token here is a candidate or PV move from _fake_pos — grounded.
EXPLAIN_REPLY = {
    "importance": "The engine sees about one pawn of advantage; the central tension decides the plan.",
    "best_move": "The top choice is e4, holding the edge near +1.2 according to the engine.",
    "alternatives": "d4 sits 0.3 pawns behind and Nf3 another 0.3 further back.",
    "threats": "The main line e4 e5 Nf3 keeps forcing central play.",
    "plan": "Follow the principal variation with e4 and meet e5 with Nf3.",
    "opponent_reply": "Stockfish expects e5 in reply, then Nf3.",
}


def _explain(client: TestClient, h: dict, fen: str = FEN, **kw):
    return client.post("/api/engine/explain",
                       json={"fen": fen, "depth": 12, "multipv": 3, **kw}, headers=h)


def test_rules_fallback_without_llm(client: TestClient, monkeypatch):
    uid, token = _signup(client, "px_rules", "pxrules@example.com")
    h = _auth(token)
    calls = _patch_run_engine(monkeypatch)

    r = _explain(client, h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "rules-v1" and body["cached"] is False
    # every section is present and quotes real engine output
    for k in ("importance", "best_move", "alternatives", "threats", "plan", "opponent_reply"):
        assert body[k]
    assert "e4" in body["best_move"] and "+1.2" in body["importance"]
    assert "d4" in body["alternatives"] and "Nf3" in body["alternatives"]
    assert "e5" in body["opponent_reply"]
    assert len(calls) == 1


def test_llm_grounded_success_and_cache(client: TestClient, monkeypatch):
    uid, token = _signup(client, "px_llm", "pxllm@example.com")
    h = _auth(token)
    engine_calls = _patch_run_engine(monkeypatch)
    llm_calls = _configure(monkeypatch, reply=EXPLAIN_REPLY)

    r = _explain(client, h, fen=FEN_LLM)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "llm" and body["cached"] is False
    assert body["best_move"] == EXPLAIN_REPLY["best_move"]
    # the LLM received the actual FEN and the ranked Stockfish candidates
    assert FEN_LLM in llm_calls[0]["user"]
    assert "RANKED ENGINE CANDIDATES" in llm_calls[0]["user"]
    assert "1. e4" in llm_calls[0]["user"]

    # second call: prose served from PositionAnalysis.coaching, nothing re-run
    r2 = _explain(client, h, fen=FEN_LLM)
    assert r2.json()["cached"] is True
    assert r2.json()["source"] == "llm"
    assert len(engine_calls) == 1 and len(llm_calls) == 1
    db = SessionLocal()
    try:
        row = db.query(PositionAnalysis).filter(PositionAnalysis.fen == FEN_LLM).one()
        assert row.coaching and row.coaching["source"] == "llm"
    finally:
        db.close()


def test_hallucinated_reply_rejected(client: TestClient, monkeypatch):
    uid, token = _signup(client, "px_hall", "pxhall@example.com")
    h = _auth(token)
    _patch_run_engine(monkeypatch)
    bad = dict(EXPLAIN_REPLY, best_move="The engine prefers Qh5, winning material.")
    _configure(monkeypatch, reply=bad)

    r = _explain(client, h, fen=FEN_HALL)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "rules-v1"  # invented move never reaches the user
    assert "Qh5" not in body["best_move"]
    assert "e4" in body["best_move"]


def test_llm_http_error_falls_back(client: TestClient, monkeypatch):
    uid, token = _signup(client, "px_http", "pxhttp@example.com")
    h = _auth(token)
    _patch_run_engine(monkeypatch)
    _configure(monkeypatch, error=httpx.ConnectError("provider down"))

    r = _explain(client, h, fen=FEN_HTTP)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "rules-v1" and body["best_move"]


def test_shares_fen_cache_with_evaluate(client: TestClient, monkeypatch):
    uid, token = _signup(client, "px_share", "pxshare@example.com")
    h = _auth(token)
    calls = _patch_run_engine(monkeypatch)

    r = client.post("/api/engine/evaluate",
                    json={"fen": FEN_SHARE, "depth": 12, "multipv": 3}, headers=h)
    assert r.status_code == 200
    r2 = _explain(client, h, fen=FEN_SHARE)
    assert r2.status_code == 200
    assert r2.json()["cached"] is False  # prose is new even though eval was cached
    assert len(calls) == 1  # engine ran exactly once for both endpoints
    db = SessionLocal()
    try:
        rows = db.query(PositionAnalysis).filter(PositionAnalysis.fen == FEN_SHARE).all()
        assert len(rows) == 1 and rows[0].coaching is not None
    finally:
        db.close()


def test_terminal_position_short_circuit(client: TestClient, monkeypatch):
    uid, token = _signup(client, "px_term", "pxterm@example.com")
    h = _auth(token)

    def no_engine(*a, **k):  # pragma: no cover - must never be reached
        raise AssertionError("engine must not run on a terminal position")

    monkeypatch.setattr(stockfish, "popen_engine", no_engine)
    mate_fen = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3"
    r = _explain(client, h, fen=mate_fen)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "rules-v1"
    assert "Checkmate" in body["importance"]
    assert body["best_move"] == ""  # nothing to recommend on a finished game


def test_errors_mapped(client: TestClient, monkeypatch):
    uid, token = _signup(client, "px_err", "pxerr@example.com")
    h = _auth(token)
    r = _explain(client, h, fen="this is definitely not a valid chess fen!!")
    assert r.status_code == 400, r.text
    _patch_run_engine(monkeypatch, error=EngineBusyError("all slots busy"))
    r2 = _explain(client, h, fen="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")
    assert r2.status_code == 503
    _patch_run_engine(monkeypatch, error=stockfish.StockfishError("engine died"))
    r3 = _explain(client, h, fen="4k3/8/8/8/8/8/8/4K3 w - - 0 1")
    assert r3.status_code == 503


def test_requires_auth(client: TestClient):
    r = client.post("/api/engine/explain", json={"fen": FEN})
    assert r.status_code in (401, 403)


def test_original_game_never_modified(client: TestClient, monkeypatch):
    uid, token = _signup(client, "px_immut", "pximmut@example.com")
    h = _auth(token)
    gid = _seed(uid, "pximmut1")
    _patch_run_engine(monkeypatch)
    _configure(monkeypatch, reply=EXPLAIN_REPLY)
    db = SessionLocal()
    try:
        before_pgn = db.get(Game, gid).pgn
        before_moves = [
            (m.ply, m.played_san, m.classification, m.eval_after_cp)
            for m in db.query(MoveAnalysis).filter(MoveAnalysis.game_id == gid)
            .order_by(MoveAnalysis.ply).all()
        ]
    finally:
        db.close()

    # explain a user-experiment position that is NOT part of the game
    r = _explain(client, h, fen=FEN_IMMUT)
    assert r.status_code == 200
    db = SessionLocal()
    try:
        assert db.get(Game, gid).pgn == before_pgn
        after_moves = [
            (m.ply, m.played_san, m.classification, m.eval_after_cp)
            for m in db.query(MoveAnalysis).filter(MoveAnalysis.game_id == gid)
            .order_by(MoveAnalysis.ply).all()
        ]
        assert after_moves == before_moves
    finally:
        db.close()