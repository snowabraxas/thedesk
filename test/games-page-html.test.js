// app/desks/games/page-html.js: the Games world page's markup, fed hostile stops, lines and summaries.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { asideView, stopsFor } from '../app/desks/games/page-lib.js';
import { ICON, asideHtml, noGameHtml, pathSvg, pct, rankPillHtml, stopsHtml, streakPillHtml, toggleLabel, weekCardHtml, weekendSwitchHtml } from '../app/desks/games/page-html.js';

const EVIL = `<img src=x onerror=alert(1)>"'&<script>alert(2)</script>`;
const ESCAPED = '&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;&lt;script&gt;alert(2)&lt;/script&gt;';
const WED = '2026-12-02';
const count = (html, re) => (html.match(re) || []).length;
const line = (date, over = {}) => ({
  date, slot: 'day', round: 1, kind: 'logic', format: 'mini-grid', difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 213, puzzles: 1, solved: 1,
  at: `${date}T13:05:00.000Z`, ...over,
});
const keyed = (...lines) => Object.fromEntries(lines.map((l) => [`${l.date}/${l.slot}/${l.round}`, l]));
const clean = (html) => {
  assert.ok(!html.includes('<img'), 'no image tag');
  assert.ok(!html.includes('<script'), 'no script tag');
};

