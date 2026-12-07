"""Opening search: name / variation / family, ECO code or range, moves."""

from __future__ import annotations

import re

import chess

from app.services.openings.catalog import fold
from app.services.openings.index import Line, OpeningIndex

# "C" (a volume) or "C50" (a code). Letter + one digit ("e4", "c4") is a move.
_ECO = re.compile(r"^([a-e])(\d\d)?$", re.I)
_ECO_RANGE = re.compile(r"^([a-e]\d\d)\s*[-–]\s*([a-e]\d\d)$", re.I)
_MOVE_NUM = re.compile(r"\d+\.(\.\.)?")


def parse_moves(text: str) -> list[str] | None:
    """'1.e4 e5 2.Nf3' / 'e4 e5 Nf3' / 'e2e4 e7e5' -> UCI list, or None."""
    cleaned = _MOVE_NUM.sub(" ", text.replace(",", " "))
    tokens = [t for t in cleaned.split() if t not in ("...", "..")]
    if not tokens:
        return None
    board = chess.Board()
    ucis = []
    for tok in tokens:
        move = None
        try:
            move = board.parse_san(tok)
        except ValueError:
            try:
                cand = chess.Move.from_uci(tok.lower())
                move = cand if cand in board.legal_moves else None
            except ValueError:
                move = None
        if move is None:
            return None
        ucis.append(move.uci())
        board.push(move)
    return ucis


def _passes(idx: OpeningIndex, line: Line, category: str | None, eco: str | None,
            common: bool | None, difficulty: str | None) -> bool:
    fam = idx.families[line.family_id]
    if category and fam.category != category:
        return False
    if eco and not line.eco.upper().startswith(eco.upper()):
        return False
    if common and not fam.common:
        return False
    if difficulty:
        own = (idx.line_theory.get(line.name) or {}).get("difficulty")
        if (own or fam.difficulty) != difficulty:
            return False
    return True


def search(idx: OpeningIndex, q: str, category: str | None = None, eco: str | None = None,
           common: bool | None = None, difficulty: str | None = None,
           limit: int = 50, offset: int = 0) -> dict:
    q = (q or "").strip()
    query_type = "text"
    match: Line | None = None
    candidates: list[Line]

    m_range = _ECO_RANGE.match(q)
    m_eco = _ECO.match(q)
    moves = parse_moves(q) if q and not m_eco and not m_range else None
    if m_range:
        query_type = "eco"
        lo, hi = m_range.group(1).upper(), m_range.group(2).upper()
        lo, hi = min(lo, hi), max(lo, hi)
        candidates = [ln for ln in idx.lines.values() if lo <= ln.eco <= hi]
    elif m_eco:
        query_type = "eco"
        prefix = q.upper()
        candidates = [ln for ln in idx.lines.values() if ln.eco.startswith(prefix)]
    elif moves:
        query_type = "moves"
        result = idx.identify(moves)
        match = result["line"]
        n = len(moves)
        candidates = [ln for ln in idx.lines.values() if ln.ucis[:n] == moves]
        if match is not None and match not in candidates:
            candidates.insert(0, match)
    elif q:
        tokens = [t for t in re.split(r"[\s:,]+", fold(q)) if t]
        candidates = [ln for ln in idx.lines.values() if all(t in ln.search for t in tokens)]
    else:
        query_type = "browse"
        candidates = list(idx.lines.values())

    candidates = [ln for ln in candidates if _passes(idx, ln, category, eco, common, difficulty)]

    fq = fold(q)

    def rank(ln: Line) -> tuple:
        name = fold(ln.name)
        fam = fold(idx.families[ln.family_id].name)
        exact = 0 if name == fq or (ln.variation and fold(ln.variation) == fq) else 1
        fam_hit = 0 if query_type == "text" and fq and fam.startswith(fq) else 1
        variation_hit = 0 if ln.variation and fq and fold(ln.variation).startswith(fq) else 1
        return (exact, fam_hit, variation_hit, ln.ply, ln.eco, ln.name)

    if query_type == "moves":
        candidates.sort(key=lambda ln: (ln is not match, ln.ply, ln.eco, ln.name))
    elif query_type == "eco" or query_type == "browse":
        candidates.sort(key=lambda ln: (ln.eco, ln.ply, ln.name))
    else:
        candidates.sort(key=rank)

    facets: dict[int, int] = {}
    for ln in candidates:
        facets[ln.family_id] = facets.get(ln.family_id, 0) + 1
    families = sorted(
        ({"id": fid, "name": idx.families[fid].name, "slug": idx.families[fid].slug, "count": c}
         for fid, c in facets.items()),
        key=lambda f: -f["count"],
    )
    return {
        "query": q,
        "query_type": query_type,
        "match": match,
        "total": len(candidates),
        "results": candidates[offset: offset + limit],
        "families": families[:12],
    }
