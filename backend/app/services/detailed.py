"""Detailed Summary pipeline (Modules 1-3): per-move explanations, critical
position detection, MultiPV candidate comparison.

Responsibilities are never crossed:
  Stockfish  evals, classifications, candidate moves and PVs (engine.py,
           candidates.py) — this module only READS that stored/real output.
  LLM        prose grounded in that evidence, post-validated with the same
           hallucination guard as the AI coach (review_coach internals).
An LLM or engine failure degrades the text/marker only — it never invents
chess content and never touches the original game or analysis rows.

Everything is resumable: the caller persists `data` between steps, so an
interrupted build continues where it stopped instead of re-spending calls.
"""

import logging
from datetime import datetime, timezone

import chess
import chess.engine
import chess.pgn
import httpx
from sqlalchemy.orm import Session

from app.models.analysis import DetailedSummary, GameAnalysis, MoveAnalysis
from app.models.game import Game
from app.services import coaching, review_coach
from app.services.candidates import evaluate_position
from app.services.explanations import fmt_cp
from app.services.engine import MATE_CP
from app.services.engine_slots import EngineBusyError
from app.services.stockfish import StockfishError

logger = logging.getLogger("chesslens.detailed")

# Critical-position tuning (all derived from stored engine evidence).
CRIT_SWING_CP = 200       # a single move changing the eval by 2 pawns
ENDGAME_SWING_CP = 150    # lower bar deep in the endgame: fewer, bigger decisions
ADVANTAGE_FLIP_CP = 400   # |eval| crossing this in the other direction
MAX_CRITICAL = 12
FORCED_GAP_CP = 150       # 2nd-best is this much worse -> the best move is forced
CANDIDATE_MULTIPV = 3
CANDIDATE_DEPTH_CAP = 12  # candidates feed prose, not verdicts; keep it quick

CRIT_SYSTEM = """You are an expert chess coach analyzing ONE critical position from a game.
ALL chess facts come from the Stockfish evidence in the user message: evaluation,
the played move and its classification, and the ranked candidate moves with their
evaluations and principal variations. Trust them completely; never analyze alone.

STRICT GROUNDING RULES
1. Use ONLY the provided facts. Never invent moves, lines or evaluations.
2. Every concrete move you name must be the played move or one of the ranked
   candidates (or a move from their principal variations).
3. Speak in plain coaching language ("about two pawns"), not engine jargon.

Reply with STRICT JSON only, no markdown, exactly these keys:
{
 "why_matters": "1-2 sentences: what this position decided and why the swing happened",
 "best_continuation": "1 sentence: name the engine's top candidate exactly and the idea from its PV",
 "comparison": "1-2 sentences: how the 2nd/3rd candidates differ from the top one, by the eval gaps given"
}"""


def _side(ply: int) -> str:
    return "White" if ply % 2 == 1 else "Black"


def _mover_val(cp: int | None, mate: int | None, white: bool, position_index: int | None = None) -> int:
    """Mover-POV number for swing math: mates collapse to +/-MATE_CP.

    mate == 0 is checkmate on the board: the side to move (White on even
    position indices) is the one mated. Engine candidate lines never carry
    mate 0, so callers without a position index keep the old default.
    """
    if mate is not None:
        if mate == 0:
            white_wins = True if position_index is None else position_index % 2 == 1
        else:
            white_wins = mate > 0
        v = MATE_CP if white_wins else -MATE_CP
    else:
        v = cp or 0
    return v if white else -v


def _swing(m: MoveAnalysis) -> int:
    """Mover-perspective evaluation change caused by the move (cp, mates large)."""
    white = m.ply % 2 == 1
    before = _mover_val(m.eval_before_cp, m.mate_before, white, m.ply - 1)
    after = _mover_val(m.eval_after_cp, m.mate_after, white, m.ply)
    return after - before


def phase_for_ply(ply: int) -> str:
    return "Opening" if ply <= 20 else "Middlegame" if ply <= 60 else "Endgame"


