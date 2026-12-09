"""Move classification for Game Review: one place, one model, configurable.

Every verdict is computed in EXPECTED POINTS (EP) from the MOVER's point of
view: the mover's chance of scoring from a position, 0.0 (lost) .. 1.0 (won),
from the same win-probability curve the accuracy model uses
(services/accuracy.win_percent, White-POV cp clamped to +/-1000, a forced mate
counts as the ceiling). Using EP rather than raw centipawns is what makes a
150 cp slip at -9.0 (still totally won) different from a 150 cp slip at 0.0.

  ep_loss = max(0, EP(best, before the move) - EP(after the played move))

and ep_loss is defined as 0 when the played move IS the engine's best move
(any difference is then search noise between two separate searches, never a
mistake by the player).

Bands (expected points lost) — the cut-offs Chess.com publishes in its help
article "How are moves classified?":
  BEST        played the engine's top move
  EXCELLENT   0.00 .. 0.02
  GOOD        0.02 .. 0.05
  INACCURACY  0.05 .. 0.10
  MISTAKE     0.10 .. 0.20
  BLUNDER     0.20 .. 1.00
Chess.com states its EP curve also depends on the players' ratings; that curve
is not published, so this module uses one fixed curve for every rating.

Contextual classes (never from loss alone):
  BRILLIANT   decided by the separate detector in services/brilliant.py:
              a genuine, sound material sacrifice that is the best or nearly
              the best move, played when the mover was not already completely
              winning; its limits depend on the mover's rating. Every move
              that offers material gets the detector's full checklist stored
              with it (why it was, or was not, Brilliant).
  GREAT       the engine's top move, there was a real alternative (not forced,
              not a recapture or a capture that simply wins material), and
              the second-best move (MultiPV 2, same
              search) scores at least GREAT_GAP expected points worse: every
              other move would have been a mistake or worse.
  MISS        a real chance was on the board — the opponent's previous move
              lost >= MISS_OPP_MIN EP, or the mover had a forced mate — and the
              played move gave it back (ep_loss >= miss_min_loss) without
              throwing the game away (mover keeps >= miss_min_ep_after EP).
              If the move is outright losing it stays a MISTAKE/BLUNDER.
  forced      only one legal move: always BEST, never Great/Brilliant.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import chess
import chess.engine

from app.services import accuracy, brilliant, material

CLASSES = (
    "BRILLIANT", "GREAT", "BEST", "EXCELLENT", "GOOD",
    "INACCURACY", "MISTAKE", "MISS", "BLUNDER",
)
METHOD = "ep-v4"  # v4: Brilliant needs a real (not indirectly defended) sacrifice


@dataclass(frozen=True)
class ClassifierConfig:
    # Expected-points bands (upper limits).
    excellent_max: float = 0.02
    good_max: float = 0.05
    inaccuracy_max: float = 0.10
    mistake_max: float = 0.20
    # GREAT: the runner-up must be this much worse (EP).
    great_gap: float = 0.10
    # BRILLIANT: every limit lives in the detector's own config.
    brilliant: brilliant.BrilliantConfig = brilliant.DEFAULT
    # MISS: what counts as an opportunity and as giving it back.
    miss_opp_min: float = 0.10
    miss_min_loss: float = 0.10
    miss_min_ep_after: float = 0.40


DEFAULT = ClassifierConfig()


# ------------------------------------------------------------------ EP model

def ep(white_score: chess.engine.Score, mover_is_white: bool, position_index: int) -> float:
    """Mover's expected points (0..1) for a White-POV engine score."""
    cp, mate = (None, white_score.mate()) if white_score.is_mate() else (white_score.score(), None)
    if mate == 0:
        # Checkmate on the board: python-chess gives MateGiven (White mated
        # Black) or Mate(-0) (White is mated); both have .mate() == 0.
        white_cp = accuracy.CP_CEILING if white_score == chess.engine.MateGiven else -accuracy.CP_CEILING
    else:
        white_cp = accuracy.white_cp(cp, mate, position_index)
    w = accuracy.win_percent(white_cp) / 100
    return w if mover_is_white else 1 - w


def band(ep_loss: float, cfg: ClassifierConfig = DEFAULT) -> str:
    if ep_loss <= cfg.excellent_max:
        return "EXCELLENT"
    if ep_loss <= cfg.good_max:
        return "GOOD"
    if ep_loss <= cfg.inaccuracy_max:
        return "INACCURACY"
    if ep_loss <= cfg.mistake_max:
        return "MISTAKE"
    return "BLUNDER"


# ------------------------------------------------------------------ material

PIECE_CP = material.PIECE_CP
see = material.see


def sacrificed_material(board: chess.Board, move: chess.Move) -> int:
    """Net non-pawn material (cp) the move offers (0 = no sacrifice)."""
    sac = brilliant.find_sacrifice(board, move)
    return sac.net_cp if sac is not None else 0


def is_recapture(board: chess.Board, move: chess.Move) -> bool:
    """The move takes back on the square where the opponent just captured."""
    if not board.move_stack:
        return False
    last = board.peek()
    prev = board.copy(stack=True)
    prev.pop()
    was_capture = prev.is_capture(last)
    return was_capture and board.is_capture(move) and move.to_square == last.to_square


