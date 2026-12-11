"""Opening Coach: why a book move is played, grounded in engine + theory.

Strict division of labour:
  python-chess   legality of every move (the line is replayed; illegal -> error)
  Stockfish      every evaluation, best move and principal variation
                 (candidates.evaluate_position, shared cached pipeline)
  Opening index  book facts: is the move theory, the line's name, the other
                 book replies from the same position, hand-written notes
  LLM            prose ABOUT those facts only, post-checked so it can never
                 name a move that is not in the evidence. Any failure falls
                 back to a facts-only explanation built here.
"""

from __future__ import annotations

import logging
import threading
from collections import OrderedDict

import chess
import httpx
from sqlalchemy.orm import Session

from app.services import coaching, review_coach
from app.services.candidates import evaluate_position
from app.services.explanations import fmt_cp
from app.services.openings.courses import _all_notes
from app.services.openings.index import get_index

logger = logging.getLogger("chesslens.opening_coach")

COACH_DEPTH = 14
COACH_MULTIPV = 3
KEYS = ("why", "threats", "opponent_idea", "plan", "mistakes", "tactics", "alternatives")
_CACHE_MAX = 512
_cache: "OrderedDict[tuple, dict]" = OrderedDict()
_cache_lock = threading.Lock()

SYSTEM = """You are a chess opening coach explaining ONE move of an opening line.
Every chess fact you may use is in the user message: the moves so far, the move
being explained, the Stockfish evaluations and principal variations, the book
(opening theory) replies from the database, and hand-written theory notes.

STRICT RULES
1. Use ONLY the supplied facts. Never invent moves, lines, names or evaluations.
2. Every move you name must appear in the supplied moves, engine lines or book replies.
3. Plain coaching language, 1-2 short sentences per key, specific to this position.
4. If a key has no support in the facts, say so briefly instead of guessing.

Reply with STRICT JSON only, exactly these keys:
{
 "why": "why this move is played here (purpose in the opening)",
 "threats": "what the move threatens or prepares, per the engine lines",
 "opponent_idea": "what the opponent is trying to achieve in reply",
 "plan": "the strategic plan for the side that just moved",
 "mistakes": "a common mistake around this point (from the notes/engine), or none supplied",
 "tactics": "tactical opportunities visible in the engine lines",
 "alternatives": "the other book moves from the previous position and how they differ"
}"""


def _cp_for_mover(ev: dict | None, white_moved: bool) -> tuple[int | None, int | None]:
    if not ev:
        return None, None
    cp, mate = ev.get("cp"), ev.get("mate")
    if not white_moved:
        cp = -cp if cp is not None else None
        mate = -mate if mate is not None else None
    return cp, mate


