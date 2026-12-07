# Sprint 3: Games build decisions (lead dev)

Technical notes for the team. Snow doesn't need to read this. The spec is the Games PRD (live plan >
Project PRDs > Games, G1 to G12, section 7) and `docs/sprints/sprint-3-games.md`; the design is
`docs/design/games/`. This note pins down what those leave open, so G-1 to G-6 build to one contract.

## Files and lanes

```
server/games-engine.js       G-1  generators, solvers, hints, difficulty, seeded random (pure, no fs)
server/games-schema.js       G-2  the validator: schemas plus the solver re-run
server/games-progress.js     G-3  rank, XP, levels, streak, bests, badges, next difficulty (pure) + the progress store
server/games.js              G-3  GET /api/games/today (live, spare, sample), GET/PUT /api/games/progress
scripts/games-make.js        G-1  npm run games:make
scripts/games-bank.js        G-1  npm run games:bank
scripts/validate-games.js    G-2  npm run validate-games
data/schema/games.schema.json, games-mini-grid.schema.json, games-nonogram.schema.json,
data/schema/games-iq-patterns.schema.json, progress.schema.json                      G-2
data/samples/games/*.json    G-3  a small checked bank in the repo: the last fallback, never blank
app/desks/games/             G-4, G-5, G-6  the page (JS, CSS, HTML fragments)
agents/games/AGENTS.md       G-8
test/games-*.test.js         every story
~/agent-house/desks/games/   today.json, today-long.json (Sat, Sun), days/, bank/, progress.json
```

Shared files (`server/index.js`, `server/config.js`, `app/index.html`, `app/app.js`, `app/style.css`,
`package.json`) get a few lines per story, last, after a rebase on `main`.

## The day file (today.json, today-long.json, bank/*.json, days/*.json)

```json
{
  "desk": "games",
  "date": "2026-12-02",
  "weekday": "wed",
  "long": false,
  "kind": "logic",
  "title": "Mini grid",
  "difficulty": 5,
  "time_limit_s": 480,
  "note": "",
  "seed": 20261202,
  "puzzles": [
    {
      "id": "p1",
      "format": "mini-grid",
      "rules": "Fill the grid so every row, column and 2×2 box holds 1 to 4 once.",
      "board": {},
      "solution": {},
      "solutions_found": 1,
      "hints": [{ "text": "Row 2, column 3 is 4: it's the only number left for that square.", "reveals": { "row": 1, "col": 2, "value": 4 } }]
    }
  ],
  "wila": { "nudge": "Today's game is ready: logic, about 8 minutes.", "teammate_tips": ["Start with row 2: it already has three numbers."], "race_pace_s": 336 }
}
```

- `desk` is `"games"`. `date` is a real calendar day; `weekday` is `mon` to `sun` and must be the
  weekday of `date`. `long` is true for Friday's long game and a weekend `today-long.json`.
- `puzzles` has 1 entry when `long` is false and exactly 3 when it is true (the Tower: a run of 3
  puzzles of one format). `time_limit_s` (60 to 3600) covers the whole run.
- `kind` is one of the PRD's seven: `logic`, `numbers`, `words`, `patterns`, `memory`, `spatial`,
  `deduction`. Each format has a default kind: mini-grid → `logic`, nonogram → `spatial`, iq-patterns
  → `patterns` for a matrix and `numbers` for a number sequence. The agent may write another of the
  seven; the validator only checks it's one of them.
- `title` 1 to 80 characters (something you can see), `note` up to 300 (optional, `""` when absent),
  `difficulty` 1 to 10 (medium is 5), `seed` an optional whole number (the engine's seed, so a day
  can be regenerated).
- `wila.nudge` up to 200 characters, `wila.teammate_tips` 0 to 6 lines of up to 200 (nudges, never
  the answer), `wila.race_pace_s` 30 to 3600 and at most `time_limit_s`.
