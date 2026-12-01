// app/desks/games/progress-html.js: the progress and milestones page's markup in both looks, fed hostile
// names from the ladder, the catalogue and the history.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { badgeCatalog, ladder as serverLadder, summarize } from '../server/games-progress.js';
import { LOAD_FAILED_LINE, progressView } from '../app/desks/games/progress-lib.js';
import { ICON, bestsHtml, cardHtml, climbHtml, ladderHtml, ladderPathSvg, lookSwitchHtml, milestonesHtml, noticeHtml, num, progressHtml, radarSvg, roundsHtml, skillTilesHtml, timelineHtml } from '../app/desks/games/progress-html.js';
import { toggleLabel } from '../app/desks/games/page-html.js';

const EVIL = `<img src=x onerror=alert(1)>"'&<script>alert(2)</script>`;
const ESCAPED = '&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;&lt;script&gt;alert(2)&lt;/script&gt;';
const WED = '2026-12-02';
const count = (html, re) => (html.match(re) || []).length;
const clean = (html) => {
  assert.ok(!html.includes('<img'), 'no image tag');
  assert.ok(!html.includes('<script'), 'no script tag');
  assert.ok(!html.includes('undefined') && !html.includes('NaN') && !html.includes('[object'), 'nothing half-drawn');
};
const line = (date, over = {}) => ({
  date, slot: 'day', round: 1, kind: 'logic', format: 'mini-grid', difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 213, puzzles: 1, solved: 1,
  at: `${date}T13:05:00-05:00`, ...over,
});
const keyed = (...lines) => Object.fromEntries(lines.map((l) => [`${l.date}/${l.slot}/${l.round}`, l]));

// A short history with a hostile kind (the server skips that line in its summary, as a hand edit; the
// page still lists it, as text), and the server's lists with a hostile rank name and badge.
const HISTORY = keyed(
  line('2026-11-16', { kind: EVIL }),
  line('2026-11-18', { kind: 'words', time_s: 180 }),
  line('2026-11-20', { puzzles: 3, solved: 3, time_s: 1450 }),
  line('2026-11-30', { time_s: 190 }),
  line('2026-12-01', { kind: 'numbers', format: 'iq-patterns', result: 'assisted', hints: 1, time_s: 250 }),
);
const SUMMARY = summarize(HISTORY, { today: WED });
const LADDER = serverLadder().map((r) => (r.number === 2 ? { ...r, name: EVIL } : r));
const CATALOG = badgeCatalog().map((b) => (b.id === 'tower' ? { ...b, name: EVIL, description: EVIL } : b.id === 'clean-10' ? { ...b, name: `${EVIL}10`, description: EVIL } : b));
const VIEW = progressView({ summary: SUMMARY, history: HISTORY, ladder: LADDER, catalog: CATALOG, today: WED });
const EMPTY = progressView({ today: WED });

