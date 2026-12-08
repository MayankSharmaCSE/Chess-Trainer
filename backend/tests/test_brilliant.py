"""Brilliant move detector (services/brilliant.py).

Positions are real; the engine evaluations are given by hand so every rule is
tested on its own and deterministically. The last tests run Stockfish on a
famous sound sacrifice (Legal's trap) end to end and are skipped without it.
"""

import chess
import chess.engine
import pytest

from app.services import brilliant as B, classification as C, engine, stockfish

Cp, Mate = chess.engine.Cp, chess.engine.Mate


def _board(pgn_moves: str = "", fen: str | None = None) -> chess.Board:
    board = chess.Board(fen) if fen else chess.Board()
    for san in pgn_moves.split():
        board.push_san(san)
    return board


def _classify(board, san, before, after, *, best=None, rating=None, pv=None):
    move = board.parse_san(san)
    ply = (board.fullmove_number - 1) * 2 + (1 if board.turn == chess.WHITE else 2)
    return C.classify(C.MoveContext(
        board=board, played=move, best_uci=best or move.uci(), before=before, after=after,
        ply=ply, pv_after=pv or [], rating=rating,
    ))


def _checks(v):
    return {c.name: c.passed for c in v.brilliant.checks}


FRIED_LIVER = "e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5"           # 6.Nxf7 offers the knight
GREEK_GIFT = "r1bq1rk1/pppn1ppp/4p3/3pP3/1b1P4/2NB1N2/PPP2PPP/R1BQK2R w KQ - 0 8"  # Bxh7+
EXCHANGE = "4k3/6p1/5n2/8/8/8/8/5RK1 w - - 0 1"                  # Rxf6 gxf6
ROOK_OFFER = "4k3/1p6/8/8/8/8/8/R3K3 w Q - 0 1"                  # Ra6 bxa6
QUEEN_OFFER = "6k1/5ppp/8/8/8/4Q3/5PPP/6K1 w - - 0 1"             # Qh6 gxh6


# ------------------------------------------------------------------ sound sacrifices

def test_sound_knight_sacrifice():
    board = _board(FRIED_LIVER)
    sac = B.find_sacrifice(board, board.parse_san("Nxf7"))
    assert (sac.piece, sac.offered_cp, sac.captured_cp, sac.net_cp) == ("knight", 300, 100, 200)
    assert sac.takers == ["Kxf7"]
    v = _classify(board, "Nxf7", Cp(60), Cp(60))
    assert v.classification == "BRILLIANT", v.brilliant.summary
    # The knight was attacked on g5 but could retreat: a genuine offer.
    assert _checks(v)["genuine offer"] is True


def test_sound_bishop_sacrifice():
    board = _board(fen=GREEK_GIFT)
    sac = B.find_sacrifice(board, board.parse_san("Bxh7+"))
    assert (sac.piece, sac.net_cp) == ("bishop", 200)
    assert _classify(board, "Bxh7+", Cp(120), Cp(120)).classification == "BRILLIANT"


def test_sound_rook_and_exchange_sacrifices():
    board = _board(fen=ROOK_OFFER)
    sac = B.find_sacrifice(board, board.parse_san("Ra6"))
    assert (sac.piece, sac.net_cp, sac.kind) == ("rook", 500, "moved into attack")
    assert _classify(board, "Ra6", Cp(150), Cp(150)).classification == "BRILLIANT"

    board = _board(fen=EXCHANGE)
    sac = B.find_sacrifice(board, board.parse_san("Rxf6"))
    assert (sac.piece, sac.net_cp, sac.kind) == ("rook", 200, "exchange sacrifice")
    assert _classify(board, "Rxf6", Cp(30), Cp(30)).classification == "BRILLIANT"


def test_sound_queen_sacrifice_with_forced_mate_as_compensation():
    board = _board(fen=QUEEN_OFFER)
    sac = B.find_sacrifice(board, board.parse_san("Qh6"))
    assert (sac.piece, sac.net_cp) == ("queen", 900)
    pv = [chess.Move.from_uci(u) for u in ("g7h6",)]
    v = _classify(board, "Qh6", Cp(100), Mate(4), pv=pv)
    assert v.classification == "BRILLIANT"
    assert v.brilliant.compensation["kind"] == "forced mate in 4"
    assert v.brilliant.compensation["accepted"] is True


# ------------------------------------------------------------------ not brilliant