def facts(db: Session, ucis: list[str], engine_path: str) -> dict:
    """Engine + book facts for the LAST move of ``ucis``. Raises ValueError on
    an illegal sequence; engine errors propagate to the caller."""
    if not ucis:
        raise ValueError("No move to explain.")
    board = chess.Board()
    sans: list[str] = []
    for i, u in enumerate(ucis):
        try:
            move = chess.Move.from_uci(u)
        except ValueError as e:
            raise ValueError(f"Move {i + 1} ({u}) is not a valid move.") from e
        if move not in board.legal_moves:
            raise ValueError(f"Move {i + 1} ({u}) is illegal in that position.")
        sans.append(board.san(move))
        board.push(move)
    move = board.pop()
    before_fen, before_epd = board.fen(), board.epd()
    white_moved = board.turn == chess.WHITE
    board.push(move)
    after_fen, after_epd = board.fen(), board.epd()

    idx = get_index()
    book_replies = idx.continuations(before_epd)
    in_book = any(c["uci"] == move.uci() for c in book_replies)
    named = idx.nearest_named(after_epd) if idx.in_book(after_epd) else None
    theory, theory_src = idx.theory_for(named) if named else (None, None)
    # Hand-written notes are keyed by their exact SAN sequence.
    note = _all_notes(idx).get(" ".join(sans))

    before = evaluate_position(db, before_fen, COACH_DEPTH, COACH_MULTIPV, engine_path)
    after = evaluate_position(db, after_fen, COACH_DEPTH, COACH_MULTIPV, engine_path)
    best = (before.get("candidates") or [None])[0]
    played_cp, played_mate = _cp_for_mover(after.get("evaluation"), white_moved)
    best_cp, best_mate = _cp_for_mover(before.get("evaluation"), white_moved)
    loss = None
    if played_cp is not None and best_cp is not None and played_mate is None and best_mate is None:
        loss = max(0, best_cp - played_cp)

    def cands(res: dict) -> list[dict]:
        return [{"rank": c["rank"], "san": c["san"] or c["uci"], "uci": c["uci"],
                 "cp": c["cp"], "mate": c["mate"], "pv": c["pv_sans"][:8]}
                for c in (res.get("candidates") or [])]

    return {
        "moves": sans,
        "ply": len(ucis),
        "san": sans[-1],
        "uci": move.uci(),
        "mover": "white" if white_moved else "black",
        "fen_before": before_fen,
        "fen_after": after_fen,
        "in_book": in_book,
        "opening": {"name": named.name, "eco": named.eco} if named else None,
        "book_replies": [
            {"san": c["san"], "uci": c["uci"], "lines": c["lines"],
             "name": c["opening"].name if c["opening"] else None}
            for c in book_replies
        ][:8],
        "next_book_replies": [
            {"san": c["san"], "uci": c["uci"], "lines": c["lines"],
             "name": c["opening"].name if c["opening"] else None}
            for c in idx.continuations(after_epd)
        ][:6],
        "engine": {
            "depth": after.get("depth"),
            "eval_after": after.get("evaluation"),  # White POV
            "eval_after_text": fmt_cp((after.get("evaluation") or {}).get("cp"),
                                      (after.get("evaluation") or {}).get("mate")),
            "best_before": {"san": best["san"] or best["uci"], "uci": best["uci"]} if best else None,
            "played_is_best": bool(best and best["uci"] == move.uci()),
            "loss_cp": loss,
            "candidates_before": cands(before),
            "candidates_after": cands(after),
        },
        "theory": {
            "source": theory_src,
            "note": note,
            "summary": (theory or {}).get("summary"),
            "plans": list((theory or {}).get("plans") or (theory or {}).get("ideas") or [])[:4],
            "mistakes": list((theory or {}).get("mistakes") or [])[:3],
            "tactics": list((theory or {}).get("tactics") or [])[:3],
        },
    }


def _rules(f: dict) -> dict:
    """Facts-only explanation (used when the LLM is off or fails)."""
    eng = f["engine"]
    side = f["mover"].capitalize()
    th = f["theory"]
    best = eng["best_before"]
    why_bits = []
    if th["note"]:
        why_bits.append(th["note"])
    elif f["in_book"]:
        why_bits.append(f"{f['san']} is a book move" + (f" of the {f['opening']['name']}." if f["opening"] else "."))
    else:
        why_bits.append(f"{f['san']} leaves the opening database: this position is unexplored theory here.")
    if eng["played_is_best"]:
        why_bits.append("It is also Stockfish's first choice.")
    elif best and eng["loss_cp"] is not None:
        why_bits.append(f"Stockfish preferred {best['san']} (about {eng['loss_cp'] / 100:.1f} pawns better).")
    top_after = (eng["candidates_after"] or [None])[0]
    alt = [r for r in f["book_replies"] if r["uci"] != f["uci"]]
    return {
        "why": " ".join(why_bits),
        "threats": (f"The engine's main line continues {' '.join(top_after['pv'][:6])}." if top_after and top_after["pv"]
                    else "No engine line was returned."),
        "opponent_idea": (f"Stockfish's best reply is {top_after['san']} ({eng['eval_after_text']})."
                          if top_after else "No reply was computed."),
        "plan": "; ".join(th["plans"]) if th["plans"] else f"{side} continues developing along the book line.",
        "mistakes": "; ".join(th["mistakes"]) if th["mistakes"] else "No common mistakes are recorded for this line.",
        "tactics": "; ".join(th["tactics"]) if th["tactics"] else "No specific tactical motifs are recorded for this line.",
        "alternatives": ("Other book moves here: " + ", ".join(
            f"{r['san']}" + (f" ({r['name']})" if r["name"] else "") for r in alt[:4]) + ".")
        if alt else "This is the only book move in the database from the previous position.",
    }


