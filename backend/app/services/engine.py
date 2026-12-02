"""Stockfish analysis over a saved PGN (US-005).

Evals are White-POV. Mate scores use a large constant so any mate swing
(missed mate, got mated) counts as a blunder; delaying a forced mate counts
as a mistake.

Move classification (Game Review taxonomy, all grounded in engine output):
  BRILLIANT  played == best AND the move offers material (sacrifice) that
             the engine still endorses (mover eval >= -BRILLIANT_TOLERANCE).
  GREAT      played == best AND the gap to the second-best move (MultiPV 2)
             is >= GREAT_GAP cp: a critical resource / only-move find.
  BEST       played == engine's top choice.
  EXCELLENT  not best, mover cp loss < EXCELLENT_MAX.
  GOOD       loss < INACCURACY_MIN.
  INACCURACY / MISTAKE / BLUNDER  legacy loss thresholds (unchanged).
  MISS       had a forced mate or >= MISS_WIN_CP winning edge, lost it
             (no mate left, edge < MISS_KEEP_CP) with loss >= MISTAKE_MIN.
"""

from typing import Callable

import chess
import chess.engine
import chess.pgn

from app.core.config import ANALYSIS_MAX_DEPTH, STOCKFISH_PATH
from app.services import stockfish
from app.services.engine_slots import analysis_lock, slots

MATE_CP = 100_000
BLUNDER_MIN = 300
MISTAKE_MIN = 100
INACCURACY_MIN = 50
MATE_DELAY_AS_MISTAKE = 120
EXCELLENT_MAX = 20
GREAT_GAP = 100
MISS_WIN_CP = 200
MISS_KEEP_CP = 150
BRILLIANT_TOLERANCE = 30

PIECE_CP = {
    chess.PAWN: 100,
    chess.KNIGHT: 300,
    chess.BISHOP: 300,
    chess.ROOK: 500,
    chess.QUEEN: 900,
    chess.KING: 0,
}


def classify_loss(cp_loss: int) -> str | None:
    if cp_loss >= BLUNDER_MIN:
        return "BLUNDER"
    if cp_loss >= MISTAKE_MIN:
        return "MISTAKE"
    if cp_loss >= INACCURACY_MIN:
        return "INACCURACY"
    return None


def _mover_mate(score: chess.engine.Score, mover_is_white: bool) -> bool:
    """True when `score` (White-POV) is a forced mate FOR the mover (not mate given)."""
    m = score.mate() if score.is_mate() else None
    return m is not None and m != 0 and (m > 0) == mover_is_white


def _material(board: chess.Board, color: chess.Color) -> int:
    return sum(
        PIECE_CP[p.piece_type]
        for p in board.piece_map().values()
        if p.color == color
    )


def _is_sacrifice(
    board: chess.Board,
    move: chess.Move,
    after_white: chess.engine.Score,
    mover_is_white: bool,
) -> bool:
    """Best-move sacrifice detector: the move gives up material (net capture
    trade or a piece left en prise / attacked by a cheaper piece) while the
    engine's resulting eval still endorses it for the mover."""
    mover = chess.WHITE if mover_is_white else chess.BLACK
    piece = board.piece_at(move.from_square)
    if piece is None or piece.piece_type == chess.KING:
        return False
    after = board.copy()
    after.push(move)
    delta = _material(after, mover) - _material(board, mover)
    gives_material = delta < 0
    if not gives_material:
        opp = not mover
        attackers = after.attackers(opp, move.to_square)
        if attackers:
            defenders = after.attackers(mover, move.to_square)
            if not defenders:
                gives_material = True
            else:
                attacker_values = [
                    PIECE_CP[after.piece_at(a).piece_type]  # type: ignore[union-attr]
                    for a in attackers
                    if after.piece_at(a).piece_type != chess.KING  # type: ignore[union-attr]
                ]
                gives_material = bool(attacker_values) and min(attacker_values) < PIECE_CP[piece.piece_type]
    if not gives_material:
        return False
    return mover_value(after_white, mover_is_white) >= -BRILLIANT_TOLERANCE


