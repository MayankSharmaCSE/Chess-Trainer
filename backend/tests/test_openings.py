"""Opening Explorer: dataset import, move tree, search, identification,
theory, traps, statistics, learning, practice and repertoire."""

import uuid
from datetime import datetime, timezone

import chess
import pytest
from fastapi.testclient import TestClient

from app.db.base import SessionLocal, init_db
from app.models.game import Game
from tests._ownership import own_games
from app.models.opening import Opening, OpeningNode
from app.services.openings import importer, stats as stats_svc
from app.services.openings.describe import describe_move
from app.services.openings.index import get_index
from app.services.openings.search import parse_moves, search

NAJDORF = ["e2e4", "c7c5", "g1f3", "d7d6", "d2d4", "c5d4", "f3d4", "g8f6", "b1c3", "a7a6"]


def _signup(client: TestClient) -> tuple[int, dict]:
    tag = uuid.uuid4().hex[:10]
    r = client.post("/api/auth/signup",
                    json={"username": f"op_{tag}", "email": f"op_{tag}@example.com", "password": "password123"})
    assert r.status_code == 201, r.text
    body = r.json()
    return body["user"]["id"], {"Authorization": f"Bearer {body['access_token']}"}


@pytest.fixture(scope="module")
def idx():
    init_db()
    return get_index()


def _line(idx, name: str):
    lines = sorted((ln for ln in idx.lines.values() if ln.name == name), key=lambda ln: ln.ply)
    assert lines, f"{name} missing from dataset"
    return lines[0]


# ------------------------------------------------------------------ dataset
def test_dataset_imported_completely(idx):
    rows = importer.read_lines()
    assert len(idx.lines) == len(rows) > 3000
    ecos = {ln.eco[0] for ln in idx.lines.values()}
    assert ecos == set("ABCDE")
    codes = {ln.eco for ln in idx.lines.values()}
    assert len(codes) == 500  # every ECO code A00-E99 is represented


def test_import_is_idempotent_and_keeps_ids(idx):
    before = {" ".join(ln.ucis): ln.id for ln in idx.lines.values()}
    with SessionLocal() as db:
        assert importer.import_dataset(db)["skipped"] is True
        res = importer.import_dataset(db, force=True)
        assert res["skipped"] is False
        after = {o.uci: o.id for o in db.query(Opening).all()}
    assert after == before


def test_tree_is_a_valid_trie(idx):
    with SessionLocal() as db:
        roots = db.query(OpeningNode).filter(OpeningNode.parent_id.is_(None)).all()
    assert len(roots) == 1
    for line in list(idx.lines.values())[::25]:  # every move legal, epd consistent
        board = chess.Board()
        for u in line.ucis:
            mv = chess.Move.from_uci(u)
            assert mv in board.legal_moves
            board.push(mv)
        assert board.epd() == line.epd
    # Shared first moves share nodes: one 1.e4 node for every 1.e4 line.
    e4 = [n for n in idx.nodes.values() if n.ply == 1 and n.uci == "e2e4"]
    assert len(e4) == 1
    assert idx.nodes[e4[0].id].lines_below > 1000


def test_families_and_categories(idx):
    by_name = {f.name: f for f in idx.families.values()}
    expect = {
        "Italian Game": "open-games", "Ruy Lopez": "open-games", "Sicilian Defense": "sicilian",
        "French Defense": "french", "Caro-Kann Defense": "caro-kann", "King's Indian Defense": "indian",
        "Nimzo-Indian Defense": "indian", "Grünfeld Defense": "indian", "Queen's Gambit Declined": "queens-pawn",
        "London System": "queens-pawn", "English Opening": "flank", "Dutch Defense": "flank",
        "Scandinavian Defense": "semi-open", "Pirc Defense": "semi-open",
    }
    for name, cat in expect.items():
        assert by_name[name].category == cat, name
    assert by_name["Sicilian Defense"].common and by_name["Sicilian Defense"].difficulty


def test_theory_keys_match_dataset(idx):
    theory = importer.load_json("theory.json")
    fams = {f.name for f in idx.families.values()}
    names = {ln.name for ln in idx.lines.values()}
    assert set(theory["families"]) <= fams
    assert set(theory["lines"]) <= names
    for section in ("families", "lines"):
        for name, content in theory[section].items():
            assert content.get("summary"), name
            for seq in (content.get("notes") or {}):
                board = chess.Board()
                for san in seq.split():
                    board.push_san(san)  # note keys must be legal move sequences