describe('progress-html: the switch and the shared pieces', () => {
  test('the look switch: two buttons with aria-pressed, the chosen one on; anything else means the climb', () => {
    const a = lookSwitchHtml('a');
    assert.equal(a, '<div class="gp-look glass" role="group" aria-label="How to show your progress"><button type="button" data-look="a" aria-pressed="true">The climb</button><button type="button" data-look="b" aria-pressed="false">The card</button></div>');
    assert.match(lookSwitchHtml('b'), /data-look="a" aria-pressed="false".*data-look="b" aria-pressed="true"/);
    assert.equal(lookSwitchHtml(EVIL), a);
    assert.equal(toggleLabel('progress'), 'Back to today');
  });

  test('the recent rounds: a pill per round with its dot and spoken state; the hostile kind is text', () => {
    const html = roundsHtml(VIEW);
    clean(html);
    assert.match(html, /^<section class="gp-rounds glass" aria-labelledby="gpRoundsTitle"><h2 id="gpRoundsTitle" class="gp-h2">Recent rounds<\/h2><ol>/);
    assert.equal(count(html, /<li class="pill">/g), 5);
    assert.match(html, /<li class="pill"><span class="gp-ok" aria-hidden="true"><\/span><span class="sr">solved: <\/span><b>Tue<\/b> Numbers · 1 hint · 4:10 · \+20<\/li>/);
    assert.match(html, /<b>Fri<\/b> The Tower · clean · 24:10 · \+120<\/li>/);
    assert.ok(html.includes(`<b>Mon</b> ${ESCAPED} · clean · 3:33 · +40</li>`), 'the kind from the file is escaped');
    assert.match(roundsHtml(EMPTY), /<p class="gp-empty">No rounds yet\. Today’s game is the first\.<\/p><\/section>$/);
  });

  test('the progress couldn’t be read: both looks carry the house’s frost note, announced as a status, in their own column; nothing otherwise', () => {
    const failed = progressView({ today: WED, failed: true });
    const note = `<div class="gnogame frost gp-notice" role="status"><p>${LOAD_FAILED_LINE}</p></div>`;
    assert.equal(noticeHtml(failed), note);
    // A: at the top of the aside, never over the ladder; B: above the card.
    assert.ok(progressHtml(failed, 'a').includes(`<aside class="gp-aside" aria-label="Skill levels and milestones">\n${note}<section class="gp-panel glass" aria-labelledby="gpSkillsTitle">`));
    assert.ok(progressHtml(failed, 'b').includes(`<div class="gp-bleft">\n${note}<article class="gp-card frost" aria-labelledby="gpCardTitle">`));
    assert.equal(count(progressHtml(failed, 'a'), /gp-notice/g), 1);
    assert.equal(count(progressHtml(failed, 'b'), /gp-notice/g), 1);
    assert.equal(noticeHtml(EMPTY), '');
    assert.equal(count(progressHtml(EMPTY, 'a'), /gp-notice/g) + count(progressHtml(EMPTY, 'b'), /gp-notice/g) + count(progressHtml(VIEW, 'a'), /gp-notice/g), 0, 'no note when the progress loaded');
    const hostile = noticeHtml({ ...failed, notice: EVIL });
    clean(hostile);
    assert.ok(hostile.includes(`<p>${ESCAPED}</p>`));
  });

  test('num and the path: only numbers reach SVG attributes and custom properties', () => {
    assert.equal(num(12.345), '12.35');
    assert.equal(num('7'), '7');
    assert.equal(num(EVIL), '0');
    assert.equal(num(Infinity), '0');
    const svg = ladderPathSvg({ climbed: `130,768 ${EVIL}`, stretch: { x1: EVIL, y1: 1, x2: 2, y2: 3, pct: 140 }, ahead: '1,2' });
    clean(svg);
    assert.match(svg, /^<svg class="gp-path" viewBox="0 0 1672 941" preserveAspectRatio="none" aria-hidden="true" focusable="false"><polyline points="[0-9.,\s-]*" class="gp-done"\/>/);
    assert.match(svg, /<line x1="0" y1="1" x2="2" y2="3" class="gp-dots"\/><line x1="0" y1="1" x2="2" y2="3" pathLength="100" class="gp-walked" style="stroke-dasharray:100 100"\/>/);
    assert.doesNotMatch(svg, /alert|&lt;/);
    assert.doesNotMatch(ladderPathSvg({ climbed: '1,2', stretch: null, ahead: '' }), /<line/);
  });
});

