# Games desk: approved design

Exported 28 Nov 2026 from the lead PM's design canvas (https://claude.ai/artifact/C3vHcdG8NK5SUnPg5tRRU6), so the build team can read it here. Snow approved the **Chosen** board on 27 Nov: Lotus glass over the Games world, with the quest path.

| File | What it is |
| --- | --- |
| `Chosen.dc.html` | The approved design: board 1 "Entering: the map" and board 2 "Game open" |
| `Quest.dc.html` | The quest path: one stop per weekday, Friday's Tower, the weekend island |
| `Hud.dc.html` | Rank, skill levels and the top capsule |
| `Puzzle.dc.html` | Mini grid game window (Sudoku-style) |
| `Nonogram.dc.html` | Nonogram game window |
| `IQPatterns.dc.html` | IQ patterns game window (sequences and matrices) |
| `ChosenPlay`, `ChosenNono`, `ChosenIQ` | The Chosen board with each window open |
| `Main.dc.html`, `canvas.json` | Canvas layout (reference only) |

Notes:

- These are design-canvas files: read them for layout, sizes, colours and states, then build in plain HTML, CSS and JS like the rest of `app/`. They load a canvas runtime that isn't in this repo, so they won't open on their own.
- World plates: `docs/design/worlds/games-{day,golden,night}.png` (copy optimized versions into `app/assets/games/`). The floating-cliff picture is a stand-in; original art comes later.
- Not designed yet: the progress and milestones page, and the phone layout (phone play is parked). The designer proposes these and Snow approves before they land.
- Spec: Project PRDs > Games in the live plan (G1 to G12, data contract in section 7). Lotus rules: `docs/design/lotus/`.