- A puzzle's `id` is `^(?!(?:__proto__|constructor|prototype)$)[A-Za-z0-9_-]{1,40}$`, unique in the
  file; `format` is `mini-grid`, `nonogram` or `iq-patterns`; `rules` up to 300 characters;
  `solutions_found` must be 1 in the schema AND the validator re-runs the solver and refuses the
  puzzle unless it finds exactly 1 (it never trusts the number). `hints` has 1 to 12 entries, each
  `text` up to 200 characters and `reveals` in the format's shape; a hint never reveals the whole
  answer (the validator refuses a hint list that reveals every empty cell, or an IQ hint that names
  the answer).
- Only The Desk sets `spare` (served from the bank) and `sample` (served from the repo's samples);
  the validator strips both from agent files, like `sample` for News.
- Extra keys are allowed everywhere (`additionalProperties: true`), as in the other contracts: the
  page renders only what it knows, as escaped text.

### mini-grid (Sudoku-style)

```json
"board":    { "size": 4, "box": [2, 2], "givens": [[1,0,0,4],[0,4,0,0],[0,0,4,0],[4,0,0,1]] },
"solution": { "grid":   [[1,2,3,4],[3,4,1,2],[2,1,4,3],[4,3,2,1]] },
"reveals":  { "row": 0, "col": 1, "value": 2 }
```

`size` is 4 (box 2×2) or 6 (box 2 rows × 3 columns). `givens` is size×size of 0 (empty) to size.
`grid` is the one solution. Rows and columns are 0-based. The validator checks the grid is a valid
solution (rows, columns, boxes), agrees with the givens, the solver finds exactly one solution, and
each hint reveals a non-given cell with its solution value.

Difficulty: 1 to 5 are 4×4 with fewer givens as it rises (about 9, 8, 7, 6, 5); 6 to 10 are 6×6
(about 20, 18, 16, 14, 12). The generator removes givens in a seeded order while the puzzle stays
unique, so a puzzle at difficulty d has the target number of givens or the fewest that keep it
unique. Time limit: 4×4 480 s, 6×6 720 s.

Hints, from the solver's steps: the next forced cell (a naked single, then a hidden single in its
row, column or box; when neither exists, the empty cell with the fewest candidates), worded so Snow
learns the move: "Row 2, column 3 is 4: it's the only number left for that square." At most half the
empty cells, capped at 6.

### nonogram

```json
"board":    { "rows": 5, "cols": 5, "row_clues": [[2],[1,1],[5],[1,1],[2]], "col_clues": [[2],[1,1],[5],[1,1],[2]] },
"solution": { "cells": [".##..", "#..#.", "#####", "#..#.", ".##.."] },
"reveals":  { "row": 2, "col": 0, "filled": true }
```

`rows` and `cols` are 5 to 10. A clue list is `[0]` for an empty line. `cells` is `rows` strings of
`cols` characters, `#` filled and `.` empty. The validator checks the clues are exactly the runs of
`cells`, the solver finds exactly one solution, and each hint matches the solution.

Difficulty: size by difficulty (1 to 2: 5×5; 3 to 4: 6×6 and 7×7; 5 to 6: 8×8; 7 to 8: 9×9; 9 to 10:
10×10), and within a size how many line passes the line solver needs (more passes, harder). Every
puzzle is line-solvable (solvable by row and column logic alone, with no guessing), which also makes
it unique; the full solver (backtracking with line propagation, counting to 2) is still run to prove
it. Time limit: 360 s at 5×5 up to 900 s at 10×10.

Hints, from the line solver: the next cell a single line forces: "Row 3: the 5 fills the whole row."
or "Column 2: the two 1s can't both fit above row 3, so row 1 stays empty." At most half the cells
the line solver still has to find, capped at 6.

### iq-patterns

