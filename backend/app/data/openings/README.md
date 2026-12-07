# Opening data

| File | What | Source / licence |
| --- | --- | --- |
| `a.tsv` … `e.tsv` | ECO classification: `eco`, `name`, `pgn` (3,865 named lines, A00–E99) | [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings), CC0 1.0 (public domain) |
| `theory.json` | Hand-written explanations for the main families and variations | ChessLens |
| `traps.json` | Opening traps; every line is replayed in `tests/test_openings.py` | ChessLens |
| `courses.json` | Opening Training courses: library cards, style ratings, difficulty, hand-written lessons | ChessLens |

The backend imports these on startup (`app/services/openings/importer.py`).
The import is skipped while the files are unchanged (hash check), and it is an
upsert keyed by each line's moves, so saved repertoire entries survive a
re-import.

**Adding openings:** drop another `.tsv` with the same three columns into this
folder (or append rows) and restart the backend, or run
`python -m app.services.openings.importer`. Illegal lines are skipped with a
warning; nothing in the frontend needs to change.

**Adding theory:** add an entry under `families` (key = the part of the name
before `:`) or `lines` (key = the full dataset name). Move notes are keyed by
the SAN sequence up to the commented move, e.g. `"e4 c5 Nf3 d6"`.

**Opening Training courses (`courses.json`):** each course has a `slug`, the
learner's `side`, root `moves` (SAN; must reach a named dataset position),
`description`, `difficulty`, `tags` and `style` — three 0-100 editorial scales
(`tactical`: positional↔tactical, `aggressive`: defensive↔aggressive,
`bookworm`: easy↔lots of theory) with a `rationale` and an optional `varies`
note when the style depends on the variation. These ratings are ChessLens
judgements, not statistics.

Lessons are optional. A lesson is `pre` (SAN moves already on the board) plus
`steps`, one per move, each with its `san` and optional `text`, `arrows`
(`"e2e4"`, colour suffix `:g :r :b :y`), `squares` (`"d5:r"`) and `wrong`
(tempting mistakes with the reason they fail). Steps without text get the
matching note from `theory.json` or a description generated from the board.
A course without lessons gets them generated from the dataset (introduction +
main named sub-variations). `tests/test_opening_courses.py` replays every
lesson and checks every arrow and square.
