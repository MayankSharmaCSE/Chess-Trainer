"""Stockfish Game Review over a saved PGN (US-005).

Pipeline (one Stockfish process for the whole game, see _Searcher):

  1. PRIMARY PASS  every position of the game is searched once, MultiPV = 1,
     at the base depth, with a cleared hash (UCI `ucinewgame`) before each
     search. One thread + cleared hash + fixed depth = the same PGN always
     produces the same numbers. Terminal positions (mate, stalemate,
     insufficient material) are scored from the rules, not searched.
     The eval AFTER move i is the eval BEFORE move i+1: one evaluation source
     per position, so the loss of a move never mixes two different searches of
     the same position.
  2. VERIFY PASS   depth is not trusted blindly: for every move that loses
     >= ANALYSIS_VERIFY_EP expected points, or where a forced mate appears or
     disappears, both positions are searched again at the verify depth and
     the deeper result replaces the shallow one.
  3. ONLY-MOVE PASS  where the played move is the engine's choice, a MultiPV 2
     search of the position measures the gap to the runner-up (used for
     GREAT). MultiPV is never used for the primary evaluations.

Evaluations are stored White-POV. All loss/verdict maths is done from the
MOVER's point of view in services/classification (expected points) and
services/accuracy (win%); cp_loss is reported on the same clamped scale
(+/-1000, a forced mate counts as 1000) so it is a meaningful number.
"""

from __future__ import annotations

import io
from dataclasses import dataclass, field
from typing import Callable

import chess
import chess.engine
import chess.pgn

from app.core.config import (
    ANALYSIS_HASH_MB,
    ANALYSIS_MAX_DEPTH,
    ANALYSIS_THREADS,
    ANALYSIS_MAX_NODES,
    ANALYSIS_VERIFY_DEPTH,
    ANALYSIS_VERIFY_EP,
    STOCKFISH_PATH,
)
from app.services import accuracy, brilliant, classification, phases, stockfish
from app.services.engine_slots import analysis_lock, slots

MATE_CP = 100_000  # legacy sentinel for mover_value() callers (equivalence, detailed)
PV_SAN_LEN = 8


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


def clamped_loss(before: chess.engine.Score, after: chess.engine.Score, ply: int) -> int:
    """Mover-POV centipawn loss on the clamped +/-1000 scale (>= 0)."""
    def wcp(s: chess.engine.Score, idx: int) -> int:
        if s.is_mate() and s.mate() == 0:
            return accuracy.CP_CEILING if s == chess.engine.MateGiven else -accuracy.CP_CEILING
        return accuracy.white_cp(None if s.is_mate() else s.score(), s.mate() if s.is_mate() else None, idx)

    b, a = wcp(before, ply - 1), wcp(after, ply)
    loss = (b - a) if ply % 2 == 1 else (a - b)
    return max(0, loss)


def _split(score: chess.engine.Score) -> tuple[int | None, int | None]:
    if score.is_mate():
        return None, score.mate()
    return score.score(), None


# ------------------------------------------------------------------ engine

@dataclass
class PosEval:
    score: chess.engine.Score          # White POV
    best_uci: str | None = None
    pv: list[chess.Move] = field(default_factory=list)
    depth: int | None = None           # depth actually reached (None = terminal)


@dataclass(frozen=True)
class EngineSettings:
    depth: int
    verify_depth: int
    threads: int = ANALYSIS_THREADS
    hash_mb: int = ANALYSIS_HASH_MB
    max_nodes: int = ANALYSIS_MAX_NODES

    def as_dict(self) -> dict:
        return {
            "depth": self.depth, "verify_depth": self.verify_depth,
            "threads": self.threads, "hash_mb": self.hash_mb, "multipv": 1,
            "max_nodes": self.max_nodes,
            "hash_cleared_per_position": True,
        }


def terminal_eval(board: chess.Board) -> PosEval | None:
    """Rules-based score for a finished position (no search needed)."""
    if board.is_checkmate():
        return PosEval(chess.engine.PovScore(chess.engine.Mate(-0), board.turn).white())
    if board.is_stalemate() or board.is_insufficient_material():
        return PosEval(chess.engine.Cp(0))
    return None


