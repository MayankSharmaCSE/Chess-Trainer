"""AI Chess Coach for Game Review: Stockfish facts -> LLM chess lessons.

Division of responsibility (never crossed):
  Stockfish  evaluations, best moves, PVs, classifications (services/engine).
  LLM        prose only — explains the evidence, teaches concepts, gives lessons.

Every LLM call receives the full engine context (FENs, evals, cp loss, PV,
classification) and must answer in strict JSON. Replies are post-validated:
any move named that is not legal in the supplied positions (or part of the
engine PV) rejects the reply and falls back to grounded rules text. An LLM
failure NEVER touches the Stockfish analysis: it only degrades the prose.

Caching: explanations are keyed 1:1 to MoveAnalysis rows (recreated on every
re-analysis) PLUS a context hash of every engine input + the prompt version.
Summaries are keyed to (game, analysis version). Transport failures are not
cached so the UI's Retry button hits the provider again.
"""

import hashlib
import json
import logging
import re

import chess
import httpx
from sqlalchemy.orm import Session

from app.models.analysis import GameAnalysis, GameSummary, MoveAnalysis, MoveExplanation
from app.models.game import Game
from app.services import accuracy, coaching
from app.services.explanations import explain_move, fmt_cp, ground_position, mistake_line

logger = logging.getLogger("chesslens.review_coach")

PROMPT_VERSION = 2  # v2: Brilliant reasons from the detector are in the prompt
IMPORTANT_CLASSES = {"BRILLIANT", "GREAT", "INACCURACY", "MISTAKE", "MISS", "BLUNDER"}
NEGATIVE_CLASSES = {"INACCURACY", "MISTAKE", "MISS", "BLUNDER"}
COACH_MAX_TOKENS = 4096
SUMMARY_MAX_TOKENS = 8192
MAX_SECTION_LEN = 700

UNAVAILABLE_MSG = "AI explanations are temporarily unavailable. Engine analysis is still available."
NOT_CONFIGURED_MSG = (
    "AI coach is not configured. Set LLM_API_KEY in backend/.env to enable AI explanations. "
    "Engine analysis is fully available."
)

COACH_SYSTEM = """You are an expert chess coach inside a game review app. You explain ONE move
per reply. ALL chess facts come from the Stockfish evidence in the user message:
FENs, evaluations, centipawn loss, best move and principal variation. Trust them
completely; never analyse from scratch.

STRICT GROUNDING RULES
1. Use ONLY the provided facts. Never invent moves, lines, evaluations or threats.
2. Every move you name must appear in the evidence (played move, best move, or
   principal variation). No other concrete moves.
3. If the evidence is insufficient for a claim, say so briefly instead of guessing.
4. Second person ("you", "your"). Plain, beginner-friendly language: say
   "about half a pawn", never "centipawns" or engine jargon.
5. Reply with STRICT JSON only, no markdown, no code fences, exactly these keys:
{
 "what_happened": "1-2 sentences: what changed in the position after the played move",
 "why": "1-2 sentences: why the played move was strong or problematic (cite the eval swing)",
 "opponent_next": "1 sentence: what the opponent can do next, based ONLY on the principal variation",
 "better_move": "1-2 sentences: why the engine's recommended move is better (name it exactly as given)",
 "lesson": "1 sentence: a general chess lesson the player can apply in future games"
}
For a strong move (Brilliant/Great/Best), "better_move" should confirm the played
move was the engine's choice and explain its idea instead of suggesting a replacement."""

SUMMARY_SYSTEM = """You are an expert chess coach writing a post-game summary. ALL facts come
from the Stockfish evidence in the user message: accuracy, average centipawn loss,
phase statistics, the flagged key moments and the game result. Never invent
moves, evaluations or events; refer to key moments only by the moves listed.

RULES
1. Every statement must be supported by the evidence. If a phase had no moves,
   say it was not reached.
2. Plain, encouraging but honest coaching language. No engine jargon.
3. Reply with STRICT JSON only, no markdown, exactly these keys:
{
 "overall": "2 sentences on overall performance",
 "biggest_mistake_white": "1-2 sentences referencing White's worst move as given",
 "biggest_mistake_black": "1-2 sentences referencing Black's worst move as given",
 "best_tactic": "1-2 sentences on the best tactical opportunity as given",
 "critical_moment": "1-2 sentences on the critical moment as given",
 "opening": "1 sentence on opening performance from the phase stats",
 "middlegame": "1 sentence on middlegame performance from the phase stats",
 "endgame": "1 sentence on endgame performance from the phase stats",
 "lessons": ["lesson 1", "lesson 2", "lesson 3"],
 "improvements": "1-2 sentences recommending concrete areas to train"
}"""

