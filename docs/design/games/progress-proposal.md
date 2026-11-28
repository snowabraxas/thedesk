# Games desk: the progress and milestones page (G-6 proposal)

Two directions for Snow to choose from, 28 Nov 2026. Nothing is built yet; this is the designer's proposal for the page the rail's "Your progress" and "Milestones" icons open.

**Open it:** `docs/design/games/progress-proposal.html` (serve the repo folder, e.g. `python3 -m http.server 4450 --bind 127.0.0.1 --directory .` then http://127.0.0.1:4450/docs/design/games/progress-proposal.html). The floating control at the bottom right switches A/B and day/golden/night. Both directions keep the approved bones from `Chosen.dc.html`: the pill rail, Wila's top capsule, Lotus glass over the Games world, sky accent `#9FD0DA`, no amber.

## A · The climb

The rank ladder is the cliffs themselves: ten stops up the painted path from the lower bridge to the Tower, the summit being "Devil's Plan contestant". Snow's pin is her rank, with the stretch to the next rank filling in sky blue as XP comes in; badges are pinned on the map where they were earned (the Tower badge at the Tower). Skill levels are seven small glass tiles on the right, with the best time per kind, and the milestones panel lists the badges with their dates and what's still to earn.

## B · The contestant card

A frosted gameshow ID card: rank ring, name and rank, XP bar, a seven-axis skill radar and the best times table, like something Wila issued at the door. Milestones are a dated timeline on the right (next up first, then every badge and rank-up, newest to oldest), so the story of the climb reads top to bottom. The map stays on the Today page; this page is for reading.

## What to look at

- `docs/screens/games-progress-a-day.png`, `-a-golden.png`, `-a-night.png`
- `docs/screens/games-progress-b-day.png`, `-b-golden.png`, `-b-night.png`
- The `-390.png` versions of each are the phone layout (rail at the bottom, columns stacked, A's ladder becomes a list).

Both use only the data the server will have (`docs/notes/sprint-3-games-build.md`, "The rules"): rank and XP, the seven skill levels, streak, best time per kind, clean solves, badges with dates, and the round history. Sample numbers: rank 7 Puzzle Apprentice, 340 of 500 XP, 6-day streak, 12 clean solves, 5 badges earned. The rank-up badges (`rank-2` to `rank-10`) are drawn as the ladder's climbed stops in A and as the numbered timeline entries in B, so "5 badges" counts the eight achievement badges (first solve, first clean, Tower, clean 10, clean 50, streak 7, streak 30, weekend double).

Checked: text contrast measured against the real backdrop behind every text block in all three lights (everything 4.5:1 or better, including the night plate); 44 px targets; real buttons and links; the one entrance motion in each (A: the pin lands, B: the ring draws) is off under reduced motion.

## The question for Snow

1. **A or B?** (Or A with B's timeline, or B with A's map pins; say so.)
2. **The rank names** are the lead dev's proposal: Newcomer, Puzzle Rookie, Pattern Spotter, Grid Walker, Cliff Climber, Bridge Crosser, Puzzle Apprentice, Strategist, Mastermind, Devil's Plan contestant. Keep, or rename any of them?