class _Searcher:
    """One configured Stockfish process, respawned if it dies or must yield
    its slot to an interactive caller. Same options every time."""

    def __init__(self, engine_path: str, settings: EngineSettings):
        self.engine_path = engine_path
        self.settings = settings
        self.engine: chess.engine.SimpleEngine | None = None
        self.version = ""

    def _open(self) -> chess.engine.SimpleEngine:
        eng = stockfish.popen_engine(self.engine_path)
        opts = {"Threads": self.settings.threads, "Hash": self.settings.hash_mb}
        # Full strength, never a handicapped/randomised engine.
        if "UCI_LimitStrength" in eng.options:
            opts["UCI_LimitStrength"] = False
        if "Skill Level" in eng.options:
            opts["Skill Level"] = eng.options["Skill Level"].max or 20
        eng.configure({k: v for k, v in opts.items() if k in eng.options})
        self.version = str(eng.id.get("name") or "")
        return eng

    def ensure(self) -> chess.engine.SimpleEngine:
        if self.engine is None:
            self.engine = self._open()
        return self.engine

    def close(self) -> None:
        if self.engine is not None:
            try:
                self.engine.quit()
            except (chess.engine.EngineError, chess.engine.EngineTerminatedError, OSError):
                pass
            self.engine = None

    def maybe_yield(self) -> None:
        if slots.contended():
            self.close()
            slots.yield_to_waiters()

    def search(self, board: chess.Board, depth: int, multipv: int = 1) -> list[dict]:
        """Fresh-hash search (game=object() makes python-chess send ucinewgame).

        The node cap is a deterministic safety net (a wall-clock limit would
        make results depend on machine load); retries once if the engine died.
        """
        limit = chess.engine.Limit(depth=depth, nodes=self.settings.max_nodes or None)
        for attempt in (1, 2):
            eng = self.ensure()
            try:
                infos = eng.analyse(
                    board, limit, multipv=multipv, game=object(), info=chess.engine.INFO_ALL,
                ) if multipv > 1 else [eng.analyse(
                    board, limit, game=object(), info=chess.engine.INFO_ALL,
                )]
                return infos if isinstance(infos, list) else [infos]
            except (chess.engine.EngineTerminatedError, chess.engine.EngineError):
                self.close()
                if attempt == 2:
                    raise
        return []  # pragma: no cover

    def evaluate(self, board: chess.Board, depth: int) -> PosEval:
        term = terminal_eval(board)
        if term is not None:
            return term
        info = self.search(board, depth)[0]
        pv = list(info.get("pv") or [])
        return PosEval(
            score=info["score"].pov(chess.WHITE),
            best_uci=pv[0].uci() if pv else None,
            pv=pv,
            depth=info.get("depth"),
        )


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


# ------------------------------------------------------------------ review

def parse_positions(pgn: str) -> tuple[list[chess.Move], list[chess.Board]]:
    game = chess.pgn.read_game(io.StringIO(pgn))
    if game is None:
        raise ValueError("Could not parse PGN.")
    if game.errors:
        raise ValueError(f"PGN has illegal or unreadable moves: {game.errors[0]}")
    moves = list(game.mainline_moves())
    board = game.board()
    positions = [board.copy()]
    for m in moves:
        board.push(m)
        positions.append(board.copy())
    return moves, positions


def _needs_verify(
    evals: list[PosEval], moves: list[chess.Move], i: int, positions: list[chess.Board] | None = None,
) -> bool:
    before, after = evals[i].score, evals[i + 1].score
    if before.is_mate() != after.is_mate():
        return True
    white = i % 2 == 0
    is_best = evals[i].best_uci == moves[i].uci()
    drop = classification.ep(before, white, i) - classification.ep(after, white, i + 1)
    # A big drop, or ANY real drop after the engine's own move (horizon effect).
    if drop >= ANALYSIS_VERIFY_EP or (is_best and drop >= classification.DEFAULT.good_max):
        return True
    # A material offer: Brilliant's soundness check deserves the deeper search.
    return brilliant.find_sacrifice(positions[i], moves[i]) is not None if positions else False