# Class-specific lessons for the rules fallback (generic teaching, no invented facts).
LESSONS = {
    "BLUNDER": "Before committing to a move, run a blunder check: what are your opponent's checks, captures and threats in reply?",
    "MISTAKE": "Judge candidate moves by what they allow your opponent to do next, not only by what they attack.",
    "MISS": "When you hold a winning advantage, look at forcing moves first — checks and captures that keep the initiative.",
    "INACCURACY": "Small slips add up: improve your worst-placed piece while keeping your position solid.",
    "BRILLIANT": "Sound sacrifices buy time or open lines — always calculate the follow-up before giving material.",
    "GREAT": "In sharp positions the key move is often the only one that holds: check forcing options first.",
    "BEST": "Accurate moves keep the evaluation steady — keep checking your opponent's strongest reply.",
    "EXCELLENT": "Near-best moves are a good habit: compare the top candidates before deciding.",
    "GOOD": "Solid moves keep the balance; look for small improvements to turn good moves into best ones.",
}

SAN_TOKEN = re.compile(
    r"\b(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8])(?:[+#])?\b"
)
# Words that turn a bare file+rank token ("d7") into a SQUARE reference
# ("the bishop on d7") rather than a pawn move — not a hallucination.
SQUARE_CONTEXT = {"on", "to", "from", "at", "the", "square", "onto", "toward", "towards", "via"}


def is_configured() -> bool:
    return coaching.is_configured()


def _side(ply: int) -> str:
    return "White" if ply % 2 == 1 else "Black"


def _evals(move: MoveAnalysis) -> tuple[str, str]:
    return fmt_cp(move.eval_before_cp, move.mate_before), fmt_cp(move.eval_after_cp, move.mate_after)


def context_hash(move: MoveAnalysis, fen_before: str, fen_after: str) -> str:
    """Fingerprint of every input an explanation depends on (+ prompt version)."""
    payload = json.dumps(
        {
            "v": PROMPT_VERSION,
            "fen_before": fen_before,
            "fen_after": fen_after,
            "played": move.played_uci,
            "best": move.best_uci,
            "pv": move.pv_sans,
            "eb": move.eval_before_cp,
            "mb": move.mate_before,
            "ea": move.eval_after_cp,
            "ma": move.mate_after,
            "loss": move.cp_loss,
            "cls": move.classification,
            "brl": (getattr(move, "brilliant", None) or {}).get("summary"),
        },
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode()).hexdigest()


def rules_sections(move: MoveAnalysis) -> dict:
    """Deterministic coach sections built only from stored engine evidence."""
    cls = (move.classification or "").upper()
    before, after = _evals(move)
    pv = " ".join(move.pv_sans or [])
    if cls in NEGATIVE_CLASSES or cls == "MISS":
        what = mistake_line(move)
    else:
        what = f"{_side(move.ply)} played {move.played_san}; evaluation {before} → {after}."
    if move.best_san and move.best_uci != move.played_uci:
        better = f"{move.best_san} was Stockfish's choice here"
        better += f" (main line: {pv})." if pv else "."
    else:
        better = f"{move.played_san} matches Stockfish's top choice."
        if pv:
            better += f" Main line: {pv}."
    opponent = f"Engine's main line continues: {pv}." if pv else "No engine continuation is available for this position."
    return {
        "what_happened": what,
        "why": what,
        "opponent_next": opponent,
        "better_move": better,
        "lesson": LESSONS.get(cls, LESSONS["BEST"]),
    }


def _rules_explanation(move: MoveAnalysis) -> tuple[str, dict]:
    """Full rules text + sections. 'why' reuses the grounded explain_move body."""
    cls = (move.classification or "").upper()
    sections = rules_sections(move)
    full = explain_move(None, move)
    sections["why"] = full
    if cls in IMPORTANT_CLASSES and cls not in NEGATIVE_CLASSES:
        sections["what_happened"] = full
    return full, sections


def _legal_san_set(fen_before: str | None, fen_after: str | None, extra: list[str]) -> set[str]:
    sans = {s.rstrip("+#!?") for s in extra}
    for fen in (fen_before, fen_after):
        if not fen:
            continue
        try:
            board = chess.Board(fen)
            for m in board.legal_moves:
                sans.add(board.san(m).rstrip("+#!?"))
        except ValueError:
            continue
    return sans


