"""In-memory index over the imported opening tree.

Built lazily from the database on first use and rebuilt after an import
(``invalidate``). Position lookups use EPD keys, so transpositions — the same
position reached by a different move order — are recognised.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass, field

import chess

from app.db.base import SessionLocal
from app.models.opening import Opening, OpeningAnnotation, OpeningFamily, OpeningNode
from app.services.openings.catalog import CATEGORY_LABELS

START_EPD = chess.Board().epd()


@dataclass
class Node:
    id: int
    parent: int | None
    ply: int
    san: str | None
    uci: str | None
    epd: str
    children: list[int] = field(default_factory=list)
    lines_below: int = 0  # named lines in this subtree, this node included


@dataclass
class Line:
    id: int
    eco: str
    name: str
    family_id: int
    variation: str | None
    ucis: list[str]
    sans: list[str]
    node_id: int
    epd: str
    search: str = ""

    @property
    def ply(self) -> int:
        return len(self.ucis)


@dataclass
class Family:
    id: int
    name: str
    slug: str
    category: str
    eco_min: str
    eco_max: str
    line_count: int
    common: bool
    difficulty: str | None


class OpeningIndex:
    def __init__(self) -> None:
        self.nodes: dict[int, Node] = {}
        self.root: int | None = None
        self.epd_nodes: dict[str, list[int]] = {}
        self.lines: dict[int, Line] = {}
        self.node_line: dict[int, int] = {}
        self.epd_lines: dict[str, list[int]] = {}
        self.families: dict[int, Family] = {}
        self.family_by_slug: dict[str, int] = {}
        self.named_parent: dict[int, int | None] = {}
        self.named_children: dict[int, list[int]] = {}
        self.family_theory: dict[int, dict] = {}
        self.line_theory: dict[str, dict] = {}

    # ------------------------------------------------------------------ build
    @classmethod
    def load(cls) -> "OpeningIndex":
        idx = cls()
        with SessionLocal() as db:
            for n in db.query(OpeningNode).all():
                idx.nodes[n.id] = Node(n.id, n.parent_id, n.ply, n.san, n.uci, n.epd)
            for f in db.query(OpeningFamily).all():
                idx.families[f.id] = Family(f.id, f.name, f.slug, f.category, f.eco_min, f.eco_max,
                                            f.line_count, f.common, f.difficulty)
                idx.family_by_slug[f.slug] = f.id
            for o in db.query(Opening).all():
                idx.lines[o.id] = Line(o.id, o.eco, o.name, o.family_id, o.variation, [], [], o.node_id, o.epd,
                                       o.search_text)
            for a in db.query(OpeningAnnotation).all():
                if a.family_id is not None:
                    idx.family_theory[a.family_id] = a.content
                elif a.opening_name:
                    idx.line_theory[a.opening_name] = a.content
        idx._link()
        return idx

    def _link(self) -> None:
        for n in self.nodes.values():
            if n.parent is None:
                self.root = n.id
            else:
                self.nodes[n.parent].children.append(n.id)
            self.epd_nodes.setdefault(n.epd, []).append(n.id)
        for line in self.lines.values():
            self.node_line[line.node_id] = line.id
            # Rebuild the move list by walking up the tree.
            path, nid = [], line.node_id
            while nid is not None and self.nodes[nid].parent is not None:
                path.append(self.nodes[nid])
                nid = self.nodes[nid].parent
            path.reverse()
            line.ucis = [p.uci for p in path]
            line.sans = [p.san for p in path]
        for line in sorted(self.lines.values(), key=lambda ln: ln.ply):
            self.epd_lines.setdefault(line.epd, []).append(line.id)
        # Subtree line counts (children before parents: deepest ply first).
        for n in sorted(self.nodes.values(), key=lambda x: -x.ply):
            n.lines_below += 1 if n.id in self.node_line else 0
            if n.parent is not None:
                self.nodes[n.parent].lines_below += n.lines_below
        for n in self.nodes.values():
            n.children.sort(key=lambda c: -self.nodes[c].lines_below)
        # Nearest named ancestor of every named line.
        for line in self.lines.values():
            nid = self.nodes[line.node_id].parent
            parent = None
            while nid is not None:
                if nid in self.node_line:
                    parent = self.node_line[nid]
                    break
                nid = self.nodes[nid].parent
            self.named_parent[line.id] = parent
            if parent is not None:
                self.named_children.setdefault(parent, []).append(line.id)
        for kids in self.named_children.values():
            kids.sort(key=lambda i: (-self.nodes[self.lines[i].node_id].lines_below, self.lines[i].ply))

    # ---------------------------------------------------------------- queries
    def line_at_epd(self, epd: str, prefer_node: int | None = None) -> Line | None:
        if prefer_node is not None and prefer_node in self.node_line:
            return self.lines[self.node_line[prefer_node]]
        ids = self.epd_lines.get(epd)
        return self.lines[ids[0]] if ids else None

    def nearest_named(self, epd: str, prefer_node: int | None = None) -> Line | None:
        """Name of a book position: its own name, else the nearest named
        ancestor in the tree. With transpositions, the most specific (deepest)
        ancestor over all move orders reaching the position wins."""
        named = self.line_at_epd(epd, prefer_node)
        if named is not None:
            return named
        starts = [prefer_node] if prefer_node is not None else self.epd_nodes.get(epd, [])
        best: Line | None = None
        for start in starts:
            nid = self.nodes[start].parent
            while nid is not None:
                if nid in self.node_line:
                    cand = self.lines[self.node_line[nid]]
                    if best is None or cand.ply > best.ply:
                        best = cand
                    break
                nid = self.nodes[nid].parent
        return best

    def continuations(self, epd: str) -> list[dict]:
        """Book moves from a position, merged across transpositions."""
        merged: dict[str, dict] = {}
        for nid in self.epd_nodes.get(epd, []):
            for cid in self.nodes[nid].children:
                c = self.nodes[cid]
                entry = merged.get(c.uci)
                if entry is None:
                    named = self.line_at_epd(c.epd, prefer_node=cid)
                    merged[c.uci] = {
                        "uci": c.uci, "san": c.san, "epd": c.epd, "lines": c.lines_below,
                        "opening": named,
                    }
                else:
                    entry["lines"] += c.lines_below
        return sorted(merged.values(), key=lambda e: -e["lines"])

    def in_book(self, epd: str) -> bool:
        return epd in self.epd_nodes

    def identify(self, ucis: list[str], max_plies: int = 60) -> dict:
        """Name the opening of a move sequence and find where it left the book.

        The deepest named position wins, so lines sharing first moves resolve to
        the most specific name reached. Returns deviation=None if every move
        stayed inside the opening tree.
        """
        board = chess.Board()
        node: int | None = self.root
        best: tuple[Line, int] | None = None
        book_ply = 0
        deviation = None
        sans: list[str] = []
        for i, uci in enumerate(ucis[:max_plies]):
            try:
                move = chess.Move.from_uci(uci)
            except ValueError:
                break
            if move not in board.legal_moves:
                break
            sans.append(board.san(move))
            before_epd = board.epd()
            board.push(move)
            epd = board.epd()
            # Follow the exact path while it exists (exact names beat transpositions).
            if node is not None:
                node = next((c for c in self.nodes[node].children if self.nodes[c].uci == uci), None)
            if self.in_book(epd):
                if deviation is None:
                    book_ply = i + 1
                named = self.line_at_epd(epd, prefer_node=node)
                if named is None:
                    # Unnamed book position: name it by the most specific named
                    # ancestor over every move order reaching it, when that is
                    # at least as specific as the name the game already has.
                    cand = self.nearest_named(epd)
                    if cand is not None and (best is None or cand.ply >= best[0].ply):
                        named = cand
                if named is not None and (best is None or named.id != best[0].id):
                    best = (named, i + 1)
            elif deviation is None:
                deviation = {
                    "ply": i + 1,
                    "uci": uci,
                    "san": sans[-1],
                    "color": "white" if i % 2 == 0 else "black",
                    "book_moves": self.continuations(before_epd),
                }
        return {
            "line": best[0] if best else None,
            "matched_ply": best[1] if best else 0,
            "book_ply": book_ply,
            "total_plies": len(sans),
            "sans": sans,
            "deviation": deviation,
        }

    def theory_for(self, line: Line) -> tuple[dict | None, str | None]:
        """The most specific hand-written theory for a line: its own, the
        nearest named ancestor's, then the family's."""
        cur: int | None = line.id
        while cur is not None:
            t = self.line_theory.get(self.lines[cur].name)
            if t:
                return t, self.lines[cur].name
            cur = self.named_parent.get(cur)
        fam = self.families.get(line.family_id)
        t = self.family_theory.get(line.family_id)
        return (t, fam.name) if t and fam else (None, None)

    def move_notes(self, line: Line) -> dict[int, str]:
        """Hand-written move comments that apply to this line, keyed by ply.

        A note is keyed by the SAN sequence up to the commented move, and is
        used only when this line actually starts with that sequence.
        """
        notes: dict[int, str] = {}
        chain: list[Line] = []
        cur: int | None = line.id
        while cur is not None:
            chain.append(self.lines[cur])
            cur = self.named_parent.get(cur)
        sources = [self.family_theory.get(line.family_id) or {}]
        sources += [self.line_theory.get(c.name) or {} for c in reversed(chain)]
        for src in sources:
            for seq, text in (src.get("notes") or {}).items():
                sans = seq.split()
                if sans and line.sans[: len(sans)] == sans:
                    notes[len(sans)] = text
        return notes

    def category_label(self, key: str) -> str:
        return CATEGORY_LABELS.get(key, key)


_lock = threading.Lock()
_index: OpeningIndex | None = None


def get_index() -> OpeningIndex:
    global _index
    if _index is None:
        with _lock:
            if _index is None:
                _index = OpeningIndex.load()
    return _index


def invalidate() -> None:
    global _index
    with _lock:
        _index = None
