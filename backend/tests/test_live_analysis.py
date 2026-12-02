"""Live analysis channels on /engine/evaluate (interactive analysis board).

A request on a channel supersedes the previous one: the older search stops
while queued for the engine slot or mid-search, is never cached, and the
route answers 409. Requests without a channel behave exactly as before.
"""

import threading
import time

import chess
import chess.engine
import pytest
from fastapi.testclient import TestClient

from app.db.base import SessionLocal
from app.models.analysis import PositionAnalysis
from app.services import candidates, stockfish
from app.services.engine_slots import slots

from test_review_coach import _auth, _signup


class _FakeAnalysis:
    """Stands in for chess.engine.SimpleAnalysisResult: one info per depth."""

    def __init__(self, board: chess.Board, depth: int, multipv: int, delay: float, log: dict):
        self.board, self.depth, self.n_pv, self.delay, self.log = board, depth, multipv, delay, log
        self._latest: list[dict] = []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def __iter__(self):
        moves = list(self.board.legal_moves)[: self.n_pv]
        for d in range(1, self.depth + 1):
            time.sleep(self.delay)
            self.log["depth_reached"] = d
            self._latest = [
                {"depth": d, "multipv": i + 1, "pv": [m], "score": chess.engine.PovScore(chess.engine.Cp(30 - 10 * i), chess.WHITE)}
                for i, m in enumerate(moves)
            ]
            yield self._latest[0]

    def stop(self):
        self.log["stopped"] = True

    @property
    def multipv(self):
        return self._latest


class _FakeEngine:
    def __init__(self, delay: float, log: dict):
        self.delay, self.log = delay, log

    def analysis(self, board, limit, multipv=1):
        self.log["started"] = True
        return _FakeAnalysis(board, limit.depth, multipv, self.delay, log=self.log)

    def quit(self):
        self.log["quit"] = True


def _fake_popen(monkeypatch, delay=0.0):
    log: dict = {}
    monkeypatch.setattr(stockfish, "popen_engine", lambda *a, **k: _FakeEngine(delay, log))
    return log


FEN_A = "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1"
FEN_B = "rnbqkbnr/pppppppp/8/8/8/2N5/PPPPPPPP/R1BQKBNR b KQkq - 1 1"


def _cached(fen: str) -> int:
    db = SessionLocal()
    try:
        return db.query(PositionAnalysis).filter(PositionAnalysis.fen == fen).count()
    finally:
        db.close()


def test_channel_search_completes_and_caches(client: TestClient, monkeypatch):
    _fake_popen(monkeypatch)
    db = SessionLocal()
    try:
        res = candidates.evaluate_position(db, FEN_A, 6, 3, "sf", channel="t:complete")
    finally:
        db.close()
    assert res["cached"] is False and res["depth"] == 6 and len(res["candidates"]) == 3
    assert res["candidates"][0]["cp"] == 30 and res["evaluation"] == {"cp": 30, "mate": None}
    assert _cached(FEN_A) == 1


def test_superseded_while_queued_never_starts_engine(client: TestClient, monkeypatch):
    log = _fake_popen(monkeypatch)
    out: dict = {}
    slots.acquire()  # something else holds the only engine slot

    def older():
        db = SessionLocal()
        try:
            candidates.evaluate_position(db, FEN_B, 8, 3, "sf", channel="t:queued")
            out["result"] = "finished"
        except candidates.SearchSuperseded:
            out["result"] = "superseded"
        finally:
            db.close()

    t = threading.Thread(target=older)
    t.start()
    time.sleep(0.3)
    assert slots.contended()  # it is genuinely waiting for the slot
    candidates.CHANNELS.claim("t:queued")  # a newer position arrives
    t.join(timeout=5)
    slots.release()
    assert out["result"] == "superseded"
    assert "started" not in log  # the engine was never spawned for it
    assert _cached(FEN_B) == 0


def test_superseded_mid_search_stops_engine_and_frees_slot(client: TestClient, monkeypatch):
    log = _fake_popen(monkeypatch, delay=0.05)
    out: dict = {}
    fen = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1"

    def older():
        db = SessionLocal()
        try:
            candidates.evaluate_position(db, fen, 20, 3, "sf", channel="t:mid")
            out["result"] = "finished"
        except candidates.SearchSuperseded:
            out["result"] = "superseded"
        finally:
            db.close()

    t = threading.Thread(target=older)
    t.start()
    for _ in range(100):
        if log.get("depth_reached", 0) >= 3:
            break
        time.sleep(0.02)
    candidates.CHANNELS.claim("t:mid")
    t.join(timeout=5)
    assert out["result"] == "superseded"
    assert log.get("stopped") and log.get("quit")
    assert log["depth_reached"] < 20
    assert _cached(fen) == 0
    # the slot was released: an unrelated caller gets it immediately
    slots.acquire(timeout=1)
    slots.release()


def test_other_channels_are_independent(client: TestClient, monkeypatch):
    _fake_popen(monkeypatch)
    candidates.CHANNELS.claim("t:other-1")
    db = SessionLocal()
    try:
        fen = "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1"
        res = candidates.evaluate_position(db, fen, 4, 2, "sf", channel="t:other-2")
    finally:
        db.close()
    assert res["cached"] is False and len(res["candidates"]) == 2


def test_route_maps_superseded_to_409_and_scopes_channel_per_user(client: TestClient, monkeypatch):
    uid, token = _signup(client, "live_ch", "livech@example.com")
    seen: list = []

    def fake(db, fen, depth, multipv, engine_path=None, channel=None):
        seen.append(channel)
        raise candidates.SearchSuperseded()

    monkeypatch.setattr(candidates, "evaluate_position", fake)
    fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    r = client.post("/api/engine/evaluate", json={"fen": fen, "depth": 10, "channel": "board-1"}, headers=_auth(token))
    assert r.status_code == 409, r.text
    assert seen == [f"{uid}:board-1"]

    # no channel -> legacy behaviour (no supersession key)
    seen.clear()
    monkeypatch.setattr(candidates, "evaluate_position",
                        lambda db, fen, depth, multipv, engine_path=None, channel=None: (seen.append(channel), {
                            "fen": fen, "depth": depth, "multipv": multipv, "candidates": [], "game_over": False,
                            "result_note": None, "evaluation": None, "cached": True})[1])
    r2 = client.post("/api/engine/evaluate", json={"fen": fen, "depth": 10}, headers=_auth(token))
    assert r2.status_code == 200 and seen == [None]


@pytest.mark.parametrize("bad", ["has space", "x" * 65, "semi;colon"])
def test_route_rejects_bad_channel_ids(client: TestClient, bad):
    _uid, token = _signup(client, f"live_bad_{abs(hash(bad)) % 10000}", f"livebad{abs(hash(bad)) % 10000}@example.com")
    fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    r = client.post("/api/engine/evaluate", json={"fen": fen, "channel": bad}, headers=_auth(token))
    assert r.status_code == 422