def _hallucinated(text: str, legal: set[str]) -> list[str]:
    """Move-like tokens in the reply that are not legal in the supplied positions."""
    bad = []
    lower_legal = {s.lower() for s in legal}
    for match in SAN_TOKEN.finditer(text):
        token = match.group(0)
        core = token.rstrip("+#!?")
        prev_words = text[: match.start()].rstrip().split()
        prev_word = prev_words[-1].lower().strip(".,;:") if prev_words else ""
        if len(core) == 2 and prev_word in SQUARE_CONTEXT:
            continue  # square reference ("on d7"), not a move claim
        if core.startswith("O-O"):
            zero = core.replace("O", "0")
            if core in legal or zero in legal:
                continue
        if core not in legal and core.lower() not in lower_legal:
            bad.append(token)
    return bad


def _parse_json_reply(text: str) -> dict | None:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.DOTALL).strip()
    try:
        data = json.loads(text)
    except (json.JSONDecodeError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _brilliant_lines(move: MoveAnalysis) -> list[str]:
    """The Brilliant detector's verdict, so the coach explains the real reason
    (or says plainly that a material-winning best move is NOT a sacrifice)."""
    b = getattr(move, "brilliant", None)
    if not isinstance(b, dict) or not b.get("summary"):
        return []
    if b.get("brilliant"):
        return ["WHY BRILLIANT (explain THIS sacrifice): " + "; ".join(b.get("why") or [b["summary"]])]
    return ["SACRIFICE CHECK (this move is NOT a sacrifice; do not call it one): " + b["summary"]]


def _coach_user_message(game: Game, move: MoveAnalysis, fen_before: str, fen_after: str) -> str:
    before, after = _evals(move)
    mover_white = move.ply % 2 == 1
    mate_swing = move.mate_before is not None or move.mate_after is not None
    if mate_swing:
        loss_line = "MOVE CONSEQUENCE: a forced-mate swing (see evals), NOT a material loss."
    else:
        loss_line = f"CENTIPAWN LOSS FOR THE MOVER: {move.cp_loss} (~{max(0, move.cp_loss) / 100:.1f} pawns)"
    lines = [
        f"GAME: {game.white_username or 'White'} vs {game.black_username or 'Black'}",
        f"OPENING: {game.opening_name or 'unknown'}",
        f"MOVE NUMBER: {(move.ply + 1) // 2} ({_side(move.ply)} to move)",
        f"FEN BEFORE: {fen_before}",
        f"FEN AFTER: {fen_after}",
        f"PLAYED MOVE: {move.played_san} ({move.played_uci})",
        f"CLASSIFICATION: {move.classification or 'unclassified'}",
        *_brilliant_lines(move),
        f"BEST ENGINE MOVE: {move.best_san or 'unknown'} ({move.best_uci or 'unknown'})",
        f"PRINCIPAL VARIATION: {' '.join(move.pv_sans or []) or 'none'}",
        f"EVAL BEFORE (White POV): {before}",
        f"EVAL AFTER (White POV): {after}",
        "EVAL SCALE: positive favors White, negative favors Black; +Mn = White forces mate in n, -Mn = Black forces mate in n.",
        loss_line,
        f"MOVER: {'White' if mover_white else 'Black'}",
    ]
    return "\n".join(lines)


def get_explanation(
    db: Session, game: Game, move: MoveAnalysis, refresh: bool = False
) -> dict:
    """Cached, grounded explanation + coach sections for one analyzed move.

    Returns dict matching MoveExplanationOut. LLM is used for important moves
    only; ordinary moves get short rules text on demand. Failures degrade to
    rules text and never raise into the analysis workflow.
    """
    fens = ground_position(game.pgn, move.ply)
    fen_before, fen_after = fens if fens else ("", "")
    h = context_hash(move, fen_before, fen_after)
    cls = (move.classification or "").upper()

    cached = db.query(MoveExplanation).filter(MoveExplanation.move_analysis_id == move.id).first()
    if cached is not None and not refresh and cached.context_hash == h and cached.coach:
        return {
            "explanation": cached.explanation,
            "source": cached.source,
            "coach": cached.coach,
            "ai_available": True,
            "ai_error": None,
        }

    rules_text, sections = _rules_explanation(move)

    # Ordinary moves: short rules text, no provider call (spec: on demand).
    if cls not in IMPORTANT_CLASSES:
        _save_explanation(db, game, move, rules_text, "rules-v1", sections, h)
        return {"explanation": rules_text, "source": "rules-v1", "coach": sections,
                "ai_available": True, "ai_error": None}

    if not is_configured():
        # Do not cache: once a key is configured the next visit upgrades to LLM.
        return {"explanation": rules_text, "source": "rules-v1", "coach": sections,
                "ai_available": False, "ai_error": NOT_CONFIGURED_MSG}

    user = _coach_user_message(game, move, fen_before, fen_after)
    legal = _legal_san_set(fen_before, fen_after, (move.pv_sans or []) + [move.played_san, move.best_san or ""])
    try:
        text, _used = coaching.complete(COACH_SYSTEM, user, max_tokens=COACH_MAX_TOKENS)
        data = _parse_json_reply(text)
        keys = ("what_happened", "why", "opponent_next", "better_move", "lesson")
        if data is None or any(not isinstance(data.get(k), str) or not data[k].strip() for k in keys):
            raise ValueError("reply is not the required JSON object")
        if any(len(data[k]) > MAX_SECTION_LEN for k in keys):
            raise ValueError("section too long")
        joined = " ".join(data[k] for k in keys)
        bad = _hallucinated(joined, legal)
        if bad:
            raise ValueError(f"names moves outside the evidence: {bad[:3]}")
        if cls in NEGATIVE_CLASSES and move.best_san and not coaching.mentions_move(
            data["better_move"], move.best_san, move.best_uci, strict_case=True
        ):
            raise ValueError("better_move section does not name the engine's best move")
        sections = {k: data[k].strip() for k in keys}
        explanation = f"{mistake_line(move)} {sections['why']} {sections['better_move']} {sections['lesson']}"
        _save_explanation(db, game, move, explanation, "llm", sections, h)
        return {"explanation": explanation, "source": "llm", "coach": sections,
                "ai_available": True, "ai_error": None}
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as e:
        why = (
            f"HTTP {e.response.status_code}" if isinstance(e, httpx.HTTPStatusError) else type(e).__name__
        )
        logger.warning("AI coach fell back to rules-v1 for game %s ply %s (%s): %s", game.id, move.ply, why, e)
        # Not cached: the UI Retry button calls the provider again.
        return {"explanation": rules_text, "source": "rules-v1", "coach": sections,
                "ai_available": False, "ai_error": UNAVAILABLE_MSG}


def _save_explanation(
    db: Session, game: Game, move: MoveAnalysis, text: str, source: str, coach: dict, h: str
) -> None:
    row = db.query(MoveExplanation).filter(MoveExplanation.move_analysis_id == move.id).first()
    if row is None:
        row = MoveExplanation(move_analysis_id=move.id, game_id=game.id, user_id=game.user_id, ply=move.ply)
        db.add(row)
    row.explanation = text
    row.source = source
    row.coach = coach
    row.context_hash = h
    row.prompt_version = PROMPT_VERSION
    db.commit()


# ------------------------------------------------------------------ summary

def _phase(ply: int) -> str:
    """Fallback for analyses stored before per-move phases (services/phases)."""
    return "Opening" if ply <= 20 else "Middlegame" if ply <= 60 else "Endgame"


def compute_highlights(
    moves: list[MoveAnalysis], ratings: tuple[int | None, int | None] = (None, None)
) -> dict:
    """Server-side key moments — the LLM may describe them, never invent them."""
    white = [m for m in moves if m.ply % 2 == 1]
    black = [m for m in moves if m.ply % 2 == 0]

    def worst(side: list[MoveAnalysis]) -> dict | None:
        if not side:
            return None
        m = max(side, key=lambda x: x.cp_loss)
        return {"ply": m.ply, "san": m.played_san, "cp_loss": m.cp_loss, "classification": m.classification}

    def ref(m: MoveAnalysis | None) -> dict | None:
        return None if m is None else {"ply": m.ply, "san": m.played_san, "classification": m.classification}

    critical = max(moves, key=lambda x: x.cp_loss) if moves else None
    brilliant = next((m for m in moves if m.classification == "BRILLIANT"), None)
    great = next((m for m in moves if m.classification == "GREAT"), None)
    # Accuracy/ACPL come from the win-probability model over the stored
    # White-POV evals (see services/accuracy), never from raw cp_loss, which
    # carries a 100_000 cp sentinel for mate swings.
    scores = accuracy.score_stored_moves(moves)
    w_scores = [s for s in scores if s.white]
    b_scores = [s for s in scores if not s.white]
    phases = {}
    for name in ("Opening", "Middlegame", "Endgame"):
        w = [s for s in w_scores if (s.phase or _phase(s.ply)) == name]
        b = [s for s in b_scores if (s.phase or _phase(s.ply)) == name]
        phases[name] = {"white_accuracy": accuracy.aggregate(w), "black_accuracy": accuracy.aggregate(b),
                        "white_moves": len(w), "black_moves": len(b)}
    # Chess.com-style estimate (see services/accuracy): same evals, other model.
    cc = accuracy.score_stored_moves(moves, accuracy.CHESSCOM, ratings)
    cc_w = [s for s in cc if s.white]
    cc_b = [s for s in cc if not s.white]
    return {
        "white_worst": worst(white),
        "black_worst": worst(black),
        "critical": None if critical is None else {"ply": critical.ply, "san": critical.played_san, "cp_loss": critical.cp_loss},
        "best_tactic": ref(brilliant or great),
        "accuracy": {"white": accuracy.aggregate(w_scores), "black": accuracy.aggregate(b_scores)},
        "acpl": {"white": accuracy.acpl(w_scores), "black": accuracy.acpl(b_scores)},
        "phases": phases,
        "accuracy_chesscom_style": {"white": accuracy.aggregate(cc_w), "black": accuracy.aggregate(cc_b)},
        "accuracy_model": accuracy.ALL_MODELS_VERSION,
    }


def _rules_summary(game: Game, moves: list[MoveAnalysis], hi: dict) -> dict:
    def desc(ref: dict | None, who: str) -> str:
        if ref is None:
            return f"No {who} moves were flagged in this game."
        return (
            f"{who}'s biggest slip was {ref['san']} (move {(ref['ply'] + 1) // 2}), "
            f"losing about {ref['cp_loss'] / 100:.1f} pawns of evaluation."
        )

    acc = hi["accuracy"]
    cc = hi.get("accuracy_chesscom_style") or {}
    phases = hi["phases"]

    def pct(v) -> str:
        return "—" if v is None else f"{v}"

    def phase_line(name: str) -> str:
        p = phases[name]
        if p["white_moves"] == 0 and p["black_moves"] == 0:
            return f"The {name.lower()} was not reached in this game."
        w = f"{p['white_accuracy']:.1f}" if p["white_accuracy"] is not None else "—"
        b = f"{p['black_accuracy']:.1f}" if p["black_accuracy"] is not None else "—"
        return f"{name}: White accuracy {w}%, Black accuracy {b}%."

    return {
        "overall": (
            f"{game.white_username or 'White'} finished with {pct(acc['white'])}% accuracy, "
            f"{game.black_username or 'Black'} with {pct(acc['black'])}% "
            f"(Chess.com-style estimate: {pct(cc.get('white'))}% / {pct(cc.get('black'))}%). "
            f"Result: {game.user_result or 'unknown'} for the connected player."
        ),
        "biggest_mistake_white": desc(hi["white_worst"], "White"),
        "biggest_mistake_black": desc(hi["black_worst"], "Black"),
        "best_tactic": (
            f"The standout resource was {hi['best_tactic']['san']} ({hi['best_tactic']['classification'].lower()})."
            if hi["best_tactic"] else "No brilliant or great move was found by the engine."
        ),
        "critical_moment": desc(hi["critical"], "The game's critical moment"),
        "opening": phase_line("Opening"),
        "middlegame": phase_line("Middlegame"),
        "endgame": phase_line("Endgame"),
        "lessons": [
            LESSONS["BLUNDER"],
            LESSONS["MISS"],
            LESSONS["INACCURACY"],
        ],
        "improvements": "Train the flagged positions from this game in the Training tab: they target your exact recurring mistakes.",
    }


def _summary_user_message(game: Game, moves: list[MoveAnalysis], hi: dict) -> str:
    lines = [
        f"GAME: {game.white_username or 'White'} ({game.white_rating or '?'}) vs {game.black_username or 'Black'} ({game.black_rating or '?'})",
        f"RESULT (connected player): {game.user_result or 'unknown'}; opening: {game.opening_name or 'unknown'}; total plies: {len(moves)}",
        f"ACCURACY (Lichess method): White {hi['accuracy']['white']}%, Black {hi['accuracy']['black']}%",
        f"ACCURACY (Chess.com-style estimate): White {hi['accuracy_chesscom_style']['white']}%, "
        f"Black {hi['accuracy_chesscom_style']['black']}%",
        f"ACPL: White {hi['acpl']['white']}, Black {hi['acpl']['black']}",
        f"WHITE WORST MOVE: {hi['white_worst']}",
        f"BLACK WORST MOVE: {hi['black_worst']}",
        f"CRITICAL MOMENT (largest eval loss): {hi['critical']}",
        f"BEST TACTICAL OPPORTUNITY: {hi['best_tactic']}",
        f"PHASE STATS: {json.dumps(hi['phases'])}",
        "KEY MOVES (played / best / class):",
    ]
    for m in moves:
        if m.classification in IMPORTANT_CLASSES:
            lines.append(
                f"  move {(m.ply + 1) // 2} {_side(m.ply)}: played {m.played_san}, best {m.best_san or '?'}, "
                f"{m.classification}, loss {m.cp_loss}cp, eval {_evals(m)[0]} -> {_evals(m)[1]}"
            )
    return "\n".join(lines)


SUMMARY_KEYS = (
    "overall", "biggest_mistake_white", "biggest_mistake_black", "best_tactic",
    "critical_moment", "opening", "middlegame", "endgame", "improvements",
)


def get_summary(
    db: Session, game: Game, analysis: GameAnalysis, moves: list[MoveAnalysis], refresh: bool = False
) -> dict:
    """AI game summary grounded in the stored analysis; cached per version."""
    hi = compute_highlights(moves, (game.white_rating, game.black_rating))
    cached = db.query(GameSummary).filter(GameSummary.game_id == game.id).first()
    # Summaries cached under an older accuracy model quoted wrong numbers
    # (e.g. 5% from the mate-sentinel bug): regenerate those.
    if (
        cached is not None and not refresh and cached.analysis_version == analysis.version
        and (cached.highlights or {}).get("accuracy_model") == accuracy.ALL_MODELS_VERSION
    ):
        return {
            "source": cached.source, "sections": cached.sections, "highlights": cached.highlights,
            "ai_available": True, "ai_error": None,
        }

    rules = _rules_summary(game, moves, hi)
    if not is_configured():
        return {"source": "rules-v1", "sections": rules, "highlights": hi,
                "ai_available": False, "ai_error": NOT_CONFIGURED_MSG}

    legal = {m.played_san.rstrip("+#!?") for m in moves} | {
        (m.best_san or "").rstrip("+#!?") for m in moves
    }
    for m in moves:
        legal.update(s.rstrip("+#!?") for s in (m.pv_sans or []))
    try:
        text, _used = coaching.complete(SUMMARY_SYSTEM, _summary_user_message(game, moves, hi), max_tokens=SUMMARY_MAX_TOKENS)
        data = _parse_json_reply(text)
        if data is None:
            raise ValueError("reply is not the required JSON object")
        sections = {}
        for key in SUMMARY_KEYS:
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                sections[key] = value.strip()
            elif key != "best_tactic":
                raise ValueError("reply is not the required JSON object")
        lessons = data.get("lessons")
        if not isinstance(lessons, list) or not all(isinstance(x, str) and x.strip() for x in lessons):
            raise ValueError("lessons must be a list of strings")
        sections["lessons"] = [x.strip() for x in lessons[:3]]
        while len(sections["lessons"]) < 3:
            sections["lessons"].append(LESSONS["BEST"])
        bad = _hallucinated(" ".join(str(v) for v in sections.values()), legal)
        if bad:
            raise ValueError(f"names moves outside the evidence: {bad[:3]}")
        sections.setdefault("best_tactic", rules["best_tactic"])
        if cached is None:
            cached = GameSummary(game_id=game.id, user_id=game.user_id)
            db.add(cached)
        cached.analysis_version = analysis.version
        cached.source = "llm"
        cached.sections = sections
        cached.highlights = hi
        db.commit()
        return {"source": "llm", "sections": sections, "highlights": hi,
                "ai_available": True, "ai_error": None}
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as e:
        why = f"HTTP {e.response.status_code}" if isinstance(e, httpx.HTTPStatusError) else type(e).__name__
        logger.warning("AI summary fell back to rules-v1 for game %s (%s): %s", game.id, why, e)
        return {"source": "rules-v1", "sections": rules, "highlights": hi,
                "ai_available": False, "ai_error": UNAVAILABLE_MSG}
