"""Import the opening dataset into the database.

Sources (all in app/data/openings):
  * ``*.tsv``      ECO classification from lichess-org/chess-openings (CC0):
                   columns eco, name, pgn. Any extra .tsv file with the same
                   columns is imported too, so new lines can be added later
                   without code changes.
  * ``theory.json`` hand-written explanations (families and named lines).
  * ``traps.json``  opening traps.
  * ``courses.json`` Opening Training courses (cards, style ratings, lessons).

The import is an idempotent upsert keyed by each line's UCI move sequence, so
re-running it after adding lines keeps existing ids (and the users'
repertoire rows that point at them). It is skipped entirely when the files'
hash matches the last import.

CLI: ``python -m app.services.openings.importer [--force]``
"""

from __future__ import annotations

import csv
import hashlib
import json
import logging
from dataclasses import dataclass, field
from pathlib import Path

import chess
from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session

from app.models.opening import (
    Opening,
    OpeningAnnotation,
    OpeningCourse,
    OpeningDatasetMeta,
    OpeningFamily,
    OpeningNode,
    OpeningTrap,
)
from app.services.openings.catalog import category_for, family_name, fold, slugify, variation_name

logger = logging.getLogger(__name__)

DATA_DIR = Path(__file__).resolve().parents[2] / "data" / "openings"
IMPORTER_VERSION = "2"
HASH_KEY = "dataset_hash"


@dataclass
class Line:
    eco: str
    name: str
    pgn: str
    ucis: list[str]
    sans: list[str]
    epds: list[str]  # epds[i] = position after i plies (epds[0] = start)
    family: str = ""
    aliases: list[str] = field(default_factory=list)


def epd_of(board: chess.Board) -> str:
    return board.epd()


def dataset_hash(data_dir: Path = DATA_DIR) -> str:
    h = hashlib.sha256(IMPORTER_VERSION.encode())
    for p in sorted(data_dir.glob("*.tsv")) + [data_dir / "theory.json", data_dir / "traps.json",
                                                    data_dir / "courses.json"]:
        if p.exists():
            h.update(p.name.encode())
            h.update(p.read_bytes())
    return h.hexdigest()


def _parse_pgn_moves(pgn: str, cache: dict | None = None) -> tuple[list[str], list[str], list[str]]:
    """SAN movetext -> (ucis, sans, epds). ``cache`` maps a SAN-token prefix to
    the parsed result and board there; lines share most of their first moves,
    so each line only parses its new tail (this is the import's hot path)."""
    tokens = tuple(t for t in pgn.split() if not (t.endswith(".") or t[0].isdigit()))
    cache = {} if cache is None else cache
    k = len(tokens)
    while k > 0 and tokens[:k] not in cache:
        k -= 1
    if k:
        ucis, sans, epds, board = cache[tokens[:k]]
        ucis, sans, epds, board = list(ucis), list(sans), list(epds), board.copy(stack=False)
    else:
        board = chess.Board()
        ucis, sans, epds = [], [], [epd_of(board)]
    for i in range(k, len(tokens)):
        move = board.parse_san(tokens[i])
        sans.append(board.san(move))
        ucis.append(move.uci())
        board.push(move)
        epds.append(epd_of(board))
        cache[tokens[: i + 1]] = (tuple(ucis), tuple(sans), tuple(epds), board.copy(stack=False))
    return ucis, sans, epds


def read_lines(data_dir: Path = DATA_DIR) -> list[Line]:
    lines: list[Line] = []
    seen: set[str] = set()
    prefix_cache: dict = {}
    for path in sorted(data_dir.glob("*.tsv")):
        with path.open(encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh, delimiter="\t"):
                eco, name, pgn = row["eco"].strip(), row["name"].strip(), row["pgn"].strip()
                try:
                    ucis, sans, epds = _parse_pgn_moves(pgn, prefix_cache)
                except ValueError as e:  # illegal / unparsable line: skip, never guess
                    logger.warning("Skipping invalid opening line %s %r: %s", eco, name, e)
                    continue
                key = " ".join(ucis)
                if not ucis or key in seen:
                    continue
                seen.add(key)
                lines.append(Line(eco=eco, name=name, pgn=pgn, ucis=ucis, sans=sans, epds=epds,
                                  family=family_name(name)))
    lines.sort(key=lambda ln: (len(ln.ucis), ln.ucis))
    return lines