def detect_critical(moves: list[MoveAnalysis], cap: int = MAX_CRITICAL) -> list[dict]:
    """Rank the game's turning points from stored engine evidence only.

    Returns [{ply, reasons, score, swing}] ordered by ply, with near-adjacent
    plies merged (a blunder and its immediate recount are ONE moment).
    """
    items: list[dict] = []
    for m in moves:
        reasons: list[str] = []
        score = m.cp_loss or 0
        cls = (m.classification or "").upper()
        swing = _swing(m)
        if cls in ("BLUNDER", "MISTAKE", "INACCURACY", "MISS"):
            reasons.append({
                "BLUNDER": "blunder", "MISTAKE": "mistake",
                "INACCURACY": "inaccuracy", "MISS": "missed winning chance",
            }[cls])
        if cls in ("BRILLIANT", "GREAT"):
            reasons.append("brilliant resource" if cls == "BRILLIANT" else "key finding")
            score += 400
        # Missed checkmate: a forced mate for the mover existed, then vanished.
        mover_white = m.ply % 2 == 1
        had_mate = m.mate_before is not None and m.mate_before != 0 and (m.mate_before > 0) == mover_white
        keeps_mate = m.mate_after is not None and m.mate_after != 0 and (m.mate_after > 0) == mover_white
        if had_mate and not keeps_mate:
            reasons.append("missed checkmate")
            score += 600
        if m.mate_after is not None and m.mate_after != 0 and m.mate_before is None:
            reasons.append("decisive tactic appeared")
            score += 300
        if abs(swing) >= (ENDGAME_SWING_CP if m.ply > 60 else CRIT_SWING_CP):
            reasons.append("major evaluation swing")
            score += abs(swing)
        before = _mover_val(m.eval_before_cp, m.mate_before, mover_white, m.ply - 1)
        after = _mover_val(m.eval_after_cp, m.mate_after, mover_white, m.ply)
        if (before >= ADVANTAGE_FLIP_CP and after <= -ADVANTAGE_FLIP_CP) or (
            before <= -ADVANTAGE_FLIP_CP and after >= ADVANTAGE_FLIP_CP
        ):
            reasons.append("winning and losing sides swapped")
            score += 500
        if m.ply in (21, 22, 61, 62) and reasons:
            reasons.append("middlegame transition" if m.ply <= 22 else "endgame turning point")
        if m.ply <= 20 and cls in ("BLUNDER", "MISTAKE", "MISS"):
            reasons.append("critical opening decision")
        if reasons:
            items.append({"ply": m.ply, "reasons": reasons, "score": score, "swing": swing})

    items.sort(key=lambda it: -it["score"])
    kept: list[dict] = []
    for it in items:
        if any(abs(it["ply"] - k["ply"]) <= 1 for k in kept):
            continue  # a stronger moment right next to it already covers this ply
        kept.append(it)
        if len(kept) >= cap:
            break
    kept.sort(key=lambda it: it["ply"])
    return kept


def walk_fens(pgn: str) -> dict[int, tuple[str, str]]:
    """ply -> (fen_before, fen_after) for the whole mainline, ONE PGN pass."""
    import io

    out: dict[int, tuple[str, str]] = {}
    game = chess.pgn.read_game(io.StringIO(pgn))
    if game is None:
        return out
    board = game.board()
    for i, move in enumerate(game.mainline_moves(), start=1):
        before = board.fen()
        board.push(move)
        out[i] = (before, board.fen())
    return out


def _candidates_error(e: Exception) -> str:
    if isinstance(e, EngineBusyError):
        return "Stockfish is busy; candidate moves will appear on the next build."
    if isinstance(e, (StockfishError, OSError)):
        return f"Engine unavailable for candidates: {e}"
    return f"Candidate analysis failed: {type(e).__name__}"


def _crit_fallback_reasons(reasons: list[str], m: MoveAnalysis, swing: int) -> str:
    bits = ", ".join(reasons)
    return (
        f"{_side(m.ply)}'s {m.played_san} is a turning point ({bits}): evaluation moved "
        f"{'+' if swing >= 0 else '−'}{abs(swing) / 100:.1f} pawns for {('White' if m.ply % 2 == 1 else 'Black')}."
    )


