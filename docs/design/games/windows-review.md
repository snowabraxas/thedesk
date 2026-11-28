# G-4 · The three game windows: design review

28 Nov 2026 · branch `g4-windows` · for Snow's OK before G-5 lays the window over the world.

## What changed in the designer's pass

The developer's build already followed `Puzzle`, `Nonogram` and `IQPatterns.dc.html` closely. This pass brings it to the approved "quest" skin and the Lotus rules, in `app/desks/games/games.css` (no markup changes; the window-html tests are untouched and green).

- **The card**: the quest skin's frost (tint .94, the deeper 20/50 shadow), padding 34/24/18, radius 28, the rosy ribbon over the top edge.
- **Mini grid**: the design's 300 px grid, so a 4×4 gets 64 px squares and a 6×6 52 px (44 px stays the floor, for nonograms and phones). The box lines are one solid colour now: before, each cell drew a translucent segment and the overlaps showed as little ticks along the line (the thing the developer flagged). Wrong squares get a rosy edge as well as the tint; hover goes white with a midnight edge; a press squashes the square slightly (off under reduced motion).
- **Nonogram**: the clue column is at least 54 px, clues are 14 px Fredoka, the matched-line tint stays moss. Cells are a little rounder (8 px) with a midnight edge when filled; the × mark sits on a quieter cell; a wrongly filled cell is rosy. A 9×9 or 10×10 widens the window to 650 px instead of shrinking its 44 px cells.
- **IQ pieces**: triangles are drawn through an SVG mask, so an outline triangle is a real stroked outline (it used to be a beige triangle cut inside a solid one, which only worked on a beige cell). Circles and squares outline as rings and frames. The picked option keeps its midnight border with the sky ring; a ruled-out option fades to the tray's colour with a line through it, so it reads as "out" rather than "faint".
- **Wila's box**: her orb sits before her name, as in the top capsule. The race bar's track is a rosy tint instead of grey. "Another tip" is 44 px tall.
- **Mode chips**: 44 px tall (the story's tap target; the design had 40). Pressed chip darkens on hover.
- **Buttons**: secondary outlined in midnight, primary midnight; hover lightens or darkens, press nudges down.
- **Focus**: one 3 px midnight ring, 2 px out, on every cell, option, chip and button; a focused cell is lifted above its neighbours so the ring is never under the next cell, and the board's overflow clip leaves room for it.
- **Reduced motion**: all transitions and the press squash switch off.
- **Contrast**: every text pair is 4.5:1 or better; the lowest are moss-ink on a matched clue (4.97) and rosy-ink on a wrong square (5.29). The low timer, ribbon and wrong nonogram cell (dark-green on rosy-brown) are 5.63.

Also: `docs/design/games/windows-preview.html` gained `bare=1` (no menu) and `clock=at&at=N` (frozen N seconds in), and `scripts/games-windows-screens.js` takes the shots below in one run.

## What to look at

All at 1440 wide, over the day plate of the Games world, in `docs/screens/`:

| Shot | File |
| --- | --- |
| 4×4 mini grid mid-game, keyboard on a square | `games-win-mini4-playing-1440.png` |
| 6×6 with one wrong square marked, after Check | `games-win-mini6-wrong-check-1440.png` |
| **Option B**: the same, typed squares on a sky tint | `games-win-mini6-option-b-sky-entries-1440.png` |
| 5×5 nonogram, With Wila, two hints in | `games-win-nono5-two-hints-1440.png` |
| 10×10 nonogram, Race Wila, her bar at 3 rows | `games-win-nono10-race-1440.png` |
| IQ matrix with an option picked (the sky ring) | `games-win-iq-matrix-pick-1440.png` |
| Number sequence with two options ruled out | `games-win-iq8-sequence-eliminated-1440.png` |
| Friday's Tower, grid 2 of 3 | `games-win-tower-grid2-1440.png` |
| A clean solve with the reward line | `games-win-solved-clean-1440.png` |
| Time ran out: the rosy timer at 00:00 | `games-win-stuck-timeout-1440.png` |
| The answer shown (the nonogram's picture in moss) | `games-win-revealed-1440.png` |

Phone sanity shots (phone play is parked; nothing is broken or cut off, a 10×10 scrolls sideways inside its tray): `games-win-mini4-390.png`, `games-win-nono10-390.png`.

To play them yourself: `python3 -m http.server 4483 --bind 127.0.0.1 --directory ~/Documents/Projects/the-desk-g4`, then open `http://127.0.0.1:4483/docs/design/games/windows-preview.html` and pick a day file.

## The question for Snow

Do the three windows get your OK as they are? One choice inside that: on the mini grid, the squares you type are **A** white (the approved design, `mini6-wrong-check`) or **B** on a faint sky tint (`mini6-option-b-sky-entries`), which tells your numbers from the given ones at a glance. A is what's built; B is a two-line change.

## For the lead dev (not the designer's to change)

- IQ: after a hint, the same text shows twice, in the "Hints so far" list and in the status line. Suggest the list keeps only the earlier hints while the newest sits in the status line (the test pins two `<li>` after two hints, so it needs a test change).
- Mini grid: a tap cycles 0 → 1 … → 6 → 0, so clearing a 6×6 square by mouse is seven taps. Backspace clears it from the keyboard; a right-click or a long press to clear would help mouse play.
- When the clock runs out, keyboard focus stays on the last square (now disabled). Moving it to "Try again" would match what Check does on a solve.
- The reward line after See the answer reads "Showed up · +5 XP" even when she had typed nothing; fine by the G-3 rules, just checking it's intended.
