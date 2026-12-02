"""Grounded AI explanation for ANY single position (analysis workspace).

Responsibilities stay separated exactly like the Detailed Summary pipeline:
  Stockfish  candidates.evaluate_position (shared fen|depth|multipv cache)
             supplies every evaluation, candidate move and PV.
  LLM        coaching.complete writes concise prose ABOUT that evidence and
             is post-validated with the review coach's hallucination guard.
An LLM failure degrades to engine-cited rules text — never invented chess.

Explanations are cached on the same PositionAnalysis row (coaching column),
so navigating the board or re-clicking a candidate never re-spends LLM calls.
Nothing here ever writes to games, move_analyses or explanations rows.
"""

import logging

import httpx
from sqlalchemy.orm import Session

from app.models.analysis import PositionAnalysis
from app.services import coaching, review_coach
from app.services.candidates import cache_key, evaluate_position
from app.services.explanations import fmt_cp

logger = logging.getLogger("chesslens.position_coach")

EXPLAIN_KEYS = ("importance", "best_move", "alternatives", "threats", "plan", "opponent_reply")

EXPLAIN_SYSTEM = """You are an expert chess coach explaining ONE position on an analysis board.
ALL chess facts come from the Stockfish evidence in the user message: the FEN,
the side to move, the evaluation, and the ranked candidate moves with their
evaluations and principal variations. Trust them completely; never analyze alone.

STRICT GROUNDING RULES
1. Use ONLY the provided facts. Never invent moves, lines or evaluations.
2. Every concrete move you name must be a ranked candidate or a move from one
   of the supplied principal variations.
3. Be concise and position-specific: 1-2 short sentences per key, plain
   coaching language ("about two pawns"), no engine jargon, no generic advice.

Reply with STRICT JSON only, no markdown, exactly these keys:
{
 "importance": "what makes this position worth studying (the eval story / decision)",
 "best_move": "name the engine's top candidate exactly and what it achieves",
 "alternatives": "how the 2nd/3rd candidates differ, citing the given eval gaps",
 "threats": "the concrete threats or forcing ideas visible in the supplied lines",
 "plan": "the strategic plan the side to move should follow, based on the PVs",
 "opponent_reply": "how the opponent best responds according to the supplied PVs"
}"""


def _side_to_move(fen: str) -> str:
    return "White" if fen.split()[1] == "w" else "Black"


def _rules_explanation(res: dict) -> dict:
    """Engine-cited fallback: every sentence quotes real Stockfish output."""
    cands = res.get("candidates") or []
    top = cands[0] if cands else None
    side = _side_to_move(res["fen"])
    if top is None:
        return {k: "" for k in EXPLAIN_KEYS} | {
            "importance": "Stockfish returned no candidate moves for this position.",
        }
    ev = fmt_cp(top["cp"], top["mate"])
    pv = " ".join(top["pv_sans"])
    alts = []
    for c in cands[1:3]:
        gap = ""
        if top.get("cp") is not None and c.get("cp") is not None:
            gap = f" ({abs(top['cp'] - c['cp']) / 100:.1f} pawns behind)"
        alts.append(f"{c['san'] or c['uci']} {fmt_cp(c['cp'], c['mate'])}{gap}")
    reply = top["pv_sans"][1] if len(top["pv_sans"]) > 1 else None
    return {
        "importance": (
            f"{side} to move; Stockfish (depth {res['depth']}) evaluates the best continuation at {ev}."
        ),
        "best_move": f"The engine's top choice is {top['san'] or top['uci']} ({ev}).",
        "alternatives": ("Other engine candidates: " + "; ".join(alts) + ".") if alts
        else "No alternative candidates were computed at this depth.",
        "threats": f"The main line runs {pv} — the forcing sequence Stockfish expects." if pv
        else "No principal variation was returned.",
        "plan": f"Follow the engine's principal variation: {pv}." if pv
        else "Play the engine's top candidate.",
        "opponent_reply": f"Stockfish expects {reply} in reply." if reply
        else "The supplied line ends after the first move.",
    }


def _llm_explanation(res: dict) -> dict | None:
    """Grounded LLM prose; None on any failure (caller falls back to rules)."""
    if not coaching.is_configured():
        return None
    cands = res.get("candidates") or []
    lines = [
        f"POSITION FEN: {res['fen']}",
        f"SIDE TO MOVE: {_side_to_move(res['fen'])}",
        f"ENGINE DEPTH: {res['depth']}    MultiPV: {res['multipv']}",
        f"EVALUATION (White POV): {fmt_cp((res.get('evaluation') or {}).get('cp'), (res.get('evaluation') or {}).get('mate'))}",
        "RANKED ENGINE CANDIDATES:",
    ]
    for c in cands:
        gap = ""
        if c["rank"] > 1 and cands[0].get("cp") is not None and c.get("cp") is not None:
            gap = f" ({abs(cands[0]['cp'] - c['cp']) / 100:.1f} pawns behind top)"
        lines.append(
            f"  {c['rank']}. {c['san'] or c['uci']} {fmt_cp(c['cp'], c['mate'])}{gap}"
            f" — PV: {' '.join(c['pv_sans']) or 'none'}"
        )
    legal = review_coach._legal_san_set(res["fen"], None, [
        s for c in cands for s in ([c["san"] or ""] + c["pv_sans"])
    ])
    try:
        text, _used = coaching.complete(EXPLAIN_SYSTEM, "\n".join(lines), max_tokens=550)
        data = review_coach._parse_json_reply(text)
        if data is None or any(not isinstance(data.get(k), str) or not data[k].strip() for k in EXPLAIN_KEYS):
            raise ValueError("reply is not the required JSON object")
        bad = review_coach._hallucinated(" ".join(data[k] for k in EXPLAIN_KEYS), legal)
        if bad:
            raise ValueError(f"names moves outside the evidence: {bad[:3]}")
        return {k: data[k].strip() for k in EXPLAIN_KEYS}
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as e:
        why = f"HTTP {e.response.status_code}" if isinstance(e, httpx.HTTPStatusError) else type(e).__name__
        logger.warning("position-explain LLM fell back for %s (%s): %s", res["fen"], why, e)
        return None


def explain_position(db: Session, fen: str, depth: int, multipv: int,
                     engine_path: str) -> dict:
    """Cache-first grounded explanation of one position.

    Engine errors propagate (route maps them to 503); LLM errors never do.
    """
    res = evaluate_position(db, fen, depth, multipv, engine_path)
    key = cache_key(res["fen"], res["depth"], res["multipv"])
    row = db.query(PositionAnalysis).filter(PositionAnalysis.cache_key == key).first()
    if row is not None and row.coaching:
        return {**row.coaching, "cached": True}

    if res.get("game_over"):
        note = res.get("result_note") or "Game over."
        coaching_data = {k: "" for k in EXPLAIN_KEYS} | {
            "importance": f"{note} — there is nothing left to evaluate.",
            "source": "rules-v1",
        }
    else:
        llm = _llm_explanation(res)
        coaching_data = {**(llm or _rules_explanation(res)), "source": "llm" if llm else "rules-v1"}

    if row is not None:
        row.coaching = coaching_data
        db.commit()
    return {**coaching_data, "cached": False}