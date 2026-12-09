"""Game phase boundaries from the positions themselves (not from move numbers).

Port of the open-source Lichess "Divider" (lila, scalachess), so the opening /
middlegame / endgame split follows the material and structure on the board:

  middlegame starts at the first position where
      major+minor pieces (both sides) <= 10
      OR either side's back rank holds fewer than 4 of its own pieces
      OR the "mixedness" of the armies exceeds 150;
  endgame starts at the first position (after the middlegame start) where
      major+minor pieces <= 6.

A MOVE belongs to the phase of the position it was played FROM, so every move
lands in exactly one phase and the move that crosses a boundary (for example
the queen trade that starts the endgame) still counts in the earlier phase.
"""

from __future__ import annotations

from typing import Sequence

import chess

PHASES = ("Opening", "Middlegame", "Endgame")
MIDDLEGAME_PIECES = 10
ENDGAME_PIECES = 6
BACKRANK_SPARSE = 4
MIXEDNESS_MIN = 150


def majors_and_minors(board: chess.Board) -> int:
    return (board.occupied & ~(board.kings | board.pawns)).bit_count()


def backrank_sparse(board: chess.Board) -> bool:
    white = (board.occupied_co[chess.WHITE] & chess.BB_RANK_1).bit_count()
    black = (board.occupied_co[chess.BLACK] & chess.BB_RANK_8).bit_count()
    return white < BACKRANK_SPARSE or black < BACKRANK_SPARSE


def _region_score(y: int, white: int, black: int) -> int:
    """Lichess Divider.score: y is the 1-based rank row of the 2x2 region."""
    table = {
        (0, 0): 0,
        (1, 0): 1 + (8 - y),
        (2, 0): 2 + (y - 2) if y > 2 else 0,
        (3, 0): 3 + (y - 1) if y > 1 else 0,
        (4, 0): 3 + (y - 1) if y > 1 else 0,
        (0, 1): 1 + y,
        (1, 1): 5 + abs(3 - y),
        (2, 1): 4 + y,
        (3, 1): 5 + y,
        (0, 2): 2 + (6 - y) if y < 6 else 0,
        (1, 2): 4 + (6 - y),
        (2, 2): 7,
        (0, 3): 3 + (7 - y) if y < 7 else 0,
        (1, 3): 5 + (6 - y),
        (0, 4): 3 + (7 - y) if y < 7 else 0,
    }
    return table.get((white, black), 0)


def mixedness(board: chess.Board) -> int:
    small = chess.BB_A1 | chess.BB_B1 | chess.BB_A2 | chess.BB_B2
    total = 0
    for y in range(7):
        for x in range(7):
            region = small << (x + 8 * y)
            w = (region & board.occupied_co[chess.WHITE]).bit_count()
            b = (region & board.occupied_co[chess.BLACK]).bit_count()
            total += _region_score(y + 1, w, b)
    return total


def divide(positions: Sequence[chess.Board]) -> tuple[int | None, int | None]:
    """(middlegame_start, endgame_start) as position indices (0 = start), or None."""
    mid = next(
        (
            i for i, b in enumerate(positions)
            if majors_and_minors(b) <= MIDDLEGAME_PIECES
            or backrank_sparse(b)
            or mixedness(b) > MIXEDNESS_MIN
        ),
        None,
    )
    end = None
    if mid is not None:
        end = next((i for i, b in enumerate(positions) if majors_and_minors(b) <= ENDGAME_PIECES), None)
    if mid is not None and end is not None and mid >= end:
        mid = None  # Lichess: no middlegame when the endgame arrives first
    return mid, end


def move_phases(positions: Sequence[chess.Board]) -> list[str]:
    """Phase of every MOVE (len = len(positions) - 1), by the position it was played from."""
    mid, end = divide(positions)
    out: list[str] = []
    for i in range(len(positions) - 1):
        if end is not None and i >= end:
            out.append("Endgame")
        elif mid is not None and i >= mid:
            out.append("Middlegame")
        else:
            out.append("Opening")
    return out