def _missed_win(
    before_white: chess.engine.Score,
    after_white: chess.engine.Score,
    mover_is_white: bool,
    loss: int,
) -> bool:
    if loss < MISTAKE_MIN:
        return False
    had_win = _mover_mate(before_white, mover_is_white) or (
        not before_white.is_mate()
        and mover_value(before_white, mover_is_white) >= MISS_WIN_CP
    )
    if not had_win:
        return False
    keeps_win = _mover_mate(after_white, mover_is_white) or (
        not after_white.is_mate()
        and mover_value(after_white, mover_is_white) >= MISS_KEEP_CP
    )
    return not keeps_win


def classify_move(
    played_uci: str,
    best_uci: str | None,
    loss: int,
    before_white: chess.engine.Score,
    after_white: chess.engine.Score,
    mover_is_white: bool,
    second_white: chess.engine.Score | None,
    board_before: chess.Board,
) -> str:
    """Full Game Review classification for one played move (never None)."""
    if best_uci and played_uci == best_uci:
        try:
            move = chess.Move.from_uci(best_uci)
        except ValueError:
            move = None
        if move is not None and move in board_before.legal_moves:
            if _is_sacrifice(board_before, move, after_white, mover_is_white):
                return "BRILLIANT"
        if second_white is not None:
            gap = mover_value(before_white, mover_is_white) - mover_value(second_white, mover_is_white)
            if gap >= GREAT_GAP:
                return "GREAT"
        return "BEST"
    if loss >= BLUNDER_MIN:
        return "BLUNDER"
    if _missed_win(before_white, after_white, mover_is_white, loss):
        return "MISS"
    if loss >= MISTAKE_MIN:
        return "MISTAKE"
    if loss >= INACCURACY_MIN:
        return "INACCURACY"
    if loss >= EXCELLENT_MAX:
        return "GOOD"
    return "EXCELLENT"


def mover_value(white_score: chess.engine.Score, mover_is_white: bool) -> int:
    """Centipawn value from the mover's perspective (mates collapse to +/-MATE_CP)."""
    if white_score.is_mate():
        m = white_score.mate() or 0
        if m == 0:
            # Checkmate already on the board: python-chess reports MateGiven when
            # White delivered it and Mate(-0) when White is mated; both .mate() == 0.
            white_wins = white_score == chess.engine.MateGiven
        else:
            white_wins = m > 0
        return MATE_CP if white_wins == mover_is_white else -MATE_CP
    cp = white_score.score() or 0
    return cp if mover_is_white else -cp


def mover_loss(
    before_white: chess.engine.Score,
    after_white: chess.engine.Score,
    mover_is_white: bool,
) -> int:
    # Delaying a forced mate: flag as a mistake even though cp delta is ~0.
    if (
        before_white.is_mate()
        and after_white.is_mate()
        and ((before_white.mate() or 0) > 0) == mover_is_white
        and ((after_white.mate() or 0) > 0) == mover_is_white
    ):
        b, a = abs(before_white.mate() or 0), abs(after_white.mate() or 0)
        if a > b:
            return MATE_DELAY_AS_MISTAKE
    return mover_value(before_white, mover_is_white) - mover_value(after_white, mover_is_white)


def _split(score: chess.engine.Score) -> tuple[int | None, int | None]:
    if score.is_mate():
        return None, score.mate()
    return score.score(), None


def get_engine_version(engine_path: str = STOCKFISH_PATH) -> str | None:
    try:
        with slots.slot():
            engine = stockfish.popen_engine(engine_path)
            try:
                name = engine.id.get("name")
            finally:
                try:
                    engine.quit()
                except chess.engine.EngineError:
                    pass
        return str(name) if name else None
    except (OSError, RuntimeError, chess.engine.EngineError, stockfish.StockfishError):
        return None


