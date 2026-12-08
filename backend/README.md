# ChessLens backend (FastAPI)
# PRD stack: FastAPI + Python + PostgreSQL + Redis + Stockfish 16
# This folder starts with auth only (US: login/signup). More routers to follow.

## Quickstart (dev, SQLite)

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload --port 8000 --env-file .env
```

`--env-file .env` matters: `app/core/config.py` only reads `os.getenv`, so without it
`.env` (JWT_SECRET, LLM_*) is ignored and defaults are used.

Health:
- `GET /healthz`: liveness only (Render health check), `{"ok": true}`.
- `GET /api/health`: database, Stockfish, AI-coaching config. 200 ok / 503 degraded.
- `GET /api/health/ai` (logged in): one live LLM call with the coaching settings;
  shows latency, `model_used`, or the provider error. In the browser: `/api/bff/health/ai`.
Docs: `http://localhost:8000/docs`

## Auth contract (frozen for frontend)

- `POST /api/auth/signup {username, email, password}` -> `201 {access_token, token_type, user}`
- `POST /api/auth/login {identifier, password}` -> `200 {access_token, token_type, user}` (`identifier` = email or username)
- `GET /api/auth/me` (header `Authorization: Bearer <token>`) -> `200 {id, username, email, created_at}`
- `POST /api/auth/logout` -> `200 {ok: true}` (stateless; client discards token)

## Env

See `.env.example`. `DATABASE_URL` defaults to SQLite `./data.db`.
For Postgres: `DATABASE_URL=postgresql://user:pass@localhost:5432/chesslens`
(`psycopg[binary]` is in requirements; `postgres://` URLs are normalized).

## AI coaching (optional, US-009 Option B)

Set `LLM_API_KEY` (and optionally `LLM_MODEL`, `LLM_BASE_URL`) in `.env`, then restart.
Any OpenAI-compatible Chat Completions endpoint works (OpenAI default; Gemini/OpenRouter
via `LLM_BASE_URL`). Without a key the app runs normally and
`POST /api/training/drills/{id}/coaching` returns `503 {"detail": "AI coaching not configured"}`.

- `{"level": "hint"}`: spoiler-free (best move never sent to the provider; replies naming it are discarded).
- `{"level": "reveal"}`: Stockfish's best move + line are sent and the LLM explains them. The UI's
  "Need a hint?" button shows the best move first, then this explanation (works before solving).
- Response: `{level, text, source}` with `source` = `llm` or `rules-v1` (timeout / failed validation fallback).
- OpenRouter: set `LLM_FALLBACK_MODELS` (comma-separated) to fail over on 429/downtime.
- Cached per drill + level in `training_drills`; `init_db()` adds the coaching columns to older `data.db` files.

## Game Review analysis

- **Engine** (`app/services/engine.py`): one Stockfish process per game, 1 thread, fixed hash,
  hash cleared before every position, MultiPV 1 for every evaluation → the same PGN always
  gives the same review. Moves whose verdict depends on the search (expected-points drop
  ≥ `ANALYSIS_VERIFY_EP`, or a mate appearing/disappearing) are re-searched at
  `ANALYSIS_VERIFY_DEPTH`. A separate MultiPV 2 search, only where the engine's move was
  played, measures the "only move" gap for Great.
- **Classification** (`app/services/classification.py`): expected points lost from the mover's
  view, with the bands Chess.com publishes (Excellent ≤ 0.02, Good ≤ 0.05, Inaccuracy ≤ 0.10,
  Mistake ≤ 0.20, Blunder > 0.20); Great / Miss are contextual. All limits live in
  `ClassifierConfig`.
- **Brilliant** (`app/services/brilliant.py`): a separate detector, never the loss bands. A move
  is Brilliant only if all of these hold: it leaves material the opponent can win at once (static
  exchange, net of what it captured; trades, recaptures and free captures offer nothing); the
  opponent has a legal capture of it; the piece was not already lost (attacked with no safe
  square); it is a REAL sacrifice: after the opponent takes it and the player replies (Stockfish's
  reply, searched at `ANALYSIS_VERIFY_DEPTH` from the position after the capture), the player is
  still at least `min_deficit_cp` down; a piece whose capture loses the material straight back
  (e.g. ...Qxb4 leaving Bf6, met by Qxf6 Qxa3) is indirectly defended, not sacrificed; the
  position is still sound in that searched capture line; the net offer is ≥ 200 cp (pawn offers only with `allow_pawn_sacrifice`); it is the
  engine's move or within `near_best_ep`; the mover keeps ≥ `min_ep_after` after it (the
  engine's eval already covers the opponent accepting); and the mover had ≤ `max_ep_before`
  before it (a forced mate counts as completely winning). The mover's rating picks a tier
  (`new` < 1000, `club` < 2000, `strong`; no rating → `club`); newer players get looser limits.
  These tiers are this project's own: Chess.com's thresholds are not public. Every move that
  offers material stores the full checklist (`brilliant` on each move) with a one-line summary
  and the replayed engine line (accepted or declined, material regained, positional, mate).
  Sacrifice moves are always re-searched at `ANALYSIS_VERIFY_DEPTH`.
- **Accuracy** (`app/services/accuracy.py`): the published Lichess win% model; mirrored in
  `frontend/lib/review.ts`. Chess.com's CAPS2 accuracy is not public, so numbers can differ.
- **Phases** (`app/services/phases.py`): from the board (Lichess Divider rules), stored per move.
- Settings (`.env`): `ANALYSIS_DEFAULT_DEPTH` (15), `ANALYSIS_VERIFY_DEPTH` (20),
  `ANALYSIS_VERIFY_EP` (0.05), `ANALYSIS_THREADS` (1), `ANALYSIS_HASH_MB` (64),
  `ANALYSIS_MAX_NODES` (50,000,000; deterministic per-search cap).
- Same-game comparison against another site's review:

  ```bash
  python -m app.tools.review_compare --pgn game.pgn --ref chesscom.json --out report.md
  python -m app.tools.review_compare --game-id 413 --stored
  ```

  `chesscom.json`: `{"accuracy": {"white": 79.7, "black": 83.6}, "counts": {"white": {...}},
  "moves": {"23": "BLUNDER"}}` (all keys optional; `moves` maps ply → class).

## Tests

```bash
pytest -q
```