def obvious_capture(board: chess.Board, move: chess.Move) -> bool:
    """A recapture, or a capture that simply wins material (static exchange
    > 0, e.g. taking a piece the opponent left hanging). The engine's top
    move, but not a "great" find: the alternatives are just worse captures."""
    if not board.is_capture(move):
        return False
    if is_recapture(board, move):
        return True
    captured = material.captured_value(board, move)
    after = board.copy(stack=False)
    after.push(move)
    return captured - see(after, move.to_square, after.turn) > 0


# ------------------------------------------------------------------ verdict

@dataclass
class MoveContext:
    board: chess.Board                     # position BEFORE the move (with move stack)
    played: chess.Move
    best_uci: str | None
    before: chess.engine.Score             # White-POV eval of the position before
    after: chess.engine.Score              # White-POV eval of the position after
    ply: int                               # 1 = White's first move
    second: chess.engine.Score | None = None   # White-POV runner-up (MultiPV 2)
    first_multipv: chess.engine.Score | None = None  # top line of the same MultiPV search
    opp_prev_ep_loss: float | None = None  # EP the opponent's previous move lost
    pv_after: list[chess.Move] | None = None  # engine line from the position after the move
    rating: int | None = None              # the mover's rating (Brilliant tiers)
    accept: brilliant.Acceptance | None = None  # Stockfish after the opponent takes the offer


@dataclass
class Verdict:
    classification: str
    ep_loss: float
    ep_before: float
    ep_after: float
    forced: bool = False
    is_best: bool = False                  # engine's move, or a checkmate
    sacrifice_cp: int = 0
    great_gap: float | None = None
    reasons: list[str] = field(default_factory=list)
    brilliant: brilliant.BrilliantResult | None = None  # set when the move offered material


def _gives_mate(board: chess.Board, move: chess.Move) -> bool:
    after = board.copy(stack=False)
    after.push(move)
    return after.is_checkmate()


def _mover_has_mate(score: chess.engine.Score, mover_is_white: bool) -> bool:
    m = score.mate() if score.is_mate() else None
    return m is not None and m != 0 and (m > 0) == mover_is_white


def classify(ctx: MoveContext, cfg: ClassifierConfig = DEFAULT) -> Verdict:
    mover_white = ctx.board.turn == chess.WHITE
    ep_before = ep(ctx.before, mover_white, ctx.ply - 1)
    ep_after = ep(ctx.after, mover_white, ctx.ply)
    mates = ctx.board.is_checkmate() is False and _gives_mate(ctx.board, ctx.played)
    # Checkmating is always the best move, whichever mate the engine listed first.
    is_best = mates or (ctx.best_uci is not None and ctx.played.uci() == ctx.best_uci)
    loss = 0.0 if is_best else max(0.0, ep_before - ep_after)
    v = Verdict("BEST", round(loss, 4), round(ep_before, 4), round(ep_after, 4), is_best=is_best)

    if ctx.board.legal_moves.count() == 1:
        v.forced = True
        v.reasons.append("only legal move")
        return v

    # BRILLIANT: its own contextual step, never from the loss bands alone.
    ep_if_accepted = None
    if ctx.accept is not None and ctx.accept.score is not None:
        ep_if_accepted = ep(ctx.accept.score, mover_white, ctx.ply + 1)
    check = brilliant.detect(
        ctx.board, ctx.played, is_best=is_best, ep_loss=loss, ep_before=ep_before,
        ep_after=ep_after, after_score=ctx.after, pv_after=ctx.pv_after,
        rating=ctx.rating, acceptance=ctx.accept, ep_if_accepted=ep_if_accepted,
        cfg=cfg.brilliant,
    )
    if check.sacrifice is not None:
        v.brilliant = check
        v.sacrifice_cp = check.sacrifice.net_cp
    if check.brilliant:
        v.classification = "BRILLIANT"
        v.reasons.append(check.summary)
        return v

    if is_best:
        if ctx.second is not None and not obvious_capture(ctx.board, ctx.played):
            top = ctx.first_multipv if ctx.first_multipv is not None else ctx.before
            gap = ep(top, mover_white, ctx.ply - 1) - ep(ctx.second, mover_white, ctx.ply - 1)
            v.great_gap = round(gap, 4)
            if gap >= cfg.great_gap:
                v.classification = "GREAT"
                v.reasons.append(f"only good move (next best -{gap:.2f} EP)")
        return v

    cls = band(loss, cfg)
    had_mate = _mover_has_mate(ctx.before, mover_white) and not _mover_has_mate(ctx.after, mover_white)
    opportunity = had_mate or (ctx.opp_prev_ep_loss is not None and ctx.opp_prev_ep_loss >= cfg.miss_opp_min)
    if opportunity and loss >= cfg.miss_min_loss and ep_after >= cfg.miss_min_ep_after:
        v.classification = "MISS"
        v.reasons.append("missed forced mate" if had_mate else "did not punish the opponent's error")
        return v
    v.classification = cls
    return v