Two kinds of board. A matrix (the design's 3×3 with the bottom-right piece missing):

```json
"board": {
  "type": "matrix",
  "cells": [{ "shape": "circle", "count": 1, "color": "teal", "fill": "solid" }, "…7 more…", null],
  "options": [{ "shape": "triangle", "count": 3, "color": "moss", "fill": "solid" }, "…5 more…"]
},
"solution": { "answer": 3, "rule": "Shape by row, count by column, colour along the diagonals.", "rule_spec": { "shape": "row", "count": "col", "color": "diag", "fill": "const" } },
"reveals":  { "rule_part": "shape" }   or   { "eliminate": [0, 4] }
```

`cells` has 9 entries row-major; index 8 is `null` (the missing piece). A piece has `shape`
(`circle`, `square`, `triangle`), `count` (1 to 3), `color` (`teal`, `rosy`, `moss`) and `fill`
(`solid`, `outline`). `rule_spec` says how each attribute varies: `row` (same across a row),
`col` (same down a column), `diag` (same along each (row + col) mod 3 diagonal), `rowcycle`
(cycles through the three values along each row, offset per row), `const` (the same everywhere).
`options` has 6 pieces; exactly one fits every rule and that one's index is `answer`.

A number sequence:

```json
"board":    { "type": "sequence", "items": [2, 4, 8, 16, null], "options": [32, 24, 30, 20, 18, 64] },
"solution": { "answer": 0, "rule": "Each number is double the one before.", "rule_spec": { "kind": "geometric", "ratio": 2 } }
```

`items` has 5 to 7 whole numbers (-999 to 9999) with the last one `null`. `rule_spec.kind` is
`arithmetic` (step), `geometric` (ratio), `second-difference` (the steps grow by a constant),
`alternating` (two steps that take turns), `interleaved` (two sequences, one on the odd places and
one on the even), `fibonacci-like` (each is the sum of the two before, from any start). The engine
exports `iqFits(board, rule_spec, option)`; the validator checks every given cell or item fits the
rule and exactly one option fits, and that it is `answer`.

Difficulty: 1 to 3 matrices with one or two varying attributes (the rest `const`); 4 to 6 matrices
with three (colour along the diagonals comes in at 4); 7 to 10 number sequences of the harder kinds
and matrices with a `rowcycle`. Distractors differ from the answer in one attribute (or, for
sequences, come from the near-miss rules: the next arithmetic step, the number off by one, and so
on). Time limit: 360 s.

Hints: one per varying rule part ("Hint: each row keeps the same shape."), then one that greys out
two wrong options. Never the answer. At least 1.

## progress.json (The Desk writes it; the agent reads it)

```json
{
  "desk": "games",
  "history": {
    "2026-12-02/day/1": { "date": "2026-12-02", "slot": "day", "round": 1, "kind": "logic", "format": "mini-grid", "difficulty": 5, "mode": "solo", "result": "clean", "hints": 0, "time_s": 213, "puzzles": 1, "solved": 1, "at": "2026-12-02T13:05:00.000Z" }
  },
  "summary": { "…written by the server from history on every save, so the agent can read it from disk…" }
}
```

- One line per round, keyed `<date>/<slot>/<round>`. `slot` is `day` (today.json) or `long`
  (today-long.json, weekends; Friday's long game is in today.json, so it is slot `day` with
  `puzzles: 3`). `round` counts from 1 per date and slot. `mode` is `solo`, `team` or `race`.
  `result` is `clean` (every puzzle solved first try, no hints, within the timer), `assisted` (every
  puzzle solved, with hints or wrong checks), `revealed`, `timed-out` or `gave-up`. `hints` is how
  many hints were used; `time_s` the seconds taken; `puzzles` 1 or 3; `solved` how many were solved
  (0 to `puzzles`); `at` an ISO time with a zone.
- **Saved item by item.** PUT /api/games/progress sends `{ "history": { "<key>": {…} } }` with the
  lines this page holds (all of them or only new ones). The server unions by key into the file as it
  is now, inside one queued turn (read, merge, atomic write), so two tabs never lose each other's
  rounds. A key already in the file is never changed by a save (a round is a fact once recorded), so
  a retried PUT can't alter it. Each line is checked (key shape, every field, ranges) and the key
  must equal `<date>/<slot>/<round>`; a bad line fails the whole PUT with a plain message. Caps: 20
  000 lines, 1 MB (413, file untouched). `summary` from a page is ignored.
- The reply to a PUT is `{ "ok": true, "summary": {…} }`, so the page can redraw the rank without a GET.
- GET /api/games/progress returns `{ desk, history, summary }` with the summary computed fresh. The
  file's `summary` is for the agent (and `games:make`'s default difficulty).

