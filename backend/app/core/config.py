import os
from pathlib import Path

from dotenv import load_dotenv

# backend/.env holds machine-specific config (e.g. absolute STOCKFISH_PATH on
# Windows). Load it once at import; real environment variables always win
# (override=False) so hosted deploys that inject env vars are unaffected.
# NOTE: uvicorn --reload watches .py files only -- restart the process after
# editing .env for changes to take effect.
load_dotenv(Path(__file__).resolve().parents[2] / ".env", override=False)

JWT_SECRET = os.getenv("JWT_SECRET", "dev-only-change-me")
JWT_ALGORITHM = "HS256"
JWT_EXPIRE_DAYS = int(os.getenv("JWT_EXPIRE_DAYS", "7"))
DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./data.db")
# Hosts (e.g. Render) hand out "postgres://" or "postgresql://"; pin the
# psycopg 3 driver explicitly so the URL works on any SQLAlchemy 2.x.
for _prefix in ("postgres://", "postgresql://"):
    if DATABASE_URL.startswith(_prefix):
        DATABASE_URL = "postgresql+psycopg://" + DATABASE_URL[len(_prefix):]
        break
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:3000")
STOCKFISH_PATH = os.getenv("STOCKFISH_PATH", "stockfish").strip()
ANALYSIS_DEFAULT_DEPTH = int(os.getenv("ANALYSIS_DEFAULT_DEPTH", "15"))
ANALYSIS_MAX_DEPTH = 22
# Game Review engine settings (see services/engine.py). One thread + a hash
# cleared before every position = the same PGN always gives the same review.
ANALYSIS_THREADS = int(os.getenv("ANALYSIS_THREADS", "1"))
ANALYSIS_HASH_MB = int(os.getenv("ANALYSIS_HASH_MB", "64"))
# Moves whose verdict hinges on the search (expected-points drop >= this, or a
# forced mate appearing/disappearing) are re-searched at the verify depth.
ANALYSIS_VERIFY_DEPTH = int(os.getenv("ANALYSIS_VERIFY_DEPTH", "20"))
ANALYSIS_VERIFY_EP = float(os.getenv("ANALYSIS_VERIFY_EP", "0.05"))
# Deterministic per-search safety cap (nodes); 0 disables it.
ANALYSIS_MAX_NODES = int(os.getenv("ANALYSIS_MAX_NODES", "50000000"))

# Opening Explorer: optional Lichess API token for the Lichess / masters
# statistics panel (explorer.lichess.ovh requires one). Empty = that source is
# reported as unavailable; statistics from the user's own games still work.
LICHESS_API_TOKEN = os.getenv("LICHESS_API_TOKEN", "").strip()

# US-009 Option B: LLM grounded coaching (Stockfish facts -> LLM prose).
# Leave LLM_API_KEY empty to run without AI coaching; the app falls back to
# rules-v1 text and the coaching endpoint returns 503. Any OpenAI-compatible
# endpoint works via LLM_BASE_URL (OpenAI default; Gemini/OpenRouter OK).
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "openai-compatible")
LLM_API_KEY = os.getenv("LLM_API_KEY", "")
LLM_MODEL = os.getenv("LLM_MODEL", "gpt-4o-mini")
LLM_BASE_URL = os.getenv("LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/")
LLM_TIMEOUT_S = float(os.getenv("LLM_TIMEOUT_S", "20"))
LLM_MAX_TOKENS = int(os.getenv("LLM_MAX_TOKENS", "150"))
# Optional: sent as `reasoning_effort` for thinking models (Qwen/GPT-OSS/Gemini).
# e.g. "none" (Ollama Qwen, Groq Qwen), "low" (GPT-OSS, Gemini 3). Empty = not sent.
LLM_REASONING_EFFORT = os.getenv("LLM_REASONING_EFFORT", "").strip()
# OpenRouter only: comma-separated backup models, tried in order when LLM_MODEL
# errors (429 rate limit, downtime). Sent as the `models` array. Empty = off,
# so other OpenAI-compatible providers never see the unknown field.
LLM_FALLBACK_MODELS = [
    m.strip() for m in os.getenv("LLM_FALLBACK_MODELS", "").split(",") if m.strip()
]

# Password reset emails. Render's free tier blocks outbound SMTP (25/465/587),
# so production uses Brevo's HTTP API (free: 300 emails/day). SMTP works
# locally or on paid instances. With neither configured ("console"), emails
# are written to the server log instead of sent: development only.
MAIL_PROVIDER = os.getenv("MAIL_PROVIDER", "").strip().lower()  # brevo | smtp | console | "" (auto)
BREVO_API_KEY = os.getenv("BREVO_API_KEY", "").strip()
MAIL_FROM_EMAIL = os.getenv("MAIL_FROM_EMAIL", "").strip()
MAIL_FROM_NAME = os.getenv("MAIL_FROM_NAME", "ChessLens").strip()
SMTP_HOST = os.getenv("SMTP_HOST", "").strip()
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "").strip()
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "")
SMTP_STARTTLS = os.getenv("SMTP_STARTTLS", "true").lower() not in ("0", "false", "no")
PASSWORD_RESET_TTL_MIN = int(os.getenv("PASSWORD_RESET_TTL_MIN", "30"))
PASSWORD_RESET_MAX_PER_HOUR = int(os.getenv("PASSWORD_RESET_MAX_PER_HOUR", "3"))