def build_review(
    moves: list[chess.Move],
    positions: list[chess.Board],
    evals: list[PosEval],
    multipv: dict[int, tuple[chess.engine.Score, chess.engine.Score | None]],
    user_color: str | None = None,
    cfg: classification.ClassifierConfig = classification.DEFAULT,
    ratings: tuple[int | None, int | None] = (None, None),
    accepts: dict[int, "brilliant.Acceptance"] | None = None,
) -> list[dict]:
    """Pure: per-move rows from position evaluations (no engine here).

    `multipv[i]` = (top, second) White-POV scores of the MultiPV 2 search of
    position i, when it was run. `ratings` = (white, black); the mover's
    rating picks the Brilliant detector's rating tier. `accepts[i]` = Stockfish's
    view after the opponent takes the material move i offered (when searched).
    """
    accepts = accepts or {}
    move_phase = phases.move_phases(positions)
    out: list[dict] = []
    prev_ep_loss: float | None = None
    for i, move in enumerate(moves):
        pos = positions[i]
        ply = i + 1
        mover_is_white = pos.turn == chess.WHITE
        top, second = multipv.get(i, (None, None))
        verdict = classification.classify(
            classification.MoveContext(
                board=pos, played=move, best_uci=evals[i].best_uci,
                before=evals[i].score, after=evals[i + 1].score, ply=ply,
                second=second, first_multipv=top, opp_prev_ep_loss=prev_ep_loss,
                pv_after=evals[i + 1].pv, rating=ratings[0] if mover_is_white else ratings[1],
                accept=accepts.get(i),
            ),
            cfg,
        )
        prev_ep_loss = verdict.ep_loss
        best_san = None
        if evals[i].best_uci:
            try:
                best_san = pos.san(chess.Move.from_uci(evals[i].best_uci))
            except (ValueError, AssertionError):
                best_san = None
        pv_sans: list[str] = []
        pv_board = pos.copy(stack=False)
        for pv_move in evals[i].pv[:PV_SAN_LEN]:
            if pv_move not in pv_board.legal_moves:
                break
            pv_sans.append(pv_board.san(pv_move))
            pv_board.push(pv_move)
        e_before, m_before = _split(evals[i].score)
        e_after, m_after = _split(evals[i + 1].score)
        out.append({
            "ply": ply,
            "played_san": pos.san(move),
            "played_uci": move.uci(),
            "best_san": best_san,
            "best_uci": evals[i].best_uci,
            "pv_sans": pv_sans,
            "eval_before_cp": e_before,
            "mate_before": m_before,
            "eval_after_cp": e_after,
            "mate_after": m_after,
            "cp_loss": 0 if verdict.is_best else clamped_loss(evals[i].score, evals[i + 1].score, ply),
            "ep_loss": verdict.ep_loss,
            "depth": evals[i].depth,
            "phase": move_phase[i],
            "classification": verdict.classification,
            "brilliant": verdict.brilliant.to_dict() if verdict.brilliant is not None else None,
            "is_user_move": user_color in ("white", "black")
            and ((user_color == "white") == mover_is_white),
        })
    return out


def analyze_game(
    pgn: str,
    depth: int,
    user_color: str | None = None,
    engine_path: str = STOCKFISH_PATH,
    progress: Callable[[int, int], None] | None = None,
    ratings: tuple[int | None, int | None] = (None, None),
) -> dict:
    """Run the full review over the mainline. Returns {moves: [...], ...} (raises on failure).

    `progress(done, total)` is called before each primary-pass position so the
    API layer can stream "Analyzing move X of Y" to the review UI.
    """
    depth = max(1, min(ANALYSIS_MAX_DEPTH, depth))
    settings = EngineSettings(depth=depth, verify_depth=max(depth, min(ANALYSIS_MAX_DEPTH, ANALYSIS_VERIFY_DEPTH)))
    moves, positions = parse_positions(pgn)
    evals, mpv, version, accepts = _run_engine(moves, positions, settings, engine_path, progress)
    rows = build_review(moves, positions, evals, mpv, user_color, ratings=ratings, accepts=accepts)
    counts = {"BLUNDER": 0, "MISTAKE": 0, "INACCURACY": 0, "MISS": 0}
    for r in rows:
        if r["classification"] in counts:
            counts[r["classification"]] += 1
    return {
        "moves": rows, "counts": counts, "engine_version": version, "depth": depth,
        "method": classification.METHOD, "settings": settings.as_dict(),
    }


