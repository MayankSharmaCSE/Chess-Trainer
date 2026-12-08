"""Brilliant move detection: a separate, explainable step of move classification.

Chess.com publicly describes a Brilliant move as a good piece sacrifice: the
move is the best or nearly the best, you are not in a bad position after it,
you were not already completely winning, and the rules are more generous for
newer players. Its exact rules and rating thresholds are NOT public; every
limit below is this project's own choice and lives in `BrilliantConfig`.

A move is Brilliant only when EVERY check in `detect()` passes:

  1. material offered   the move leaves material the opponent can win at once
                        (static exchange on every square of the mover's pieces
                        after the move), net of anything the move itself took.
                        Captures that simply win material, even trades and
                        recaptures offer nothing and stop here.
  2. opponent can take  at least one legal capture of the offered piece exists
                        (a pinned or illegal "capture" does not count).
  3. genuine offer      the offered piece was not already lost: a piece that
                        was attacked AND had no safe square to go to, thrown
                        in anyway (a "desperado"), sacrifices nothing. A piece
                        that stays where it was and was already hanging just
                        as badly is not counted as an offer at all.
  3b. real sacrifice   play the acceptance out: the opponent takes the offered
                        piece (least valuable capturer), then the mover makes
                        its reply (Stockfish's move in that position when it was
                        searched, otherwise the mover's best static capture).
                        If the mover is then not still at least
                        `min_deficit_cp` down compared with before the move, the
                        piece was INDIRECTLY DEFENDED (taking it loses the
                        material straight back, e.g. ...Qxb4 leaving a bishop
                        that White cannot take because ...Qxa3 follows): no
                        sacrifice, just a capture or a tactic.
  4. size               the net offer is at least `min_sac_cp` (200 = an
                        exchange sacrifice or more). A pawn offer is looked
                        for only when `allow_pawn_sacrifice` is on (then
                        `min_pawn_sac_cp`), and only if no piece is offered.
  5. engine quality     the engine's best move, a checkmate, or within
                        `near_best_ep` expected points of the best move.
  6. sound              the mover keeps at least `min_ep_after` expected points
                        after the move. The engine's eval of the position
                        after the move is the minimax value over the
                        opponent's replies, so it already covers the case
                        where the opponent accepts the offer: if accepting
                        were good for them, the eval would show it.
  6b. sound if taken    when Stockfish searched the position after the capture,
                        the mover still keeps `min_ep_after` there: the
                        sacrifice works even when it is accepted.
  7. not already won    the mover had at most `max_ep_before` expected points
                        before the move (a forced mate on the board counts as
                        completely winning).

Besides the verdict, the engine's principal variation after the move is
replayed to describe the compensation: whether the opponent's best reply
takes the material, whether the material comes back within the line, or
whether the mover stays down material while the eval holds (positional
compensation), or a forced mate.

Rating awareness: the MOVER's rating picks a `RatingTier` whose limits
replace the defaults. With no rating the "club" tier is used.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field

import chess
import chess.engine

from app.services import material

PIECE_NAMES = {
    chess.PAWN: "pawn", chess.KNIGHT: "knight", chess.BISHOP: "bishop",
    chess.ROOK: "rook", chess.QUEEN: "queen",
}


@dataclass(frozen=True)
class RatingTier:
    """Limits for players below `below` rating (None = no upper bound)."""
    name: str
    below: int | None
    near_best_ep: float     # max expected points the move may lose vs the best move
    min_ep_after: float     # mover's expected points after the move, at least
    max_ep_before: float    # mover's expected points before the move, at most
    min_sac_cp: int         # net material offered, at least


@dataclass(frozen=True)
class BrilliantConfig:
    # Ordered by `below`; the first tier whose bound is above the rating wins.
    # These numbers are this project's own, NOT Chess.com's (unpublished):
    # newer players get a looser engine-quality limit and a lower soundness bar.
    tiers: tuple[RatingTier, ...] = (
        RatingTier("new", 1000, near_best_ep=0.05, min_ep_after=0.40, max_ep_before=0.95, min_sac_cp=200),
        RatingTier("club", 2000, near_best_ep=0.02, min_ep_after=0.45, max_ep_before=0.95, min_sac_cp=200),
        RatingTier("strong", None, near_best_ep=0.02, min_ep_after=0.50, max_ep_before=0.93, min_sac_cp=200),
    )
    default_tier: str = "club"            # used when the rating is unknown
    allow_pawn_sacrifice: bool = False    # a single pawn (gambit) is not Brilliant by default
    min_pawn_sac_cp: int = 100            # size limit for a pawn offer, when allowed
    pv_plies: int = 8                     # how far the PV is replayed for compensation
    # After the opponent takes and the mover replies, the mover must still be
    # at least this much material down (one pawn), or the piece was only
    # indirectly defended.
    min_deficit_cp: int = 100


DEFAULT = BrilliantConfig()


def tier_for(rating: int | None, cfg: BrilliantConfig = DEFAULT) -> RatingTier:
    if rating is None:
        return next(t for t in cfg.tiers if t.name == cfg.default_tier)
    for t in cfg.tiers:
        if t.below is None or rating < t.below:
            return t
    return cfg.tiers[-1]


# ------------------------------------------------------------------ sacrifice

@dataclass
class Sacrifice:
    square: str
    piece: str
    offered_cp: int            # what the opponent can win on that square (SEE)
    captured_cp: int           # what the move itself took
    net_cp: int                # offered - captured
    kind: str                  # "moved into attack" | "left en prise" | "exchange sacrifice"
    takers: list[str]          # opponent's legal captures of it (SAN)
    already_lost: bool         # the piece was hanging just as badly before the move


def _has_safe_square(board: chess.Board, square: chess.Square) -> bool:
    """The piece on `square` can move somewhere the opponent cannot win it."""
    for m in board.legal_moves:
        if m.from_square != square:
            continue
        after = board.copy(stack=False)
        after.push(m)
        if material.hanging(after, board.turn, include_pawns=True).get(m.to_square, 0) == 0:
            return True
    return False


def find_sacrifice(board: chess.Board, move: chess.Move, include_pawns: bool = False) -> Sacrifice | None:
    """The biggest NEW material offer the move makes, or None.

    `board` is the position before the move. Pieces first; a pawn offer is
    reported only with include_pawns and when no piece is offered.
    """
    mover = board.turn
    after = board.copy(stack=False)
    after.push(move)
    if after.is_checkmate():
        return None
    captured = material.captured_value(board, move)
    before = material.hanging(board, mover, include_pawns=True)
    now = material.hanging(after, mover, include_pawns=True)

    def pick(pawns: bool) -> tuple[chess.Square, int] | None:
        best = None
        for sq, gain in now.items():
            is_pawn = after.piece_type_at(sq) == chess.PAWN
            if is_pawn != pawns:
                continue
            # A piece that stayed put and was already this hanging: not new.
            if sq != move.to_square and before.get(sq, 0) >= gain:
                continue
            if best is None or gain > best[1]:
                best = (sq, gain)
        return best

    hit = pick(False) or (pick(True) if include_pawns else None)
    if hit is None:
        return None
    sq, gain = hit
    net = gain - captured
    if net <= 0:
        return None
    ptype = after.piece_type_at(sq)
    if ptype == chess.ROOK and net <= 200:
        kind = "exchange sacrifice"
    elif sq == move.to_square:
        kind = "moved into attack"
    else:
        kind = "left en prise"
    takers = [after.san(m) for m in after.legal_moves if m.to_square == sq and after.is_capture(m)]
    already_lost = (
        sq == move.to_square and before.get(move.from_square, 0) > 0
        and not _has_safe_square(board, move.from_square)
    )
    return Sacrifice(
        square=chess.square_name(sq), piece=PIECE_NAMES[ptype], offered_cp=gain,
        captured_cp=captured, net_cp=net, kind=kind, takers=takers, already_lost=already_lost,
    )


# ------------------------------------------------------------------ acceptance

@dataclass
class Acceptance:
    """Stockfish's view of the position after the opponent TAKES the offer."""
    capture: chess.Move
    score: chess.engine.Score | None = None   # White POV, after the capture
    pv: list[chess.Move] = field(default_factory=list)  # mover to move


