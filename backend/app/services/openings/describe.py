"""Factual, board-derived descriptions of opening moves.

Used in Learning Mode for moves without a hand-written note. Every clause is
computed from the position with python-chess (development, captures, checks,
pins, centre control, attacks), so nothing is invented.
"""

from __future__ import annotations

import chess

NAMES = {chess.PAWN: "pawn", chess.KNIGHT: "knight", chess.BISHOP: "bishop",
         chess.ROOK: "rook", chess.QUEEN: "queen", chess.KING: "king"}
VALUES = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 100}
CENTRE = [chess.D4, chess.E4, chess.D5, chess.E5]
HOME_MINORS = {
    chess.WHITE: {chess.B1, chess.G1, chess.C1, chess.F1},
    chess.BLACK: {chess.B8, chess.G8, chess.C8, chess.F8},
}
FIANCHETTO = {chess.G2, chess.B2, chess.G7, chess.B7}


def _sq(s: int) -> str:
    return chess.square_name(s)


def _join(items: list[str]) -> str:
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]


def describe_move(board: chess.Board, move: chess.Move) -> str:
    """Describe ``move`` played from ``board`` (the board is not modified)."""
    me = board.turn
    piece = board.piece_at(move.from_square)
    if piece is None:
        return ""
    kind = piece.piece_type
    clauses: list[str] = []

    if board.is_castling(move):
        side = "kingside" if chess.square_file(move.to_square) == 6 else "queenside"
        clauses.append(f"castles {side}, bringing the king to safety and the rook towards the centre")
    else:
        captured = board.piece_at(move.to_square)
        if board.is_en_passant(move):
            clauses.append(f"captures the pawn en passant on {_sq(move.to_square)}")
        elif captured is not None:
            clauses.append(f"the {NAMES[kind]} captures the {NAMES[captured.piece_type]} on {_sq(move.to_square)}")
        elif kind in (chess.KNIGHT, chess.BISHOP) and move.from_square in HOME_MINORS[me]:
            if kind == chess.BISHOP and move.to_square in FIANCHETTO:
                clauses.append(f"fianchettoes the bishop on {_sq(move.to_square)}, aiming down the long diagonal")
            else:
                clauses.append(f"develops the {NAMES[kind]} to {_sq(move.to_square)}")
        elif kind == chess.PAWN:
            dist = abs(chess.square_rank(move.to_square) - chess.square_rank(move.from_square))
            file = chess.square_file(move.from_square)
            if move.to_square in CENTRE:
                clauses.append(f"puts a pawn in the centre on {_sq(move.to_square)}")
            elif file in (1, 6) and dist == 1 and chess.square_rank(move.from_square) in (1, 6):
                clauses.append(f"plays {_sq(move.to_square)}, preparing to fianchetto the bishop")
            else:
                clauses.append(f"advances the pawn to {_sq(move.to_square)}")
        else:
            clauses.append(f"moves the {NAMES[kind]} to {_sq(move.to_square)}")
        if move.promotion:
            clauses.append(f"promotes to a {NAMES[move.promotion]}")

    after = board.copy(stack=False)
    after.push(move)
    to = move.to_square

    if after.is_checkmate():
        clauses.append("delivers checkmate")
    elif after.is_check():
        clauses.append("gives check")

    if not board.is_castling(move):
        # Newly attacked enemy pieces worth mentioning.
        before_attacks = board.attacks(move.from_square)
        targets = []
        for sq in after.attacks(to):
            victim = after.piece_at(sq)
            if victim is None or victim.color == me or victim.piece_type == chess.KING:
                continue
            if sq in before_attacks and kind != chess.PAWN:
                continue
            defended = bool(after.attackers(not me, sq))
            if not defended or VALUES[victim.piece_type] > VALUES[kind]:
                targets.append(f"the {NAMES[victim.piece_type]} on {_sq(sq)}")
        if targets:
            clauses.append("attacks " + _join(targets[:2]))

        # New pins against the enemy king.
        pinned = []
        for sq in chess.SquareSet(after.occupied_co[not me]):
            if after.is_pinned(not me, sq) and not board.is_pinned(not me, sq):
                p = after.piece_at(sq)
                if p and p.piece_type != chess.KING and to in after.pin(not me, sq):
                    pinned.append(f"the {NAMES[p.piece_type]} on {_sq(sq)}")
        if pinned:
            clauses.append("pins " + _join(pinned[:1]) + " to the king")

        centre = [_sq(s) for s in CENTRE if s in after.attacks(to) and s != to]
        if centre and kind != chess.KING:
            clauses.append("controls " + _join(centre))

    text = _join(clauses)
    return text[:1].upper() + text[1:] + "." if text else ""
