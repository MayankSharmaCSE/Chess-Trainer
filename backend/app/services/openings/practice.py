"""Opening practice: validate the user's moves against the opening tree.

Rules
* A move is correct when it is a book move (present in the opening tree for
  the current position) that keeps the game inside the selected opening's
  family. It does not have to be the one preferred mainline: when the user
  picks another book move, practice continues along a line under that move.
* A book move that leaves the selected opening is "theory, but a different
  opening": not accepted, the user retries.
* Any other move is not in the book: feedback shows the expected
  continuation(s) and, when Stockfish is available, how the engine rates the
  user's move against the book move.
"""

from __future__ import annotations

import logging

import chess

from app.services.openings.describe import describe_move
from app.services.openings.index import Line, OpeningIndex

logger = logging.getLogger(__name__)


def board_after(ucis: list[str]) -> chess.Board:
    board = chess.Board()
    for u in ucis:
        board.push(chess.Move.from_uci(u))
    return board


def _line_epds(line: Line) -> list[str]:
    board = chess.Board()
    epds = [board.epd()]
    for u in line.ucis:
        board.push(chess.Move.from_uci(u))
        epds.append(board.epd())
    return epds


def target_next(line: Line, board: chess.Board) -> str | None:
    """The target line's move from this position (works after transpositions)."""
    epd = board.epd()
    for k, e in enumerate(_line_epds(line)[:-1]):
        if e == epd:
            return line.ucis[k]
    return None


def target_reached(line: Line, board: chess.Board) -> bool:
    return board.epd() == line.epd


def best_line_below(idx: OpeningIndex, epd: str, family_id: int) -> Line | None:
    """The line to follow after a book move: walk the most-branched children
    and keep the deepest named line of the family on that path."""
    starts = idx.epd_nodes.get(epd, [])
    best: Line | None = None
    for start in starts:
        nid: int | None = start
        while nid is not None:
            if nid in idx.node_line:
                ln = idx.lines[idx.node_line[nid]]
                if ln.family_id == family_id and (best is None or ln.ply > best.ply):
                    best = ln
            kids = idx.nodes[nid].children
            nid = kids[0] if kids else None
        if best is not None:
            return best
    # No family line on the main path: any family line in the subtree.
    stack = list(starts)
    while stack:
        nid = stack.pop()
        if nid in idx.node_line:
            ln = idx.lines[idx.node_line[nid]]
            if ln.family_id == family_id and (best is None or ln.ply < best.ply):
                best = ln
        stack.extend(idx.nodes[nid].children)
    return best


def judge(idx: OpeningIndex, selected: Line, target: Line, played: list[str], uci: str) -> dict:
    """Judge the user's move. Returns a dict with ok, kind, new_target, feedback."""
    board = board_after(played)
    try:
        move = chess.Move.from_uci(uci)
    except ValueError:
        return {"ok": False, "kind": "illegal", "feedback": "That is not a valid move."}
    if move not in board.legal_moves:
        return {"ok": False, "kind": "illegal", "feedback": "That move is illegal in this position."}
    san = board.san(move)
    expected = target_next(target, board)
    book = idx.continuations(board.epd())
    book_by_uci = {b["uci"]: b for b in book}

    if uci == expected:
        return {"ok": True, "kind": "main", "san": san, "new_target": target,
                "feedback": f"{san} — correct, this is the main move of the line."}

    if uci in book_by_uci:
        child_epd = book_by_uci[uci]["epd"]
        alt = best_line_below(idx, child_epd, selected.family_id)
        if alt is not None:
            return {"ok": True, "kind": "alternative", "san": san, "new_target": alt,
                    "feedback": f"{san} is also theory. Practice now continues in {alt.name} ({alt.eco})."}
        reached = book_by_uci[uci]["opening"]
        where = reached.name if reached else "a different opening"
        fam = idx.families[selected.family_id].name
        return {"ok": False, "kind": "other_opening", "san": san,
                "feedback": f"{san} is a known move, but it leads to {where} rather than the {fam}. "
                            f"Try a move that keeps you in the {fam}.",
                "expected": _expected(board, expected, book, selected, idx)}

    return {"ok": False, "kind": "not_book", "san": san,
            "feedback": f"{san} is not part of the opening theory for this position.",
            "expected": _expected(board, expected, book, selected, idx),
            "engine": _engine_compare(board, move, expected)}


def _expected(board: chess.Board, expected: str | None, book: list[dict], selected: Line,
              idx: OpeningIndex) -> list[dict]:
    out = []
    ordered = sorted(book, key=lambda b: (b["uci"] != expected, -b["lines"]))
    for b in ordered:
        line = best_line_below(idx, b["epd"], selected.family_id)
        if line is None and b["uci"] != expected:
            continue
        mv = chess.Move.from_uci(b["uci"])
        out.append({
            "uci": b["uci"], "san": b["san"], "main": b["uci"] == expected,
            "leads_to": line.name if line else (b["opening"].name if b["opening"] else None),
            "why": describe_move(board, mv),
        })
        if len(out) >= 4:
            break
    return out


def _engine_compare(board: chess.Board, move: chess.Move, expected: str | None) -> dict | None:
    """Stockfish's view of the user's move vs the book move, from the mover's side."""
    if expected is None:
        return None
    try:
        from app.services import endgame

        if not endgame.engine_available():
            return None
        results = {}
        with endgame.engine_session() as engine:
            if engine is None:
                return None
            for key, mv in (("played", move), ("book", chess.Move.from_uci(expected))):
                b = board.copy(stack=False)
                b.push(mv)
                ev = engine.evaluate_position(b.fen(), depth=10)
                results[key] = _mover_cp(ev)
        return {"played_cp": results["played"], "book_cp": results["book"], "depth": 10,
                "loss_cp": max(0, results["book"] - results["played"])}
    except Exception as e:  # engine trouble must never break practice
        logger.warning("Practice engine comparison failed: %s", e)
        return None


def _mover_cp(ev: dict) -> int:
    """Centipawns for the player who just moved.

    The engine reports from the side to move — the opponent after our move —
    so the sign flips. Mates clamp to +/-10000.
    """
    if ev.get("mate_moves") is not None:
        opp = 10000 if ev["mate_moves"] > 0 else -10000
    else:
        opp = int(ev.get("score_cp") or 0)
    return -opp