def _run_engine(
    moves: list[chess.Move],
    positions: list[chess.Board],
    settings: EngineSettings,
    engine_path: str,
    progress: Callable[[int, int], None] | None,
) -> tuple[list[PosEval], dict, str, dict]:
    """All engine work for one game on ONE process (see module docstring).

    Analyses queue on `analysis_lock` (one game at a time) and hold an engine
    slot (see engine_slots). Between positions, if an interactive caller is
    waiting, the engine is shut down and the slot handed over, then the
    analysis respawns (same settings) and continues where it left off.
    """
    searcher = _Searcher(engine_path, settings)
    evals: list[PosEval] = []
    mpv: dict[int, tuple[chess.engine.Score, chess.engine.Score | None]] = {}
    accepts: dict[int, brilliant.Acceptance] = {}
    with analysis_lock:
        slots.acquire(timeout=None)
        try:
            # 1. primary pass
            for i, pos in enumerate(positions):
                if progress is not None:
                    progress(i, len(positions))
                searcher.maybe_yield()
                evals.append(searcher.evaluate(pos, settings.depth))
            # 2. verify pass (deeper search where the verdict depends on it)
            if settings.verify_depth > settings.depth:
                verified: set[int] = set()
                for i in range(len(moves)):
                    if not _needs_verify(evals, moves, i, positions):
                        continue
                    for j in (i, i + 1):
                        if j in verified or evals[j].depth is None:
                            continue
                        searcher.maybe_yield()
                        evals[j] = searcher.evaluate(positions[j], settings.verify_depth)
                        verified.add(j)
            # 3. only-move pass (MultiPV 2 where the engine's move was played)
            for i, move in enumerate(moves):
                pos = positions[i]
                if evals[i].best_uci != move.uci() or pos.legal_moves.count() < 2:
                    continue
                if classification.obvious_capture(pos, move):
                    continue
                white = pos.turn == chess.WHITE
                if classification.ep(evals[i].score, white, i) < classification.DEFAULT.great_gap:
                    continue  # nothing to lose: a runner-up cannot be 0.10 EP worse
                searcher.maybe_yield()
                infos = searcher.search(pos, evals[i].depth or settings.depth, multipv=2)
                if not infos or "score" not in infos[0]:
                    continue
                top = infos[0]["score"].pov(chess.WHITE)
                second = infos[1]["score"].pov(chess.WHITE) if len(infos) > 1 and "score" in infos[1] else None
                mpv[i] = (top, second)
            # 4. acceptance pass: for every material offer that could be Brilliant,
            #    search the position after the opponent TAKES it, so "is it
            #    sound if accepted?" and "does the material come straight back?"
            #    are answered by Stockfish, not guessed.
            near = max(t.near_best_ep for t in brilliant.DEFAULT.tiers)
            for i, move in enumerate(moves):
                pos = positions[i]
                sac = brilliant.find_sacrifice(pos, move)
                if sac is None:
                    continue
                white = pos.turn == chess.WHITE
                drop = classification.ep(evals[i].score, white, i) - classification.ep(evals[i + 1].score, white, i + 1)
                if evals[i].best_uci != move.uci() and drop > near:
                    continue  # cannot pass "engine quality": no need to search
                capture = brilliant.accepting_capture(pos, move, sac)
                if capture is None:
                    continue
                taken = pos.copy()
                taken.push(move)
                taken.push(capture)
                searcher.maybe_yield()
                pe = searcher.evaluate(taken, settings.verify_depth)
                accepts[i] = brilliant.Acceptance(capture, pe.score, pe.pv)
            if progress is not None:
                progress(len(positions) - 1, len(positions))
        finally:
            searcher.close()
            slots.release()
    return evals, mpv, searcher.version, accepts
