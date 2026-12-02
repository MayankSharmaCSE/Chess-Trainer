"""Board facts for the drill coach, computed with python-chess (no engine, no LLM).

A bare line such as "Rf7 Rh6 Kd7 Bd4" doesn't say whose move is whose, and a
small LLM can't reliably read a FEN. Both led to coaching that told the player
to make the opponent's move, or named a piece that wasn't there. So:

- describe(): spells the position and every move out in words, side by side
  with who plays it. This goes into the prompt.
- find_errors(): checks a reply against the same facts. Any contradiction
  rejects the reply (the caller retries, then uses rule-based text).

Wording about plans and ideas can't be checked this way; only concrete claims
about moves, pieces and captures are.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

import chess

PIECE = r"(king|queen|rook|bishop|knight|pawn)"
SQUARE = r"([a-h][1-8])"
# Words that show a sentence is talking about the other side's move.
OPPONENT_CUE = re.compile(
    r"\b(opponent|opponent's|they|their|them|repl(?:y|ies)|respon[ds]\w*|answer\w*|recaptur\w*|if|after|"
    r"against|meet|meets|allow\w*|lets?|runs? into|punish\w*)\b",
    re.IGNORECASE,
)
PIECE_MOVE = re.compile(r"(?<![A-Za-z0-9])(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?)(?![0-9])")
PAWN_MOVE = re.compile(
    r"\b(?:play|plays|playing|push|pushes|pushing)\s+(?:your\s+pawn\s+to\s+|the\s+pawn\s+to\s+)?([a-h][1-8])\b",
    re.IGNORECASE,
)


def _core(san: str) -> str:
    return san.rstrip("+#!?")


@dataclass
class Step:
    san: str
    mine: bool  # True = the player being coached
    piece: int
    to_square: int
    captured: int | None
    text: str


@dataclass
class Facts:
    player: chess.Color
    boards: list[chess.Board] = field(default_factory=list)
    best: list[Step] = field(default_factory=list)
    played: list[Step] = field(default_factory=list)  # the mistake, then the opponent's best line
    start: chess.Board | None = None

    @property
    def steps(self) -> list[Step]:
        return self.best + self.played


def _list_pieces(board: chess.Board, color: chess.Color) -> str:
    order = [chess.KING, chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT, chess.PAWN]
    out = []
    for pt in order:
        squares = [chess.square_name(s) for s in sorted(board.pieces(pt, color))]
        if squares:
            out.append(f"{chess.piece_name(pt)} {', '.join(squares)}")
    return "; ".join(out)


def _attacked(board: chess.Board, by: chess.Color) -> set[int]:
    """Enemy pieces (not pawns, not the king) attacked by `by`."""
    return {
        s for s, p in board.piece_map().items()
        if p.color != by and p.piece_type not in (chess.PAWN, chess.KING) and board.is_attacked_by(by, s)
    }


def _walk(board: chess.Board, sans: list[str], player: chess.Color, boards: list[chess.Board]) -> list[Step]:
    """Replay SANs, describing each. Stops quietly at the first unplayable one."""
    board = board.copy()
    steps: list[Step] = []
    for san in sans:
        try:
            move = board.parse_san(san)
        except ValueError:
            break
        mover = board.turn
        mine = mover == player
        piece = board.piece_type_at(move.from_square) or chess.PAWN
        captured = None
        if board.is_capture(move):
            captured = chess.PAWN if board.is_en_passant(move) else board.piece_type_at(move.to_square)
        before = _attacked(board, mover)
        clean = board.san(move)
        board.push(move)
        boards.append(board.copy())
        owner = "YOU" if mine else "OPPONENT"
        if board.piece_type_at(move.to_square) == chess.KING and abs(
            chess.square_file(move.from_square) - chess.square_file(move.to_square)
        ) > 1:
            what = "castles"
        else:
            what = (
                f"{chess.piece_name(piece)} from {chess.square_name(move.from_square)} "
                f"to {chess.square_name(move.to_square)}"
            )
        if captured:
            what += f", captures the {chess.piece_name(captured)}"
        if move.promotion:
            what += f", becomes a {chess.piece_name(move.promotion)}"
        if board.is_checkmate():
            what += ", checkmate"
        elif board.is_check():
            what += ", check"
        fresh = sorted(_attacked(board, mover) - before)
        if fresh:
            what += ", now attacks the " + " and ".join(
                f"{chess.piece_name(board.piece_type_at(s))} on {chess.square_name(s)}" for s in fresh
            )
        steps.append(Step(clean, mine, piece, move.to_square, captured, f"{owner} {clean}: {what}"))
    return steps


def build(
    fen_before: str,
    played_san: str,
    best_line: list[str] | None,
    reply_line: list[str] | None = None,
) -> Facts | None:
    """Facts for one drill, or None when the FEN or moves can't be read."""
    try:
        board = chess.Board(fen_before)
    except ValueError:
        return None
    facts = Facts(player=board.turn, start=board, boards=[board.copy()])
    facts.best = _walk(board, best_line or [], board.turn, facts.boards)
    facts.played = _walk(board, [played_san, *(reply_line or [])], board.turn, facts.boards)
    return facts if facts.best else None


