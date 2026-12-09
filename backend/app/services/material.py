"""Material helpers shared by move classification and Brilliant detection.

Static exchange evaluation (SEE) on one square, what each side could win
right now, and the plain material balance. Pure python-chess, no engine.
"""

from __future__ import annotations

import chess

PIECE_CP = {
    chess.PAWN: 100,
    chess.KNIGHT: 300,
    chess.BISHOP: 300,
    chess.ROOK: 500,
    chess.QUEEN: 900,
    chess.KING: 0,
}


def see(board: chess.Board, square: chess.Square, side: chess.Color) -> int:
    """Static exchange: material `side` can win by capturing on `square` first
    (least valuable legal attacker each time, either side may stop). >= 0."""
    target = board.piece_at(square)
    if target is None or target.color == side:
        return 0
    best_move = None
    best_value = None
    for attacker in board.attackers(side, square):
        piece = board.piece_at(attacker)
        if piece is None:
            continue
        promo = chess.QUEEN if piece.piece_type == chess.PAWN and chess.square_rank(square) in (0, 7) else None
        move = chess.Move(attacker, square, promotion=promo)
        if not board.is_legal(move):
            continue
        value = PIECE_CP[piece.piece_type] if piece.piece_type != chess.KING else 10_000
        if best_value is None or value < best_value:
            best_move, best_value = move, value
    if best_move is None:
        return 0
    gain = PIECE_CP[target.piece_type]
    after = board.copy(stack=False)
    after.push(best_move)
    return max(0, gain - see(after, square, not side))


def hanging(board: chess.Board, owner: chess.Color, include_pawns: bool = False) -> dict[chess.Square, int]:
    """Pieces of `owner` the opponent could win material on, as if the
    opponent were to move now: square -> static exchange gain."""
    probe = board.copy(stack=False)
    if probe.turn == owner:
        probe.turn = not owner
        probe.ep_square = None
    out = {}
    for sq, piece in probe.piece_map().items():
        if piece.color != owner or piece.piece_type == chess.KING:
            continue
        if piece.piece_type == chess.PAWN and not include_pawns:
            continue
        gain = see(probe, sq, not owner)
        if gain > 0:
            out[sq] = gain
    return out


def captured_value(board: chess.Board, move: chess.Move) -> int:
    """Material the move itself captures (cp)."""
    if board.is_en_passant(move):
        return PIECE_CP[chess.PAWN]
    victim = board.piece_at(move.to_square)
    return PIECE_CP[victim.piece_type] if victim is not None else 0


def balance(board: chess.Board, color: chess.Color) -> int:
    """`color`'s material minus the opponent's (cp, kings excluded)."""
    total = 0
    for piece in board.piece_map().values():
        v = PIECE_CP[piece.piece_type]
        total += v if piece.color == color else -v
    return total
