"""Opening Explorer API: browse, search, identify, theory, statistics, traps,
learning (engine play), practice and personal repertoire."""

from __future__ import annotations

import io
from datetime import datetime, timezone

import chess
import chess.pgn
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.config import LICHESS_API_TOKEN
from app.db.base import get_db
from app.models.opening import OpeningPracticeSession, OpeningTrap, RepertoireEntry
from app.models.user import User
from app.schemas.openings import (
    EngineMoveIn,
    IdentifyIn,
    PracticeMoveIn,
    PracticeStartIn,
    RepertoireIn,
    RepertoireUpdateIn,
)
from app.services.openings import practice as practice_svc
from app.services.openings import stats as stats_svc
from app.services.openings.catalog import CATEGORIES
from app.services.openings.describe import describe_move
from app.services.openings.index import Line, OpeningIndex, get_index
from app.services.openings.search import parse_moves, search

router = APIRouter(prefix="/api/openings", tags=["openings"])

DATASET = {
    "name": "lichess-org/chess-openings",
    "url": "https://github.com/lichess-org/chess-openings",
    "license": "CC0 1.0 (public domain)",
}


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


# --------------------------------------------------------------- serialisers
def moves_text(sans: list[str], start_ply: int = 0) -> str:
    parts = []
    for i, san in enumerate(sans):
        ply = start_ply + i
        if ply % 2 == 0:
            parts.append(f"{ply // 2 + 1}. {san}")
        elif i == 0:
            parts.append(f"{ply // 2 + 1}... {san}")
        else:
            parts.append(san)
    return " ".join(parts)


def brief(idx: OpeningIndex, line: Line | None) -> dict | None:
    if line is None:
        return None
    fam = idx.families[line.family_id]
    return {
        "id": line.id,
        "eco": line.eco,
        "name": line.name,
        "family": fam.name,
        "family_slug": fam.slug,
        "variation": line.variation,
        "ply": line.ply,
        "uci": line.ucis,
        "moves": moves_text(line.sans),
        "lines_below": idx.nodes[line.node_id].lines_below,
        "children": len(idx.named_children.get(line.id, [])),
    }


def family_out(idx: OpeningIndex, fid: int) -> dict:
    f = idx.families[fid]
    return {
        "id": f.id, "name": f.name, "slug": f.slug, "category": f.category,
        "category_label": idx.category_label(f.category), "eco_min": f.eco_min, "eco_max": f.eco_max,
        "line_count": f.line_count, "common": f.common, "difficulty": f.difficulty,
        "has_theory": fid in idx.family_theory,
    }


def _get_line(idx: OpeningIndex, opening_id: int) -> Line:
    line = idx.lines.get(opening_id)
    if line is None:
        raise HTTPException(status_code=404, detail="Opening not found.")
    return line


def _parse_ucis(moves: str | None) -> list[str]:
    if not moves:
        return []
    ucis = [m for m in moves.replace(" ", ",").split(",") if m]
    board = chess.Board()
    for u in ucis:
        try:
            mv = chess.Move.from_uci(u)
        except ValueError:
            raise HTTPException(status_code=422, detail=f"Invalid move {u!r}.")
        if mv not in board.legal_moves:
            raise HTTPException(status_code=422, detail=f"Illegal move {u!r} in this position.")
        board.push(mv)
    return ucis


def _identify_out(idx: OpeningIndex, result: dict) -> dict:
    dev = result["deviation"]
    return {
        "opening": brief(idx, result["line"]),
        "matched_ply": result["matched_ply"],
        "book_ply": result["book_ply"],
        "total_plies": result["total_plies"],
        "in_book": dev is None,
        "deviation": None if dev is None else {
            "ply": dev["ply"],
            "move_number": (dev["ply"] + 1) // 2,
            "color": dev["color"],
            "san": dev["san"],
            "uci": dev["uci"],
            "book_moves": [
                {"san": b["san"], "uci": b["uci"], "lines": b["lines"],
                 "opening": brief(idx, b["opening"])}
                for b in dev["book_moves"][:6]
            ],
        },
    }


