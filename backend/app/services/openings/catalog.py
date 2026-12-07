"""Opening families, display groups and search-text normalisation."""

from __future__ import annotations

import re
import unicodedata

# Display groups, in the order the explorer shows them.
CATEGORIES: list[tuple[str, str]] = [
    ("open-games", "Open Games"),
    ("sicilian", "Sicilian Defence"),
    ("french", "French Defence"),
    ("caro-kann", "Caro-Kann Defence"),
    ("semi-open", "Other 1.e4 Defences"),
    ("queens-pawn", "Queen's Pawn Openings"),
    ("indian", "Indian Defences"),
    ("flank", "Flank Openings"),
    ("irregular", "Irregular Openings"),
]
CATEGORY_LABELS = dict(CATEGORIES)

# Families whose group is not obvious from the first moves.
_FAMILY_CATEGORY: dict[str, str] = {
    "Sicilian Defense": "sicilian",
    "French Defense": "french",
    "Caro-Kann Defense": "caro-kann",
    "Dutch Defense": "flank",
    "King's Indian Attack": "flank",
    "Nimzo-Larsen Attack": "flank",
    "English Opening": "flank",
    "English Defense": "flank",
    "Réti Opening": "flank",
    "Bird Opening": "flank",
    "Zukertort Opening": "flank",
    "Catalan Opening": "queens-pawn",
    "London System": "queens-pawn",
    "Torre Attack": "queens-pawn",
    "Trompowsky Attack": "queens-pawn",
    "Colle System": "queens-pawn",
    "Richter-Veresov Attack": "queens-pawn",
    "Rapport-Jobava System": "queens-pawn",
    "Modern Defense": "semi-open",
    "Pirc Defense": "semi-open",
    "Robatsch Defense": "semi-open",
}

_INDIAN_WORDS = ("Indian", "Grünfeld", "Benoni", "Benko", "Blumenfeld")
_FLANK_FIRST = {"c2c4", "g1f3", "f2f4", "b2b3", "g2g3", "b2b4"}


def family_name(full_name: str) -> str:
    """'Sicilian Defense: Najdorf Variation' -> 'Sicilian Defense'.

    Suffixes such as ', with Bd3' are folded into the base family.
    """
    base = full_name.split(":", 1)[0].strip()
    return base.split(",", 1)[0].strip()


def variation_name(full_name: str) -> str | None:
    if ":" not in full_name:
        return None
    return full_name.split(":", 1)[1].strip() or None


def category_for(family: str, first_ucis: list[str]) -> str:
    if family in _FAMILY_CATEGORY:
        return _FAMILY_CATEGORY[family]
    if any(w in family for w in _INDIAN_WORDS) and not family.startswith("King's Indian Attack"):
        return "indian"
    m1 = first_ucis[0] if first_ucis else ""
    m2 = first_ucis[1] if len(first_ucis) > 1 else ""
    if m1 == "e2e4":
        if m2 == "e7e5":
            return "open-games"
        if m2 == "c7c5":
            return "sicilian"
        if m2 == "e7e6":
            return "french"
        if m2 == "c7c6":
            return "caro-kann"
        return "semi-open"
    if m1 == "d2d4":
        if m2 == "g8f6":
            return "indian"
        return "queens-pawn"
    if m1 in _FLANK_FIRST:
        return "flank"
    return "irregular"


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", fold(text)).strip("-")


def fold(text: str) -> str:
    """Lower-case, strip accents and unify British spellings for search."""
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = text.replace("’", "'").replace("defence", "defense")
    return text
