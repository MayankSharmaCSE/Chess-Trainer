"""SQLAlchemy engine/session/Base. SQLite by default, Postgres via DATABASE_URL."""

import logging

from sqlalchemy import Engine, create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.core.config import DATABASE_URL


logger = logging.getLogger(__name__)


class Base(DeclarativeBase):
    pass


connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
# pre_ping: hosted Postgres drops idle connections; reconnect instead of 500ing.
engine = create_engine(DATABASE_URL, connect_args=connect_args, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# Nullable columns added after a table first shipped. create_all() never
# alters existing tables, and data.db is gitignored, so every existing dev DB
# would otherwise 500 with "no such column". Additive + idempotent only.
ADDITIVE_COLUMNS: dict[str, list[str]] = {
    "game_analyses": [
        "version",
        "progress_stage",
        "progress_ply",
        "total_plies",
        "method",
        "engine_settings",
    ],
    "move_analyses": [
        "ep_loss",
        "depth",
        "phase",
        "brilliant",
    ],
    "move_explanations": [
        "context_hash",
        "prompt_version",
        "coach",
    ],
    "training_drills": [
        "acceptable_ucis",
        "coaching_hint",
        "coaching_hint_source",
        "coaching_reveal",
        "coaching_reveal_source",
    ],
    "endgame_attempts": [
        "session_id",
    ],
    "users": [
        "password_changed_at",
        "session_version",
        "avatar_data",
    ],
    "opening_courses": [
        "pitch",
    ],
    "password_reset_tokens": [
        "sent_at",
    ],
    "position_analyses": [
        "coaching",
    ],
}


def add_missing_columns(bind: Engine | None = None) -> list[str]:
    """ALTER TABLE ... ADD COLUMN for any ADDITIVE_COLUMNS the DB lacks."""
    bind = bind or engine
    insp = inspect(bind)
    added: list[str] = []
    for table, names in ADDITIVE_COLUMNS.items():
        if not insp.has_table(table):
            continue  # create_all() builds it with every column
        have = {c["name"] for c in insp.get_columns(table)}
        model_table = Base.metadata.tables[table]
        with bind.begin() as conn:
            for name in names:
                if name in have:
                    continue
                col = model_table.c[name]
                ddl_type = col.type.compile(dialect=bind.dialect)
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl_type}"))
                added.append(f"{table}.{name}")
    return added


ONE_ACCOUNT_PER_PLATFORM_INDEX = "uq_connected_accounts_user_platform"


def enforce_one_account_per_platform(bind: Engine | None = None) -> list[dict]:
    """Migration (idempotent): at most ONE connected account per user per platform.

    Older databases allowed one user several accounts on the same platform.
    For each (user_id, platform) with more than one row, the most recently
    connected account is kept; the others are disconnected exactly like the
    Disconnect button does it (their games stay in the user's library, with
    account_id cleared). Then UNIQUE(user_id, platform) is added as a unique
    index, which works on SQLite and Postgres. The same external username
    may still be connected by any number of different users.
    Returns the rows that were disconnected.
    """
    bind = bind or engine
    if not inspect(bind).has_table("connected_accounts"):
        return []
    removed: list[dict] = []
    with bind.begin() as conn:
        dupes = conn.execute(text(
            "SELECT user_id, platform FROM connected_accounts "
            "GROUP BY user_id, platform HAVING COUNT(*) > 1"
        )).all()
        for user_id, platform in dupes:
            rows = conn.execute(text(
                "SELECT id, platform_username FROM connected_accounts "
                "WHERE user_id = :u AND platform = :p ORDER BY created_at DESC, id DESC"
            ), {"u": user_id, "p": platform}).all()
            for acct_id, name in rows[1:]:
                conn.execute(text("UPDATE games SET account_id = NULL WHERE account_id = :a"), {"a": acct_id})
                conn.execute(text("DELETE FROM connected_accounts WHERE id = :a"), {"a": acct_id})
                removed.append({"user_id": user_id, "platform": platform, "username": name,
                                "kept": rows[0][1]})
        conn.execute(text(
            f"CREATE UNIQUE INDEX IF NOT EXISTS {ONE_ACCOUNT_PER_PLATFORM_INDEX} "
            "ON connected_accounts (user_id, platform)"
        ))
    for r in removed:
        logger.warning(
            "One account per platform: user %s kept %s account %r, disconnected %r (games kept).",
            r["user_id"], r["platform"], r["kept"], r["username"],
        )
    return removed


def init_db() -> None:
    # Import models so tables are registered before create_all.
    from app.models import account, analysis, bot, endgame, game, opening, training, user  # noqa: F401

    Base.metadata.create_all(bind=engine)
    add_missing_columns(engine)
    enforce_one_account_per_platform(engine)

    from app.models.bot import Bot, DEFAULT_BOTS

    with SessionLocal() as db:
        for b_data in DEFAULT_BOTS:
            existing = db.get(Bot, b_data["id"])
            if existing is None:
                db.add(Bot(**b_data))
            else:
                for k, v in b_data.items():
                    setattr(existing, k, v)
        db.commit()

    # Opening Explorer reference data: imported from app/data/openings, skipped
    # when the files are unchanged since the last import (hash check).
    from app.services.openings.importer import import_dataset

    with SessionLocal() as db:
        import_dataset(db)

    # One-time-style data repair (idempotent): re-attach games whose account
    # link is NULL or points at a deleted account row, when a live connected
    # account's username appears as a player. Heals DBs affected by the old
    # disconnect behaviour without deleting or moving any live-linked game.
    from app.models.account import ConnectedAccount
    from app.models.game import Game
    from app.services.store import relink_orphan_games

    with SessionLocal() as db:
        for acct in db.query(ConnectedAccount).order_by(ConnectedAccount.created_at).all():
            relink_orphan_games(db, acct.user_id, acct)
            acct.game_count = (
                db.query(Game)
                .filter(Game.user_id == acct.user_id, Game.account_id == acct.id)
                .count()
            )
        db.commit()
