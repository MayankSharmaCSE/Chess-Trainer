"""Game accuracy from Stockfish evaluations (win-probability model).

Why not "accuracy = f(mean centipawn loss)"?
  Centipawns are unbounded and mates have no centipawn value. The old pipeline
  mapped a mate to 100_000 cp, so a single "allowed mate while already lost"
  move added ~99_000 cp to a player's mean loss and drove accuracy to the
  formula's floor (the reported 5.0%). A pawn lost at +0.2 and a pawn lost at
  +9.0 also cost the same, although only the first changes the game.

Model (the open, published Lichess accuracy method):
  1. Every evaluation is normalised to WHITE's point of view and clamped to
     +/-CP_CEILING centipawns. A forced mate counts as the ceiling for the side
     that mates; checkmate on the board counts as the ceiling for the winner.
  2. White win% = 50 + 50 * (2 / (1 + exp(-K * cp)) - 1)
  3. For each move, from the MOVER's point of view:
         drop = win%_before - win%_after   (<= 0 means no loss)
         move accuracy = 103.1668 * exp(-0.04354 * drop) - 3.1669 + 1
     clamped to [0, 100].
  4. Player accuracy = (volatility-weighted mean + harmonic mean) / 2 of that
     player's move accuracies. The weight of each move is the standard
     deviation of win% over a sliding window around it, so moves in sharp
     positions count more than shuffling in a dead-drawn or dead-lost one.

  5. One consistency rule on top of the Lichess method: when the played move
     IS the engine's best move its accuracy is 100. The before/after evals come
     from two separate searches, so a drop after the engine's own move is
     search-horizon noise (e.g. the next search finds a mate the previous one
     had not reached), not an error by the player.

The same per-move numbers and weights are used for whole-game and per-phase
accuracy, for both colours, so White and Black go through identical maths.
Phases come from the board (services/phases), stored per move.

Limitations: this is the published Lichess model. Chess.com's CAPS2 accuracy
is not published and weighs errors in already-decided positions differently,
so the two sites can disagree by several points on the same game, most of all
for the side that was winning for a long time.

ACPL is also reported on the clamped scale (a mate is worth CP_CEILING, not
100_000), which keeps it a meaningful average.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Iterable, Sequence

CP_CEILING = 1000
WIN_K = 0.00368208
ACC_A = 103.1668100711649
ACC_B = 0.04354415386753951
ACC_C = -3.166924740191411
ACC_UNCERTAINTY_BONUS = 1.0  # eval noise between depths; same for every move
WEIGHT_MIN = 0.5
WEIGHT_MAX = 12.0
# The harmonic mean is undefined for a 0% move; treat such moves as 1% in that
# term only (the weighted mean still sees the real 0).
HARMONIC_FLOOR = 1.0
MODEL_VERSION = "winpct-v2"


def white_cp(cp: int | None, mate: int | None, position_index: int) -> int:
    """White-POV centipawns, clamped to +/-CP_CEILING.

    `position_index` is the number of plies played to reach the position
    (0 = initial position). It is only needed for mate == 0 (checkmate on the
    board), where the engine reports no sign: the side to move is the one
    mated, and White is to move on even indices.
    """
    if mate is not None:
        if mate == 0:
            white_mated = position_index % 2 == 0
            return -CP_CEILING if white_mated else CP_CEILING
        return CP_CEILING if mate > 0 else -CP_CEILING
    v = cp or 0
    return max(-CP_CEILING, min(CP_CEILING, v))


def win_percent(white_cp_value: float) -> float:
    """White's winning chances (0..100) for a White-POV centipawn value."""
    cp = max(-CP_CEILING, min(CP_CEILING, white_cp_value))
    return 50 + 50 * (2 / (1 + math.exp(-WIN_K * cp)) - 1)


def move_accuracy(win_before: float, win_after: float) -> float:
    """Accuracy (0..100) of one move from the mover's win% before/after."""
    drop = win_before - win_after
    if drop <= 0:
        return 100.0
    raw = ACC_A * math.exp(-ACC_B * drop) + ACC_C + ACC_UNCERTAINTY_BONUS
    return max(0.0, min(100.0, raw))


