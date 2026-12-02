"""Live QA for the analysis-workspace backend (run with backend venv, cwd=backend).

Creates a scratch user + game, runs REAL Stockfish, exercises /engine/evaluate
and /engine/explain (cache, grounding fallback, terminal, errors, immutability),
then deletes every scratch row. Scratch file lives OUTSIDE backend/ so the
uvicorn --reload watcher never restarts mid-run.
"""
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "backend"))

import httpx

BASE = "http://localhost:8000/api"
PGN = (
    '[White "WsQa"]\n[Black "Opp"]\n[Result "0-1"]\n\n'
    "1. e4 e5 2. Nf3 Nc6 3. Bc4 Nd4 4. Nxe5 Qg5 5. Nxf7 Qxg2 6. Rf1 Qxe4+ 7. Be2 Nf3# 0-1"
)
results = []


def check(name, ok, extra=""):
    results.append((name, ok))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {extra}")


def main():
    ts = int(time.time())
    uname = f"wsqa{ts}"
    c = httpx.Client(base_url=BASE, timeout=60)
    r = c.post("/auth/signup", json={"username": uname, "email": f"{uname}@example.com", "password": "password123"})
    assert r.status_code == 201, r.text
    uid = r.json()["user"]["id"]
    h = {"Authorization": f"Bearer {r.json()['access_token']}"}

    from app.db.base import SessionLocal
    from app.models.game import Game
    from app.models.analysis import MoveAnalysis
    from app.models.user import User

    db = SessionLocal()
    g = Game(user_id=uid, platform="chesscom", external_id=f"wsqa{ts}", pgn=PGN,
             user_color="white", user_result="loss", white_username="WsQa",
             black_username="Opp", opening_name="Blackburne Shilling Gambit")
    db.add(g)
    db.commit()
    gid = g.id
    db.close()
    print(f"scratch user={uid} game={gid}")

    try:
        # real Stockfish analysis
        r = c.post(f"/games/{gid}/analyze?depth=12", headers=h)
        assert r.status_code == 202, r.text
        a = None
        for _ in range(240):
            a = c.get(f"/games/{gid}/analysis", headers=h).json()
            if a["status"] in ("done", "failed"):
                break
            time.sleep(1)
        check("analysis done", a["status"] == "done", f"status={a['status']} moves={len(a.get('moves', []))}")
        moves = a["moves"]
        check("all 14 plies analyzed", len(moves) == 14)
        classes = {m["ply"]: m["classification"] for m in moves}
        print("   classifications:", classes)
        check("blunders detected", "BLUNDER" in classes.values(),
              f"blunder plies={[p for p, c in classes.items() if c == 'BLUNDER']}")

        # FEN before the blunder = after 6 plies
        import chess
        b = chess.Board()
        for san in ["e4", "e5", "Nf3", "Nc6", "Bc4", "Nd4"]:
            b.push_san(san)
        fen = b.fen()

        r1 = c.post("/engine/evaluate", json={"fen": fen, "depth": 12, "multipv": 3}, headers=h)
        check("evaluate 200 + MultiPV>=3", r1.status_code == 200 and len(r1.json()["candidates"]) >= 3,
              f"n={len(r1.json().get('candidates', []))}")
        r2 = c.post("/engine/evaluate", json={"fen": fen, "depth": 12, "multipv": 3}, headers=h)
        check("evaluate cache hit", r2.json()["cached"] is True)

        db = SessionLocal()
        pgn_before = db.get(Game, gid).pgn
        mv_before = [(m.ply, m.played_san, m.classification) for m in
                     db.query(MoveAnalysis).filter(MoveAnalysis.game_id == gid).order_by(MoveAnalysis.ply)]
        db.close()

        r3 = c.post("/engine/explain", json={"fen": fen, "depth": 12, "multipv": 3}, headers=h)
        j3 = r3.json()
        keys = ("importance", "best_move", "alternatives", "threats", "plan", "opponent_reply")
        check("explain 200 + all sections", r3.status_code == 200 and all(j3.get(k) for k in keys),
              f"source={j3.get('source')}")
        top_san = r1.json()["candidates"][0]["san"]
        check("explain grounded in engine top move", top_san in j3.get("best_move", ""),
              f"top={top_san}")
        r4 = c.post("/engine/explain", json={"fen": fen, "depth": 12, "multipv": 3}, headers=h)
        check("explain cache hit (no re-spend)", r4.json()["cached"] is True)

        # terminal position (after 7...Nf3#)
        for san in ["Nxe5", "Qg5", "Nxf7", "Qxg2", "Rf1", "Qxe4+", "Be2", "Nf3#"]:
            b.push_san(san)
        r5 = c.post("/engine/explain", json={"fen": b.fen(), "depth": 12, "multipv": 3}, headers=h)
        check("terminal explain short-circuit", r5.status_code == 200 and "Checkmate" in r5.json()["importance"])

        r6 = c.post("/engine/explain", json={"fen": "this is definitely not a valid chess fen!!"}, headers=h)
        check("invalid FEN -> 400", r6.status_code == 400)

        db = SessionLocal()
        pgn_after = db.get(Game, gid).pgn
        mv_after = [(m.ply, m.played_san, m.classification) for m in
                    db.query(MoveAnalysis).filter(MoveAnalysis.game_id == gid).order_by(MoveAnalysis.ply)]
        db.close()
        check("original PGN untouched", pgn_before == pgn_after)
        check("move analyses untouched", mv_before == mv_after)
    finally:
        db = SessionLocal()
        game = db.get(Game, gid)
        if game:
            db.delete(game)  # cascades analyses/moves/explanations/detailed
        user = db.get(User, uid)
        if user:
            db.delete(user)
        db.commit()
        db.close()
        print("scratch rows cleaned")

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()