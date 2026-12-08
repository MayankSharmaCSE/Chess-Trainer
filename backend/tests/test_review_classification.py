"""Game Review engine: expected-points classification, perspective, mates,
phases, accuracy consistency, and a frozen-evaluation regression game.

The regression game (tests/data/review_game_413.json) is a real 104-ply game
whose Stockfish 19 output (depth 15, verify depth 20) was recorded once, so
the whole classification + accuracy pipeline is tested deterministically
without an engine. The Chess.com review of the same game reported accuracy
White 79.7 / Black 83.6; see the report in the PR for the comparison.
"""

import json
from pathlib import Path

import chess
import chess.engine
import pytest

from app.services import accuracy, classification as C, engine, phases, stockfish
from app.tools import review_compare

Cp, Mate = chess.engine.Cp, chess.engine.Mate
FIXTURE = Path(__file__).parent / "data" / "review_game_413.json"


def _classify(board, played, best, before, after, *, second=None, top=None, opp=None):
    ply = (board.fullmove_number - 1) * 2 + (1 if board.turn == chess.WHITE else 2)
    return C.classify(C.MoveContext(
        board=board, played=chess.Move.from_uci(played), best_uci=best,
        before=before, after=after, ply=ply, second=second, first_multipv=top,
        opp_prev_ep_loss=opp,
    ))


# ------------------------------------------------------------------ EP + perspective

def test_expected_points_are_mover_perspective():
    assert C.ep(Cp(300), True, 0) == pytest.approx(1 - C.ep(Cp(300), False, 0))
    assert C.ep(Cp(-300), False, 1) == pytest.approx(C.ep(Cp(300), True, 0))
    assert C.ep(Mate(3), True, 0) == pytest.approx(C.ep(Cp(1000), True, 0))
    assert C.ep(Mate(-3), True, 0) == pytest.approx(C.ep(Cp(-1000), True, 0))
    # Checkmate on the board: MateGiven = White delivered it.
    assert C.ep(chess.engine.MateGiven, True, 1) > 0.97
    assert C.ep(chess.engine.MateGiven, False, 1) < 0.03


def test_bands_follow_published_expected_points_limits():
    assert C.band(0.0) == "EXCELLENT"
    assert C.band(0.02) == "EXCELLENT"
    assert C.band(0.021) == "GOOD"
    assert C.band(0.05) == "GOOD"
    assert C.band(0.06) == "INACCURACY"
    assert C.band(0.10) == "INACCURACY"
    assert C.band(0.15) == "MISTAKE"
    assert C.band(0.20) == "MISTAKE"
    assert C.band(0.25) == "BLUNDER"


def test_white_and_black_mistakes_mirror_exactly():
    white = _classify(chess.Board(), "d2d4", "e2e4", Cp(30), Cp(-170))
    b = chess.Board()
    b.push_uci("e2e4")
    black = _classify(b, "d7d5", "e7e5", Cp(-30), Cp(170))
    assert white.classification == black.classification == "MISTAKE"
    assert white.ep_loss == pytest.approx(black.ep_loss)


def test_each_loss_band_from_a_level_position():
    board = chess.Board()
    assert _classify(board, "d2d4", "e2e4", Cp(0), Cp(-10)).classification == "EXCELLENT"
    assert _classify(board, "d2d4", "e2e4", Cp(0), Cp(-40)).classification == "GOOD"
    assert _classify(board, "d2d4", "e2e4", Cp(0), Cp(-70)).classification == "INACCURACY"
    assert _classify(board, "d2d4", "e2e4", Cp(0), Cp(-150)).classification == "MISTAKE"
    assert _classify(board, "d2d4", "e2e4", Cp(0), Cp(-500)).classification == "BLUNDER"


def test_same_centipawns_cost_less_in_a_decided_position():
    board = chess.Board()
    level = _classify(board, "d2d4", "e2e4", Cp(0), Cp(-150))
    won = _classify(board, "d2d4", "e2e4", Cp(900), Cp(750))
    assert level.classification == "MISTAKE"
    assert won.classification == "GOOD"
    assert won.ep_loss < level.ep_loss


def test_engine_move_is_best_even_if_the_next_search_disagrees():
    # Horizon effect: the next position's search finds a mate the first missed.
    v = _classify(chess.Board(), "e2e4", "e2e4", Cp(30), Mate(-5))
    assert v.classification == "BEST" and v.ep_loss == 0


# ------------------------------------------------------------------ mates

def test_missed_mate_while_still_totally_winning_is_not_a_blunder():
    v = _classify(chess.Board(), "d2d4", "e2e4", Mate(2), Cp(900))
    assert v.classification in ("EXCELLENT", "GOOD")


def test_missed_mate_that_lets_the_win_go_is_a_miss():
    assert _classify(chess.Board(), "d2d4", "e2e4", Mate(2), Cp(0)).classification == "MISS"