def _stdev(xs: Sequence[float]) -> float:
    m = sum(xs) / len(xs)
    return math.sqrt(sum((x - m) ** 2 for x in xs) / len(xs))


def _weighted_mean(pairs: Sequence[tuple[float, float]]) -> float:
    total_w = sum(w for _, w in pairs)
    return sum(v * w for v, w in pairs) / total_w


def _harmonic_mean(values: Sequence[float]) -> float:
    return len(values) / sum(1 / max(HARMONIC_FLOOR, v) for v in values)


@dataclass(frozen=True)
class MoveScore:
    ply: int            # 1 = White's first move
    white: bool         # mover colour
    accuracy: float     # 0..100
    weight: float       # volatility weight
    loss_cp: int        # clamped, mover-POV centipawn loss (>= 0)
    phase: str | None = None


def score_moves(
    white_cps: Sequence[int],
    best_played: Sequence[bool] | None = None,
    phases: Sequence[str | None] | None = None,
) -> list[MoveScore]:
    """Per-move accuracy/weight/loss from the White-POV clamped evaluations of
    every position of the game (len = plies + 1, index 0 = start position).
    `best_played[i]` marks plies where the engine's own move was played."""
    n = len(white_cps) - 1
    if n <= 0:
        return []
    wins = [win_percent(c) for c in white_cps]
    window = max(2, min(8, n // 10))
    windows: list[Sequence[float]] = [wins[:window]] * max(0, min(window, len(wins)) - 2)
    windows += [wins[i:i + window] for i in range(0, len(wins) - window + 1)]
    out: list[MoveScore] = []
    for i in range(n):
        white = i % 2 == 0
        before, after = (wins[i], wins[i + 1]) if white else (100 - wins[i], 100 - wins[i + 1])
        w = windows[i] if i < len(windows) else windows[-1]
        weight = max(WEIGHT_MIN, min(WEIGHT_MAX, _stdev(w)))
        cb, ca = white_cps[i], white_cps[i + 1]
        loss = (cb - ca) if white else (ca - cb)
        best = bool(best_played and best_played[i])
        acc = 100.0 if best else move_accuracy(before, after)
        out.append(MoveScore(
            i + 1, white, acc, weight, 0 if best else max(0, loss),
            phases[i] if phases else None,
        ))
    return out


def aggregate(scores: Iterable[MoveScore]) -> float | None:
    """Player accuracy (0..100, 1 decimal) for a subset of one player's moves."""
    s = list(scores)
    if not s:
        return None
    weighted = _weighted_mean([(m.accuracy, m.weight) for m in s])
    harmonic = _harmonic_mean([m.accuracy for m in s])
    return round((weighted + harmonic) / 2, 1)


def acpl(scores: Iterable[MoveScore]) -> float | None:
    s = list(scores)
    return round(sum(m.loss_cp for m in s) / len(s), 1) if s else None


def white_cps_from_moves(moves: Sequence) -> list[int] | None:
    """Position evals from stored per-move rows (eval_before/after, White POV).

    Returns None when the rows do not form a contiguous game from ply 1.
    """
    ordered = sorted(moves, key=lambda m: m.ply)
    if not ordered or [m.ply for m in ordered] != list(range(1, len(ordered) + 1)):
        return None
    cps = [white_cp(ordered[0].eval_before_cp, ordered[0].mate_before, 0)]
    for m in ordered:
        cps.append(white_cp(m.eval_after_cp, m.mate_after, m.ply))
    return cps


def score_stored_moves(moves: Sequence) -> list[MoveScore]:
    cps = white_cps_from_moves(moves)
    if cps is None:
        return []
    ordered = sorted(moves, key=lambda m: m.ply)
    best = [
        bool(getattr(m, "best_uci", None)) and getattr(m, "best_uci", None) == getattr(m, "played_uci", None)
        for m in ordered
    ]
    phases = [getattr(m, "phase", None) for m in ordered]
    return score_moves(cps, best, phases)