def test_unsound_sacrifice_is_not_brilliant():
    board = _board(FRIED_LIVER)
    v = _classify(board, "Nxf7", Cp(60), Cp(-350), best="d2d4")
    assert v.classification != "BRILLIANT"
    checks = _checks(v)
    assert checks["sound"] is False and checks["engine quality"] is False
    assert "sound failed" in v.brilliant.summary


def test_sacrifice_that_leaves_a_losing_position_even_if_best():
    # The engine's own move in a bad position: still losing afterwards.
    board = _board(fen=QUEEN_OFFER)
    v = _classify(board, "Qh6", Cp(-400), Cp(-400))
    assert v.classification == "BEST"
    assert _checks(v)["sound"] is False


def test_sacrifice_when_already_completely_winning():
    board = _board(fen=QUEEN_OFFER)
    v = _classify(board, "Qh6", Cp(900), Cp(900))
    assert v.classification == "BEST"
    assert _checks(v)["not already winning"] is False
    # A forced mate on the board counts as completely winning too.
    v = _classify(board, "Qh6", Mate(5), Mate(4))
    assert v.classification == "BEST" and _checks(v)["not already winning"] is False


def test_ordinary_material_winning_moves_offer_nothing():
    hanging = _board(fen="4k3/8/8/3n4/8/8/8/3QK3 w - - 0 1")
    assert B.find_sacrifice(hanging, hanging.parse_san("Qxd5")) is None
    v = _classify(hanging, "Qxd5", Cp(300), Cp(900))
    assert v.classification == "BEST" and v.brilliant is None
    # An even trade (queen for queen) is not a sacrifice either.
    trade = _board(fen="3qk3/8/8/8/8/8/8/3QK3 w - - 0 1")
    assert B.find_sacrifice(trade, trade.parse_san("Qxd8+")) is None


def test_best_move_without_sacrifice():
    board = chess.Board()
    v = _classify(board, "e4", Cp(30), Cp(30))
    assert v.classification == "BEST" and v.brilliant is None
    r = B.detect(board, board.parse_san("e4"), is_best=True, ep_loss=0, ep_before=0.52,
                 ep_after=0.52, after_score=Cp(30))
    assert not r.brilliant and r.summary == "Not brilliant: no material is offered."


def test_piece_that_was_already_lost_is_not_a_sacrifice():
    # Trapped knight on a8 (attacked by Be4, b6 and c7 both covered) grabs a pawn.
    board = _board(fen="N2k4/p1p5/8/8/4b3/8/8/4K3 w - - 0 1")
    v = _classify(board, "Nxc7", Cp(0), Cp(0))
    assert v.classification != "BRILLIANT"
    assert _checks(v)["genuine offer"] is False


def test_offer_the_opponent_cannot_legally_take_is_no_sacrifice():
    # The only attacker of c6 is the knight pinned to its king by Re1.
    board = _board(fen="4k3/4n3/R7/8/8/8/8/4R1K1 w - - 0 1")
    assert B.find_sacrifice(board, board.parse_san("Rc6")) is None


def test_checkmate_is_never_called_a_sacrifice():
    board = _board(fen="6k1/5ppp/8/8/8/8/5PPP/3Q2K1 w - - 0 1")
    assert B.find_sacrifice(board, board.parse_san("Qd8#")) is None


def test_forced_move_is_never_brilliant():
    board = _board(fen="7k/8/8/8/8/8/6q1/7K w - - 0 1")  # Kxg2 is the only move
    assert board.legal_moves.count() == 1
    assert _classify(board, "Kxg2", Cp(0), Cp(0)).classification == "BEST"


def test_pawn_sacrifices_only_when_enabled():
    board = _board("e4 e5")
    assert B.find_sacrifice(board, board.parse_san("f4")) is None
    cfg = B.BrilliantConfig(allow_pawn_sacrifice=True)
    sac = B.find_sacrifice(board, board.parse_san("f4"), include_pawns=True)
    assert (sac.piece, sac.net_cp, sac.takers) == ("pawn", 100, ["exf4"])
    r = B.detect(board, board.parse_san("f4"), is_best=True, ep_loss=0, ep_before=0.52,
                 ep_after=0.50, after_score=Cp(0), cfg=cfg)
    assert r.brilliant


# ------------------------------------------------------------------ rating tiers

