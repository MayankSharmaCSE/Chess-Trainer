"""Accuracy model regressions (services/accuracy).

The headline fixture is the One_Piece_45 vs YuvrajGod game that used to show
Black at 5.0% / ACPL 6294: one mate swing (26...exd4 allowing mate-in-6 at
+7.4) was averaged as a 99_257 cp loss.
"""

from types import SimpleNamespace as NS

import pytest

from app.services import accuracy as A
from app.services.bot_engine import _to_white_pov
from app.services.review_coach import compute_highlights

# White-POV (cp, mate) of every position, index 0 = start. Stored Stockfish
# output for game 4 in the dev DB, unmodified.
ONE_PIECE_VS_YUVRAJ = [
    (36, None), (24, None), (33, None), (21, None), (37, None), (11, None), (114, None),
    (115, None), (128, None), (126, None), (126, None), (88, None), (351, None), (339, None),
    (356, None), (38, None), (28, None), (-200, None), (188, None), (51, None), (439, None),
    (525, None), (753, None), (685, None), (704, None), (743, None), (None, 6), (None, 5),
    (None, 1), (None, 11), (None, 11), (None, 10), (None, 1), (None, 0),
]
# What the engine pipeline stored as cp_loss (raw, mate = 100_000 sentinel).
STORED_CP_LOSS = [12, 9, 12, 16, 26, 103, -1, 13, 2, 0, 38, 263, 12, 17, 318, -10, 228,
                  388, 137, 388, -86, 228, 68, 19, -39, 99257, 0, 0, 120, 0, 0, 0, 0]


def rows_from(evals, losses=None):
    """MoveAnalysis-shaped rows from a list of position evals."""
    out = []
    for ply in range(1, len(evals)):
        (cb, mb), (ca, ma) = evals[ply - 1], evals[ply]
        out.append(NS(ply=ply, played_san=f"m{ply}", classification=None,
                      eval_before_cp=cb, mate_before=mb, eval_after_cp=ca, mate_after=ma,
                      cp_loss=(losses[ply - 1] if losses else 0)))
    return out


def side(scores, white):
    return [s for s in scores if s.white == white]


def mirror(evals):
    """Same game with colours swapped: White's evals become Black's.

    Prepend one neutral ply so the original White moves become Black moves.
    """
    return [(0, None)] + [(None if c is None else -c, None if m is None else -m) for c, m in evals]


# --------------------------------------------------------------- headline game

def test_reported_game_no_longer_collapses_black_accuracy():
    rows = rows_from(ONE_PIECE_VS_YUVRAJ, STORED_CP_LOSS)
    scores = A.score_stored_moves(rows)
    w, b = side(scores, True), side(scores, False)
    assert len(w) == 17 and len(b) == 16

    # Old pipeline: mean raw cp_loss, which includes the mate sentinel.
    assert sum(max(0, x) for x in STORED_CP_LOSS[1::2]) / 16 == pytest.approx(6293.8, abs=0.1)

    assert A.aggregate(w) == 75.4
    assert A.aggregate(b) == 60.0
    assert A.acpl(w) == 50.2
    assert A.acpl(b) == 106.3
    # Allowing mate when already +7.4 barely changes Black's (already ~5%)
    # winning chances, so that single move must not dominate the average.
    exd4 = next(s for s in scores if s.ply == 26)
    assert exd4.accuracy > 70
    assert exd4.loss_cp == 257  # 743 -> mate (clamped 1000), not 99_257


def test_reported_game_phases_and_highlights_agree():
    rows = rows_from(ONE_PIECE_VS_YUVRAJ, STORED_CP_LOSS)
    hi = compute_highlights(rows)
    assert hi["accuracy"] == {"white": 75.4, "black": 60.0}
    assert hi["acpl"] == {"white": 50.2, "black": 106.3}
    assert hi["accuracy_model"] == A.ALL_MODELS_VERSION
    assert hi["phases"]["Opening"]["white_accuracy"] == 65.5
    assert hi["phases"]["Opening"]["black_accuracy"] == 52.8
    assert hi["phases"]["Middlegame"]["white_accuracy"] == 99.1
    assert hi["phases"]["Middlegame"]["black_accuracy"] == 87.8
    assert hi["phases"]["Endgame"]["white_accuracy"] is None
    assert hi["phases"]["Opening"]["white_moves"] == 10
    assert hi["phases"]["Middlegame"]["black_moves"] == 6


# ---------------------------------------------------------------- perspective

def test_white_and_black_use_identical_maths():
    """Colour-swapped game -> the same per-move accuracies for the other side."""
    base = A.score_moves([A.white_cp(c, m, i) for i, (c, m) in enumerate(ONE_PIECE_VS_YUVRAJ)])
    flipped_evals = mirror(ONE_PIECE_VS_YUVRAJ)
    flipped = A.score_moves([A.white_cp(c, m, i) for i, (c, m) in enumerate(flipped_evals)])
    # flipped ply k+1 is original ply k with colours swapped (skip the dummy).
    for orig, f in zip(base, flipped[1:]):
        assert f.white != orig.white
        assert f.accuracy == pytest.approx(orig.accuracy)
        assert f.loss_cp == orig.loss_cp


def test_checkmate_on_board_sign_comes_from_side_to_move():
    assert A.white_cp(None, 0, 33) == A.CP_CEILING     # Black to move, mated
    assert A.white_cp(None, 0, 32) == -A.CP_CEILING    # White to move, mated
    assert A.white_cp(None, 3, 5) == A.CP_CEILING
    assert A.white_cp(None, -2, 5) == -A.CP_CEILING
    assert A.white_cp(5000, None, 0) == A.CP_CEILING
    assert A.white_cp(-5000, None, 0) == -A.CP_CEILING