describe('progress-html: A, the climb', () => {
  const html = climbHtml(VIEW);

  test('the ladder: ten stop buttons on the plate, one aria-current="step", the tick on climbed ones, the star at the summit, "you are here" over the current one', () => {
    clean(html);
    assert.equal(count(html, /<button type="button" class="gp-stop /g), 10);
    assert.equal(count(html, /aria-current="step"/g), 1);
    assert.match(html, /<button type="button" class="gp-stop climbed" data-rank="1" style="--x:130;--y:768" aria-label="Rank 1, Newcomer, reached 16 November"><span class="gp-dot" aria-hidden="true"><svg class="ic"/);
    assert.match(html, /class="gp-stop now" data-rank="2" style="--x:400;--y:748" aria-label="Rank 2, &lt;img[^"]*your rank since 20 November\. 120 of 150 XP; 30 to Pattern Spotter" aria-current="step"><span class="gp-dot" aria-hidden="true">2<\/span><span class="gp-tag glass"><b>&lt;img/);
    assert.match(html, /class="gp-stop ahead summit" data-rank="10"[^>]*aria-label="Rank 10, Devil&#39;s Plan contestant, the summit, at 3500 XP"><span class="gp-dot" aria-hidden="true">★<\/span><span class="gp-tag glass">10 · Devil&#39;s Plan contestant <small>summit<\/small><\/span>/);
    assert.match(html, /<span class="gp-you" style="--x:400;--y:748" aria-hidden="true">You are here<\/span>/);
    assert.match(html, /<nav class="gp-ladder" aria-label="The rank ladder: ten ranks up the cliffs"><svg class="gp-path"/);
  });

  test('a pin per earned badge, placed on the plate, with its name and date in the label and the tip; a hostile badge name is text', () => {
    const pins = [...html.matchAll(/<button type="button" class="gp-pin" data-badge="([\w-]+)" style="--x:(\d+);--y:(\d+)" aria-label="([^"]*)">/g)];
    assert.deepEqual(pins.map((m) => m[1]), ['tower', 'first-solve', 'first-clean']);
    assert.deepEqual(pins.map((m) => [m[2], m[3]]), [['470', '158'], ['225', '690'], ['545', '690']]);
    assert.ok(pins[0][4].startsWith(`Badge: ${ESCAPED}, earned 20 November. ${ESCAPED}`));
    assert.ok(html.includes(`<span class="gp-tip" aria-hidden="true"><b>${ESCAPED}</b> · 20 Nov</span>`));
    assert.equal(count(ladderHtml(EMPTY), /class="gp-pin"/g), 0);
  });

  test('the seven skill tiles in the PRD’s order, the strongest marked, the best time or none', () => {
    const tiles = [...html.matchAll(/<li class="gp-tile pill( best)?"><div class="gp-top"><span class="gp-name">(\w+)<\/span><span class="gp-lv"><span class="sr">level <\/span><span aria-hidden="true">Lv <\/span>(\d+)<\/span><\/div><div class="gp-bar" role="img" aria-label="(\d+)% of the way to level 10"><span style="width:(\d+)%"><\/span><\/div><span class="gp-cap">([^<]*)<\/span><\/li>/g)];
    assert.deepEqual(tiles.map((m) => m[2]), ['Logic', 'Numbers', 'Words', 'Patterns', 'Memory', 'Spatial', 'Deduction']);
    assert.deepEqual(tiles.map((m) => !!m[1]), [true, false, false, false, false, false, false]);
    assert.deepEqual(tiles.map((m) => m[6]), ['Best 3:10 · strongest', 'Best 4:10', 'Best 3:00', 'No best time yet', 'No best time yet', 'No best time yet', 'No best time yet']);
    assert.deepEqual(tiles.map((m) => m[4]), ['10', '3', '5', '0', '0', '0', '0']);
    assert.equal(tiles[0][4], tiles[0][5]);
    assert.match(skillTilesHtml(VIEW), /^<section class="gp-panel glass" aria-labelledby="gpSkillsTitle"><div class="gp-head"><h2 id="gpSkillsTitle" class="gp-h2">Skill levels<\/h2>/);
  });

  test('the milestones panel: earned with dates, then still to earn with how far; names and descriptions escaped; it is the rail’s target', () => {
    const m = milestonesHtml(VIEW);
    clean(m);
    assert.match(m, /^<section class="gp-panel glass" id="gamesMilestones" aria-labelledby="gpMilestonesTitle" tabindex="-1"><div class="gp-head"><h2 id="gpMilestonesTitle" class="gp-h2">Milestones<\/h2><span class="gp-cap muted">3 of 8 badges · 3 clean solves<\/span><\/div>/);
    const earned = [...m.matchAll(/<li class="gp-badge" title="([^"]*)"><i aria-hidden="true"><svg[^>]*>.*?<\/svg><\/i><span class="gp-name">([^<]*)<\/span><time datetime="([\d-]+)">([^<]*)<\/time><span class="sr">\. ([^<]*)<\/span><\/li>/g)];
    assert.deepEqual(earned.map((x) => `${x[2]} ${x[4]}`), [`${ESCAPED} 20 Nov`, 'First solve 18 Nov', 'Clean start 18 Nov']);
    assert.equal(earned[0][1], ESCAPED, 'the description is escaped in the title');
    assert.equal(earned[0][3], '2026-11-20');
    const next = [...m.matchAll(/<li class="gp-badge next" title="[^"]*"><i aria-hidden="true"><svg[^>]*>.*?<\/svg><\/i><span class="gp-name">([^<]*)<\/span><span class="gp-to">([^<]*)<\/span>/g)];
    assert.deepEqual(next.map((x) => `${x[1]}: ${x[2]}`), [`${ESCAPED}10: 7 to go`, 'Fifty clean: 47 to go', 'Seven days: 5 days to go', 'Thirty days: 28 days to go', 'Weekend double: both weekend games in one day']);
    assert.match(m, /<p class="gp-subhead">Still to earn<\/p>/);
    assert.equal(count(html, /id="gamesMilestones"/g), 1);
    const empty = milestonesHtml(EMPTY);
    assert.match(empty, /<p class="gp-empty">No badges yet\. The first solve earns the first\.<\/p><p class="gp-subhead">Still to earn<\/p>/);
    assert.equal(count(empty, /class="gp-badge next"/g), 8);
  });

  test('the whole of A from an empty history draws without a hole', () => {
    const a = climbHtml(EMPTY);
    clean(a);
    assert.equal(count(a, /class="gp-stop /g), 10);
    assert.match(a, /class="gp-stop now" data-rank="1"/);
    assert.equal(count(a, /class="gp-tile pill"/g), 7);
    assert.match(a, /No rounds yet/);
    assert.equal(progressHtml(EMPTY, 'a'), a);
    assert.equal(progressHtml(EMPTY, EVIL), a, 'anything but b is the climb');
  });
});

describe('progress-html: B, the contestant card', () => {
  const html = cardHtml(VIEW);

  test('the card: the ring with the rank and its XP, the name and the rank as text, the XP line, the chips', () => {
    clean(html);
    assert.match(html, /<article class="gp-card frost" aria-labelledby="gpCardTitle">/);
    assert.match(html, /<div class="gp-ring" role="img" aria-label="Rank 2, 120 of 150 XP into the rank"><svg viewBox="0 0 120 120" aria-hidden="true" focusable="false"><circle class="gp-track" cx="60" cy="60" r="52"\/><circle class="gp-fill" cx="60" cy="60" r="52" pathLength="100" style="stroke-dasharray:80 100"\/><\/svg><div class="gp-mid" aria-hidden="true"><b>2<\/b><small>Rank<\/small><\/div><\/div>/);
    assert.match(html, /<h2 id="gpCardTitle" class="gp-cname">Snow<\/h2>\s*<p class="gp-crank"><span class="sr">Rank 2: <\/span>&lt;img/);
    assert.match(html, /<p class="gp-xp">120 of 150 XP · 30 to Pattern Spotter · summit: Devil&#39;s Plan contestant<\/p>/);
    assert.match(html, /<div class="gp-xpbar" aria-hidden="true"><span style="width:80%"><\/span><\/div>/);
    assert.match(html, /<div class="gp-chips"><span><svg[^>]*>.*?<\/svg>2-day streak<\/span><span><svg[^>]*>.*?<\/svg>3 clean solves<\/span><span><svg[^>]*>.*?<\/svg>3 badges<\/span><span>Contestant since 16 Nov<\/span><\/div>/);
    assert.match(html, /<div class="gp-strap"><span class="gp-slot" aria-hidden="true"><\/span><span>The Desk · Games<\/span><span>Contestant card<\/span><\/div>/);
  });

  test('the radar: an SVG with five rings, seven axes, the area and seven points, each kind labelled with its level', () => {
    const svg = radarSvg(VIEW);
    assert.match(svg, /^<svg class="gp-radar" viewBox="0 0 316 244" role="img" aria-label="Skill levels: logic 2, numbers 1, words 1, patterns 1, memory 1, spatial 1, deduction 1, out of 10">/);
    assert.equal(count(svg, /<polygon class="gp-grid" points="[0-9.,\s-]+"\/>/g), 5);
    assert.equal(count(svg, /<line class="gp-axis" x1="158" y1="126" x2="[0-9.]+" y2="[0-9.]+"\/>/g), 7);
    assert.equal(count(svg, /<polygon class="gp-area" points="[0-9.,\s-]+"\/>/g), 1);
    const pts = [...svg.matchAll(/<circle class="gp-pt" cx="([0-9.]+)" cy="([0-9.]+)" r="4.5"\/><text x="[0-9.]+" y="[0-9.]+" text-anchor="(start|middle|end)">(\w+)<\/text><text class="gp-lvt" x="[0-9.]+" y="[0-9.]+" text-anchor="(start|middle|end)">Lv (\d+)<\/text>/g)];
    assert.equal(pts.length, 7);
    assert.deepEqual(pts.map((m) => m[4]), ['Logic', 'Numbers', 'Words', 'Patterns', 'Memory', 'Spatial', 'Deduction']);
    assert.deepEqual(pts.map((m) => m[6]), ['2', '1', '1', '1', '1', '1', '1']);
    assert.deepEqual([pts[0][1], pts[0][2], pts[0][3]], ['158', '110.4', 'middle'], 'logic at level 2 sits straight above the centre');
    assert.equal(count(radarSvg(EMPTY), /class="gp-pt"/g), 7);
  });

  test('the best times, strongest first, with a level chip, the time and its date, or none yet', () => {
    const rows = [...bestsHtml(VIEW).matchAll(/<li><span class="gp-k">(\w+)<\/span><span class="gp-lvc( top)?"><span class="sr">level <\/span><span aria-hidden="true">Lv <\/span>(\d+)<\/span>(.*?)<\/li>/g)];
    assert.deepEqual(rows.map((m) => `${m[1]} ${m[3]}${m[2] ? ' top' : ''}`), ['Logic 2 top', 'Words 1', 'Numbers 1', 'Patterns 1', 'Memory 1', 'Spatial 1', 'Deduction 1'], 'by level, then points');
    assert.equal(rows[0][4], '<span class="gp-t">3:10</span><span class="gp-d">30 Nov</span>');
    assert.equal(rows[3][4], '<span class="gp-t muted">–</span><span class="gp-d">no time yet</span>');
  });

  test('the timeline: next up, then earned, newest first; rank-ups numbered, badges with icons; names escaped; it is the rail’s target', () => {
    const t = timelineHtml(VIEW);
    clean(t);
    assert.match(t, /^<section class="gp-timeline glass" id="gamesMilestones" aria-labelledby="gpMilestonesTitle" tabindex="-1"><div class="gp-head"><h2 id="gpMilestonesTitle" class="gp-h2">Milestones<\/h2><span class="gp-cap muted">3 of 8 badges · 3 clean solves<\/span><\/div><ol><li class="gp-soonhead">Next up<\/li>/);
    assert.match(t, /<li class="next"><span class="gp-when">30 XP<\/span><span class="gp-node next" aria-hidden="true"><svg[^>]*>.*?<\/svg><\/span><span class="gp-what">Pattern Spotter, rank 3 <small>· one clean solve, or one Tower<\/small><\/span><\/li>/);
    assert.ok(t.includes(`<li class="next"><span class="gp-when">7 more</span><span class="gp-node next" aria-hidden="true"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${'<path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z"/><path d="M9 12l2 2 4-4"/>'}</svg></span><span class="gp-what">${ESCAPED}10</span></li>`));
    assert.match(t, /<li class="next"><span class="gp-when">any Sat<\/span>.*?<span class="gp-what">Weekend double <small>· both weekend games in one day<\/small><\/span><\/li>/);
    assert.match(t, /<li class="gp-soonhead">Earned<\/li><li><time datetime="2026-11-20">20 Nov<\/time><span class="gp-node" aria-hidden="true"><svg[^>]*>.*?<\/svg><\/span><span class="gp-what">&lt;img[^<]*<small>· all three, 24:10<\/small><\/span><\/li><li><time datetime="2026-11-20">20 Nov<\/time><span class="gp-node rank" aria-hidden="true">2<\/span><span class="gp-what">&lt;img[^<]*<small>· rank 2, 100 XP<\/small><\/span><\/li>/);
    assert.match(t, /<li><time datetime="2026-11-18">18 Nov<\/time><span class="gp-node" aria-hidden="true">.*?<\/span><span class="gp-what">First solve <small>· Newcomer, day one<\/small><\/span><\/li>/);
    assert.equal(count(html, /id="gamesMilestones"/g), 1);
    const empty = timelineHtml(EMPTY);
    assert.match(empty, /<li class="gp-soonhead">Next up<\/li>/);
    assert.doesNotMatch(empty, /Earned/);
    assert.equal(count(empty, /<li class="next">/g), 9);
  });

  test('the whole of B from an empty history draws without a hole, and progressHtml picks it for b', () => {
    const b = cardHtml(EMPTY);
    clean(b);
    assert.match(b, /aria-label="Rank 1, 0 of 100 XP into the rank"/);
    assert.match(b, /<circle class="gp-fill none" [^>]*style="stroke-dasharray:0 100"\/>/, 'the empty ring hides its fill (a round cap would show a dot)');
    assert.doesNotMatch(cardHtml(VIEW), /gp-fill none/);
    assert.match(b, /<p class="gp-xp">0 of 100 XP · 100 to Puzzle Rookie · summit: Devil&#39;s Plan contestant<\/p>/);
    assert.match(b, /<div class="gp-chips"><span><svg[^>]*>.*?<\/svg>No streak yet<\/span><span><svg[^>]*>.*?<\/svg>0 clean solves<\/span><span><svg[^>]*>.*?<\/svg>0 badges<\/span><span>Contestant from today<\/span><\/div>/);
    assert.match(b, /No rounds yet/);
    assert.equal(progressHtml(EMPTY, 'b'), b);
    assert.ok(ICON.tick.startsWith('<svg class="ic"'));
  });

  test('at the top rank the card says so and the ring is full', () => {
    const history = keyed(...Array.from({ length: 30 }, (_, i) => line(`2026-10-${String(i + 1).padStart(2, '0')}`, { puzzles: 3, solved: 3, time_s: 1200 })));
    const v = progressView({ summary: summarize(history, { today: '2026-11-01' }), history, ladder: LADDER, catalog: CATALOG, today: '2026-11-01' });
    const b = cardHtml(v);
    assert.match(b, /aria-label="Rank 10, the top rank"/);
    assert.match(b, /style="stroke-dasharray:100 100"/);
    assert.match(b, /<p class="gp-xp">Top rank: Devil&#39;s Plan contestant · 3600 XP<\/p>/);
  });
});
