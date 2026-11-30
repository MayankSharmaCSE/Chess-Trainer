"""Centralized Stockfish binary resolution and startup (single source of truth).

Every component that spawns a UCI process (game analysis, bots, equivalence
checks, health probes) resolves the executable through this module so that
machine-specific locations live only in configuration -- STOCKFISH_PATH in
backend/.env (or a real environment variable), preferably an absolute path
on Windows -- and never in code.

Failure classes raised to callers:
- StockfishNotFoundError: no executable found at any configured location.
- StockfishStartError:    executable found but the process/handshake failed.
Both derive from StockfishError so callers can catch broadly or narrowly.
No fake evaluations are ever produced: if the engine is unavailable the
caller gets an exception and must surface it (see routes_analysis._process).
"""

import logging
import shutil
from pathlib import Path

import chess.engine

from app.core.config import STOCKFISH_PATH

logger = logging.getLogger(__name__)

# The analysis/explanation quality depends on features from this line onward.
MIN_VERSION_MAJOR = 16


class StockfishError(RuntimeError):
    """Base class: Stockfish is unavailable in some way."""


class StockfishNotFoundError(StockfishError):
    """The Stockfish executable could not be located."""


class StockfishStartError(StockfishError):
    """The executable exists but could not be started or handshaked."""


def resolve_binary(configured: str | None = None) -> str | None:
    """Absolute path to an existing Stockfish executable, or None.

    Checks, in order: the explicit argument, STOCKFISH_PATH from the
    environment/.env, and finally a bare "stockfish" on the system PATH.
    Path-like values are validated with pathlib; bare names via shutil.which.
    """
    for value in (configured, STOCKFISH_PATH, "stockfish"):
        if not value:
            continue
        candidate = value.strip()
        path = Path(candidate).expanduser()
        if path.is_file():
            return str(path.resolve())
        found = shutil.which(candidate)
        if found:
            return str(Path(found).resolve())
    return None


def resolve_or_raise(configured: str | None = None) -> str:
    """Like resolve_binary() but with an actionable error for the UI/logs."""
    found = resolve_binary(configured)
    if found is None:
        raise StockfishNotFoundError(
            "Stockfish binary not found (STOCKFISH_PATH="
            f"{STOCKFISH_PATH!r}). Install Stockfish {MIN_VERSION_MAJOR}+ and set "
            "STOCKFISH_PATH in backend/.env to the absolute path of the "
            "executable, then restart the backend."
        )
    return found


def version_major(name: str | None) -> int | None:
    """Major version from an engine name like 'Stockfish 19.1' -> 19, else None."""
    if not name:
        return None
    for token in name.replace(".", " ").split():
        if token.isdigit():
            return int(token)
    return None


def popen_engine(engine_path: str | None = None) -> chess.engine.SimpleEngine:
    """Start a validated UCI engine. The caller MUST call .quit() when done.

    Does not acquire an engine slot; callers keep their existing
    app.services.engine_slots discipline to avoid spawning extra processes.
    """
    binary = resolve_or_raise(engine_path)
    try:
        uci = chess.engine.SimpleEngine.popen_uci(binary)
    except (OSError, RuntimeError, chess.engine.EngineError) as e:
        raise StockfishStartError(
            f"Stockfish at '{binary}' could not be started: {e}. Check that the "
            "binary matches this Windows architecture (x86-64) and is not "
            "blocked by antivirus, then retry."
        ) from e
    major = version_major(uci.id.get("name"))
    if major is not None and major < MIN_VERSION_MAJOR:
        logger.warning(
            "Engine %r is older than Stockfish %d; analysis quality may degrade",
            uci.id.get("name"),
            MIN_VERSION_MAJOR,
        )
    return uci