def load_json(name: str, data_dir: Path = DATA_DIR) -> dict:
    p = data_dir / name
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def _ensure_nodes(db: Session, lines: list[Line]) -> dict[tuple[str, ...], int]:
    """Upsert the move trie; return {move prefix tuple: node id}."""
    ids: dict[tuple[str, ...], int] = {}
    root = db.execute(select(OpeningNode.id).where(OpeningNode.parent_id.is_(None))).scalar()
    if root is None:
        root = db.execute(
            insert(OpeningNode).values(parent_id=None, ply=0, san=None, uci=None, epd=epd_of(chess.Board()))
        ).inserted_primary_key[0]
    ids[()] = root

    # Every prefix of every line, with its SAN and position.
    prefixes: dict[tuple[str, ...], tuple[str, str]] = {}
    for ln in lines:
        for i in range(1, len(ln.ucis) + 1):
            key = tuple(ln.ucis[:i])
            if key not in prefixes:
                prefixes[key] = (ln.sans[i - 1], ln.epds[i])

    existing = {
        (pid, uci): nid
        for nid, pid, uci in db.execute(select(OpeningNode.id, OpeningNode.parent_id, OpeningNode.uci))
    }
    max_depth = max((len(k) for k in prefixes), default=0)
    for depth in range(1, max_depth + 1):
        level = [k for k in prefixes if len(k) == depth]
        new_rows = []
        for key in level:
            pid = ids[key[:-1]]
            nid = existing.get((pid, key[-1]))
            if nid is not None:
                ids[key] = nid
            else:
                san, epd = prefixes[key]
                new_rows.append({"parent_id": pid, "ply": depth, "san": san, "uci": key[-1], "epd": epd})
        if new_rows:
            db.execute(insert(OpeningNode), new_rows)
            parent_ids = {r["parent_id"] for r in new_rows}
            for nid, pid, uci in db.execute(
                select(OpeningNode.id, OpeningNode.parent_id, OpeningNode.uci).where(
                    OpeningNode.ply == depth, OpeningNode.parent_id.in_(parent_ids)
                )
            ):
                existing[(pid, uci)] = nid
            for key in level:
                if key not in ids:
                    ids[key] = existing[(ids[key[:-1]], key[-1])]

    # Drop nodes no line passes through any more (lines removed from the data).
    keep = set(ids.values())
    stale = [nid for nid in existing.values() if nid not in keep]
    for i in range(0, len(stale), 500):
        db.execute(delete(OpeningNode).where(OpeningNode.id.in_(stale[i:i + 500])))
    return ids


def import_dataset(db: Session, force: bool = False, data_dir: Path = DATA_DIR) -> dict:
    digest = dataset_hash(data_dir)
    meta = db.get(OpeningDatasetMeta, HASH_KEY)
    if meta is not None and meta.value == digest and not force:
        return {"skipped": True}

    lines = read_lines(data_dir)
    theory = load_json("theory.json", data_dir)
    fam_theory: dict = theory.get("families", {})
    line_theory: dict = theory.get("lines", {})
    traps_data = load_json("traps.json", data_dir).get("traps", [])

    # ---- families
    by_family: dict[str, list[Line]] = {}
    for ln in lines:
        by_family.setdefault(ln.family, []).append(ln)
    families = {f.name: f for f in db.execute(select(OpeningFamily)).scalars()}
    used_slugs = {f.slug for f in families.values()}
    for fname, flines in by_family.items():
        t = fam_theory.get(fname, {})
        row = families.get(fname)
        if row is None:
            slug = base = slugify(fname) or "opening"
            n = 2
            while slug in used_slugs:
                slug, n = f"{base}-{n}", n + 1
            used_slugs.add(slug)
            row = OpeningFamily(name=fname, slug=slug)
            db.add(row)
            families[fname] = row
        row.category = category_for(fname, flines[0].ucis)
        ecos = sorted(ln.eco for ln in flines)
        row.eco_min, row.eco_max = ecos[0], ecos[-1]
        row.line_count = len(flines)
        row.common = bool(t.get("common", False))
        row.difficulty = t.get("difficulty")
    for fname, row in list(families.items()):
        if fname not in by_family:
            db.delete(row)
            families.pop(fname)
    db.flush()

    # ---- move tree
    node_ids = _ensure_nodes(db, lines)

    # ---- named lines
    existing = {o.uci: o for o in db.execute(select(Opening)).scalars()}
    wanted: set[str] = set()
    for ln in lines:
        key = " ".join(ln.ucis)
        wanted.add(key)
        aliases = list(fam_theory.get(ln.family, {}).get("aliases", []))
        aliases += line_theory.get(ln.name, {}).get("aliases", [])
        san_text = " ".join(ln.sans)
        search = " | ".join([fold(ln.name), *(fold(a) for a in aliases), ln.eco.lower(), fold(san_text)])
        row = existing.get(key)
        if row is None:
            row = Opening(uci=key)
            db.add(row)
            existing[key] = row
        row.eco = ln.eco
        row.name = ln.name
        row.family_id = families[ln.family].id
        row.variation = variation_name(ln.name)
        row.pgn = ln.pgn
        row.ply_count = len(ln.ucis)
        row.node_id = node_ids[tuple(ln.ucis)]
        row.epd = ln.epds[-1]
        row.search_text = search
    for key, row in existing.items():
        if key not in wanted:
            db.delete(row)
    db.flush()

    # ---- annotations (replaced wholesale: they are reference data)
    db.execute(delete(OpeningAnnotation))
    for fname, content in fam_theory.items():
        fam = families.get(fname)
        if fam is None:
            logger.warning("theory.json family %r is not in the dataset", fname)
            continue
        db.add(OpeningAnnotation(key=f"family:{fname}", family_id=fam.id, content=content))
    names = {ln.name for ln in lines}
    for lname, content in line_theory.items():
        if lname not in names:
            logger.warning("theory.json line %r is not in the dataset", lname)
            continue
        db.add(OpeningAnnotation(key=f"line:{lname}", opening_name=lname, content=content))

    # ---- traps: link each to the deepest named line its moves reach
    epd_to_line: dict[str, str] = {}
    for ln in lines:  # sorted by length, so deeper lines overwrite shallower ones
        epd_to_line[ln.epds[-1]] = " ".join(ln.ucis)
    db.execute(delete(OpeningTrap))
    for pos, t in enumerate(traps_data):
        board = chess.Board(t["start_fen"])
        linked = None
        for san in t["moves"][: t["mistake_ply"]]:
            board.push_san(san)
            linked = epd_to_line.get(epd_of(board), linked)
        db.add(OpeningTrap(
            id=t["id"], name=t["name"], opening_label=t["opening"],
            opening_id=existing[linked].id if linked else None,
            winner=t["winner"], start_fen=t["start_fen"], moves=t["moves"],
            mistake_ply=t["mistake_ply"], explanation=t["explanation"], idea=t["idea"],
            mistake=t["mistake"], correct_response=t["correct_response"], position=pos,
        ))

    n_courses = _import_courses(db, load_json("courses.json", data_dir).get("courses", []), existing)

    if meta is None:
        db.add(OpeningDatasetMeta(key=HASH_KEY, value=digest))
    else:
        meta.value = digest
    db.commit()

    from app.services.openings import index as opening_index

    opening_index.invalidate()
    result = {
        "skipped": False,
        "families": len(by_family),
        "lines": len(lines),
        "nodes": len(node_ids),
        "annotations": len(fam_theory) + len(line_theory),
        "traps": len(traps_data),
        "courses": n_courses,
    }
    logger.info("Opening dataset imported: %s", result)
    return result