# ----------------------------------------------------------------- browsing
@router.get("/meta")
def meta(_: User = Depends(get_current_user)) -> dict:
    idx = get_index()
    counts: dict[str, dict] = {}
    for f in idx.families.values():
        c = counts.setdefault(f.category, {"families": 0, "lines": 0})
        c["families"] += 1
        c["lines"] += f.line_count
    return {
        "dataset": DATASET,
        "lines": len(idx.lines),
        "families": len(idx.families),
        "positions": len(idx.nodes),
        "categories": [{"id": k, "label": v, **counts.get(k, {"families": 0, "lines": 0})} for k, v in CATEGORIES],
        "speeds": stats_svc.SPEEDS,
        "lichess_available": bool(LICHESS_API_TOKEN),
    }


@router.get("/families")
def families(category: str | None = None, common: bool | None = None,
             _: User = Depends(get_current_user)) -> list[dict]:
    idx = get_index()
    out = []
    for f in idx.families.values():
        if category and f.category != category:
            continue
        if common and not f.common:
            continue
        out.append(family_out(idx, f.id))
    out.sort(key=lambda f: (not f["common"], -f["line_count"], f["name"]))
    return out


@router.get("/families/{slug}")
def family_detail(slug: str, _: User = Depends(get_current_user)) -> dict:
    idx = get_index()
    fid = idx.family_by_slug.get(slug)
    if fid is None:
        raise HTTPException(status_code=404, detail="Opening family not found.")
    roots = [
        ln for ln in idx.lines.values()
        if ln.family_id == fid and (
            idx.named_parent.get(ln.id) is None
            or idx.lines[idx.named_parent[ln.id]].family_id != fid
        )
    ]
    roots.sort(key=lambda ln: (ln.ply, -idx.nodes[ln.node_id].lines_below))
    return {
        **family_out(idx, fid),
        "theory": idx.family_theory.get(fid),
        "roots": [brief(idx, ln) for ln in roots[:40]],
    }


@router.get("/search")
def search_openings(
    q: str = "",
    category: str | None = None,
    eco: str | None = None,
    common: bool | None = None,
    difficulty: str | None = None,
    limit: int = Query(40, ge=1, le=200),
    offset: int = Query(0, ge=0),
    _: User = Depends(get_current_user),
) -> dict:
    idx = get_index()
    res = search(idx, q, category=category, eco=eco, common=common, difficulty=difficulty,
                 limit=limit, offset=offset)
    return {**res, "match": brief(idx, res["match"]), "results": [brief(idx, ln) for ln in res["results"]]}