def test_rating_tiers_are_more_generous_for_newer_players():
    assert B.tier_for(None).name == "club"
    assert B.tier_for(650).name == "new"
    assert B.tier_for(1500).name == "club"
    assert B.tier_for(2400).name == "strong"
    board = _board(fen=ROOK_OFFER)
    # Not the engine's move, about 0.04 EP worse than the best move.
    kw = dict(best="a1a5")
    assert _classify(board, "Ra6", Cp(150), Cp(100), rating=800, **kw).classification == "BRILLIANT"
    v = _classify(board, "Ra6", Cp(150), Cp(100), rating=1500, **kw)
    assert v.classification != "BRILLIANT" and _checks(v)["engine quality"] is False
    # Strong players need a non-worse position afterwards (>= 0.50 EP).
    assert _classify(board, "Ra6", Cp(-20), Cp(-20), rating=1500).classification == "BRILLIANT"
    assert _classify(board, "Ra6", Cp(-20), Cp(-20), rating=2300).classification == "BEST"


def test_black_sacrifice_uses_black_perspective():
    board = _board(fen=QUEEN_OFFER).mirror()  # Black to move: ...Qh3 offers the queen to gxh3
    move = "Qh3"
    assert B.find_sacrifice(board, board.parse_san(move)).piece == "queen"
    assert _classify(board, move, Cp(-100), Cp(-100)).classification == "BRILLIANT"
    assert _classify(board, move, Cp(-100), Cp(400)).classification != "BRILLIANT"


def test_every_offer_gets_an_explained_checklist():
    board = _board(FRIED_LIVER)
    v = _classify(board, "Nxf7", Cp(60), Cp(60))
    d = v.brilliant.to_dict()
    assert [c["name"] for c in d["checks"]] == [
        "material offered", "opponent can take", "genuine offer", "real sacrifice", "size",
        "engine quality", "sound", "sound if taken", "not already winning",
    ]
    assert all(c["detail"] for c in d["checks"])
    assert d["summary"].startswith("Brilliant: Nxf7 sacrifices the knight")
    assert any("still 200 cp down" in w for w in d["why"])


def test_review_rows_store_the_checklist():
    moves, positions = engine.parse_positions("1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 d5 5. exd5 Nxd5 6. Nxf7 *")
    evals = [engine.PosEval(Cp(40), None) for _ in positions]
    evals[10] = engine.PosEval(Cp(60), "g5f7")
    rows = engine.build_review(moves, positions, evals, {}, ratings=(1500, 1500))
    assert rows[-1]["classification"] == "BRILLIANT"
    assert rows[-1]["brilliant"]["tier"] == "club" and rows[-1]["brilliant"]["rating"] == 1500
    assert rows[0]["brilliant"] is None


# ------------------------------------------------------------------ real engine

LEGAL_TRAP = "1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 *"


@pytest.mark.skipif(stockfish.resolve_binary() is None, reason="Stockfish not installed")
def test_engine_finds_legals_queen_sacrifice_brilliant():
    result = engine.analyze_game(LEGAL_TRAP, 14, engine_path=stockfish.resolve_binary())
    row = result["moves"][-1]
    assert row["played_san"] == "Nxe5"
    assert row["brilliant"]["sacrifice"]["piece"] == "queen"
    assert row["classification"] == "BRILLIANT", row["brilliant"]["summary"]


@pytest.mark.skipif(stockfish.resolve_binary() is None, reason="Stockfish not installed")
def test_engine_quiet_opening_has_no_brilliant():
    result = engine.analyze_game("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 *", 12,
                                 engine_path=stockfish.resolve_binary())
    assert not [r for r in result["moves"] if r["classification"] == "BRILLIANT"]


# ------------------------------------------------------------------ false positive: Qxb4 (game 413)

# 21...Qxb4 in the user's game: Black (already -6.8) takes the b4 pawn, and the
# queen no longer guards Bf6. Qxf6 is answered by Qxa3 (the queen left the
# third rank), so the bishop is indirectly defended. Stockfish (depth 20):
# -6.8 before, -6.8 after Qxb4, -8.1 after Qxb4 Qxf6.
QXB4 = "6k1/p3qp2/2p2bpp/4p3/1PP1P3/R4Q1P/P2r1PP1/6K1 b - - 0 21"


