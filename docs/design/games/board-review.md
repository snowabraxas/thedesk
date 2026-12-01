# The chessboard in the room (G-7): the look

Designer's note, 1 Dec 2026, branch `g7-board-design`. The chessboard already opens Games; this is how it shows whether today's game is waiting or done, in every light and on a phone. Only `app/style.css` changed (one block after the TV's, plus one line in each of the two small-painting media blocks), with tests in `test/app.test.js`. The developer wires the markup and the classes on `g7-board`.

Screenshots are in `docs/screens/` (not committed): `games-board-<waiting|done>-<morning|golden|night>-<1440|390>.png`, the 1440 close-ups at twice the pixels (`…-1440-closeup.png`), the morning close-up with keyboard focus (`…-morning-1440-closeup-focus.png`), the phone at 320 and 844x390 in the morning (`…-morning-320.png`, `…-morning-844x390.png`), a 768 tablet (`…-morning-768.png`), and the rosy-brown alternative at 1440 for comparison (`games-board-done-<light>-1440-option-rosy-closeup.png`; the option only changes the mark, so there are no waiting shots of it).

## The look

**Waiting** (`.hs.board.game-waiting`): the board is lit. A pool of pale sky light sits on the squares, brightest in the middle of the board and fading out over the table's front edge, so the board looks like the one thing in the room that is ready for you. It fades in over 0.6 s and then breathes slowly (5.2 s, from .45 to .85, opacity only): the room's one ambient motion on this object, the same idea as the laptop's breathing glow and the TV's hum. Under reduced motion there is no breath: the board simply stays lit at .65. No mark in this state; the light is the cue (and the tag says "Games · today's game is waiting").

**Done** (`.hs.board.game-done`): the light is off and a small sky disc with the house check sits on the board's far corner, over the drawer behind the black pieces. It fades and scales in once (0.35 s) and never moves again. Calm and settled, like the TV's "on air" mark but in the Games colour.

**No game today / nothing yet**: neither class, so the board is just the painted board (its hover glow is now sky, in the board's own light).

**All three lights.** The sky light reads on all three plates: in the morning it is a cool pool beside the warm window light; at golden hour it is the one cool note on an orange board, which is exactly what makes it read; at night it reads like moonlight on the squares next to the amber lamp. The mark's beige ring separates it from the wood whatever the light.

## The colour decision: sky, not rosy brown

The mark and the light use the Games desk's sky tint `#9FD0DA` (`--games-sky`, `--games-glow: 159,208,218`, the same names and values as `app/desks/games/page.css`), not the house's rosy brown. Why:

1. **It reads on the board.** The board is warm orange-brown wood in every light, and rosy brown is the wood's own family. The rosy alternative (`…-option-rosy-closeup.png`) shows it: at golden hour the disc nearly dissolves into the board and only its beige ring is left. The sky disc reads in all three lights.
2. **It is the desk's own colour.** The identity rule (docs/design/lotus/desk-identities.md) gives each desk one signature accent for its highlights, and the TV's mark is rosy because rosy is *News's* accent, not because the room's marks are rosy. So the board signalling in sky is the same rule, applied.
3. **The light and the mark are one family.** The waiting light is sky too, so waiting and done look like two moods of one object, not two unrelated badges.
4. **It is not amber or yellow** (the test that refuses them passes), and it echoes the blue workout mat beside the board, so it sits naturally in that corner of the painting.

The check's dark-green stroke on the sky disc is 8.2:1 (rosy brown would be 5.6:1); the mark carries no text either way.

## The icon

The house check (`ICON.check`, `M5 12.5l4.5 4.5L19 7.5`), in the `.gmark` span the brief describes, drawn at 78% of the disc with stroke 2.4 (the TV's mark uses 2.2 for its thinner arcs). No other icon needed; the developer wires the markup exactly as briefed, with the mark **after** the tag inside the button, as the TV's is.

## Measured sizes

| | 1440x900 (laptop) | 390x844 (phone) |
| --- | --- | --- |
| Board's hotspot | 208.8 x 72.9 px | 56.5 x 19.8 px |
| Light (the `.glow`) | `inset: 5% -2% -5% -2%` of the box: an ellipse 217 x 73 px centred 55% down the box (on the squares; the pieces stand along the top) | 59 x 20 px, the same shape |
| Mark | 24 px (`clamp(16px, 1.7vw, 24px)`), centred at 82% of the width (x 159 to 183), top edge 2 px below the board's top, over the drawer behind the black pieces; beige ring 2 px | 14 px, centred at 20% (x 4 to 18), top edge 1 px above the board's top (it rides the edge), over the white pieces at the board's left end; ring 2 px |
| Mark to tag | 6.0 px (the tag shows 4 px above the board on hover or focus) | 10.8 px (the tag hangs 4 px under the board) |
| Tag "Games · solved today" | 162 x 30 px, 14 px Fredoka | "Games", 45 x 20 px, 10 px |

Other sizes: 320x700 box 46.4 x 16.2, mark to tag 7.2 px; 360x740 9.2 px; 430x740 12.8 px; 844x390 (phone sideways) box 122.4 x 42.8, mark 14 px at 82%, 9.6 px from the tag above; 768x1024 box 111.4 x 38.9, 6.0 px; 1024x768 mark 17.4 px, 6.0 px; 1280x800 mark 21.8 px, 6.0 px.

Why the mark changes corner on a phone: under 720 px the Games tag hangs under the board, and Workout's tag sits inside the top of its mat, which starts half a percent right of the board; at 320 and 360 the mat's tag reaches down to the board's top, so a mark on the right corner touched its ring. On the left end there is only the TV's tag, 12 px above. (The TV's mark moves corner on a phone for the same kind of reason.)

## Contrast: the tag over the three plates

Beige text on the tag's deep glass (`--glass-deep`, .88), measured against the plate's own pixels under the tag's box, unblurred (the tag's backdrop blur only averages, so these are the worst cases):

| | 1440 | 390 |
| --- | --- | --- |
| Morning | 7.40:1 (6.47 over the brightest pixels the tag could cover) | 7.32:1 |
| Golden hour | 7.35:1 (7.05) | 7.33:1 |
| Night | 7.38:1 (7.20) | 7.49:1 |

Every number is above 4.5:1. The mark has no text; its check on the sky disc is 8.2:1.

## What I checked

With a staged room (the developer's classes and mark added in the browser, reduced motion, frozen clock, en-CA, Toronto, the same way `scripts/screens.js` works), both states, in each case running N6's checks: every tag's letters hit-test on their own button; no tag or the mark covers another tag, a badge, Wila's orb, the HUD or Wila's card; the mark's 2 px ring touches none of them; the mark stays inside the board's box and over no other object's art (`data/room-art.json`); every pixel of the mark opens Games; every part of the chessboard's, the record player's, the mat's, the TV's and the bookcase's art opens its own object.

- 390x844, 320x700, 360x740, 430x740 (touch, all three lights at 390): all pass. The desk-list row under Wila reads "today's game is waiting" in bold beige (`.dl.open.new`) on one line at 390 (148 px for the words) and wraps to two tidy lines at 320 (the row grows from 58 to 62 px); "solved today" fits on one line everywhere. No new rule needed: the News row's rules carry it.
- 844x390 and 768x1024 (touch, the room stacked, the tag above the board): pass, mark 9.6 and 6.0 px from the tag.
- 1024x768, 1280x800, 1440x900 (mouse): the tag shows on hover and focus above the board; the mark starts 6.0 px below it at all three; the keyboard focus ring (beige with the midnight band) draws around the board with the tag and the mark both clear of it.
- No amber or yellow in the block; no blend mode; only `.hs.board.game-waiting .glow` animates, and `test/app.test.js` ("G-7 look") pins all of this: one slow opacity-only breath, lit at rest without motion, the mark still with its entrance under a second, 6 px from the tag at every size, the ring inside the box, pointer events, the sky tokens shared with the Games page.

One thing to know: the house hover glow (`.hs:hover .glow`) now shows in sky on the board, so hovering a *done* board lights it up as well as showing the check; that is the same hover every object has, in the board's own colour, and the tag says "solved today" either way. While a game waits the breath keeps going under the hover instead of jumping to full.

## For the developer

- Markup as briefed: `<button class="hs board" data-id="games">` with `.glow`, then `.tag` (`.tfull`, `.tshort`), then `<span class="gmark" aria-hidden="true">` holding `ICON.check`, after the tag. Toggle `game-waiting` and `game-done` (never both). The chessboard never gets `.new` (that is the laptop's badge rule).
- The words: full tag "Games · today's game is waiting" / "Games · solved today" / "Games · played today" / "Games · 1 of 2 done" / "Games · no game today"; short tag "Games"; the row's state is the part after "Games · ", with `.new` on the row while a game waits. All of them fit as the rules stand.
- `scripts/games-board-screens.js`: copy `checkTagLayout` from `scripts/screens.js` and read the board's mark as `.gmark` (the TV's check reads `.bmark`); the gap rule is the same 6 px. In the stacked room (under 980 px) scroll back to the top after pressing the Preview chip before hit-testing, as `screens.js` does; the chip sits under the painting there.
- Full-page phone shots: make the viewport as tall as the page and shoot it plain, as `screens.js`'s `shoot` does. Playwright's own `fullPage` capture on a mobile context drops `(hover:none)` for the capture, so every phone tag vanishes from the picture (the measurements before the shot are still right; only the image lies).
- Nothing else: no new tokens outside the block, no change to the TV, the tags or the hit areas.