@router.get("/lines/{opening_id}")
def line_detail(opening_id: int, _: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    idx = get_index()
    line = _get_line(idx, opening_id)
    notes = idx.move_notes(line)
    board = chess.Board()
    moves = []
    for i, uci in enumerate(line.ucis):
        mv = chess.Move.from_uci(uci)
        generated = describe_move(board, mv)
        board.push(mv)
        moves.append({
            "ply": i + 1, "san": line.sans[i], "uci": uci, "fen": board.fen(),
            "note": notes.get(i + 1) or generated,
            "note_source": "theory" if (i + 1) in notes else "generated",
        })
    theory, theory_source = idx.theory_for(line)
    parent_id = idx.named_parent.get(line.id)
    siblings = idx.named_children.get(parent_id, []) if parent_id else []
    traps = db.query(OpeningTrap).order_by(OpeningTrap.position).all()
    related_traps = [
        {"id": t.id, "name": t.name}
        for t in traps
        if t.opening_id is not None and t.opening_id in idx.lines
        and idx.lines[t.opening_id].family_id == line.family_id
    ]
    fam = idx.families[line.family_id]
    own = idx.line_theory.get(line.name) or {}
    return {
        **brief(idx, line),
        "pgn": moves_text(line.sans),
        "family_info": family_out(idx, line.family_id),
        "moves_detail": moves,
        "final_fen": board.fen(),
        "theory": theory,
        "theory_source": theory_source,
        "theory_inherited": theory is not None and theory_source != line.name,
        "difficulty": own.get("difficulty") or fam.difficulty,
        "parent": brief(idx, idx.lines.get(parent_id)) if parent_id else None,
        "sub_variations": [brief(idx, idx.lines[c]) for c in idx.named_children.get(line.id, [])[:60]],
        "siblings": [brief(idx, idx.lines[s]) for s in siblings if s != line.id][:20],
        "continuations": [
            {"san": c["san"], "uci": c["uci"], "lines": c["lines"], "opening": brief(idx, c["opening"])}
            for c in idx.continuations(line.epd)[:12]
        ],
        "traps": related_traps,
    }


@router.get("/lines/{opening_id}/children")
def line_children(opening_id: int, _: User = Depends(get_current_user)) -> list[dict]:
    idx = get_index()
    _get_line(idx, opening_id)
    return [brief(idx, idx.lines[c]) for c in idx.named_children.get(opening_id, [])]


@router.get("/position")
def position(moves: str | None = None, _: User = Depends(get_current_user)) -> dict:
    """Explorer view of the position after ``moves`` (comma-separated UCI)."""
    idx = get_index()
    ucis = _parse_ucis(moves)
    board = chess.Board()
    for u in ucis:
        board.push(chess.Move.from_uci(u))
    ident = idx.identify(ucis, max_plies=len(ucis) or 1)
    here = idx.line_at_epd(board.epd())
    conts = idx.continuations(board.epd())
    return {
        "fen": board.fen(),
        "ply": len(ucis),
        "turn": "white" if board.turn == chess.WHITE else "black",
        "in_book": idx.in_book(board.epd()),
        "named_here": brief(idx, here),
        **_identify_out(idx, ident),
        "continuations": [
            {"san": c["san"], "uci": c["uci"], "lines": c["lines"], "opening": brief(idx, c["opening"])}
            for c in conts
        ],
    }


@router.post("/identify")
def identify(body: IdentifyIn, _: User = Depends(get_current_user)) -> dict:
    """Identify the opening of a game from a PGN or a move list."""
    idx = get_index()
    ucis: list[str] = []
    if body.pgn:
        game = chess.pgn.read_game(io.StringIO(body.pgn))
        if game is None:
            raise HTTPException(status_code=422, detail="Could not read the PGN.")
        if game.board().fen() != chess.STARTING_FEN:
            raise HTTPException(status_code=422, detail="Games from a custom start position have no opening.")
        ucis = [m.uci() for m in game.mainline_moves()]
    elif body.moves:
        parsed = parse_moves(" ".join(body.moves))
        if parsed is None:
            raise HTTPException(status_code=422, detail="The moves are not a legal sequence from the start.")
        ucis = parsed
    return _identify_out(idx, idx.identify(ucis))


# --------------------------------------------------------------- statistics
@router.get("/stats")
def opening_stats(
    moves: str | None = None,
    source: str = Query("mine", pattern="^(mine|lichess|masters)$"),
    color: str | None = Query(None, pattern="^(white|black)$"),
    speeds: str | None = None,
    rating_min: int | None = Query(None, ge=0, le=4000),
    rating_max: int | None = Query(None, ge=0, le=4000),
    min_games: int = Query(3, ge=1, le=10000),
    user: User = Depends(get_current_user),
) -> dict:
    ucis = _parse_ucis(moves)
    board = chess.Board()
    for u in ucis:
        board.push(chess.Move.from_uci(u))
    speed_list = [s for s in (speeds or "").split(",") if s in stats_svc.SPEEDS] or None
    if source == "mine":
        out = stats_svc.personal_stats(user.id, board.fen(), color, speed_list, rating_min, rating_max, min_games)
    else:
        out = stats_svc.lichess_stats(source, board.fen(), speed_list, rating_min, rating_max, min_games)
    return {**out, "fen": board.fen()}


# --------------------------------------------------------------------- traps
def _trap_out(idx: OpeningIndex, t: OpeningTrap, full: bool) -> dict:
    out = {
        "id": t.id, "name": t.name, "opening": t.opening_label, "winner": t.winner,
        "opening_line": brief(idx, idx.lines.get(t.opening_id)) if t.opening_id else None,
        "plies": len(t.moves), "mistake_ply": t.mistake_ply,
    }
    if not full:
        return out
    board = chess.Board(t.start_fen)
    steps = []
    for i, san in enumerate(t.moves):
        mv = board.parse_san(san)
        board.push(mv)
        steps.append({"ply": i + 1, "san": san, "uci": mv.uci(), "fen": board.fen()})
    return {
        **out, "start_fen": t.start_fen, "moves": steps, "pgn": moves_text(t.moves),
        "explanation": t.explanation, "idea": t.idea, "mistake": t.mistake,
        "correct_response": t.correct_response,
        "final": {"checkmate": board.is_checkmate(), "check": board.is_check()},
    }


@router.get("/traps")
def traps(_: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    idx = get_index()
    return [_trap_out(idx, t, False) for t in db.query(OpeningTrap).order_by(OpeningTrap.position).all()]


@router.get("/traps/{trap_id}")
def trap_detail(trap_id: str, _: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    t = db.get(OpeningTrap, trap_id)
    if t is None:
        raise HTTPException(status_code=404, detail="Trap not found.")
    return _trap_out(get_index(), t, True)


# ------------------------------------------------------------ engine (learn)
@router.post("/engine-move")
def engine_move(body: EngineMoveIn, _: User = Depends(get_current_user)) -> dict:
    """Stockfish reply for 'play from here' in Learning Mode."""
    try:
        board = chess.Board(body.fen)
    except ValueError:
        raise HTTPException(status_code=422, detail="Invalid FEN.")
    if board.is_game_over():
        raise HTTPException(status_code=409, detail="The game is over.")
    from app.services import bot_engine, endgame

    if not endgame.engine_available():
        raise HTTPException(status_code=503, detail="Stockfish is not available on the server.")
    try:
        uci = bot_engine.generate_bot_move(
            board.fen(), skill_level=body.level, depth=max(4, min(18, body.level + 2)),
            movetime_ms=150 + 40 * body.level, bot_rating=2000,
        )
    except Exception:
        raise HTTPException(status_code=503, detail="Stockfish could not produce a move.")
    mv = chess.Move.from_uci(uci)
    san = board.san(mv)
    board.push(mv)
    idx = get_index()
    return {
        "uci": uci, "san": san, "fen": board.fen(),
        "in_book": idx.in_book(board.epd()),
        "opening": brief(idx, idx.line_at_epd(board.epd())),
        "is_checkmate": board.is_checkmate(), "is_game_over": board.is_game_over(),
    }


# ---------------------------------------------------------------- repertoire
def _rep_out(idx: OpeningIndex, r: RepertoireEntry) -> dict:
    return {
        "id": r.id, "color": r.color, "folder": r.folder, "notes": r.notes, "favorite": r.favorite,
        "created_at": _as_utc(r.created_at), "updated_at": _as_utc(r.updated_at),
        "opening": brief(idx, idx.lines.get(r.opening_id)),
    }


@router.get("/repertoire")
def repertoire(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    idx = get_index()
    rows = (db.query(RepertoireEntry).filter(RepertoireEntry.user_id == user.id)
            .order_by(RepertoireEntry.color, RepertoireEntry.folder, RepertoireEntry.created_at).all())
    return [_rep_out(idx, r) for r in rows if r.opening_id in idx.lines]


@router.post("/repertoire", status_code=status.HTTP_201_CREATED)
def add_repertoire(body: RepertoireIn, user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)) -> dict:
    idx = get_index()
    _get_line(idx, body.opening_id)
    row = RepertoireEntry(user_id=user.id, opening_id=body.opening_id, color=body.color,
                          folder=(body.folder or "").strip() or None, notes=body.notes, favorite=body.favorite)
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This line is already in your repertoire for that colour.")
    db.refresh(row)
    return _rep_out(idx, row)


def _own_entry(db: Session, user: User, entry_id: int) -> RepertoireEntry:
    row = db.get(RepertoireEntry, entry_id)
    if row is None or row.user_id != user.id:
        raise HTTPException(status_code=404, detail="Repertoire entry not found.")
    return row


@router.post("/repertoire/{entry_id}")
def update_repertoire(entry_id: int, body: RepertoireUpdateIn, user: User = Depends(get_current_user),
                      db: Session = Depends(get_db)) -> dict:
    row = _own_entry(db, user, entry_id)
    fields = body.model_fields_set
    if "folder" in fields:
        row.folder = (body.folder or "").strip() or None
    if "notes" in fields:
        row.notes = body.notes
    if "favorite" in fields and body.favorite is not None:
        row.favorite = body.favorite
    if "color" in fields and body.color is not None:
        row.color = body.color
    row.updated_at = _utcnow()
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This line is already in your repertoire for that colour.")
    db.refresh(row)
    return _rep_out(get_index(), row)


@router.delete("/repertoire/{entry_id}")
def delete_repertoire(entry_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    row = _own_entry(db, user, entry_id)
    db.delete(row)
    db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ practice
def _elapsed(s: OpeningPracticeSession) -> int:
    end = _as_utc(s.completed_at) or _utcnow()
    return max(0, int((end - (_as_utc(s.started_at) or end)).total_seconds()))


def _session_out(idx: OpeningIndex, s: OpeningPracticeSession, judged: dict | None = None,
                 reply: dict | None = None) -> dict:
    board = practice_svc.board_after(s.moves or [])
    target = idx.lines.get(s.target_opening_id)
    sans, b = [], chess.Board()
    for u in s.moves or []:
        mv = chess.Move.from_uci(u)
        sans.append(b.san(mv))
        b.push(mv)
    last = (s.moves or [])[-1] if s.moves else None
    out = {
        "id": s.id, "status": s.status, "color": s.color,
        "opening": brief(idx, idx.lines.get(s.opening_id)),
        "target": brief(idx, target),
        "fen": board.fen(), "moves": s.moves or [], "sans": sans,
        "pgn": moves_text(sans),
        "last_move": [last[:2], last[2:4]] if last else None,
        "turn": "white" if board.turn == chess.WHITE else "black",
        "correct": s.correct, "incorrect": s.incorrect, "accuracy": s.accuracy,
        "elapsed_seconds": _elapsed(s),
        "progress_ply": len(s.moves or []), "target_ply": target.ply if target else None,
        "started_at": _as_utc(s.started_at), "completed_at": _as_utc(s.completed_at),
    }
    if judged is not None:
        out["result"] = {k: v for k, v in judged.items() if k != "new_target"}
    if reply is not None:
        out["reply"] = reply
    return out


def _accuracy(s: OpeningPracticeSession) -> float | None:
    total = s.correct + s.incorrect
    return round(100.0 * s.correct / total, 1) if total else None


def _advance_opponent(idx: OpeningIndex, s: OpeningPracticeSession) -> dict | None:
    """Play the opponent's book reply along the target line; finish if done."""
    target = idx.lines[s.target_opening_id]
    board = practice_svc.board_after(s.moves)
    user_turn = (board.turn == chess.WHITE) == (s.color == "white")
    reply = None
    if not user_turn and not practice_svc.target_reached(target, board):
        nxt = practice_svc.target_next(target, board)
        if nxt is not None:
            mv = chess.Move.from_uci(nxt)
            reply = {"uci": nxt, "san": board.san(mv), "why": describe_move(board, mv)}
            s.moves = [*s.moves, nxt]
            board.push(mv)
    if practice_svc.target_reached(target, board) or practice_svc.target_next(target, board) is None:
        s.status = "completed"
        s.completed_at = _utcnow()
        s.accuracy = _accuracy(s)
    return reply


@router.post("/practice/sessions", status_code=status.HTTP_201_CREATED)
def start_practice(body: PracticeStartIn, user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)) -> dict:
    idx = get_index()
    line = _get_line(idx, body.opening_id)
    s = OpeningPracticeSession(user_id=user.id, opening_id=line.id, target_opening_id=line.id,
                               color=body.color, moves=[], correct=0, incorrect=0)
    db.add(s)
    db.flush()
    reply = _advance_opponent(idx, s) if body.color == "black" else None
    db.commit()
    db.refresh(s)
    return _session_out(idx, s, reply=reply)


def _own_session(db: Session, user: User, sid: int) -> OpeningPracticeSession:
    s = db.get(OpeningPracticeSession, sid)
    if s is None or s.user_id != user.id:
        raise HTTPException(status_code=404, detail="Practice session not found.")
    return s


@router.get("/practice/sessions/{sid}")
def get_practice(sid: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return _session_out(get_index(), _own_session(db, user, sid))


@router.post("/practice/sessions/{sid}/move")
def practice_move(sid: int, body: PracticeMoveIn, user: User = Depends(get_current_user),
                  db: Session = Depends(get_db)) -> dict:
    idx = get_index()
    s = _own_session(db, user, sid)
    if s.status != "in_progress":
        raise HTTPException(status_code=409, detail="This practice session is finished. Start a new one.")
    board = practice_svc.board_after(s.moves or [])
    if (board.turn == chess.WHITE) != (s.color == "white"):
        raise HTTPException(status_code=409, detail="It is not your move.")
    selected = idx.lines[s.opening_id]
    target = idx.lines[s.target_opening_id]
    judged = practice_svc.judge(idx, selected, target, list(s.moves or []), body.uci)
    if judged["kind"] == "illegal":
        raise HTTPException(status_code=422, detail=judged["feedback"])
    reply = None
    if judged["ok"]:
        s.correct += 1
        s.moves = [*(s.moves or []), body.uci]
        s.target_opening_id = judged["new_target"].id
        reply = _advance_opponent(idx, s)
    else:
        s.incorrect += 1  # the board is unchanged: the user retries
    s.accuracy = _accuracy(s)
    db.commit()
    db.refresh(s)
    return _session_out(idx, s, judged=judged, reply=reply)


@router.post("/practice/sessions/{sid}/hint")
def practice_hint(sid: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    idx = get_index()
    s = _own_session(db, user, sid)
    board = practice_svc.board_after(s.moves or [])
    nxt = practice_svc.target_next(idx.lines[s.target_opening_id], board)
    if nxt is None:
        raise HTTPException(status_code=409, detail="No book move left in this line.")
    mv = chess.Move.from_uci(nxt)
    return {"uci": nxt, "san": board.san(mv), "from": nxt[:2], "to": nxt[2:4], "why": describe_move(board, mv)}


@router.get("/practice/history")
def practice_history(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    idx = get_index()
    rows = (db.query(OpeningPracticeSession).filter(OpeningPracticeSession.user_id == user.id)
            .order_by(OpeningPracticeSession.started_at.desc()).limit(30).all())
    done = [r for r in rows if r.status == "completed"]
    return {
        "sessions": [
            {"id": r.id, "status": r.status, "color": r.color, "opening": brief(idx, idx.lines.get(r.opening_id)),
             "correct": r.correct, "incorrect": r.incorrect, "accuracy": r.accuracy,
             "elapsed_seconds": _elapsed(r), "started_at": _as_utc(r.started_at)}
            for r in rows if r.opening_id in idx.lines
        ],
        "completed": len(done),
        "average_accuracy": round(sum(r.accuracy or 0 for r in done) / len(done), 1) if done else None,
    }