def test_black_delivers_mate_counts_as_best_for_black():
    # 1.f3 e5 2.g4 Qh4# style: Black mates on ply 4.
    evals = [(30, None), (-50, None), (-120, None), (None, -1), (None, 0)]
    scores = A.score_stored_moves(rows_from(evals))
    assert scores[-1].white is False
    assert scores[-1].accuracy == 100.0 and scores[-1].loss_cp == 0


def test_bot_engine_side_to_move_scores_are_normalised_to_white():
    assert _to_white_pov({"score_cp": 80, "mate_moves": None}, white_to_move=True)["score_cp"] == 80
    assert _to_white_pov({"score_cp": 80, "mate_moves": None}, white_to_move=False)["score_cp"] == -80
    assert _to_white_pov({"score_cp": None, "mate_moves": 3}, white_to_move=False)["mate_moves"] == -3


# ---------------------------------------------------------------- scenarios

def _acc(evals):
    s = A.score_stored_moves(rows_from(evals))
    return A.aggregate(side(s, True)), A.aggregate(side(s, False))


def test_both_players_accurate_draw():
    evals = [(20 + (i % 3) * 5 - 5, None) for i in range(61)]
    w, b = _acc(evals)
    assert w > 95 and b > 95


def test_zero_loss_is_full_accuracy():
    w, b = _acc([(0, None)] * 21)
    assert w == 100.0 and b == 100.0


def test_one_player_multiple_blunders_white_wins():
    evals = [(20, None)]
    for _ in range(4):           # Black hangs material four times
        evals += [(evals[-1][0], None), (evals[-1][0] + 250, None)]
    evals += [(None, 2), (None, 1), (None, 1), (None, 0)]
    w, b = _acc(evals)
    assert w > 90
    assert b < 70
    assert 0 <= b <= 100


def test_black_wins_after_white_blunder():
    # 2.?? White drops a piece on ply 3; Black converts and mates on ply 6.
    evals = [(20, None), (20, None), (20, None), (-400, None), (-400, None), (None, -1), (None, 0)]
    w, b = _acc(evals)
    assert b == 100.0
    assert w < b


def test_large_swings_and_mate_scores_stay_bounded():
    evals = [(0, None), (None, 1), (None, -1), (2000, None), (-2000, None), (None, 4), (None, 0)]
    scores = A.score_stored_moves(rows_from(evals))
    for s in scores:
        assert 0.0 <= s.accuracy <= 100.0
        assert 0 <= s.loss_cp <= 2 * A.CP_CEILING
    w, b = A.aggregate(side(scores, True)), A.aggregate(side(scores, False))
    assert 0.0 <= w <= 100.0 and 0.0 <= b <= 100.0


def test_winning_equal_position_costs_more_than_dropping_in_a_lost_one():
    equal = A.move_accuracy(A.win_percent(0), A.win_percent(-300))
    lost = A.move_accuracy(100 - A.win_percent(800), 100 - A.win_percent(1000))
    assert equal < lost


def test_non_contiguous_rows_give_no_accuracy():
    rows = rows_from(ONE_PIECE_VS_YUVRAJ)[1:]
    assert A.score_stored_moves(rows) == []
    assert A.aggregate([]) is None


# ---------------------------------------------------------------- Chess.com-style model

def _cc(evals, ratings=(None, None)):
    cps = [A.white_cp(c, m, i) for i, (c, m) in enumerate(evals)]
    return A.score_moves(cps, A.CHESSCOM, ratings)


def test_chesscom_model_is_tagged_and_bounded():
    scores = _cc(ONE_PIECE_VS_YUVRAJ)
    assert scores and all(s.model == A.CHESSCOM for s in scores)
    assert all(0 <= s.accuracy <= 100 and s.weight > 0 for s in scores)
    for side in (True, False):
        acc = A.aggregate([s for s in scores if s.white == side])
        assert acc is not None and 0 <= acc <= 100


def test_chesscom_model_zero_loss_is_full_accuracy():
    assert A.cc_move_accuracy(60.0, 60.0) == 100.0
    assert A.cc_move_accuracy(60.0, 65.0) == 100.0
    assert A.cc_move_accuracy(60.0, 50.0) < A.cc_move_accuracy(60.0, 55.0) < 100.0


def test_chesscom_model_white_and_black_use_identical_maths():
    base = _cc(ONE_PIECE_VS_YUVRAJ, (1100, 800))
    flipped = _cc(mirror(ONE_PIECE_VS_YUVRAJ), (800, 1100))
    # Mirroring inserts one opening ply, so mover-relative scores line up shifted by one.
    assert [round(s.accuracy, 6) for s in base] == [round(s.accuracy, 6) for s in flipped[1:]]


def test_chesscom_model_keeps_acpl_and_differs_from_lichess():
    cps = [A.white_cp(c, m, i) for i, (c, m) in enumerate(ONE_PIECE_VS_YUVRAJ)]
    li, cc = A.score_moves(cps), A.score_moves(cps, A.CHESSCOM)
    assert [s.loss_cp for s in li] == [s.loss_cp for s in cc]
    assert A.aggregate([s for s in li if not s.white]) != A.aggregate([s for s in cc if not s.white])


def test_unknown_model_is_rejected():
    with pytest.raises(ValueError):
        A.score_moves([0, 0, 0], "nope")


def test_highlights_include_chesscom_style_estimate():
    hi = compute_highlights(rows_from(ONE_PIECE_VS_YUVRAJ, STORED_CP_LOSS), (1102, 784))
    est = hi["accuracy_chesscom_style"]
    assert set(est) == {"white", "black"}
    assert all(v is not None and 0 <= v <= 100 for v in est.values())
    # The default Lichess numbers are unchanged by the second model.
    assert hi["accuracy"] == {"white": 75.4, "black": 60.0}
