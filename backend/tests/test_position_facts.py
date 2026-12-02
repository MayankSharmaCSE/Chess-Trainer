"""Drill coach grounding. The bad replies below are real ones the LLM produced."""

from fastapi.testclient import TestClient

from app.services import position_facts as pf
from tests.test_training import FakeProvider, _auth, _coach, _configure, _drill_row, _seed, _signup

# Black to move; the LLM told Black to play White's Rh6.
ROOK = dict(fen_before="4k1r1/7R/2p5/1pPp1r2/8/4B1PP/1n3P2/5RK1 b - - 0 30",
            played_san="Nd3", best_line=["Rf7", "Rh6", "Kd7", "Bd4"])
KNIGHT = dict(fen_before="6r1/3k3p/p1p5/1pPpnr2/P7/6PP/1P1B1P2/R4RK1 b - - 0 26",
              played_san="Nd3", best_line=["Nf3+", "Kg2", "Nxd2", "axb5"])
PAWNS = dict(fen_before="r1bqk2r/pp1p1ppp/2p2n2/2b1p3/2BnP3/2NPBN2/PPP2PPP/R2QK2R w KQkq - 0 7",
             played_san="Nxd4", best_line=["Nxe5", "d5", "exd5", "cxd5"], reply_line=["exd4"])


def test_moves_are_labelled_by_side_and_piece():
    text = "\n".join(pf.describe(pf.build(**KNIGHT)))
    assert "YOU ARE: Black" in text
    assert "YOU Nf3+: knight from e5 to f3, check" in text
    assert "OPPONENT Kg2: king from g1 to g2" in text
    assert "YOU Nxd2: knight from f3 to d2, captures the bishop" in text
    assert "bishop d2" in text  # listed under the opponent's pieces


def test_reply_line_shows_why_the_played_move_failed():
    text = "\n".join(pf.describe(pf.build(**PAWNS)))
    assert "WHAT HAPPENS AFTER THE MOVE YOU PLAYED:" in text
    assert "OPPONENT exd4: pawn from e5 to d4, captures the knight" in text


def test_real_bad_replies_are_rejected():
    cases = [
        (ROOK, "Rf7 activates your rook. The follow-up is to bring your rook to h6.", "your rook never goes to h6"),
        (KNIGHT, "Nf3+ is check. Following this, you can capture the pawn on d2.", "no pawn on d2"),
        (PAWNS, "Nxe5 wins a pawn. The follow-up idea is to play d5, gaining space.", "d5 is the opponent's move"),
        (ROOK, "Rf7 is best, and later Qxg3 wins.", "Qxg3 is not in the evidence"),
    ]
    for spec, text, want in cases:
        assert any(want in e for e in pf.find_errors(text, pf.build(**spec))), text


def test_correct_replies_pass():
    good = [
        (KNIGHT, "Nf3+ checks the king. After your opponent plays Kg2, you take the bishop on d2 with Nxd2."),
        (PAWNS, "Nxe5 captures the pawn. Your opponent replies d5. Nxd4 let your opponent recapture with exd4."),
        (ROOK, "Rf7 protects h7's file. If White plays Rh6, you answer with Kd7."),
    ]
    for spec, text in good:
        assert pf.find_errors(text, pf.build(**spec)) == [], text


def test_unreadable_position_gives_no_facts():
    assert pf.build("fen", "Nf3", ["Nf3"]) is None


def test_reveal_retries_with_the_reason(client: TestClient, monkeypatch):
    user_id, token = _signup(client, "facts_retry", "facts_retry@example.com")
    _seed(user_id, ext="facts-retry")
    h = _auth(token)
    first = client.get("/api/training/drills", headers=h).json()["drills"][0]
    good = "Bc4 develops your bishop.\nIt eyes f7.\nBb5 was slower."
    fake = FakeProvider("Bc4 captures the queen.\nGood.\nBb5 was slower.", good)
    _configure(monkeypatch, fake)
    r = _coach(client, first["id"], "reveal", h).json()
    assert (r["text"], r["source"]) == (good, "llm")
    assert "no queen is captured" in fake.calls[1][1]
    assert "BEST LINE, MOVE BY MOVE:" in fake.calls[0][1]


def test_old_cached_coaching_is_regenerated(client: TestClient, monkeypatch):
    from app.db.base import SessionLocal
    from app.models.training import TrainingDrill

    user_id, token = _signup(client, "facts_cache", "facts_cache@example.com")
    _seed(user_id, ext="facts-cache")
    h = _auth(token)
    first = client.get("/api/training/drills", headers=h).json()["drills"][0]
    with SessionLocal() as db:  # text cached before versions existed
        row = db.get(TrainingDrill, first["id"])
        row.coaching_hint, row.coaching_hint_source = "old hint", "llm"
        row.coaching_reveal, row.coaching_reveal_source = "old text", "llm"
        db.commit()
    fake = FakeProvider("Bc4 develops your bishop.\nIt eyes f7.\nBb5 was slower.")
    _configure(monkeypatch, fake)
    assert _coach(client, first["id"], "reveal", h).json()["text"] == fake.replies[0]
    assert _drill_row(first["id"]).coaching_hint is None  # stale hint dropped too
    _coach(client, first["id"], "reveal", h)
    assert len(fake.calls) == 1


def test_hint_never_contains_the_best_line(client: TestClient, monkeypatch):
    user_id, token = _signup(client, "facts_hint", "facts_hint@example.com")
    _seed(user_id, ext="facts-hint")
    h = _auth(token)
    first = client.get("/api/training/drills", headers=h).json()["drills"][0]
    fake = FakeProvider("Your bishop could work harder.\nWhich square is it best on?")
    _configure(monkeypatch, fake)
    _coach(client, first["id"], "hint", h)
    assert "BEST LINE" not in fake.calls[0][1] and "Bc4" not in fake.calls[0][1]