# ------------------------------------------------------------------- search
@pytest.mark.parametrize("q,expect_first", [
    ("Najdorf", "Sicilian Defense: Najdorf Variation"),
    ("Sicilian", "Sicilian Defense"),
    ("grunfeld", "Grünfeld Defense"),
    ("Caro-Kann Defence", "Caro-Kann Defense"),
    ("fantasy", "Caro-Kann Defense: Maróczy Variation"),
    ("Petroff", "Petrov's Defense"),
])
def test_text_search(idx, q, expect_first):
    res = search(idx, q)
    assert res["query_type"] == "text"
    assert res["results"][0].name == expect_first


def test_sicilian_search_lists_its_variations(idx):
    res = search(idx, "Sicilian", limit=500)
    names = {ln.name for ln in res["results"]}
    for v in ("Najdorf Variation", "Dragon Variation", "Accelerated Dragon", "Alapin Variation",
              "Taimanov Variation", "Kan Variation", "Scheveningen Variation", "Closed"):
        assert f"Sicilian Defense: {v}" in names
    assert res["families"][0]["name"] == "Sicilian Defense"


def test_eco_search(idx):
    res = search(idx, "C50")
    assert res["query_type"] == "eco" and res["total"] > 0
    assert all(ln.eco == "C50" for ln in res["results"])
    rng = search(idx, "B90-B99", limit=500)
    assert all("B90" <= ln.eco <= "B99" for ln in rng["results"])
    assert search(idx, "e4")["query_type"] == "moves"  # a move, not ECO "E4"