def accepting_capture(board: chess.Board, move: chess.Move, sac: Sacrifice) -> chess.Move | None:
    """The opponent's natural way to take the offer: its least valuable capturer."""
    after = board.copy(stack=False)
    after.push(move)
    sq = chess.parse_square(sac.square)
    caps = [m for m in after.legal_moves if m.to_square == sq and after.is_capture(m)]
    if not caps:
        return None

    def cost(m: chess.Move) -> int:
        p = after.piece_type_at(m.from_square)
        return 10_000 if p == chess.KING else material.PIECE_CP[p]

    return min(caps, key=lambda m: (cost(m), m.uci()))


def _best_static_capture(pos: chess.Board) -> chess.Move | None:
    """The side to move's capture that wins the most material (static exchange)."""
    best, best_gain = None, 0
    for m in pos.legal_moves:
        if not pos.is_capture(m):
            continue
        after = pos.copy(stack=False)
        after.push(m)
        if after.is_checkmate():
            return m
        gain = material.captured_value(pos, m) - material.see(after, m.to_square, after.turn)
        if gain > best_gain or (gain == best_gain and best is not None and m.uci() < best.uci()):
            best, best_gain = m, gain
    return best


def accepted_line(
    board: chess.Board, move: chess.Move, sac: Sacrifice, acceptance: Acceptance | None,
) -> dict | None:
    """Material after: the move, the opponent's capture, the mover's reply."""
    capture = acceptance.capture if acceptance is not None else accepting_capture(board, move, sac)
    if capture is None:
        return None
    mover = board.turn
    start = material.balance(board, mover)
    pos = board.copy(stack=False)
    pos.push(move)
    if capture not in pos.legal_moves:
        return None
    capture_san = pos.san(capture)
    pos.push(capture)
    after_take = material.balance(pos, mover)
    reply, source = None, "none"
    if acceptance is not None and acceptance.pv and acceptance.pv[0] in pos.legal_moves:
        reply, source = acceptance.pv[0], "stockfish"
    elif not pos.is_game_over():
        reply = _best_static_capture(pos)
        source = "static capture" if reply is not None else "none"
    reply_san = pos.san(reply) if reply is not None else None
    if reply is not None:
        pos.push(reply)
    after_reply = material.balance(pos, mover)
    return {
        "capture": capture_san, "reply": reply_san, "reply_source": source,
        "material_before": start, "after_capture": after_take, "after_reply": after_reply,
        "deficit": start - after_reply, "mate_after_reply": pos.is_checkmate(),
    }