def test_qxb4_material_winning_best_move_is_not_brilliant():
    board = _board(fen=QXB4)
    move = board.parse_san("Qxb4")
    sac = B.find_sacrifice(board, move)
    assert (sac.piece, sac.square, sac.net_cp) == ("bishop", "f6", 200)  # looks hanging...
    line = B.accepted_line(board, move, sac, None)
    assert (line["capture"], line["reply"]) == ("Qxf6", "Qxa3")
    assert line["deficit"] < 0  # ...but Black ends up MORE material ahead
    v = _classify(board, "Qxb4", Cp(-682), Cp(-677))
    assert v.classification == "BEST"
    assert _checks(v)["real sacrifice"] is False
    assert "indirectly defended" in v.brilliant.summary and "Qxa3" in v.brilliant.summary
    assert v.brilliant.why == []
    # Same verdict with Stockfish's acceptance line, and for every rating tier.
    acc = B.Acceptance(chess.Move.from_uci("f3f6"), Cp(-808), [chess.Move.from_uci("b4a3")])
    for rating in (600, 1500, 2500):
        v = C.classify(C.MoveContext(
            board=board, played=move, best_uci=move.uci(), before=Cp(-682), after=Cp(-677),
            ply=42, pv_after=[], rating=rating, accept=acc,
        ))
        assert v.classification == "BEST", v.brilliant.summary


def test_safe_capture_and_small_improvement_is_best_not_brilliant():
    # Capturing a free pawn and improving the eval a little: no offer at all.
    board = _board(fen="4k3/8/8/3p4/8/8/8/3QK3 w - - 0 1")
    v = _classify(board, "Qxd5", Cp(400), Cp(500))
    assert v.classification == "BEST" and v.brilliant is None


def test_normal_developing_move_is_best_not_brilliant():
    board = _board("e4 e5")
    v = _classify(board, "Nf3", Cp(30), Cp(30))
    assert v.classification == "BEST" and v.brilliant is None


def test_indirectly_defended_piece_via_discovered_attack():
    # Nc5 "hangs" the knight to b6xc5, but it uncovers Ra1 on the queen:
    # bxc5 Rxa7 wins the queen back, so nothing was sacrificed.
    board = _board(fen="4k3/q7/1p6/8/N7/8/8/RK6 w - - 0 1")
    move = board.parse_san("Nc5")
    sac = B.find_sacrifice(board, move)
    assert (sac.piece, sac.takers) == ("knight", ["bxc5"])
    line = B.accepted_line(board, move, sac, None)
    assert (line["capture"], line["reply"]) == ("bxc5", "Rxa7") and line["deficit"] < 0
    v = _classify(board, "Nc5", Cp(0), Cp(600))
    assert v.classification == "BEST" and _checks(v)["real sacrifice"] is False


def test_sacrifice_that_is_a_blunder_when_taken():
    # The eval after the move looks fine, but Stockfish's search after the
    # actual capture shows the sacrifice fails: not brilliant.
    board = _board(FRIED_LIVER)
    move = board.parse_san("Nxf7")
    acc = B.Acceptance(chess.Move.from_uci("e8f7"), Cp(-450), [])
    v = C.classify(C.MoveContext(
        board=board, played=move, best_uci=move.uci(), before=Cp(60), after=Cp(60),
        ply=11, pv_after=[], accept=acc,
    ))
    assert v.classification == "BEST"
    assert _checks(v)["sound if taken"] is False
    # With enough compensation once taken, it is Brilliant and explains why.
    acc = B.Acceptance(chess.Move.from_uci("e8f7"), Cp(70), [chess.Move.from_uci("d1f3")])
    v = C.classify(C.MoveContext(
        board=board, played=move, best_uci=move.uci(), before=Cp(60), after=Cp(60),
        ply=11, pv_after=[], accept=acc,
    ))
    assert v.classification == "BRILLIANT"
    assert any("after Kxf7 Qf3+" in w and "200 cp down" in w for w in v.brilliant.why)


def test_sacrifice_with_insufficient_compensation():
    board = _board(fen=ROOK_OFFER)
    v = _classify(board, "Ra6", Cp(150), Cp(-150), best="a1a5")  # gives the rook for too little
    assert v.classification != "BRILLIANT" and _checks(v)["sound"] is False


@pytest.mark.skipif(stockfish.resolve_binary() is None, reason="Stockfish not installed")
def test_engine_qxb4_regression_is_not_brilliant():
    pgn = f'[SetUp "1"]\n[FEN "{QXB4}"]\n\n21... Qxb4 *'
    row = engine.analyze_game(pgn, 14, engine_path=stockfish.resolve_binary())["moves"][0]
    assert row["played_san"] == "Qxb4"
    assert row["classification"] in ("BEST", "EXCELLENT"), row["brilliant"]["summary"]
    line = row["brilliant"]["accepted_line"]
    assert (line["capture"], line["reply"], line["reply_source"]) == ("Qxf6", "Qxa3", "stockfish")