def _llm(f: dict) -> dict | None:
    if not coaching.is_configured():
        return None
    eng = f["engine"]
    lines = [
        f"MOVES SO FAR: {' '.join(f['moves'])}",
        f"MOVE TO EXPLAIN: {f['san']} (ply {f['ply']}, played by {f['mover']})",
        f"OPENING: {f['opening']['name'] + ' (' + f['opening']['eco'] + ')' if f['opening'] else 'unnamed'}",
        f"BOOK MOVE: {'yes' if f['in_book'] else 'no — out of the opening database'}",
        f"STOCKFISH (depth {eng['depth']}) EVALUATION AFTER THE MOVE (White POV): {eng['eval_after_text']}",
        f"STOCKFISH BEST MOVE IN THE PREVIOUS POSITION: {eng['best_before']['san'] if eng['best_before'] else 'n/a'}"
        + (" (same as the move played)" if eng["played_is_best"] else ""),
        "ENGINE LINES BEFORE THE MOVE:",
        *[f"  {c['rank']}. {c['san']} {fmt_cp(c['cp'], c['mate'])} — {' '.join(c['pv'])}" for c in eng["candidates_before"]],
        "ENGINE LINES AFTER THE MOVE (opponent to play):",
        *[f"  {c['rank']}. {c['san']} {fmt_cp(c['cp'], c['mate'])} — {' '.join(c['pv'])}" for c in eng["candidates_after"]],
        "BOOK MOVES FROM THE PREVIOUS POSITION: "
        + (", ".join(f"{r['san']}" + (f" ({r['name']})" if r["name"] else "") for r in f["book_replies"]) or "none"),
        "BOOK REPLIES NOW: "
        + (", ".join(f"{r['san']}" + (f" ({r['name']})" if r["name"] else "") for r in f["next_book_replies"]) or "none"),
        f"THEORY NOTE FOR THIS MOVE: {f['theory']['note'] or 'none'}",
        f"THEORY SUMMARY: {f['theory']['summary'] or 'none'}",
        f"PLANS: {'; '.join(f['theory']['plans']) or 'none'}",
        f"COMMON MISTAKES: {'; '.join(f['theory']['mistakes']) or 'none'}",
        f"TACTICS: {'; '.join(f['theory']['tactics']) or 'none'}",
    ]
    evidence = list(f["moves"])
    for c in eng["candidates_before"] + eng["candidates_after"]:
        evidence += [c["san"], *c["pv"]]
    evidence += [r["san"] for r in f["book_replies"] + f["next_book_replies"]]
    legal = review_coach._legal_san_set(f["fen_before"], f["fen_after"], evidence)
    try:
        text, _ = coaching.complete(SYSTEM, "\n".join(lines), max_tokens=650)
        data = review_coach._parse_json_reply(text)
        if data is None or any(not isinstance(data.get(k), str) or not data[k].strip() for k in KEYS):
            raise ValueError("reply is not the required JSON object")
        bad = review_coach._hallucinated(" ".join(data[k] for k in KEYS), legal)
        if bad:
            raise ValueError(f"names moves outside the evidence: {bad[:3]}")
        return {k: data[k].strip() for k in KEYS}
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as e:
        logger.warning("opening coach LLM fell back at %s: %s", " ".join(f["moves"]), e)
        return None


def explain(db: Session, ucis: list[str], engine_path: str) -> dict:
    """Cached coach output for the last move of ``ucis``."""
    key = tuple(ucis)
    with _cache_lock:
        hit = _cache.get(key)
        if hit is not None:
            _cache.move_to_end(key)
            return {**hit, "cached": True}
    f = facts(db, ucis, engine_path)
    llm = _llm(f)
    out = {**f, "explanation": llm or _rules(f), "source": "llm" if llm else "facts"}
    with _cache_lock:
        _cache[key] = out
        while len(_cache) > _CACHE_MAX:
            _cache.popitem(last=False)
    return {**out, "cached": False}
