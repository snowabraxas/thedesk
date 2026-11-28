# G-5 · The Games world page: design review

28 Nov 2026 · branch `g5-world` · for Snow's OK (G-5 is done when you approve the 1440 px screenshots in all three lights).

## What changed in the designer's pass

The developer's build already followed the Chosen board closely: the world layer, the dotted path, the seven stops, the rail, the capsule, the week card and the play view were all in place and working. This pass is in `app/desks/games/page.css` only (no markup changes; every test stays green).

- **Text you can read over the brightest sky.** Lotus glass is specified over the room's veil, but a map you read can't be veiled, so the panels fell to 2.5 to 3.7:1 over the morning and golden clouds (the capsule's pills, the week card, the progress panel, the stop labels). Now the veil travels with the glass: every Games panel carries the study's daylight stack (veil, daytime boost, glass), exactly what the News desk's glass sits on, and the world is dimmed only where panels are (a band under the capsule, a soft pool behind the week's card, the right third while playing, as the lead PM's Quest board did). Measured over the real plates: every text pair is 4.5:1 or better at its worst 5% of pixels in all three lights, the median 5.3 or better; the lowest is the progress panel's rosy heading at 4.52.
- **Stop labels** use the room's deep glass (the same as the hotspot tags), so "Sun · Castle" and "Sat · Weekend island" read over the clouds.
- **A day that went by** (the developer's "missed" state) is now a footprint: smaller, dotted and dim, with a muted label. It no longer looks like a stop still waiting.
- **The one ambient motion.** The breathing glow (3.2 s, forever) is now a single sky ring that blooms out of today's stop as the map is drawn: 0.9 s, once, within the desk-identity rule; today's glow itself is steady. Off under reduced motion.
- **The capsule** stays on one line in the play view ("See the map" used to push Wila's line onto two).
- **Keyboard focus** on the glass is a beige ring with a midnight halo, so it shows over the clouds and over the night (a beige-only ring vanished over the sky). The game window keeps its own midnight ring from G-4.
- **The progress panel's spacing** follows the board (the skills a touch tighter, the week's dots lower). A 10×10 nonogram (650 px) still sits beside the panel with 243 px to spare.
- **The world's crop** is unchanged: the plate is 16:9 and the design anchors it top left; on a 16:10 screen the right tenth of the picture is off screen (the Castle and its label stay on). Shifting it left would push Monday's stop into the rail; on a 16:9 screen nothing is cropped.
- `scripts/games-world-screens.js` takes every shot below in one run (see its header).

## What to look at

All at 1440×900 in `docs/screens/`. The map and play shots show a staged Wednesday with Monday and Tuesday solved, so every stop look is on one screen (solved, today, waiting, the Tower, the island, the Castle); the switch and the solved map are today's real Saturday.

| Shot | File |
| --- | --- |
| The map, morning | `games-map-morning-1440.png` |
| The map, golden hour | `games-map-golden-1440.png` |
| The map, night | `games-map-night-1440.png` |
| The mini grid open beside the progress panel, morning | `games-play-morning-1440.png` |
| The same, golden hour | `games-play-golden-1440.png` |
| The same, night | `games-play-night-1440.png` |
| A 10×10 nonogram beside the panel | `games-play-nono10-1440.png` |
| Today solved: the tick and "Play again" (past days as footprints) | `games-map-solved-1440.png` |
| The weekend's small / long switch | `games-weekend-switch-1440.png` |
| Keyboard focus on today's stop | `games-map-focus-1440.png` |

Phone sanity shot (phone play is parked; nothing broken or cut off, the stops sit behind the stacked cards): `games-map-390.png`.

## The question for Snow

Do the world page and the quest path get your OK in the three lights as they are? The one thing that differs from the mockup on purpose: the panels are the News desk's daylight glass, a shade deeper than the mockup's, because that is what keeps the text readable over the bright sky without dimming the world. If you would rather have the airier glass back, the trade is a duskier sky on the right third of the map.

## For the lead dev (not the designer's to change)

- A past day without a game is labelled "Mon · ?" (page-lib's `stopLabel`): "Mon" alone, or "Mon · Missed", would read better; a future day's "Thu · ?" is fine as "not known yet".
- After a solve, Wila's capsule line still says "Today's game is ready: logic, about 8 minutes." because the day file's nudge wins over the house's solved line in `wilaLineFor`; once today is solved, the solved line ("Solved. Another round is practice: no XP, all glory.") is the truer one.
- On the phone the map's stops sit behind the stacked capsule and card; parked with phone play, just noting it.