def describe(facts: Facts) -> list[str]:
    """Prompt lines. Reveal mode only: they contain the best move."""
    board, me = facts.start, facts.player
    lines = [
        f"YOU ARE: {'White' if me == chess.WHITE else 'Black'}",
        f"YOUR PIECES: {_list_pieces(board, me)}",
        f"OPPONENT'S PIECES: {_list_pieces(board, not me)}",
        "BEST LINE, MOVE BY MOVE:",
        *[f"- {s.text}" for s in facts.best],
    ]
    if facts.played:
        lines.append("WHAT HAPPENS AFTER THE MOVE YOU PLAYED:")
        lines += [f"- {s.text}" for s in facts.played]
    return lines


def find_errors(text: str, facts: Facts) -> list[str]:
    """Concrete claims in `text` that contradict the board."""
    errors: list[str] = []
    mine = {_core(s.san) for s in facts.steps if s.mine}
    theirs = {_core(s.san) for s in facts.steps if not s.mine}
    captured = {chess.piece_name(s.captured) for s in facts.steps if s.captured}

    def exists(name: str, square: str, color: chess.Color | None) -> bool:
        pt, sq = chess.PIECE_NAMES.index(name), chess.parse_square(square)
        for b in facts.boards:
            p = b.piece_at(sq)
            if p and p.piece_type == pt and (color is None or p.color == color):
                return True
        return False

    for sentence in re.split(r"(?<=[.!?])\s+|\n+", text):
        cue = bool(OPPONENT_CUE.search(sentence))
        for m in PIECE_MOVE.finditer(sentence):
            san = _core(m.group(1))
            if san not in mine and san not in theirs:
                errors.append(f"{san} is not in the evidence")
            elif san in theirs and san not in mine and not cue:
                errors.append(f"{san} is the opponent's move, not yours")
        for m in PAWN_MOVE.finditer(sentence):
            san = m.group(1).lower()
            if san in theirs and san not in mine and not cue:
                errors.append(f"{san} is the opponent's move, not yours")
        # "bring your rook to h6"
        for m in re.finditer(rf"\byour\s+{PIECE}\s+to\s+{SQUARE}", sentence, re.IGNORECASE):
            pt, sq = chess.PIECE_NAMES.index(m.group(1).lower()), chess.parse_square(m.group(2).lower())
            if not any(s.mine and s.piece == pt and s.to_square == sq for s in facts.steps):
                errors.append(f"your {m.group(1)} never goes to {m.group(2)}")
        # "the bishop on d7", "your knight on f5", "the opponent's pawn on c6"
        for m in re.finditer(rf"(?:\b(your|opponent's|their)\s+)?(?:\w+\s+)?{PIECE}\s+(?:on|at)\s+{SQUARE}", sentence, re.IGNORECASE):
            owner = (m.group(1) or "").lower()
            color = None if not owner else (facts.player if owner == "your" else not facts.player)
            if not exists(m.group(2).lower(), m.group(3).lower(), color):
                errors.append(f"no {m.group(1) or ''} {m.group(2)} on {m.group(3)}".replace("  ", " "))
        # "the h2 pawn"
        for m in re.finditer(rf"\b{SQUARE}[ -]{PIECE}\b", sentence, re.IGNORECASE):
            if not exists(m.group(2).lower(), m.group(1).lower(), None):
                errors.append(f"no {m.group(2)} on {m.group(1)}")
        for m in re.finditer(rf"\bcaptur(?:e|es|ing)\s+(?:(?:a|the|your|their|opponent's|an|loose|undefended|central|free|hanging)\s+)*{PIECE}\b", sentence, re.IGNORECASE):
            if m.group(1).lower() not in captured:
                errors.append(f"no {m.group(1)} is captured")
    return errors
