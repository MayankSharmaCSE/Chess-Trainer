"""Detailed Summary pipeline tests (Modules 1-3, 7 + route-level Module 5).

No real Stockfish and no network: candidate MultiPV is monkeypatched at the
service boundary (detailed.evaluate_position / candidates.run_engine), the LLM
at coaching.complete. Covers: full move coverage incl. 100+ move games,
critical detection math, candidate caching, resume, version invalidation,
engine/LLM failure degradation, PGN immutability, ownership scoping.
"""

import json
import threading
import time

from fastapi.testclient import TestClient

from app.db.base import SessionLocal
from app.models.analysis import (
    DetailedSummary,
    GameAnalysis,
    MoveAnalysis,
    MoveExplanation,
    PositionAnalysis,
)
from app.models.game import Game
from app.services import candidates, coaching, detailed, review_coach, stockfish
from app.services.engine_slots import EngineBusyError

from test_review_coach import (
    COACH_REPLY,
    PGN,
    RESULT,
    _auth,
    _configure,
    _seed,
    _signup,
)

# ------------------------------------------------------------ fake engine IO


def _fake_pos(fen: str, cp_top: int = 120, gap: int = 30) -> dict:
    """A realistic 3-line MultiPV payload for any (non-terminal) FEN."""
    return {
        "fen": fen,
        "depth": 12,
        "multipv": 3,
        "game_over": False,
        "result_note": None,
        "evaluation": {"cp": cp_top, "mate": None},
        "candidates": [
            {"rank": 1, "uci": "e2e4", "san": "e4", "cp": cp_top, "mate": None,
             "pv_sans": ["e4", "e5", "Nf3"]},
            {"rank": 2, "uci": "d2d4", "san": "d4", "cp": cp_top - gap, "mate": None,
             "pv_sans": ["d4", "Nf6"]},
            {"rank": 3, "uci": "g1f3", "san": "Nf3", "cp": cp_top - 2 * gap, "mate": None,
             "pv_sans": ["Nf3", "d5"]},
        ],
    }


def _patch_candidates(monkeypatch, factory=None, error=None):
    """Intercept the MultiPV pass used by the critical-card builder."""
    calls = []

    def fake(db, fen, depth, multipv, engine_path=None):
        calls.append({"fen": fen, "depth": depth, "multipv": multipv})
        if error is not None:
            raise error
        return (factory or _fake_pos)(fen)

    monkeypatch.setattr(detailed, "evaluate_position", fake)
    return calls


def _patch_run_engine(monkeypatch, result=None, error=None):
    """Intercept the raw engine pass behind the FEN cache (route-level)."""
    calls = []

    def fake(fen, depth, multipv, engine_path=None):
        calls.append({"fen": fen, "depth": depth, "multipv": multipv})
        if error is not None:
            raise error
        return result if result is not None else _fake_pos(fen)

    monkeypatch.setattr(candidates, "run_engine", fake)
    return calls


def _wait_detailed(client: TestClient, gid: int, h: dict, want: str) -> dict:
    body = None
    for _ in range(200):
        r = client.get(f"/api/games/{gid}/detailed", headers=h)
        assert r.status_code == 200, r.text
        body = r.json()
        if body["status"] == want:
            return body
        if body["status"] == "failed" and want != "failed":
            raise AssertionError(f"detailed build failed: {body['error']}")
        time.sleep(0.05)
    raise AssertionError(f"detailed never reached {want}: {body}")


# ------------------------------------------------- Module 1: move coverage