# ------------------------------------------------------------------ compensation

def compensation(
    board: chess.Board, move: chess.Move, sac: Sacrifice, after_score: chess.engine.Score,
    pv_after: list[chess.Move], plies: int,
) -> dict:
    """Replay the engine line after the move: who takes what, and where material ends up."""
    mover = board.turn
    start = material.balance(board, mover)
    pos = board.copy(stack=False)
    pos.push(move)
    accepted = None
    sans: list[str] = []
    low = material.balance(pos, mover)
    for k, m in enumerate(pv_after[:plies]):
        if m not in pos.legal_moves:
            break
        if k == 0:
            accepted = pos.is_capture(m) and chess.square_name(m.to_square) == sac.square
        sans.append(pos.san(m))
        pos.push(m)
        low = min(low, material.balance(pos, mover))
    end = material.balance(pos, mover)
    mate = after_score.mate() if after_score.is_mate() else None
    mover_mates = mate is not None and mate != 0 and (mate > 0) == (mover == chess.WHITE)
    if mover_mates:
        kind = f"forced mate in {abs(mate)}"
    elif not sans:
        kind = "no engine line to replay"
    elif end >= start - 50:
        kind = f"material regained within {len(sans)} plies"
    else:
        kind = f"still {start - end} cp down after {len(sans)} plies"
    return {
        "accepted": accepted, "line": sans, "material_before": start,
        "material_low": low, "material_end": end, "kind": kind,
    }


# ------------------------------------------------------------------ verdict

@dataclass
class Check:
    name: str
    passed: bool
    detail: str


@dataclass
class BrilliantResult:
    brilliant: bool
    tier: str
    rating: int | None
    sacrifice: Sacrifice | None
    checks: list[Check] = field(default_factory=list)
    compensation: dict | None = None
    accepted_line: dict | None = None
    summary: str = ""
    why: list[str] = field(default_factory=list)   # reasons it IS Brilliant (empty otherwise)

    def to_dict(self) -> dict:
        return asdict(self)


