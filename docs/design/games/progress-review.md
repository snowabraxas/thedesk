# G-6 · The progress and milestones page: design review

30 Nov 2026 · branch `g6-progress` · for Snow's OK. Snow chose both directions of the proposal (`progress-proposal.md`): A, the climb, and B, the contestant card, with a switch at the top right of the page to flip between them. The developer built both on the real data; this is the designer's pass over that build.

## What changed from the build

The build followed the proposal closely. This pass is `app/desks/games/progress.css` (reworked), one line of markup order in `progress-html.js`, two pin coordinates in `progress-lib.js` with a test that keeps every pin clear of the ladder, and the screenshots. Every test stays green (1381).

**A · the climb**

- **Every earned badge is visible.** The build drew the pins under the rank tags, so the Ten clean pin hid under rank 8's "Strategist" tag. The pins now sit above the stops, and each has a spot of its own: Ten clean moved to the right of rank 8's tag, Seven days to the bridge right of rank 3's tag (the only two of the eight that could sit under a tag). A new test checks that no pin lands within any rank's dot or under its tag, whichever rank is current, so a future move can't bring the collision back. Pins also come after the ladder in the Tab order (the build tabbed through the pins before the stops).
- **The whole of A fits a 1440 × 900 screen.** The build's aside ran 80 px past the bottom (the milestones list was cut). The switch row now sits closer under the capsule, the skill tiles and the badge rows are a touch tighter (the proposal's spacing, not the build's looser one), and the aside reaches exactly the foot of the rounds strip. With every badge listed the aside ends at 870 px, and before the first game (eight badges still to earn) it still fits. On a shorter screen the page scrolls and the ladder stays put. I chose the fit over a scrolling panel: a list you glance at shouldn't hide behind its own scrollbar.
- **The rounds strip says it scrolls.** One row at the foot of the climb (two rows would cover the first stops' tags), with a thin beige scrollbar always on show under the pills and a fade at the strip's right edge; the pills snap into place.
- **The tags are the room's deep glass**, as the stops' labels on the map are, so "9 · Mastermind" and the summit read over the brightest sky (the build used a lighter tint).
- **Focus on the current stop** keeps its sky glow inside the beige ring and midnight halo (the world page's rule); the landing motion no longer blocks the hover scale once it has run.

**B · the contestant card**

- **The recent rounds under the card** are a tidy two-column list with the heading above (the build wrapped seven long pills into a ragged column 250 px tall).
- **The timeline's dashed line** runs through the centre of the nodes (it sat 7 px left of them).
- **The rail's Milestones** leaves the section a breath (20 px) from the top edge instead of flush against it.

**Both**

- The switch is the weekend switch's pattern: the pressed look is a beige pill with a soft shadow, the other a glass pill; its focus ring is the house's beige ring with the midnight halo.
- A badge's name can't break mid-word in the milestones list when its "how far" is long ("both weekend games in one day" wraps instead).
- Contrast measured over the real plates in all three lights, text hidden and the pixels behind each text block sampled: every pair is 4.5:1 or better at its worst 5% of pixels (the lowest: the rosy "Milestones" heading at 5.1 in morning light, the summit's star on its dashed dot at 5.1). Every button and pin is 44 px or more. The two entrance motions are 0.8 s (A: the pin lands) and 0.9 s (B: the ring draws), and reduced motion turns them off along with the strip's snapping.

## What to look at

All at 1440 × 900 in `docs/screens/` (the seeded history: rank 8 Strategist, a four-day streak, five badges, 26 clean solves).

| Shot | File |
| --- | --- |
| A, the climb, morning | `games-progress-a-morning-1440.png` |
| A, golden hour | `games-progress-a-golden-1440.png` |
| A, night | `games-progress-a-night-1440.png` |
| B, the card, morning | `games-progress-b-morning-1440.png` |
| B, golden hour | `games-progress-b-golden-1440.png` |
| B, night | `games-progress-b-night-1440.png` |
| A before the first game | `games-progress-a-empty-1440.png` |
| B before the first game | `games-progress-b-empty-1440.png` |
| B after the rail's Milestones (scrolled to the timeline) | `games-progress-milestones-1440.png` |
| Keyboard focus on the switch | `games-progress-switch-focus-1440.png` |

Phone sanity sheet (A: the ladder becomes a list, the columns stack, nothing cut off; the bottom rail is fixed, so it crosses the list in a full-page capture): `games-progress-a-390.png`.

Walked by hand: the switch (and its choice surviving a reload), Your progress and Milestones from the rail in both looks, Back to today, the three lights, a stop and a pin explaining themselves, Tab through the switch, the ladder and the pins.

## The question for Snow

Are both looks good to go live as they are, with the switch to flip between them? If one of them wants a change first, say which: the two most likely knobs are the aside's tint in A (it is a shade deeper than the capsule so the rosy headings clear the morning clouds) and whether B's recent rounds should be a scrolling strip like A's rather than the two-column list.

## For the lead dev (not the designer's to change)

- Two pins moved in `progress-lib.js`'s `PIN_XY` (clean-10 to 770,400 and streak-7 to 840,790), with the clearance test in `test/games-progress-lib.test.js`. The other six are where the proposal put them.
- The progress page is redrawn on every render (a refresh when the tab comes back, a round just recorded), and the landing motion in A runs again each time. Harmless, but a redraw while Snow is looking makes the pin hop; the glow ring on the map page has the same trait.
- The milestones list's "how far" lines are the lib's text; the longest ("both weekend games in one day") wraps to two lines in A's 340 px aside. Fine as it is; "both weekend games, one day" would keep it to one.
- `docs/screens/*.png` are ignored by git (the repo's rule for images), so the shots live in the worktree only; re-take them with the scratch script if the branch moves machines.