def _crit_llm(db: Session, game: Game, m: MoveAnalysis, fen_before: str,
              reasons: list[str], cands: list[dict]) -> dict | None:
    """Grounded LLM comparison for one critical position; None on any failure."""
    if not coaching.is_configured():
        return None
    mover_white = m.ply % 2 == 1
    before = fmt_cp(m.eval_before_cp, m.mate_before)
    after = fmt_cp(m.eval_after_cp, m.mate_after)
    lines = [
        f"POSITION FEN: {fen_before}",
        f"SIDE TO MOVE: {'White' if mover_white else 'Black'}",
        f"PLAYED MOVE: {m.played_san} ({m.classification or 'unclassified'})",
        f"EVAL BEFORE (White POV): {before}    EVAL AFTER (White POV): {after}",
        f"WHY FLAGGED: {', '.join(reasons)}",
        "RANKED ENGINE CANDIDATES:",
    ]
    for c in cands:
        ev = fmt_cp(c["cp"], c["mate"])
        gap = ""
        if c["rank"] > 1 and cands[0].get("cp") is not None and c.get("cp") is not None:
            gap = f" ({abs(cands[0]['cp'] - c['cp']) / 100:.1f} pawns behind top)"
        lines.append(
            f"  {c['rank']}. {c['san']} {ev}{gap} — PV: {' '.join(c['pv_sans']) or 'none'}"
        )
    legal = review_coach._legal_san_set(fen_before, None, [m.played_san] + [
        s for c in cands for s in ([c["san"] or ""] + c["pv_sans"])
    ])
    try:
        text, _used = coaching.complete(CRIT_SYSTEM, "\n".join(lines), max_tokens=450)
        data = review_coach._parse_json_reply(text)
        keys = ("why_matters", "best_continuation", "comparison")
        if data is None or any(not isinstance(data.get(k), str) or not data[k].strip() for k in keys):
            raise ValueError("reply is not the required JSON object")
        bad = review_coach._hallucinated(" ".join(data[k] for k in keys), legal)
        if bad:
            raise ValueError(f"names moves outside the evidence: {bad[:3]}")
        return {k: data[k].strip() for k in keys}
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as e:
        why = f"HTTP {e.response.status_code}" if isinstance(e, httpx.HTTPStatusError) else type(e).__name__
        logger.warning("detailed critical-LLM fell back for game %s ply %s (%s): %s", game.id, m.ply, why, e)
        return None


def _build_critical(db: Session, game: Game, analysis: GameAnalysis,
                    moves_by_ply: dict[int, MoveAnalysis], fens: dict[int, tuple[str, str]],
                    crit: list[dict], on_step) -> tuple[list[dict], bool]:
    """Cards for the detected critical positions. Returns (cards, all_ok)."""
    depth = min(analysis.depth or CANDIDATE_DEPTH_CAP, CANDIDATE_DEPTH_CAP)
    cards: list[dict] = []
    all_ok = True
    for c in crit:
        m = moves_by_ply.get(c["ply"])
        if m is None:
            continue
        fen_before, _ = fens.get(m.ply, ("", ""))
        on_step("candidates", m.ply)
        entry: dict = {
            "ply": m.ply,
            "move_no": (m.ply + 1) // 2,
            "side": _side(m.ply),
            "san": m.played_san,
            "classification": m.classification,
            "reasons": c["reasons"],
            "eval_before": fmt_cp(m.eval_before_cp, m.mate_before),
            "eval_after": fmt_cp(m.eval_after_cp, m.mate_after),
            "swing": c["swing"],
            "fen": fen_before,
            "best_san": m.best_san,
            "candidates": None,
            "candidates_error": None,
            "forced": False,
            "engine_depth": depth,
            "source": "rules-v1",
            "why_matters": _crit_fallback_reasons(c["reasons"], m, c["swing"]),
            "best_continuation": None,
            "comparison": None,
        }
        try:
            res = evaluate_position(db, fen_before, depth, CANDIDATE_MULTIPV)
            cands = [x for x in res["candidates"] if x.get("san")][:CANDIDATE_MULTIPV]
            entry["candidates"] = cands
            if len(cands) >= 2:
                top, second = cands[0], cands[1]
                mover_white = m.ply % 2 == 1
                v1 = _mover_val(top["cp"], top["mate"], mover_white)
                v2 = _mover_val(second["cp"], second["mate"], mover_white)
                entry["forced"] = (v1 - v2) >= FORCED_GAP_CP
            llm = _crit_llm(db, game, m, fen_before, c["reasons"], cands) if cands else None
            if llm:
                entry.update(llm)
                entry["source"] = "llm"
            elif cands:
                # Grounded rules text built from the real candidate table.
                top = cands[0]
                pv = " ".join(top["pv_sans"][:4])
                entry["best_continuation"] = (
                    f"Stockfish's top choice is {top['san']} ({fmt_cp(top['cp'], top['mate'])})"
                    + (f" — idea: {pv}." if pv else ".")
                )
                if len(cands) > 1:
                    mover_white = m.ply % 2 == 1
                    v0 = _mover_val(cands[0]["cp"], cands[0]["mate"], mover_white)
                    rest = "; ".join(
                        f"{x['san']} {fmt_cp(x['cp'], x['mate'])} "
                        f"(~{(v0 - _mover_val(x['cp'], x['mate'], mover_white)) / 100:.1f} pawns behind)"
                        for x in cands[1:]
                    )
                    entry["comparison"] = f"Engine-ranked alternatives: {rest}."
        except ValueError as e:  # unparseable stored FEN: skip candidates only
            entry["candidates_error"] = str(e)
            all_ok = False
        except (StockfishError, EngineBusyError, OSError, chess.engine.EngineError) as e:
            entry["candidates_error"] = _candidates_error(e)
            all_ok = False
        cards.append(entry)
    return cards, all_ok