def detect(
    board: chess.Board,
    move: chess.Move,
    *,
    is_best: bool,
    ep_loss: float,
    ep_before: float,
    ep_after: float,
    after_score: chess.engine.Score,
    pv_after: list[chess.Move] | None = None,
    rating: int | None = None,
    acceptance: Acceptance | None = None,
    ep_if_accepted: float | None = None,
    cfg: BrilliantConfig = DEFAULT,
) -> BrilliantResult:
    """Run every Brilliant check for one move. Expected points are the mover's (0..1)."""
    tier = tier_for(rating, cfg)
    sac = find_sacrifice(board, move, include_pawns=cfg.allow_pawn_sacrifice)
    res = BrilliantResult(False, tier.name, rating, sac)
    if sac is None:
        res.checks.append(Check("material offered", False, "the move does not leave material the opponent can win"))
        res.summary = "Not brilliant: no material is offered."
        return res

    san = board.san(move)
    line = accepted_line(board, move, sac, acceptance)
    res.accepted_line = line
    min_size = cfg.min_pawn_sac_cp if sac.piece == "pawn" else tier.min_sac_cp
    res.checks = [
        Check("material offered", True,
              f"{san} offers the {sac.piece} on {sac.square} ({sac.offered_cp} cp, net {sac.net_cp} cp; {sac.kind})"),
        Check("opponent can take", bool(sac.takers),
              f"legal captures: {', '.join(sac.takers)}" if sac.takers else "no legal capture of the offered piece"),
        Check("genuine offer", not sac.already_lost,
              "the piece was attacked with no safe square, so it was lost anyway" if sac.already_lost
              else "the piece could have stayed safe"),
        _real_sacrifice(line, sac, cfg),
        Check("size", sac.net_cp >= min_size, f"net offer {sac.net_cp} cp (need >= {min_size})"),
        Check("engine quality", is_best or ep_loss <= tier.near_best_ep,
              "the engine's best move" if is_best else f"loses {ep_loss:.3f} EP vs the best move (allowed {tier.near_best_ep})"),
        Check("sound", ep_after >= tier.min_ep_after,
              f"mover keeps {ep_after:.2f} EP after the move (need >= {tier.min_ep_after})"),
        _sound_if_taken(line, ep_if_accepted, tier),
        Check("not already winning", ep_before <= tier.max_ep_before,
              f"mover had {ep_before:.2f} EP before (must be <= {tier.max_ep_before})"),
    ]
    res.compensation = compensation(board, move, sac, after_score, list(pv_after or []), cfg.pv_plies)
    res.brilliant = all(c.passed for c in res.checks)
    if res.brilliant:
        comp = res.compensation
        reply = {
            True: "the engine's line accepts it",
            False: "taking it is worse for the opponent, so the engine's line declines it",
            None: "no engine line",
        }[comp["accepted"]]
        how = comp["kind"]
        if how.startswith("still"):
            how += " while the engine's evaluation holds (positional compensation)"
        res.summary = f"Brilliant: {san} sacrifices the {sac.piece} ({sac.net_cp} cp); {reply}; {how}."
        res.why = [
            f"{san} leaves the {sac.piece} on {sac.square} to be taken ({', '.join(sac.takers)})",
            f"after {line['capture']} {line['reply'] or ''}".rstrip()
            + f" the player is still {line['deficit']} cp down: a real sacrifice, not a defended piece",
            "the engine's best move" if is_best else f"within {tier.near_best_ep} EP of the engine's best move",
            f"the position stays sound ({ep_after:.2f} EP after the move"
            + (f", {ep_if_accepted:.2f} EP if the piece is taken)" if ep_if_accepted is not None else ")"),
            f"the player was not already completely winning ({ep_before:.2f} EP before)",
            f"compensation: {how}",
        ]
    else:
        failed = [c for c in res.checks if not c.passed]
        res.summary = "Not brilliant: " + "; ".join(f"{c.name} failed ({c.detail})" for c in failed) + "."
    return res


def _real_sacrifice(line: dict | None, sac: Sacrifice, cfg: BrilliantConfig) -> Check:
    if line is None:
        return Check("real sacrifice", False, "the offered piece cannot actually be taken")
    if line["mate_after_reply"]:
        return Check("real sacrifice", True,
                     f"after {line['capture']} the reply {line['reply']} is checkmate")
    reply = f" {line['reply']}" if line["reply"] else ""
    if line["deficit"] < cfg.min_deficit_cp:
        back = line["after_reply"] - line["after_capture"]
        return Check("real sacrifice", False,
                     f"indirectly defended: after {line['capture']}{reply} the material comes straight back "
                     f"(+{back} cp), so the player is not down material ({-line['deficit']:+d} cp vs before)")
    return Check("real sacrifice", True,
                 f"after {line['capture']}{reply} the player is still {line['deficit']} cp down "
                 f"(reply from {line['reply_source']})")


def _sound_if_taken(line: dict | None, ep_if_accepted: float | None, tier: RatingTier) -> Check:
    if ep_if_accepted is None:
        return Check("sound if taken", True,
                     "not searched separately; the eval after the move already includes the capture")
    cap = line["capture"] if line else "the capture"
    return Check("sound if taken", ep_if_accepted >= tier.min_ep_after,
                 f"Stockfish after {cap}: player keeps {ep_if_accepted:.2f} EP (need >= {tier.min_ep_after})")