def test_walking_into_mate_is_a_blunder():
    assert _classify(chess.Board(), "d2d4", "e2e4", Cp(0), Mate(-3)).classification == "BLUNDER"


def test_delivering_checkmate_is_best():
    board = chess.Board()
    for u in ("f2f3", "e7e5", "g2g4"):
        board.push_uci(u)
    after = board.copy()
    after.push_uci("d8h4")
    mated = engine.terminal_eval(after)
    assert mated is not None
    v = _classify(board, "d8h4", "d8h4", Mate(-1), mated.score)
    assert v.classification == "BEST" and v.ep_loss == 0
    # Even if the best move were unknown, mating cannot lose anything.
    assert _classify(board, "d8h4", None, Mate(-1), mated.score).ep_loss == 0


# ------------------------------------------------------------------ contextual classes

def test_forced_move_is_never_great():
    board = chess.Board("7k/8/8/8/8/8/6q1/7K w - - 0 1")  # only Kxg2
    assert board.legal_moves.count() == 1
    v = _classify(board, "h1g2", "h1g2", Cp(0), Cp(0), top=Cp(0), second=Mate(-1))
    assert v.classification == "BEST" and v.forced


def test_great_needs_a_real_only_move_gap():
    board = chess.Board()
    assert _classify(board, "e2e4", "e2e4", Cp(30), Cp(30), top=Cp(30), second=Cp(-200)).classification == "GREAT"
    assert _classify(board, "e2e4", "e2e4", Cp(30), Cp(30), top=Cp(30), second=Cp(0)).classification == "BEST"
    # No MultiPV data -> never guessed.
    assert _classify(board, "e2e4", "e2e4", Cp(30), Cp(30)).classification == "BEST"


def test_recapture_and_free_material_are_not_great():
    board = chess.Board()
    for u in ("e2e4", "d7d5", "e4d5"):
        board.push_uci(u)
    v = _classify(board, "d8d5", "d8d5", Cp(0), Cp(0), top=Cp(0), second=Cp(400))
    assert v.classification == "BEST"
    hanging = chess.Board("4k3/8/8/3n4/8/8/8/3QK3 w - - 0 1")
    assert C.obvious_capture(hanging, chess.Move.from_uci("d1d5"))
    v = _classify(hanging, "d1d5", "d1d5", Cp(300), Cp(900), top=Cp(900), second=Cp(0))
    assert v.classification == "BEST"


def test_brilliant_needs_a_sound_piece_sacrifice():
    board = chess.Board("4k3/1p6/8/8/8/8/8/R3K3 w Q - 0 1")  # Ra6 offers the rook to b7
    assert C.sacrificed_material(board, chess.Move.from_uci("a1a6")) == 500
    assert _classify(board, "a1a6", "a1a6", Cp(150), Cp(150)).classification == "BRILLIANT"
    # Unsound (mover worse off afterwards) -> not brilliant.
    assert _classify(board, "a1a6", "a1a6", Cp(150), Cp(-400)).classification == "BEST"
    # Already completely winning -> not brilliant.
    assert _classify(board, "a1a6", "a1a6", Cp(1000), Cp(1000)).classification == "BEST"
    # A safe square is no sacrifice.
    assert C.sacrificed_material(board, chess.Move.from_uci("a1a5")) == 0
    assert _classify(board, "a1a5", "a1a5", Cp(150), Cp(150)).classification == "BEST"


def test_miss_means_an_opponent_error_went_unpunished():
    board = chess.Board()
    # Opponent just gave away 0.30 EP; we hand it back but are not lost: MISS.
    assert _classify(board, "d2d4", "e2e4", Cp(400), Cp(0), opp=0.30).classification == "MISS"
    # Same move with no gift on the board: an ordinary blunder.
    assert _classify(board, "d2d4", "e2e4", Cp(400), Cp(0), opp=0.01).classification == "BLUNDER"
    # Gift returned AND now losing: still a blunder.
    assert _classify(board, "d2d4", "e2e4", Cp(400), Cp(-400), opp=0.30).classification == "BLUNDER"


# ------------------------------------------------------------------ phases

def test_phase_of_bare_endgame_and_opening():
    assert phases.move_phases([chess.Board(), chess.Board()]) == ["Opening"]
    kr = chess.Board("4k3/8/8/8/8/8/8/R3K3 w - - 0 1")
    assert phases.move_phases([kr, kr]) == ["Endgame"]


# ------------------------------------------------------------------ regression game

def _score(d):
    if d is None:
        return None
    if "cp" in d:
        return Cp(d["cp"])
    if d["mate"] == 0:
        return chess.engine.MateGiven if d["white_wins"] else Mate(-0)
    return Mate(d["mate"])