def _turning_points(crit: list[dict], moves_by_ply: dict[int, MoveAnalysis]) -> list[dict]:
    top = sorted(crit, key=lambda c: -abs(c.get("swing", 0)))[:5]
    return [
        {
            "ply": c["ply"],
            "san": c["san"],
            "side": c["side"],
            "swing": c["swing"],
            "classification": c["classification"],
            "headline": c["reasons"][0],
        }
        for c in top
    ]


def build(db: Session, game: Game, analysis: GameAnalysis, row: DetailedSummary,
          on_progress) -> dict:
    """Assemble the full Detailed Summary payload, resumable across runs.

    on_progress(stage, ply, total) lets the route persist live progress.
    Existing per-move entries (same analysis version) are kept as-is so a
    resumed build never repeats LLM or engine work.
    """
    moves = (
        db.query(MoveAnalysis)
        .filter(MoveAnalysis.analysis_id == analysis.id)
        .order_by(MoveAnalysis.ply)
        .all()
    )
    if not moves:
        raise ValueError("No analyzed moves to build the detailed summary from.")

    data = dict(row.data or {})
    entries: list[dict] = data.get("moves") or []
    done_plies = {e["ply"] for e in entries}
    moves_by_ply = {m.ply: m for m in moves}
    total = len(moves)

    # ---- Module 1: every move, engine facts + grounded explanation.
    fens = walk_fens(game.pgn)
    llm_calls = data.get("meta", {}).get("llm_moves", 0)
    for i, m in enumerate(moves):
        on_progress("explaining", m.ply, total)
        if m.ply in done_plies:
            continue
        exp = review_coach.get_explanation(db, game, m)
        if exp["source"] == "llm":
            llm_calls += 1
        entries.append({
            "ply": m.ply,
            "move_no": (m.ply + 1) // 2,
            "side": _side(m.ply),
            "san": m.played_san,
            "classification": m.classification,
            "eval_before": fmt_cp(m.eval_before_cp, m.mate_before),
            "eval_after": fmt_cp(m.eval_after_cp, m.mate_after),
            "cp_loss": m.cp_loss,
            "phase": m.phase or phase_for_ply(m.ply),
            "optimal": (m.classification or "").upper() in ("BRILLIANT", "GREAT", "BEST", "EXCELLENT"),
            "best_san": m.best_san if m.best_uci and m.best_uci != m.played_uci else None,
            "pv_sans": m.pv_sans,
            "explanation": exp["explanation"],
            "coach": exp.get("coach"),
            "source": exp["source"],
            "forced": False,  # patched below when candidate data proves it
        })
        done_plies.add(m.ply)
        if i % 8 == 7:  # persist progress + partial results for resume
            entries.sort(key=lambda e: e["ply"])
            data["moves"] = entries
            # Partial payload: ONLY finished sections. `complete: False` tells
            # consumers overview/critical are not written yet (they arrive at
            # the end of the build); the frontend normalizes before rendering.
            data["meta"] = {"llm_moves": llm_calls, "complete": False}
            row.data = data
            db.commit()

    entries.sort(key=lambda e: e["ply"])
    data["moves"] = entries

    # ---- Modules 2+3: critical positions with MultiPV candidates.
    crit = detect_critical(moves)
    cards, all_ok = _build_critical(
        db, game, analysis, moves_by_ply, fens, crit,
        lambda stage, ply: on_progress(stage, ply, total),
    )
    data["critical"] = cards
    # A played move that is the engine's near-only choice is effectively forced.
    for card in cards:
        if card.get("forced") and card["san"] == moves_by_ply[card["ply"]].played_san:
            for e in entries:
                if e["ply"] == card["ply"]:
                    e["forced"] = True

    # ---- Overview (reuse the cached AI summary + server-computed highlights).
    summary = review_coach.get_summary(db, game, analysis, moves)
    hi = summary["highlights"]
    data["overview"] = {
        "result": game.user_result,
        "opening": game.opening_name,
        "total_plies": total,
        "accuracy": hi.get("accuracy"),
        "acpl": hi.get("acpl"),
        "phases": hi.get("phases"),
        "turning_points": _turning_points(cards, moves_by_ply),
        "summary_sections": summary["sections"],
        "summary_source": summary["source"],
    }
    data["meta"] = {
        "llm_moves": llm_calls,
        "llm_available": coaching.is_configured(),
        "engine_depth": analysis.depth,
        "candidate_depth": min(analysis.depth or CANDIDATE_DEPTH_CAP, CANDIDATE_DEPTH_CAP),
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "critical_count": len(cards),
        "complete": all_ok,
    }
    return data