def analyze_game(
    pgn: str,
    depth: int,
    user_color: str | None = None,
    engine_path: str = STOCKFISH_PATH,
    progress: Callable[[int, int], None] | None = None,
) -> dict:
    """Run Stockfish over the mainline. Returns {moves: [...], ...} (raises on failure).

    `progress(done, total)` is called before each position is evaluated so the
    API layer can stream "Analyzing move X of Y" to the review UI.
    """
    depth = max(1, min(ANALYSIS_MAX_DEPTH, depth))
    game = chess.pgn.read_game(__import__("io").StringIO(pgn))
    if game is None:
        raise ValueError("Could not parse PGN.")
    moves = list(game.mainline_moves())  # every move of the game is analyzed

    board = game.board()
    positions = [board.copy()]
    for m in moves:
        board.push(m)
        positions.append(board.copy())
    version, white_evals, second_evals, best_ucis, pvs = _evaluate_positions(positions, depth, engine_path, progress)

    out: list[dict] = []
    counts = {"BLUNDER": 0, "MISTAKE": 0, "INACCURACY": 0}
    for i, move in enumerate(moves):
        pos = positions[i]
        mover_is_white = pos.turn == chess.WHITE
        loss = mover_loss(white_evals[i], white_evals[i + 1], mover_is_white)
        cls = classify_move(
            move.uci(), best_ucis[i], loss,
            white_evals[i], white_evals[i + 1], mover_is_white,
            second_evals[i], pos,
        )
        if cls in counts:
            counts[cls] += 1
        probe = pos.copy()
        best_san = None
        if best_ucis[i]:
            try:
                best_san = probe.san(chess.Move.from_uci(best_ucis[i]))  # type: ignore[arg-type]
            except (ValueError, chess.InvalidMoveError):
                best_san = None
        e_before, m_before = _split(white_evals[i])
        e_after, m_after = _split(white_evals[i + 1])
        out.append(
            {
                "ply": i + 1,
                "played_san": pos.san(move),
                "played_uci": move.uci(),
                "best_san": best_san,
                "best_uci": best_ucis[i],
                "pv_sans": pvs[i],
                "eval_before_cp": e_before,
                "mate_before": m_before,
                "eval_after_cp": e_after,
                "mate_after": m_after,
                "cp_loss": loss,
                "classification": cls,
                "is_user_move": user_color in ("white", "black")
                and ((user_color == "white") == mover_is_white),
            }
        )
    return {"moves": out, "counts": counts, "engine_version": version, "depth": depth}


def _evaluate_positions(
    positions: list[chess.Board], depth: int, engine_path: str,
    progress: Callable[[int, int], None] | None = None,
) -> tuple[str, list[chess.engine.Score], list[chess.engine.Score | None], list[str | None], list[list[str]]]:
    """Evaluate every position with ONE Stockfish process, memory-safely.

    MultiPV=2 yields the runner-up score too, so "Great" (only-move finds)
    can be grounded in the real gap between the top two engine choices.

    Analyses queue on `analysis_lock` (one game at a time) and hold an engine
    slot (see engine_slots). Between positions, if an interactive caller is
    waiting, the engine is shut down and the slot handed over, then the
    analysis respawns and continues where it left off.
    """
    white_evals: list[chess.engine.Score] = []
    second_evals: list[chess.engine.Score | None] = []
    best_ucis: list[str | None] = []
    pvs: list[list[str]] = []
    with analysis_lock:
        slots.acquire(timeout=None)
        engine = None
        try:
            engine = stockfish.popen_engine(engine_path)
            version = str(engine.id.get("name") or "")
            for i, pos in enumerate(positions):
                if progress is not None:
                    progress(i, len(positions))
                if slots.contended():
                    engine.quit()
                    engine = None
                    slots.yield_to_waiters()
                    engine = stockfish.popen_engine(engine_path)
                infos = engine.analyse(pos, chess.engine.Limit(depth=depth), multipv=2)
                # python-chess returns a list for multipv>1; terminal positions
                # (mate/stalemate) come back as a single info with no PV.
                if isinstance(infos, dict):
                    infos = [infos]
                info = infos[0]
                white_evals.append(info["score"].pov(chess.WHITE))
                second_evals.append(
                    infos[1]["score"].pov(chess.WHITE) if len(infos) > 1 else None
                )
                pv = info.get("pv") or []
                best_ucis.append(pv[0].uci() if pv else None)
                pv_sans: list[str] = []
                pv_board = pos.copy()
                for pv_move in pv[:4]:
                    try:
                        pv_sans.append(pv_board.san(pv_move))
                        pv_board.push(pv_move)
                    except (ValueError, chess.InvalidMoveError):
                        break
                pvs.append(pv_sans)
        finally:
            if engine is not None:
                try:
                    engine.quit()
                except chess.engine.EngineError:
                    pass
            slots.release()
    return version, white_evals, second_evals, best_ucis, pvs