describe('page-html: the stops and the path', () => {
  const history = keyed(line('2026-11-30', { kind: EVIL }), line('2026-12-01', { kind: 'numbers', result: 'gave-up', solved: 0 }));
  const stops = stopsFor({ date: WED, history });

  test('seven buttons placed by per cent, today with aria-current="step", the marks in the dots', () => {
    const html = stopsHtml(stops);
    assert.equal(count(html, /<button type="button" class="gstop /g), 7);
    assert.equal(count(html, /aria-current="step"/g), 1);
    assert.match(html, /<button type="button" class="gstop today" data-stop="wed" style="left:41\.87%;top:51\.22%" aria-label="Wednesday, today’s game" aria-current="step">/);
    assert.match(html, /<button type="button" class="gstop solved" data-stop="mon" style="left:12\.56%;top:82\.04%"/);
    assert.match(html, /class="gstop ahead big" data-stop="fri"[^>]*><span class="gdot" aria-hidden="true">★<\/span><span class="glabel glass">Fri · The Tower<\/span>/);
    assert.match(html, /class="gstop ahead big" data-stop="sun"[^>]*><span class="gdot" aria-hidden="true">★<\/span><span class="glabel glass">Sun · Castle<\/span>/);
    assert.match(html, /data-stop="mon"[^>]*><span class="gdot" aria-hidden="true">✓<\/span>/);
    assert.match(html, /data-stop="wed"[^>]*><span class="gdot" aria-hidden="true">●<\/span>/);
    assert.match(html, /data-stop="tue"[^>]*><span class="gdot" aria-hidden="true"><\/span>/, 'a missed day has no mark');
    assert.match(html, /class="gstop missed" data-stop="tue"/);
  });

  test('a kind from the progress file is escaped in the label and the name', () => {
    const html = stopsHtml(stops);
    clean(html);
    assert.ok(html.includes(`<span class="glabel glass">Mon · ${ESCAPED}</span>`), 'the label is text');
    assert.ok(html.includes(`aria-label="Monday, ${ESCAPED}, solved"`), 'the name is text');
  });

  test('today-solved keeps aria-current and shows the tick', () => {
    const solved = stopsFor({ date: WED, history: keyed(line(WED)) });
    const html = stopsHtml(solved);
    assert.match(html, /class="gstop today-solved" data-stop="wed"[^>]*aria-current="step"><span class="gdot" aria-hidden="true">✓<\/span>/);
  });

  test('a stop with a broken position lands at 0, never in the style as text', () => {
    const html = stopsHtml([{ ...stops[0], x: EVIL, y: NaN, state: 'solved' }]);
    assert.match(html, /style="left:0%;top:0%"/);
    clean(html);
    assert.equal(pct(12.345), '12.35');
    assert.equal(pct(-3), '0');
    assert.equal(pct(140), '100');
    assert.equal(pct('abc'), '0');
    assert.equal(pct(Infinity), '0');
  });

  test('the path is an SVG in the plate’s space, with only numbers in its points', () => {
    const html = pathSvg('210,772 560,726 700,482');
    assert.match(html, /^<svg class="gpath" viewBox="0 0 1672 941" preserveAspectRatio="none" aria-hidden="true" focusable="false"><polyline points="210,772 560,726 700,482" /);
    const hostile = pathSvg(`210,772 ${EVIL}`);
    assert.match(hostile, /points="[0-9.,\s-]*"/, 'anything but digits, dots, commas, dashes and spaces is dropped');
    assert.ok(!hostile.includes('alert') && !hostile.includes('&lt;'), 'nothing of the text survives');
    assert.equal(pathSvg(null), pathSvg(''));
  });
});

describe('page-html: the week card and the capsule pieces', () => {
  test('the week card: the line, the count, the big button; every string escaped', () => {
    const html = weekCardHtml({ mapLine: EVIL, solved: 2, playLabel: EVIL });
    clean(html);
    assert.match(html, /<p class="gmapline">&lt;img/);
    assert.match(html, /<span class="pill">2 solved<\/span><span class="pill">Tower on Friday<\/span><span class="pill">Weekend island<\/span>/);
    assert.match(html, /<button type="button" class="gplaybtn" data-games-play>&lt;img/);
    assert.match(weekCardHtml({ mapLine: 'x', solved: 'many', playLabel: 'Play' }), /0 solved/);
  });

  test('the rank pill: number, name and bar, with the XP to the next rank for screen readers', () => {
    const html = rankPillHtml({ number: 7, name: EVIL, next_name: EVIL, xp_in: 340, xp_span: 500, pct: 68 });
    clean(html);
    assert.match(html, /^<span class="gnum" aria-hidden="true">7<\/span><span class="sr">Rank 7: <\/span><span class="gname">&lt;img/);
    assert.match(html, /<span class="sr">, 340 of 500 XP to &lt;img/);
    assert.match(html, /<span class="gbar" aria-hidden="true"><span style="width:68%"><\/span><\/span>$/);
    assert.match(rankPillHtml({ number: 10, name: 'Top', next_name: null, xp_in: 0, xp_span: 0, pct: 100 }), /<span class="sr">, top rank<\/span>/);
  });

  test('the streak pill and the toggle label', () => {
    const html = streakPillHtml(EVIL);
    clean(html);
    assert.ok(html.startsWith(ICON.flame));
    assert.match(html, /<span class="sr">Streak: <\/span>&lt;img/);
    assert.equal(toggleLabel('map'), 'Play');
    assert.equal(toggleLabel('play'), 'See the map');
  });
});

describe('page-html: the aside', () => {
  const summary = { rank: { number: 7, name: EVIL, next_name: EVIL, xp_in: 340, xp_span: 500 }, levels: { deduction: { level: 8, points: 750, pct: 50 }, logic: { level: 7, points: 600, pct: 0 } } };
  const stops = stopsFor({ date: WED, history: keyed(line('2026-11-30')) });
  const html = asideHtml(asideView(summary, stops));

  test('three glass cards with h2s; the rank name and the next rank are text', () => {
    clean(html);
    assert.deepEqual([...html.matchAll(/<h2 id="(\w+)">([^<]+)<\/h2>/g)].map((m) => [m[1], m[2]]), [['gamesRankTitle', 'Contestant rank'], ['gamesSkillsTitle', 'Skill levels'], ['gamesDotsTitle', 'This week']]);
    assert.equal(count(html, /<section class="glass gcard"/g), 3);
    assert.match(html, /<span class="gbig" aria-hidden="true">7<\/span><div><p class="grname"><span class="sr">Rank 7: <\/span>&lt;img/);
    assert.match(html, /<p class="grline">340 of 500 XP to &lt;img/);
    assert.match(html, /<div class="gxp" aria-hidden="true"><div style="width:68%"><\/div><\/div>/);
    assert.match(html, /<p class="gtop">Top rank: Devil’s Plan contestant<\/p>/);
  });

  test('seven skill bars in the PRD’s order, the strongest marked', () => {
    const items = [...html.matchAll(/<li( class="strong")?><span class="gsname">(\w+)<\/span><span class="gsbar" aria-hidden="true"><span style="width:(\d+)%"><\/span><\/span><span class="gslv"><span class="sr">level <\/span><span aria-hidden="true">Lv <\/span>(\d+)<\/span><\/li>/g)];
    assert.deepEqual(items.map((m) => m[2]), ['Logic', 'Numbers', 'Words', 'Patterns', 'Memory', 'Spatial', 'Deduction']);
    assert.deepEqual(items.map((m) => !!m[1]), [false, false, false, false, false, false, true]);
    assert.deepEqual(items.map((m) => m[4]), ['7', '1', '1', '1', '1', '1', '8']);
    assert.deepEqual(items.map((m) => m[3]), ['60', '0', '0', '0', '0', '0', '75']);
  });

  test('the week’s seven dots carry their state and a spoken name', () => {
    const dots = [...html.matchAll(/<li><span class="gday ([\w-]+)" aria-hidden="true">([^<]*)<\/span><span class="sr">(\w+): ([^<]+)<\/span><span aria-hidden="true">(\w+)<\/span><\/li>/g)];
    assert.deepEqual(dots.map((m) => `${m[5]}:${m[1]}:${m[2]}`), ['Mon:solved:✓', 'Tue:missed:', 'Wed:today:●', 'Thu:ahead:', 'Fri:ahead:★', 'Sat:ahead:', 'Sun:ahead:★']);
    assert.equal(dots[2][4], 'today');
    const done = asideHtml(asideView(null, stopsFor({ date: WED, history: keyed(line(WED)) })));
    assert.match(done, /<span class="gday today-solved" aria-hidden="true">✓<\/span><span class="sr">Wed: today, solved<\/span>/);
  });

  test('before the summary loads: the first rank and level 1 everywhere, no markup from nowhere', () => {
    const blank = asideHtml(asideView(null, []));
    assert.match(blank, /<p class="grline">0 of 100 XP to Puzzle Rookie<\/p>/);
    assert.equal(count(blank, /Lv <\/span>1<\/span>/g), 7);
    assert.doesNotMatch(blank, /class="strong"/);
    assert.match(blank, /<ul class="gdots"><\/ul>/);
  });
});

describe('page-html: the weekend switch and the empty window', () => {
  test('two buttons with aria-pressed, the chosen slot on; disabled while a round is playing', () => {
    const day = weekendSwitchHtml('day');
    assert.match(day, /<div class="gswitch glass" role="group" aria-label="Choose today’s game">/);
    assert.match(day, /<button type="button" data-slot="day" aria-pressed="true">Smaller game · 8 min<\/button>/);
    assert.match(day, /<button type="button" data-slot="long" aria-pressed="false">Long game · 25 min<\/button>/);
    const long = weekendSwitchHtml('long', { disabled: true, dayMinutes: 6, longMinutes: 30 });
    assert.match(long, /data-slot="day" aria-pressed="false" aria-disabled="true">Smaller game · 6 min</);
    assert.match(long, /data-slot="long" aria-pressed="true" aria-disabled="true">Long game · 30 min</);
    assert.doesNotMatch(day, /aria-disabled/);
    assert.match(weekendSwitchHtml('day', { dayMinutes: EVIL, longMinutes: -4 }), /· 0 min.*· 0 min/s, 'minutes are numbers or nothing');
  });

  test('no game: a frosted note, never a blank', () => {
    assert.match(noGameHtml(), /^<div class="gnogame frost"><p><strong>No game has landed yet\.<\/strong>/);
  });
});