def _import_courses(db: Session, courses: list[dict], lines_by_uci: dict[str, Opening]) -> int:
    """Upsert Opening Training courses by slug (user progress keeps pointing at
    the same row). A course whose root moves are illegal is skipped; lesson
    content is validated by tests/test_opening_courses.py."""
    rows = {c.slug: c for c in db.execute(select(OpeningCourse)).scalars()}
    wanted: set[str] = set()
    for pos, c in enumerate(courses):
        board = chess.Board()
        try:
            ucis = []
            for san in c["moves"].split():
                move = board.parse_san(san)
                ucis.append(move.uci())
                board.push(move)
        except ValueError as e:
            logger.warning("Skipping course %r: illegal root moves (%s)", c.get("slug"), e)
            continue
        # The named dataset line for the root position: same moves, else the
        # same position by another move order (transposition), else the
        # deepest named line along the root moves.
        opening = lines_by_uci.get(" ".join(ucis))
        if opening is None:
            same_pos = [o for o in lines_by_uci.values() if o.epd == epd_of(board)]
            opening = min(same_pos, key=lambda o: o.ply_count, default=None)
        for i in range(len(ucis) - 1, 0, -1):
            if opening is not None:
                break
            opening = lines_by_uci.get(" ".join(ucis[:i]))
        row = rows.get(c["slug"])
        if row is None:
            row = OpeningCourse(slug=c["slug"])
            db.add(row)
            rows[c["slug"]] = row
        wanted.add(c["slug"])
        row.name = c["name"]
        row.side = c["side"]
        row.root_uci = " ".join(ucis)
        row.opening_id = opening.id if opening is not None else None
        row.description = c["description"]
        row.pitch = c.get("pitch")
        row.difficulty = c["difficulty"]
        row.tags = list(c.get("tags", []))
        row.style = dict(c["style"])
        row.lessons = list(c.get("lessons", []))
        row.position = pos
    for slug, row in rows.items():
        if slug not in wanted:
            db.delete(row)
    db.flush()
    from app.services.openings import courses as course_svc

    course_svc.invalidate()
    return len(wanted)


if __name__ == "__main__":  # pragma: no cover - manual tool
    import sys

    from app.db.base import SessionLocal, init_db

    init_db()
    with SessionLocal() as session:
        print(import_dataset(session, force="--force" in sys.argv))