def test_move_sequence_search(idx):
    res = search(idx, "1.e4 e5 2.Nf3 Nc6 3.Bb5")
    assert res["query_type"] == "moves"
    assert res["match"].name == "Ruy Lopez"
    assert all(ln.ucis[:5] == ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"] for ln in res["results"])
    assert parse_moves("1.e4 e5 2.Ke3") is None  # illegal: not treated as moves


def test_search_filters(idx):
    res = search(idx, "Defense", category="french", limit=500)
    assert res["total"] > 0
    assert all(idx.families[ln.family_id].category == "french" for ln in res["results"])
    common = search(idx, "", common=True, limit=5000)
    assert all(idx.families[ln.family_id].common for ln in common["results"])
    hard = search(idx, "", difficulty="advanced", limit=5000)
    assert any(ln.name.startswith("Sicilian Defense: Najdorf") for ln in hard["results"])


# ----------------------------------------------------------- identification
def test_identify_prefers_most_specific_shared_prefix(idx):
    assert idx.identify(NAJDORF[:4])["line"].name == "Sicilian Defense: Modern Variations"
    assert idx.identify(NAJDORF)["line"].name == "Sicilian Defense: Najdorf Variation"
    dragon = NAJDORF[:-1] + ["g7g6"]
    assert idx.identify(dragon)["line"].name == "Sicilian Defense: Dragon Variation"


def test_identify_transposition(idx):
    # Caro-Kann Advance reached by a different move order is still named.
    direct = idx.identify(["e2e4", "c7c6", "d2d4", "d7d5", "e4e5"])
    assert direct["line"].name == "Caro-Kann Defense: Advance Variation"
    transposed = idx.identify(["d2d4", "c7c6", "e2e4", "d7d5", "e4e5"])
    assert transposed["line"].name == "Caro-Kann Defense: Advance Variation"


def test_identify_deviation(idx):
    seq = NAJDORF + ["h2h4", "h7h5"]
    r = idx.identify(seq)
    assert r["line"].name == "Sicilian Defense: Najdorf Variation"
    assert r["book_ply"] == 10
    dev = r["deviation"]
    assert dev["ply"] == 11 and dev["san"] == "h4" and dev["color"] == "white"
    book = {b["san"] for b in dev["book_moves"]}
    assert {"Be3", "Bg5"} <= book


# ---------------------------------------------------------------- describe
def test_describe_move_is_factual():
    b = chess.Board()
    assert "centre" in describe_move(b, chess.Move.from_uci("e2e4"))
    for u in ("e2e4", "e7e5"):
        b.push_uci(u)
    text = describe_move(b, chess.Move.from_uci("g1f3"))
    assert "Develops the knight to f3" in text and "pawn on e5" in text
    b = chess.Board("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3")
    assert "pins" not in describe_move(b, chess.Move.from_uci("f1b5"))  # Nc6 is not pinned to the king
    # 1.e4 e5 2.Nc3 Nf6 3.d3 Bb4: the c3-knight is pinned to the king on e1.
    b = chess.Board("rnbqkb1r/pppp1ppp/5n2/4p3/4P3/2NP4/PPP2PPP/R1BQKBNR b KQkq - 0 3")
    assert "pins the knight on c3 to the king" in describe_move(b, chess.Move.from_uci("f8b4"))


# ---------------------------------------------------------------------- API
def test_api_meta_families_and_detail(client):
    _, h = _signup(client)
    meta = client.get("/api/openings/meta", headers=h).json()
    assert meta["lines"] > 3000 and meta["dataset"]["license"].startswith("CC0")
    fams = client.get("/api/openings/families?category=sicilian", headers=h).json()
    assert fams[0]["name"] == "Sicilian Defense"
    fam = client.get(f"/api/openings/families/{fams[0]['slug']}", headers=h).json()
    assert fam["theory"]["summary"] and fam["roots"][0]["name"] == "Sicilian Defense"

    idx = get_index()
    najdorf = _line(idx, "Sicilian Defense: Najdorf Variation")
    d = client.get(f"/api/openings/lines/{najdorf.id}", headers=h).json()
    assert d["eco"] == "B90" and d["pgn"].startswith("1. e4 c5 2. Nf3 d6")
    assert len(d["moves_detail"]) == 10 and all(m["note"] for m in d["moves_detail"])
    assert d["moves_detail"][9]["note_source"] == "theory"
    assert d["theory"]["history"] and d["theory_inherited"] is False
    assert any(c["name"].startswith("Sicilian Defense: Najdorf Variation, English Attack") for c in d["sub_variations"])
    assert {c["san"] for c in d["continuations"]} >= {"Be3", "Bg5"}
    assert client.get("/api/openings/lines/999999", headers=h).status_code == 404


def test_api_requires_auth(client):
    assert client.get("/api/openings/meta").status_code == 401


def test_api_position_and_identify(client):
    _, h = _signup(client)
    p = client.get("/api/openings/position?moves=" + ",".join(NAJDORF), headers=h).json()
    assert p["named_here"]["name"] == "Sicilian Defense: Najdorf Variation" and p["in_book"]
    assert p["turn"] == "white" and len(p["continuations"]) >= 5
    start = client.get("/api/openings/position", headers=h).json()
    assert {c["san"] for c in start["continuations"]} >= {"e4", "d4", "c4", "Nf3"}
    bad = client.get("/api/openings/position?moves=e2e4,e2e4", headers=h)
    assert bad.status_code == 422

    pgn = '[Event "x"]\n[Result "1-0"]\n\n1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. h4 h5 1-0'
    r = client.post("/api/openings/identify", json={"pgn": pgn}, headers=h).json()
    assert r["opening"]["name"] == "Sicilian Defense: Najdorf Variation"
    assert r["deviation"]["move_number"] == 6 and r["deviation"]["san"] == "h4"
    r2 = client.post("/api/openings/identify", json={"moves": ["e4", "e5", "Nf3", "Nc6", "Bb5"]}, headers=h).json()
    assert r2["opening"]["name"] == "Ruy Lopez" and r2["in_book"]


# -------------------------------------------------------------------- traps
def test_traps_are_legal_and_end_as_described(client):
    _, h = _signup(client)
    traps = client.get("/api/openings/traps", headers=h).json()
    ids = {t["id"] for t in traps}
    assert {"legals-mate", "blackburne-shilling", "fried-liver", "stafford-gambit", "elephant-trap",
            "noahs-ark", "fishing-pole", "kieninger-trap"} <= ids
    for t in traps:
        d = client.get(f"/api/openings/traps/{t['id']}", headers=h).json()
        assert 1 <= d["mistake_ply"] <= len(d["moves"])
        assert d["opening_line"] is not None, t["id"]
        board = chess.Board(d["start_fen"])
        for step in d["moves"]:
            board.push_san(step["san"])
            assert board.fen() == step["fen"]
        if d["pgn"].endswith("#"):
            assert board.is_checkmate(), t["id"]
    fp = client.get("/api/openings/traps/fishing-pole", headers=h).json()
    board = chess.Board(fp["moves"][-1]["fen"])  # after ...g3 every White move allows mate
    for mv in list(board.legal_moves):
        board.push(mv)
        assert _black_mates_in(board, 2), mv
        board.pop()


def _black_mates_in(board: chess.Board, n: int) -> bool:
    for mv in list(board.legal_moves):
        board.push(mv)
        if board.is_checkmate():
            board.pop()
            return True
        ok = n > 1 and not board.is_game_over() and all(
            _after(board, r, n - 1) for r in list(board.legal_moves))
        board.pop()
        if ok:
            return True
    return False


def _after(board, reply, n):
    board.push(reply)
    r = _black_mates_in(board, n)
    board.pop()
    return r


# --------------------------------------------------------------- statistics
def _add_game(user_id: int, pgn: str, color: str, result: str, tc: str = "180", rating: int = 1500) -> None:
    with SessionLocal() as db:
        db.add(Game(user_id=user_id, platform="chesscom", external_id=uuid.uuid4().hex, pgn=pgn,
                    user_color=color, user_result=result, time_control=tc, white_rating=rating,
                    black_rating=rating, played_at=datetime.now(timezone.utc)))
        own_games(db, user_id)
        db.commit()


def test_personal_stats_from_real_games(client):
    uid, h = _signup(client)
    _add_game(uid, '[Result "1-0"]\n\n1. e4 c5 2. Nf3 d6 1-0', "white", "win")
    _add_game(uid, '[Result "0-1"]\n\n1. e4 c5 2. Nc3 Nc6 0-1', "white", "loss", tc="600")
    _add_game(uid, '[Result "1/2-1/2"]\n\n1. e4 e5 2. Nf3 Nc6 1/2-1/2', "black", "draw", rating=2100)
    s = client.get("/api/openings/stats?source=mine&moves=e2e4", headers=h).json()
    assert s["available"] and s["total"] == 3
    assert (s["white"], s["draws"], s["black"]) == (1, 1, 1)
    assert s["most_popular"] == "c5"
    by = {m["san"]: m for m in s["moves"]}
    assert by["c5"]["total"] == 2 and by["e5"]["total"] == 1
    blitz = client.get("/api/openings/stats?source=mine&moves=e2e4&speeds=blitz", headers=h).json()
    assert blitz["total"] == 2  # the 600s game is rapid
    black = client.get("/api/openings/stats?source=mine&moves=e2e4&color=black", headers=h).json()
    assert black["total"] == 1 and black["user_score"]["draw"] == 1
    rated = client.get("/api/openings/stats?source=mine&moves=e2e4&rating_min=2000", headers=h).json()
    assert rated["total"] == 1 and rated["avg_rating"] == 2100
    # Another user's games never leak in.
    _, h2 = _signup(client)
    assert client.get("/api/openings/stats?source=mine&moves=e2e4", headers=h2).json()["total"] == 0


def test_lichess_stats_unavailable_without_token(client, monkeypatch):
    monkeypatch.setattr(stats_svc, "LICHESS_API_TOKEN", "")
    _, h = _signup(client)
    s = client.get("/api/openings/stats?source=lichess", headers=h).json()
    assert s["available"] is False and "token" in s["reason"].lower()
    assert "total" not in s  # nothing fabricated


@pytest.mark.parametrize("platform,tc,expect", [
    ("chesscom", "60", "bullet"), ("chesscom", "180+2", "blitz"), ("chesscom", "600", "rapid"),
    ("chesscom", "1800", "classical"), ("chesscom", "1/259200", "daily"), ("lichess", "blitz", "blitz"),
    ("bot", "10+0", "rapid"), ("bot", "3+0", "blitz"),
])
def test_speed_classification(platform, tc, expect):
    assert stats_svc.speed_of(platform, tc) == expect


# ----------------------------------------------------------------- practice
def test_practice_main_line_to_completion(client):
    _, h = _signup(client)
    idx = get_index()
    ruy = _line(idx, "Ruy Lopez")  # 1.e4 e5 2.Nf3 Nc6 3.Bb5
    s = client.post("/api/openings/practice/sessions", json={"opening_id": ruy.id, "color": "white"},
                    headers=h).json()
    sid = s["id"]
    for uci in ("e2e4", "g1f3", "f1b5"):
        s = client.post(f"/api/openings/practice/sessions/{sid}/move", json={"uci": uci}, headers=h).json()
        assert s["result"]["ok"], s
    assert s["status"] == "completed" and s["correct"] == 3 and s["accuracy"] == 100.0
    assert s["sans"] == ["e4", "e5", "Nf3", "Nc6", "Bb5"]


def test_practice_wrong_move_feedback_and_retry(client):
    _, h = _signup(client)
    idx = get_index()
    ruy = _line(idx, "Ruy Lopez")
    sid = client.post("/api/openings/practice/sessions", json={"opening_id": ruy.id, "color": "white"},
                      headers=h).json()["id"]
    bad = client.post(f"/api/openings/practice/sessions/{sid}/move", json={"uci": "a2a3"}, headers=h).json()
    assert bad["result"]["ok"] is False and bad["result"]["kind"] in ("not_book", "other_opening")
    assert bad["moves"] == [] and bad["incorrect"] == 1  # board unchanged: retry
    assert bad["result"]["expected"][0]["san"] == "e4" and bad["result"]["expected"][0]["why"]
    ok = client.post(f"/api/openings/practice/sessions/{sid}/move", json={"uci": "e2e4"}, headers=h).json()
    assert ok["result"]["ok"] and ok["sans"] == ["e4", "e5"]
    assert client.post(f"/api/openings/practice/sessions/{sid}/move", json={"uci": "e1e3"},
                       headers=h).status_code == 422


def test_practice_accepts_alternative_book_moves(client):
    """A different book move inside the same opening is not marked wrong."""
    _, h = _signup(client)
    idx = get_index()
    najdorf = _line(idx, "Sicilian Defense: Najdorf Variation")
    sid = client.post("/api/openings/practice/sessions", json={"opening_id": najdorf.id, "color": "white"},
                      headers=h).json()["id"]
    client.post(f"/api/openings/practice/sessions/{sid}/move", json={"uci": "e2e4"}, headers=h)
    alt = client.post(f"/api/openings/practice/sessions/{sid}/move", json={"uci": "c2c3"}, headers=h).json()
    assert alt["result"]["ok"] and alt["result"]["kind"] == "alternative"
    assert alt["target"]["name"].startswith("Sicilian Defense: Alapin")
    assert alt["incorrect"] == 0


def test_practice_as_black_starts_with_computer_move(client):
    _, h = _signup(client)
    idx = get_index()
    french = _line(idx, "French Defense: Advance Variation")
    s = client.post("/api/openings/practice/sessions", json={"opening_id": french.id, "color": "black"},
                    headers=h).json()
    assert s["sans"] == ["e4"] and s["reply"]["san"] == "e4" and s["turn"] == "black"
    s = client.post(f"/api/openings/practice/sessions/{s['id']}/move", json={"uci": "e7e6"}, headers=h).json()
    assert s["result"]["ok"] and s["sans"] == ["e4", "e6", "d4"]
    hist = client.get("/api/openings/practice/history", headers=h).json()
    assert hist["sessions"][0]["opening"]["id"] == french.id


def test_practice_session_is_private(client):
    _, h = _signup(client)
    _, h2 = _signup(client)
    idx = get_index()
    sid = client.post("/api/openings/practice/sessions",
                      json={"opening_id": _line(idx, "Ruy Lopez").id, "color": "white"}, headers=h).json()["id"]
    assert client.get(f"/api/openings/practice/sessions/{sid}", headers=h2).status_code == 404


# --------------------------------------------------------------- repertoire
def test_repertoire_crud_and_isolation(client):
    _, h = _signup(client)
    _, h2 = _signup(client)
    idx = get_index()
    caro = _line(idx, "Caro-Kann Defense: Advance Variation")
    r = client.post("/api/openings/repertoire", json={"opening_id": caro.id, "color": "black",
                                                       "folder": "Main", "notes": "Play ...Bf5 first"}, headers=h)
    assert r.status_code == 201
    entry = r.json()
    assert entry["opening"]["name"] == caro.name and entry["folder"] == "Main"
    dup = client.post("/api/openings/repertoire", json={"opening_id": caro.id, "color": "black"}, headers=h)
    assert dup.status_code == 409
    up = client.post(f"/api/openings/repertoire/{entry['id']}", json={"notes": "Updated", "favorite": True},
                     headers=h).json()
    assert up["notes"] == "Updated" and up["favorite"] is True and up["folder"] == "Main"
    assert client.get("/api/openings/repertoire", headers=h2).json() == []
    assert client.delete(f"/api/openings/repertoire/{entry['id']}", headers=h2).status_code == 404
    assert client.delete(f"/api/openings/repertoire/{entry['id']}", headers=h).json() == {"ok": True}
    assert client.get("/api/openings/repertoire", headers=h).json() == []


# ------------------------------------------------------------------ engine
def test_engine_move_unavailable_is_503(client, monkeypatch):
    from app.services import endgame

    monkeypatch.setattr(endgame, "engine_available", lambda: False)
    _, h = _signup(client)
    r = client.post("/api/openings/engine-move", json={"fen": chess.STARTING_FEN, "level": 5}, headers=h)
    assert r.status_code == 503