def test_full_build_covers_every_move(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_full", "detfull@example.com")
    h = _auth(token)
    gid = _seed(uid, "detfull1")
    cand_calls = _patch_candidates(monkeypatch)

    r = client.post(f"/api/games/{gid}/detailed", headers=h)
    assert r.status_code == 202, r.text
    body = _wait_detailed(client, gid, h, "done")
    data = body["data"]

    # every ply of the PGN has an entry, in order, with engine facts
    assert [e["ply"] for e in data["moves"]] == [1, 2, 3]
    for e in data["moves"]:
        assert {"san", "side", "classification", "eval_before", "eval_after",
                "explanation", "phase", "optimal", "source"} <= set(e)
    assert data["moves"][0]["san"] == "e4" and data["moves"][0]["side"] == "White"
    # best alternative only when the played move differs from the engine's
    assert data["moves"][2]["best_san"] == "d4"
    assert data["moves"][0]["best_san"] is None
    # one candidate pass per critical position, MultiPV=3 for real ranks
    assert cand_calls and all(c["multipv"] == 3 for c in cand_calls)
    blunder = next(c for c in data["critical"] if c["ply"] == 3)
    assert [x["rank"] for x in blunder["candidates"]] == [1, 2, 3]
    assert blunder["reasons"]  # blunder + swing reasons from stored evidence
    assert data["overview"]["opening"] == "Ruy Lopez"
    assert data["overview"]["total_plies"] == 3
    assert data["meta"]["complete"] is True


def test_long_game_all_moves_analyzed(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_long", "detlong@example.com")
    h = _auth(token)
    # Knight-shuffle cycle (Nf3 Nf6 Ng1 Ng8) is legal forever: 124 plies,
    # a >100-move game per Module 8.
    cyc = ["Nf3", "Nf6", "Ng1", "Ng8"]
    sans = [cyc[i % 4] for i in range(124)]
    body_txt = " ".join(
        f"{k} {sans[2 * k - 2]} {sans[2 * k - 1]}" for k in range(1, 63)
    )
    pgn = f"{body_txt} *"
    gid = _seed(uid, "detlong1", pgn=pgn)
    assert len(detailed.walk_fens(pgn)) == 124
    db = SessionLocal()
    try:
        # _seed stored plies 1-3; add a row for every remaining ply
        a = db.query(GameAnalysis).filter(GameAnalysis.game_id == gid).first()
        for p in range(4, 125):
            db.add(MoveAnalysis(
                game_id=gid, analysis_id=a.id, ply=p,
                played_san=sans[p - 1], played_uci="g1f3", best_uci="g1f3",
                best_san=None, pv_sans=[],
                eval_before_cp=20, eval_after_cp=20, cp_loss=0,
                classification="BEST", is_user_move=p % 2 == 1,
            ))
        db.commit()
    finally:
        db.close()
    engine_calls = _patch_run_engine(monkeypatch)
    _patch_candidates(monkeypatch)

    r = client.post(f"/api/games/{gid}/detailed", headers=h)
    assert r.status_code == 202
    body = _wait_detailed(client, gid, h, "done")
    entries = body["data"]["moves"]
    assert len(entries) == 124
    assert [e["ply"] for e in entries] == list(range(1, 125))
    assert all(e["explanation"] for e in entries)  # every move gets an explanation
    # All-BEST shuffle moves are never critical: only the seeded ply-3 blunder is.
    assert [c["ply"] for c in body["data"]["critical"]] == [3]
    fen = detailed.walk_fens(pgn)[124][1]
    for _ in range(2):
        rr = client.post("/api/engine/evaluate",
                         json={"fen": fen, "depth": 12, "multipv": 3}, headers=h)
        assert rr.status_code == 200
    assert len(engine_calls) == 1


# --------------------------------------------- Module 2: critical detection


def _mv(ply: int, **kw) -> MoveAnalysis:
    base = dict(
        ply=ply, played_san="e4", played_uci="e2e4", cp_loss=0,
        classification="BEST", eval_before_cp=0, eval_after_cp=0,
        mate_before=None, mate_after=None,
    )
    return MoveAnalysis(game_id=0, analysis_id=0, **{**base, **kw})


def test_detect_critical_reasons_and_merge():
    moves = [
        # ply 2: opening blunder (big mover-perspective drop for White)
        _mv(2, played_san="Qh5", classification="BLUNDER", cp_loss=350,
            eval_before_cp=20, eval_after_cp=-330),
        # ply 10: missed mate — Black (mover) had a winning mate, played on
        _mv(10, classification="MISS", cp_loss=100,
            eval_before_cp=None, mate_before=-3, eval_after_cp=80, mate_after=None),
        # ply 11 + 12: adjacent swings must merge into one moment
        _mv(11, classification="INACCURACY", cp_loss=60,
            eval_before_cp=10, eval_after_cp=-220),
        _mv(12, classification="INACCURACY", cp_loss=80,
            eval_before_cp=-220, eval_after_cp=-450),
    ]
    crit = detailed.detect_critical(moves)
    plies = [c["ply"] for c in crit]
    assert 2 in plies and 10 in plies
    # adjacency: only one of the 11/12 pair survives (the higher-scored one)
    assert not (11 in plies and 12 in plies)
    r2 = next(c for c in crit if c["ply"] == 2)
    assert "blunder" in r2["reasons"] and "critical opening decision" in r2["reasons"]
    r10 = next(c for c in crit if c["ply"] == 10)
    assert "missed checkmate" in r10["reasons"]


def test_detect_critical_cap_and_ordering():
    moves = [
        _mv(p, classification="BLUNDER", cp_loss=400,
            eval_before_cp=400, eval_after_cp=-100)
        for p in range(1, 41)
    ]
    crit = detailed.detect_critical(moves)
    assert len(crit) <= detailed.MAX_CRITICAL
    assert [c["ply"] for c in crit] == sorted(c["ply"] for c in crit)


def test_forced_flag_from_candidate_gap(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_forced", "detforced@example.com")
    h = _auth(token)
    gid = _seed(uid, "detforced1")
    # top vs 2nd gap of 200cp for the mover, and the top candidate IS the
    # engine's stored best move -> the played-then-forced patch applies
    def forced_fen(fen):
        res = _fake_pos(fen, cp_top=300, gap=200)
        res["candidates"][0].update({"san": "Nf3", "uci": "g1f3"})
        return res

    _patch_candidates(monkeypatch, factory=forced_fen)
    client.post(f"/api/games/{gid}/detailed", headers=h)
    body = _wait_detailed(client, gid, h, "done")
    card = next(c for c in body["data"]["critical"] if c["ply"] == 3)
    assert card["forced"] is True
    entry = next(e for e in body["data"]["moves"] if e["ply"] == 3)
    assert entry["forced"] is True  # patched onto the move-by-move row too


# ------------------------------------------- Module 3: candidates + caching


def test_engine_evaluate_route_and_fen_cache(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_eval", "deteval@example.com")
    h = _auth(token)
    calls = _patch_run_engine(monkeypatch)

    fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
    r = client.post("/api/engine/evaluate", json={"fen": fen, "depth": 12, "multipv": 3}, headers=h)
    assert r.status_code == 200, r.text
    first = r.json()
    assert first["cached"] is False and first["game_over"] is False
    assert [c["san"] for c in first["candidates"]] == ["e4", "d4", "Nf3"]

    # second call: served from position_analyses, engine never re-run
    r2 = client.post("/api/engine/evaluate", json={"fen": fen, "depth": 12, "multipv": 3}, headers=h)
    assert r2.json()["cached"] is True
    assert len(calls) == 1
    db = SessionLocal()
    try:
        assert db.query(PositionAnalysis).filter(PositionAnalysis.fen == fen).count() == 1
    finally:
        db.close()


def test_engine_evaluate_terminal_position(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_term", "detterm@example.com")
    h = _auth(token)

    def no_engine(*a, **k):  # pragma: no cover - must never be reached
        raise AssertionError("engine must not run on a terminal position")

    monkeypatch.setattr(stockfish, "popen_engine", no_engine)
    # Légal's mate (1. f3 e5 2. g4 Qh4#): White to move is checkmate.
    mate_fen = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3"
    r = client.post("/api/engine/evaluate", json={"fen": mate_fen, "multipv": 3}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["game_over"] is True and body["candidates"] == []
    assert body["result_note"] == "Checkmate"
    assert body["evaluation"] == {"cp": None, "mate": 0, "side": "black"}


def test_engine_evaluate_errors_mapped(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_err", "deter@example.com")
    h = _auth(token)
    # malformed FEN (schema-length OK) -> 400 before any engine touch
    r = client.post("/api/engine/evaluate",
                    json={"fen": "this is definitely not a valid chess fen!!", "multipv": 3}, headers=h)
    assert r.status_code == 400, r.text
    # busy engine -> 503
    _patch_run_engine(monkeypatch, error=EngineBusyError("all slots busy"))
    fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    r2 = client.post("/api/engine/evaluate", json={"fen": fen}, headers=h)
    assert r2.status_code == 503
    # stockfish crash -> 503
    _patch_run_engine(monkeypatch, error=stockfish.StockfishError("engine died"))
    r3 = client.post("/api/engine/evaluate",
                     json={"fen": "4k3/8/8/8/8/8/8/4K3 w - - 0 1", "depth": 10}, headers=h)
    assert r3.status_code == 503


# ------------------------------------------ Module 7: resume / cache / reuse


def test_no_analysis_conflict_and_pending_dedupe(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_dedupe", "detdedupe@example.com")
    h = _auth(token)
    gid = _seed(uid, "dedupe-noanalysis", done=False)
    r = client.post(f"/api/games/{gid}/detailed", headers=h)
    assert r.status_code == 409
    assert "Stockfish analysis" in r.json()["detail"]

    gid2 = _seed(uid, "dedupe2")
    started = threading.Event()
    release = threading.Event()

    def blocking_build(db, game, analysis, row, on_progress):
        started.set()
        release.wait(10)
        return {"moves": [], "critical": [], "overview": {}, "meta": {"complete": True}}

    monkeypatch.setattr(detailed, "build", blocking_build)
    client.post(f"/api/games/{gid2}/detailed", headers=h)
    started.wait(5)
    try:
        r2 = client.post(f"/api/games/{gid2}/detailed", headers=h)
        assert r2.json()["status"] in ("pending", "building")
    finally:
        release.set()


def test_resume_skips_finished_plies(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_resume", "detresume@example.com")
    h = _auth(token)
    gid = _seed(uid, "resume1")
    # A prior interrupted run left ply 1 finished in the persisted partial data.
    db = SessionLocal()
    try:
        row = DetailedSummary(game_id=gid, user_id=uid, analysis_version=1, status="failed",
                              error="interrupted",
                              data={"moves": [{
                                  "ply": 1, "move_no": 1, "side": "White", "san": "e4",
                                  "classification": "BEST", "eval_before": "+0.30",
                                  "eval_after": "+0.35", "cp_loss": -5, "phase": "Opening",
                                  "optimal": True, "best_san": None, "pv_sans": ["e4"],
                                  "explanation": "RESUMED-SENTINEL", "coach": None,
                                  "source": "rules-v1", "forced": False,
                              }], "meta": {"llm_moves": 0}})
        db.add(row)
        db.commit()
    finally:
        db.close()

    exp_calls = []
    real_get = review_coach.get_explanation

    def spy_get(db_, game, move, refresh=False):
        exp_calls.append(move.ply)
        return real_get(db_, game, move, refresh)

    monkeypatch.setattr(review_coach, "get_explanation", spy_get)
    _patch_candidates(monkeypatch)

    client.post(f"/api/games/{gid}/detailed", headers=h)  # failed -> resume, not reset
    body = _wait_detailed(client, gid, h, "done")
    assert 1 not in exp_calls  # ply 1 was NOT re-explained
    assert sorted(exp_calls) == [2, 3]
    e1 = next(e for e in body["data"]["moves"] if e["ply"] == 1)
    assert e1["explanation"] == "RESUMED-SENTINEL"
    assert len(body["data"]["moves"]) == 3


def test_reanalysis_version_invalidates(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_stale", "detstale@example.com")
    h = _auth(token)
    gid = _seed(uid, "stale1")
    _patch_candidates(monkeypatch)
    client.post(f"/api/games/{gid}/detailed", headers=h)
    _wait_detailed(client, gid, h, "done")

    db = SessionLocal()
    try:  # a fresh Stockfish run bumps the analysis version
        a = db.query(GameAnalysis).filter(GameAnalysis.game_id == gid).first()
        a.version = 2
        db.commit()
    finally:
        db.close()

    r = client.post(f"/api/games/{gid}/detailed", headers=h)
    assert r.status_code == 202
    assert r.json()["status"] == "pending" and r.json()["analysis_version"] == 2
    body = _wait_detailed(client, gid, h, "done")
    assert body["analysis_version"] == 2


def test_llm_failure_degrades_to_rules(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_llmfail", "detllmfail@example.com")
    h = _auth(token)
    gid = _seed(uid, "llmfail1")
    _configure(monkeypatch, reply=COACH_REPLY)  # for explanations
    _patch_candidates(monkeypatch)

    # sabotage ONLY the critical-position LLM call with a hallucinated move
    real_complete = coaching.complete

    def flaky(system, user, max_tokens=None):
        if system is detailed.CRIT_SYSTEM:
            return json.dumps({"why_matters": "Qh7! mates instantly.",
                               "best_continuation": "Qh7 is best.",
                               "comparison": "Qh7 beats everything."}), "mock"
        return real_complete(system, user, max_tokens=max_tokens)

    monkeypatch.setattr(coaching, "complete", flaky)
    client.post(f"/api/games/{gid}/detailed", headers=h)
    body = _wait_detailed(client, gid, h, "done")
    for card in body["data"]["critical"]:
        # invented moves never survive: card keeps grounded rules text
        assert card["source"] == "rules-v1"
        assert "Qh7" not in (card["why_matters"] or "")
        assert card["candidates"]  # engine data survives the prose fallback
    assert body["status"] == "done"


def test_engine_busy_partial_then_retry(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_partial", "detpartial@example.com")
    h = _auth(token)
    gid = _seed(uid, "partial1")
    _patch_candidates(monkeypatch, error=EngineBusyError("slots full"))
    client.post(f"/api/games/{gid}/detailed", headers=h)
    body = _wait_detailed(client, gid, h, "partial")
    assert body["data"]["meta"]["complete"] is False
    assert all(c["candidates_error"] for c in body["data"]["critical"])
    assert len(body["data"]["moves"]) == 3  # move coverage is still complete

    # retry reuses everything and now gets candidates
    calls = _patch_candidates(monkeypatch)
    client.post(f"/api/games/{gid}/detailed", headers=h)
    body2 = _wait_detailed(client, gid, h, "done")
    assert body2["data"]["meta"]["complete"] is True
    assert all(c["candidates"] for c in body2["data"]["critical"])
    assert calls  # second build actually asked for candidates


# ------------------------------------- protection of original game records


def _snapshot(gid: int) -> dict:
    db = SessionLocal()
    try:
        g = db.get(Game, gid)
        return {
            "pgn": g.pgn,
            "moves": [(m.ply, m.played_san, m.classification, m.eval_after_cp)
                      for m in db.query(MoveAnalysis).filter(MoveAnalysis.game_id == gid)
                      .order_by(MoveAnalysis.ply)],
            "exps": [(e.ply, e.source) for e in
                     db.query(MoveExplanation).filter(MoveExplanation.game_id == gid)],
        }
    finally:
        db.close()


def test_original_records_untouched(client: TestClient, monkeypatch):
    uid, token = _signup(client, "det_safe", "detsafe@example.com")
    h = _auth(token)
    gid = _seed(uid, "safe1")
    before = _snapshot(gid)
    _patch_candidates(monkeypatch)
    client.post(f"/api/games/{gid}/detailed", headers=h)
    _wait_detailed(client, gid, h, "done")
    # live exploration of arbitrary variation positions too
    fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    _patch_run_engine(monkeypatch)
    for _ in range(3):
        client.post("/api/engine/evaluate", json={"fen": fen, "depth": 10, "multipv": 3}, headers=h)
    after = _snapshot(gid)
    # Original PGN and every engine row are byte-identical after build+exploring.
    assert after["pgn"] == before["pgn"]
    assert after["moves"] == before["moves"]
    # Explanations are append-only cache rows: nothing pre-existing changed.
    assert all(e in after["exps"] for e in before["exps"])


def test_ownership_scoping(client: TestClient):
    uid_a, tok_a = _signup(client, "det_ownerA", "ownerA@example.com")
    uid_b, tok_b = _signup(client, "det_ownerB", "ownerB@example.com")
    gid = _seed(uid_a, "owner1")
    assert client.post(f"/api/games/{gid}/detailed", headers=_auth(tok_b)).status_code == 404
    assert client.get(f"/api/games/{gid}/detailed", headers=_auth(tok_b)).status_code == 404
    assert client.get(f"/api/games/{gid}/detailed", headers=_auth(tok_a)).status_code == 404  # none yet


def test_reset_interrupted_marks_failed(client: TestClient):
    from app.api.routes_detailed import reset_interrupted_detailed

    uid, token = _signup(client, "det_reset", "detreset@example.com")
    gid = _seed(uid, "reset1")
    db = SessionLocal()
    try:
        db.add_all([
            DetailedSummary(game_id=gid, user_id=uid, status="pending"),
            DetailedSummary(game_id=gid + 10_000, user_id=uid, status="building"),
        ])
        db.commit()
        assert reset_interrupted_detailed() >= 2
        rows = db.query(DetailedSummary).filter(DetailedSummary.user_id == uid).all()
        assert all(r.status == "failed" and r.error for r in rows)
    finally:
        db.close()


# ------------------------------- partial payload contract (crash regression)


def test_get_during_build_returns_partial_payload(client: TestClient):
    """GET mid-build exposes ONLY finished sections — never a full-summary shape.

    This is the exact payload that crashed the frontend (data.overview.result
    on a {moves, meta} dict). The contract stays partial-by-design so resume
    and live progress work; clients must normalize before rendering.
    """
    uid, token = _signup(client, "det_wire", "detwire@example.com")
    h = _auth(token)
    gid = _seed(uid, "wire1")
    db = SessionLocal()
    try:
        db.add(DetailedSummary(
            game_id=gid, user_id=uid, status="building", analysis_version=1,
            progress_stage="explaining", progress_ply=8, total_plies=33,
            data={"moves": [{"ply": 1, "san": "e4"}], "meta": {"llm_moves": 0, "complete": False}},
        ))
        db.commit()
    finally:
        db.close()
    r = client.get(f"/api/games/{gid}/detailed", headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "building"
    assert set(body["data"].keys()) == {"moves", "meta"}
    assert "overview" not in body["data"] and "critical" not in body["data"]
    assert body["data"]["meta"]["complete"] is False


def test_build_persists_incomplete_partial_steps(client: TestClient, monkeypatch):
    """The resumable mid-build snapshot is explicitly marked incomplete."""
    import copy

    uid, token = _signup(client, "det_persist", "detpersist@example.com")
    h = _auth(token)
    cyc = ["Nf3", "Nf6", "Ng1", "Ng8"]
    sans = [cyc[i % 4] for i in range(12)]
    pgn = " ".join(f"{k} {sans[2 * k - 2]} {sans[2 * k - 1]}" for k in range(1, 7)) + " *"
    gid = _seed(uid, "persist1", pgn=pgn)
    db = SessionLocal()
    try:
        a = db.query(GameAnalysis).filter(GameAnalysis.game_id == gid).first()
        for p in range(4, 13):
            db.add(MoveAnalysis(
                game_id=gid, analysis_id=a.id, ply=p,
                played_san=sans[p - 1], played_uci="g1f3", best_uci="g1f3",
                best_san=None, pv_sans=[],
                eval_before_cp=20, eval_after_cp=20, cp_loss=0,
                classification="BEST", is_user_move=p % 2 == 1,
            ))
        db.commit()
    finally:
        db.close()
    _patch_candidates(monkeypatch)

    captured = {}
    real_get = review_coach.get_explanation

    def spy(db, game, m):
        # ply 9 runs right after the first partial persist (i == 7, ply 8)
        if m.ply == 9 and "data" not in captured:
            row = db.query(DetailedSummary).filter(DetailedSummary.game_id == game.id).first()
            captured["data"] = copy.deepcopy(row.data)
        return real_get(db, game, m)

    monkeypatch.setattr(review_coach, "get_explanation", spy)
    client.post(f"/api/games/{gid}/detailed", headers=h)
    body = _wait_detailed(client, gid, h, "done")

    partial = captured["data"]
    assert len(partial["moves"]) == 8
    assert partial["meta"]["complete"] is False
    assert "overview" not in partial and "critical" not in partial
    # the finished payload flips the flag and adds the remaining sections
    assert body["data"]["meta"]["complete"] is True
    assert len(body["data"]["moves"]) == 12
    assert "overview" in body["data"] and "critical" in body["data"]