@pytest.fixture(scope="module")
def game413():
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    moves, positions = engine.parse_positions(data["pgn"])
    evals = [
        engine.PosEval(_score(e["score"]), e["best"], [chess.Move.from_uci(u) for u in e["pv"]], e["depth"])
        for e in data["evals"]
    ]
    mpv = {int(k): (_score(t), _score(s)) for k, (t, s) in data["multipv"].items()}
    rows = engine.build_review(moves, positions, evals, mpv, "black")
    return data, moves, positions, evals, mpv, rows


def test_regression_key_moves(game413):
    rows = {r["ply"]: r for r in game413[5]}
    assert rows[23]["played_san"] == "Nd5" and rows[23]["classification"] == "BLUNDER"
    assert rows[24]["played_san"] == "cxd5" and rows[24]["classification"] == "BEST"  # takes a hung piece
    assert rows[12]["played_san"] == "Bg4" and rows[12]["classification"] == "INACCURACY"
    assert rows[87]["played_san"] == "Rh3" and rows[87]["classification"] == "MISTAKE"
    assert rows[22]["played_san"] == "Qe7" and rows[22]["classification"] == "GREAT"
    # Qxb4 grabs a pawn and leaves Bf6 "hanging", but Qxf6 is met by Qxa3: the
    # bishop is indirectly defended, so this is NOT a sacrifice (regression).
    assert rows[42]["played_san"] == "Qxb4" and rows[42]["classification"] in ("BEST", "EXCELLENT")
    assert rows[104]["played_san"] == "Qe3#" and rows[104]["classification"] == "BEST"
    # -9.4 -> -8.5 type slips in a long-won position are not "mistakes".
    assert rows[48]["classification"] in ("BEST", "EXCELLENT", "GOOD")


def test_regression_internal_consistency(game413):
    data, moves, positions, evals, mpv, rows = game413
    assert len(rows) == 104
    for r in rows:
        assert r["classification"] in C.CLASSES
        assert 0 <= r["cp_loss"] <= 2 * accuracy.CP_CEILING
        assert 0 <= r["ep_loss"] <= 1
        is_best = r["best_uci"] == r["played_uci"] or r["played_san"].endswith("#")
        if r["classification"] in ("BEST", "GREAT"):
            assert is_best or positions[r["ply"] - 1].legal_moves.count() == 1
        if is_best:
            assert r["ep_loss"] == 0 and r["cp_loss"] == 0
        assert r["phase"] in phases.PHASES
        assert r["is_user_move"] == (r["ply"] % 2 == 0)
    # Phases never go backwards and every move has exactly one.
    order = [phases.PHASES.index(r["phase"]) for r in rows]
    assert order == sorted(order)
    # Pure function: same input, same output.
    again = engine.build_review(moves, positions, evals, mpv, "black")
    assert again == rows


def test_regression_accuracy_and_counts(game413):
    s = review_compare.summarize(game413[5])
    assert s["accuracy"] == {"white": 81.8, "black": 96.9}
    assert sum(s["counts"]["white"].values()) == 52
    assert sum(s["counts"]["black"].values()) == 52
    assert s["counts"]["white"]["BLUNDER"] == 1
    assert s["counts"]["black"]["GREAT"] == 3
    for side in ("white", "black"):
        assert sum(p["moves"] for p in s["phases"][side].values()) == 52


def test_best_move_accuracy_is_100_even_after_a_horizon_drop():
    scores = accuracy.score_moves([0, -900, -900], best_played=[True, False])
    assert scores[0].accuracy == 100.0 and scores[0].loss_cp == 0
    plain = accuracy.score_moves([0, -900, -900])
    assert plain[0].accuracy < 20


def test_compare_report_marks_differences(game413):
    ref = {"source": "test", "accuracy": {"white": 79.7, "black": 83.6},
           "moves": {"23": "BLUNDER", "24": "GREAT"}}
    text = review_compare.report(game413[5], {"method": C.METHOD}, ref)
    assert "| White | 81.8 | 79.7 | +2.1 |" in text
    assert "1 of 2 reference moves classified differently." in text


# ------------------------------------------------------------------ real engine

@pytest.mark.skipif(stockfish.resolve_binary() is None, reason="Stockfish not installed")
def test_engine_is_deterministic_for_the_same_pgn():
    moves, positions = engine.parse_positions("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 *")
    settings = engine.EngineSettings(depth=10, verify_depth=12)
    a = engine._run_engine(moves, positions, settings, stockfish.resolve_binary(), None)
    b = engine._run_engine(moves, positions, settings, stockfish.resolve_binary(), None)
    assert [(e.score, e.best_uci, e.depth) for e in a[0]] == [(e.score, e.best_uci, e.depth) for e in b[0]]
    assert a[1] == b[1]
    assert all(e.depth and e.depth >= 10 for e in a[0])


def test_illegal_pgn_is_rejected():
    with pytest.raises(ValueError):
        engine.parse_positions("1. e4 e5 2. Ke3 Ke6 3. Qh8 *")