### The rules (server/games-progress.js, pure functions, tested)

Only round 1 of each date and slot counts toward XP, rank, levels, streak, bests and badges; later
rounds are practice (they still appear in history). Both weekend slots count.

- **XP per counting round:** `solved × 40` when the result is `clean`, `solved × 20` otherwise, and
  5 when nothing was solved (showing up counts). So a weekday clean solve is 40, Friday's Tower
  cleared cleanly is 120 (the design's number).
- **Rank** from total XP, a 10-step ladder (names proposed; Snow can rename them in G-6):

  | # | Name | XP from |
  | --- | --- | --- |
  | 1 | Newcomer | 0 |
  | 2 | Puzzle Rookie | 100 |
  | 3 | Pattern Spotter | 250 |
  | 4 | Grid Walker | 450 |
  | 5 | Cliff Climber | 700 |
  | 6 | Bridge Crosser | 1000 |
  | 7 | Puzzle Apprentice | 1400 |
  | 8 | Strategist | 1900 |
  | 9 | Mastermind | 2600 |
  | 10 | Devil's Plan contestant | 3500 |

  The summary gives `rank: { number, name, next_name, xp_in, xp_span }` (at the top: `next_name`
  null, `xp_span` 0).
- **Skill level per kind** (all seven kinds, `levels: { logic: { level, points, pct }, … }`): points
  from counting rounds of that kind, `difficulty × 10` for a clean solve, `difficulty × 5` for an
  assisted one, 0 otherwise; level = 1 + floor(points / 100), capped at 10; `pct` is the progress
  inside the level.
- **Streak** (`streak: { days, last }`): consecutive Toronto dates with at least one round, counted
  back from today, or from yesterday when today has no round yet; 0 when the last round is older.
- **Best time per kind** (`best: { logic: 213 }`): the smallest `time_s` among counting rounds with
  every puzzle solved (clean or assisted).
- **Badges** (`badges: { id: date }`, the date of the round that earned it): `first-solve`,
  `first-clean`, `tower` (Friday's long game with every puzzle solved), `clean-10`, `clean-50`,
  `streak-7`, `streak-30`, `weekend-both` (both weekend slots solved on one day), `rank-2` to
  `rank-10` (reached that rank). Derived from history, so never stored.
- **Next difficulty** (`next: { difficulty, long_difficulty, avoid_kind, first_play }`): 5 through
  the first 7 calendar days from `first_play` (the earliest date in history; 5 with no history).
  From the 8th day on, walk the counting rounds in date order: a clean or assisted result moves one
  notch up, any other one notch down, clamped to 1 to 10 at every step. `long_difficulty` is one
  notch above (Friday and the weekend long game). `avoid_kind` is the kind of the latest counting
  round (no repeat two days running).
- `clean_solves` (the count) and `computed_at` round the summary out.

## GET /api/games/today (server/games.js)

Answers `{ "date", "weekday", "today": <day file>, "long": <day file or null>, "sources": { "today": "live" | "spare:<file>" | "sample:<file>", "long": … } }`, with `X-Desk-Games-Source` naming the today slot's source. Today is the Toronto date (`torontoDate` from `server/news.js`).

- The `today` slot is `~/agent-house/desks/games/today.json` when it is valid and its `date` is
  today. Missing, late (another date) or invalid: a spare. The `long` slot exists on Saturday and
  Sunday only: `today-long.json` by the same rules, with `long: true`; otherwise `null`.
- **A spare** is a valid day file from `~/agent-house/desks/games/bank/*.json` whose `long` matches
  the slot (false for a weekday or the weekend `today` slot, true for Friday and the weekend `long`
  slot). It is served with `date` and `weekday` set to today and `spare: true`. The pick avoids
  `summary.next.avoid_kind` when it can, then chooses by a hash of the date among what's left, so a
  day gets the same spare on every request. Invalid bank files are skipped and logged once per
  change (like News editions).
- **Never blank:** with no usable bank file, the repo's `data/samples/games/` (a checked bank made by
  `games:bank` with fixed seeds, committed) is used the same way, marked `spare: true, sample: true`.
- Files are re-read only when their stat changes (`watchedFile` from `server/edition-loader.js`).

## npm scripts (G-1, G-2)

- `npm run games:make -- --format nonogram --difficulty 5 --date 2026-12-02 [--long] [--seed N] [--out file]`
  writes a day file. `--format` is `mini-grid`, `nonogram` or `iq-patterns`; `--date` defaults to
  today in Toronto; `--difficulty` defaults to `summary.next.difficulty` from progress.json (or
  `long_difficulty` with `--long`), else 5; `--seed` defaults to a hash of date, format and
  difficulty, so the same day is reproducible; `--long` makes 3 puzzles. Without `--out` it writes
  `$DESK_HOME/desks/games/today.json` (`today-long.json` with `--long` on a Saturday or Sunday) and a
  copy in `days/<date>.json` (`days/<date>-long.json`). It runs the validator on what it wrote and
  exits 1 if that fails (it shouldn't). Prints the path and one line about the puzzle.
- `npm run games:bank [-- --count 9 --out dir]` fills `$DESK_HOME/desks/games/bank/` (or `--out`)
  until it holds at least `count` valid files across the formats (3 per format at difficulties 3, 5
  and 7 by default) plus 2 long games (difficulties 5 and 6), named `<format>-d<difficulty>-<seed>.json`.
  It skips files already there.
- `npm run validate-games [file ...]`: like `validate-news`. With no file it checks
  `$DESK_HOME/desks/games/today.json`, `today-long.json` and `progress.json` when they exist. A file
  named `progress.json` is checked against `progress.schema.json`; anything else as a day file.

## Seeded random

`createRandom(seed)` in the engine is mulberry32: the same seed gives the same puzzle on every
machine and Node version. Everything random in the engine goes through it (no `Math.random`).

## XP in the room

Games XP lives in progress.json (the summary), not in Product Feed's `state.json`, so the two desks
never fight over one counter. Showing Games rank in the room's level chip is a G-7 decision with the
designer.

## Decisions made during the build (28 Nov)

What the stories settled beyond the contract above. The code is the reference; this is the why.

- **The warm-up week.** `summary.next.difficulty` stays at 5 for the first 7 calendar days from the first play, and the walk from the 8th day on covers only the rounds played from that day (the warm-up's results never move the dial). A first pass walked every round and jumped a perfect first week to 10 on day 8.
- **Clean and assisted mean every puzzle solved.** A history line with `result: "clean"` or `"assisted"` must have `solved` equal to `puzzles`, or the PUT is refused; the difficulty walk counts a win only then. The other results may carry any `solved` (a partial Tower is `gave-up` with `solved: 2`).
- **When a round's line is written.** The window reports a round at done and at "See the answer"; a stuck round (time's up or gave up) is reported when it is left: "Try again", "See the map", closing the page (`finish()` in `app/desks/games/window.js`). `time_s` of a revealed round is the time it got stuck. A wrong check or a wrong IQ pick makes the solve assisted; a check that only found empty squares does not.
- **Long bank files** are named `<format>-d<difficulty>-long-<seed>.json`; the server reads `long` from the content, never the name. Bank names must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.json$` (they reach the log and the `X-Desk-Games-Source` header); anything else in `bank/` is ignored.
- **`sources.today` can be `"none"`** (no live file, no bank, no sample: can't happen with the repo's samples in place) and the route still answers 200 with `today: null`.
- **IQ sequences** come only at difficulties 7 to 10 (geometric or alternating, second-difference, interleaved, fibonacci-like); 1 to 6 are matrices. `arithmetic` is accepted by the validator but never generated.
- **Friday is `games:make --long`.** `summary.next.long_difficulty` (one notch above) is what `--long` uses; on a Friday without `--long` the engine makes a small game at the plain difficulty. The agent brief (G-8) must say `--long` on Thursday night.
- **`--seed`** is capped at 4294967295 (the generator keeps 32 bits). `solve()` refuses any board outside the contract's sizes before doing anything, so a raw call can never allocate a huge grid.
- **Two `weekdayOf`s:** the engine's returns `"sat"`, `server/games-progress.js`'s returns 0 to 6. `games-today.js` uses the engine's.
- **World plates.** `app/assets/games/games-{day,golden,night}.webp` were made from the lead PM's PNGs with Chrome's own encoder (sips on this Mac can't write webp): a Playwright page draws the PNG on a canvas and `toDataURL('image/webp', 0.82)`; the script is small enough to redo in a minute when the original art arrives.
- **Games XP stays in progress.json.** The room's level chip still shows Product Feed's XP; whether Games rank shows in the room is a G-7 decision.
- **The sprint board's commits** are made with the board file staged alone (`git add docs/sprints/...`), never `commit -a`: the main checkout may hold the lead PM's or the other session's uncommitted edits (commit d3d6665 swept two such files in by mistake; their content was unchanged).

## G-7 (developer): the chessboard in the room

What the room knows about Games before Games is ever opened, and how it says it. The TV (N5 to N7)
is the model: a pure words module, class hooks the designer styles, and the tag as the button's name.

**The signals.** `games.signals()` (app/desks/games/page.js) answers `{ loaded, game, weekend, day, long }`:
`loaded` once the first load has finished with today's answer and her progress both in (until then, or
while either has never worked, the board is quiet: a progress that couldn't be read, `progressFailed` until a
later read works, keeps it quiet, since without her progress the house can't claim she hasn't played); `game` when a game could be served (`today` not null; the route's
`sources.today` isn't `"none"`); `weekend` when a long game exists too (Saturday and Sunday); `day` and
`long` are each that slot's state on the server's date, from the progress as loaded with this tab's
own rounds: `none` (no round recorded), `solved` (a round with result `clean` or `assisted`) or
`played` (rounds recorded, none solved: `revealed`, `timed-out`, `gave-up`). `slotState(history, date,
slot)` in page-lib.js reads the lines the way `nextRound` does (keys `<date>/<slot>/<round>`, lines
filed under their own key); every round counts, so a day given up on and then solved in round 2 is
solved, as the map shows it. The room reads the signals through `readSignals` (tv-lib.js), so a page
that throws leaves a quiet board, never a broken room.

**The words** (`boardWords(signals, name = 'Games')` in app/desks/games/board-lib.js, pure; tested in
test/games-board-lib.test.js). Only the house's own lines: the signals carry booleans and the three slot
words, so nothing from a day file (kinds, Wila's nudge) can reach the room.

| Day | Classes on `.hs.board` | Row (desk list; its aria-label is `Games · <row>`) | Tag (also the button's name) |
|---|---|---|---|
| weekday, no round | `game-waiting` | Today’s game is waiting | Games · today’s game is waiting |
| weekday, solved | `game-done` (`solved`) | Solved today | Games · solved today |
| weekday, played, not solved | `game-done` | Played today | Games · played today |
| no game (`today: null`) | neither | No game today | Games · no game today |
| weekend, both waiting | `game-waiting` | 2 games waiting | Games · 2 games waiting |
| weekend, one of the two done | `game-waiting` | 1 of 2 done | Games · 1 of 2 done |
| weekend, both done | `game-done` (`solved` when both are) | Both solved / Both done | Games · both solved / Games · both done |
| not loaded, junk | neither | (nothing) | Games |

`short` (the tag on a touch screen, where every tag shows at once) is always "Games", the start of
the tag, as the laptop's is "Product Feed" with the count on its badge: the mark on the board and the
desk-list row say the state there. `rowShown` pairs the words with no-break spaces and allows one break in the long rows ("Today’s game" /
"is waiting", "2 games" / "waiting", "1 of 2" / "done"), so a 320px row wraps to two tidy lines and never
overflows its box; `row` (normal spaces) goes into the row's aria-label. The row is `.new` (bold) while
`waiting`, as the TV's row is while stories are unread.

**Hooks for the designer** (app.js sets them; the look is the designer's):
- `.hs.board`: the chessboard's button (as `.hs.tv` is the TV's), `data-id="games"`.
- `.hs.board.game-waiting` while a game of the day is still to be played; `.hs.board.game-done` once
  every game of the day has a round recorded (solved or not: the tag says which).
- `.hs.board .gmark`: the mark after the tag, `<span class="gmark" aria-hidden="true">` holding
  `ICON.check` (`BOARD_MARK` in app.js; the icon can change, the shape and the aria-hidden stay).
  style.css has two placeholder lines only, so no raw tick ever shows and the mark is never a tap target:
  `.hs.board .gmark{position:absolute;opacity:0;pointer-events:none}` and `.hs.board.game-done .gmark{opacity:1}`.
- The desk-list row `.dl[data-id=games]` (phone only) is `.new` while waiting.
- At 390 the chessboard is about 57 x 20 px; its tag hangs under it (`.hs[data-id=games]
  .tag{bottom:auto;top:100%}` under 720px); the record player (Language) sits to its right and the
  workout mat below right.

**Loading.** app.js starts with `Promise.all([loadState(), loadFeed(), news.load(), games.load()])`,
so the board knows the day's state when the room first draws. `games.load()` is the page's first load
(today's game and the progress), shared with `open()` through the same `loading` promise and `loaded`
flag; once loaded it answers at once. It never throws: `loadToday` keeps what it had, and a progress
that couldn't be read shows the same "couldn’t open your Games progress" toast in the room that the News
desk's failed first load shows (matched on purpose; one toast shows at a time, and the next catch-up
round loads it again through `freshProgress`). The catch-up round's `games.sync()` (while #games is
hidden) now fetches today's game again too, so a new day or a late file turning live reaches the board
on the next tab return or room open; "changed" covers today's answer and the progress. `refresh()`
(while #games shows) already did both.

**Screenshots.** `node scripts/games-board-screens.js <baseUrl> [outDir] [--only=waiting,done,weekend-half]`
stages each state in the browser (page.route on the two Games routes, saves answered in the page,
nothing written to the Desk): `waiting` and `done` on Wednesday 25 Nov 2026, `weekend-half` on Saturday
28 Nov with the repo's long sample in the long slot. For each state: the room at 1440 and at 390 (full
page, touch) in the three lights, a 1440 close-up at twice the pixels, and a morning close-up with
keyboard focus so the tag shows. Each shot is checked first: the classes, the look (lit while waiting; the sky mark, 24px on a laptop and 14px on a phone, once done), the name, the row, and N6's tag-layout checks read for the board's mark (6px from the tag, its ring touching no tag, badge, Wila's orb, the HUD or her card, no tag's text covered on a phone). Phone pages are shot by making the viewport page-tall (Playwright's own full-page capture drops (hover:none) on a mobile context, and the tags vanish). Files:
`games-board-<state>-<phase>-<width>.png`, `games-board-<state>-<phase>-1440-closeup.png`,
`games-board-<state>-morning-1440-closeup-focus.png` in docs/screens (gitignored; the designer
re-shoots after styling). Run it on a scratch Desk: `mkdir -p .tmp-g7/home && DESK_HOME=.tmp-g7/home
node scripts/games-bank.js && PORT=4508 DESK_HOME=.tmp-g7/home node server/index.js`.

**Decisions.**
- The mark means done (every game of the day played), solved or not; the tag and the row say which.
  A waiting board has no mark: the designer's `game-waiting` look carries it.
- Games rank stays out of the room's level chip (it still shows Product Feed's XP): the board says the
  day's state, nothing more. Rank in the room can be its own story later.
- A weekday never reads the long slot, and "No game today" wins over the slots: with nothing served
  there is nothing to wait for.
- The existing test regexes on the lines the board shares with the TV (the hotspot template, the row
  lines, the start-up `Promise.all`, `open()`'s await) were updated to the new literal text; nothing
  else in those tests changed.
- **A failed progress read leaves the board quiet** (the tester's find): with today's game fetched but the
  progress unreadable, a blank history would have read as "today’s game is waiting"; `signals().loaded` now also
  needs `!progressFailed`, which the next read that works clears (a tab return, the page opening). One toast, at the
  first failure.
- **The long rows may break once** (the tester's find at 320): "Today’s game is waiting" at 150px overflowed a
  137px box when kept whole; `rowShown` now pairs the words and allows one break, so it wraps to two tidy lines.
