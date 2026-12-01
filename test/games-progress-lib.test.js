// app/desks/games/progress-lib.js: the progress and milestones page's view (both looks), from a seeded
// history summarised by the server's own rules (server/games-progress.js), as the page gets it.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BADGES, RANKS, badgeCatalog, ladder as serverLadder, summarize } from '../server/games-progress.js';
import { blankProgress, normalizeProgress } from '../app/desks/games/page-lib.js';
import {
  ACHIEVEMENTS, FALLBACK_CATALOG, FALLBACK_LADDER, LOAD_FAILED_LINE, LOOKS, LOOK_KEY, PIN_XY, RANK_XY, achievementsOf, clock, countingRounds, dayMonth, daysBetween, howFar, isLook, ladderOf, lookOf,
  progressView, radarGeometry, resultText, roundWhat, shortDate, waysTo,
} from '../app/desks/games/progress-lib.js';

const EVIL = `<img src=x onerror=alert(1)>"'&<script>alert(2)</script>`;
const WED = '2026-12-02';
const line = (date, over = {}) => ({
  date, slot: 'day', round: 1, kind: 'logic', format: 'mini-grid', difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 213, puzzles: 1, solved: 1,
  at: `${date}T13:05:00-05:00`, ...over,
});
const keyed = (...lines) => Object.fromEntries(lines.map((l) => [`${l.date}/${l.slot}/${l.round}`, l]));

// Two and a half weeks of play: a first week with a Friday Tower and a weekend double (seven days
// running), then a gap, then Monday and Tuesday of this week; today is Wednesday 2 December.
const HISTORY = keyed(
  line('2026-11-16'),
  line('2026-11-17', { kind: 'numbers', format: 'iq-patterns', result: 'assisted', hints: 2, time_s: 300 }),
  line('2026-11-18', { kind: 'words', time_s: 180 }),
  line('2026-11-19', { kind: 'patterns', format: 'iq-patterns', result: 'gave-up', solved: 0, time_s: 120 }),
  line('2026-11-20', { puzzles: 3, solved: 3, time_s: 1450 }), // Friday: the Tower, cleared
  line('2026-11-21', { kind: 'spatial', format: 'nonogram', time_s: 200 }),
  line('2026-11-21', { slot: 'long', kind: 'memory', format: 'nonogram', puzzles: 3, solved: 3, time_s: 1300, at: '2026-11-21T16:00:00-05:00' }),
  line('2026-11-22', { kind: 'deduction', time_s: 150 }),
  line('2026-11-30', { time_s: 190 }),
  line('2026-12-01', { kind: 'numbers', format: 'iq-patterns', result: 'assisted', hints: 1, time_s: 250 }),
  line('2026-12-01', { round: 2, time_s: 100 }), // practice: never counts
);
const SUMMARY = summarize(HISTORY, { today: WED, now: () => Date.parse('2026-12-02T15:00:00-05:00') });
const view = (over = {}) => progressView({ summary: SUMMARY, history: HISTORY, ladder: serverLadder(), catalog: badgeCatalog(), today: WED, ...over });

describe('progress-lib: the small helpers', () => {
  test('the looks and the storage key', () => {
    assert.deepEqual(LOOKS, ['a', 'b']);
    assert.equal(LOOK_KEY, 'games.progress.look');
    assert.ok(isLook('a') && isLook('b') && !isLook('c') && !isLook(null));
    assert.equal(lookOf('b'), 'b');
    assert.equal(lookOf(EVIL), 'a');
    assert.equal(lookOf(undefined), 'a');
  });

  test('dates: short with the year only when it is not today’s, the spoken form, days between', () => {
    assert.equal(shortDate('2026-09-14', WED), '14 Sep');
    assert.equal(shortDate('2025-12-25', WED), '25 Dec 2025');
    assert.equal(shortDate('2026-01-05'), '5 Jan');
    assert.equal(shortDate(EVIL, WED), '');
    assert.equal(dayMonth('2026-09-14'), '14 September');
    assert.equal(dayMonth('nope'), '');
    assert.equal(daysBetween('2026-11-16', WED), 16);
    assert.equal(daysBetween(WED, '2026-11-16'), -16);
    assert.equal(daysBetween('x', WED), 0);
  });

  test('clock: m:ss, the Tower in minutes, nothing odd', () => {
    assert.equal(clock(213), '3:33');
    assert.equal(clock(1450), '24:10');
    assert.equal(clock(0), '0:00');
    assert.equal(clock(-5), '0:00');
    assert.equal(clock(NaN), '0:00');
    assert.equal(clock(59.9), '0:59');
  });

  test('countingRounds: round 1 of each date and slot, oldest first, day before long; practice and broken lines skipped', () => {
    const rounds = countingRounds(HISTORY);
    assert.equal(rounds.length, 10);
    assert.deepEqual(rounds.slice(5, 7).map((l) => `${l.date}/${l.slot}`), ['2026-11-21/day', '2026-11-21/long']);
    assert.ok(rounds.every((l) => l.round === 1));
    const broken = countingRounds({ ...keyed(line(WED)), 'x/day/1': line(WED), [`${WED}/day/3`]: line(WED, { round: 3 }), [`${WED}/long/1`]: line(WED, { slot: 'long', result: 'odd' }) });
    assert.deepEqual(broken.map((l) => `${l.date}/${l.slot}/${l.round}`), [`${WED}/day/1`]);
    assert.deepEqual(countingRounds(null), []);
    assert.deepEqual(countingRounds([]), []);
  });

  test('resultText and roundWhat', () => {
    assert.equal(resultText(line(WED)), 'clean');
    assert.equal(resultText(line(WED, { result: 'assisted', hints: 2 })), '2 hints');
    assert.equal(resultText(line(WED, { result: 'assisted', hints: 1 })), '1 hint');
    assert.equal(resultText(line(WED, { result: 'assisted', hints: 0 })), 'not first try');
    assert.equal(resultText(line(WED, { result: 'revealed', solved: 0 })), 'answer shown');
    assert.equal(resultText(line(WED, { result: 'timed-out', solved: 0 })), 'time’s up');
    assert.equal(resultText(line(WED, { result: 'gave-up', solved: 0 })), 'gave up');
    assert.equal(resultText(line(WED, { result: 'gave-up', puzzles: 3, solved: 2 })), '2 of 3');
    assert.equal(resultText(null), '');
    assert.equal(roundWhat(line(WED)), 'Logic');
    assert.equal(roundWhat(line(WED, { kind: EVIL })), `${EVIL[0].toUpperCase()}${EVIL.slice(1)}`, 'an unknown kind is the text itself, capitalised');
    assert.equal(roundWhat(line('2026-11-20', { puzzles: 3, solved: 3 })), 'The Tower');
    assert.equal(roundWhat(line('2026-11-21', { puzzles: 3, solved: 3 })), 'Long game');
    assert.equal(roundWhat(line(WED, { kind: '' })), 'Game');
  });

  test('howFar: the rules’ numbers where there are any', () => {
    assert.deepEqual(howFar('clean-10', { clean: 7 }), { how: '3 to go', when: '3 more' });
    assert.deepEqual(howFar('clean-50', { clean: 12 }), { how: '38 to go', when: '38 more' });
    assert.deepEqual(howFar('clean-10', { clean: 10 }), { how: '1 to go', when: '1 more' }, 'never zero: the badge would be earned');
    assert.deepEqual(howFar('streak-7', { streak: 6 }), { how: '1 day to go', when: '1 day' });
    assert.deepEqual(howFar('streak-30', { streak: 6 }), { how: '24 days to go', when: '24 days' });
    assert.deepEqual(howFar('streak-30', {}), { how: '30 days to go', when: '30 days' });
    assert.deepEqual(howFar('weekend-both'), { how: 'both weekend games in one day', when: 'any Sat' });
    assert.deepEqual(howFar('tower'), { how: 'clear the Tower on a Friday', when: 'any Fri' });
    assert.deepEqual(howFar('first-solve'), { how: 'solve a day’s game', when: 'today' });
    assert.deepEqual(howFar('first-clean'), { how: 'first try, no hints, in time', when: 'any day' });
    assert.deepEqual(howFar('something-new'), { how: '', when: '' });
  });

  test('waysTo: clean solves, and the Tower when one would do', () => {
    assert.equal(waysTo(160), 'four clean solves');
    assert.equal(waysTo(120), 'three clean solves, or one Tower');
    assert.equal(waysTo(40), 'one clean solve, or one Tower');
    assert.equal(waysTo(5), 'one clean solve, or one Tower');
    assert.equal(waysTo(500), '13 clean solves');
  });

  test('the fallbacks are the server’s lists, so a rename there is a one-line change here', () => {
    assert.deepEqual(FALLBACK_LADDER.map((r) => ({ ...r })), RANKS.map(({ number, name, xp }) => ({ number, name, xp })));
    assert.deepEqual(FALLBACK_CATALOG.map((b) => ({ ...b })), ACHIEVEMENTS.map((id) => ({ id, name: BADGES[id].name, description: BADGES[id].description })));
    assert.deepEqual(Object.keys(PIN_XY).sort(), [...ACHIEVEMENTS].sort(), 'every achievement has a place on the map');
    assert.equal(RANK_XY.length, RANKS.length);
  });

  test('every badge pin has a spot of its own: clear of every rank’s dot and of its tag, whichever rank is current', () => {
    // In plate units (1672 x 941). A dot is 58 px across at most and a pin 32, so centres closer than
    // 50 touch; a tag hangs under its dot, 30 to 95 units down and up to 125 to either side when the
    // rank is the current one (the two-line tag), narrower otherwise. A pin inside that box would hide
    // under the tag (or, drawn above it, cover its words).
    for (const [id, [px, py]] of Object.entries(PIN_XY)) {
      RANK_XY.forEach(([rx, ry], i) => {
        const dx = Math.abs(px - rx);
        const dy = py - ry;
        assert.ok(Math.hypot(dx, dy) >= 50, `${id} at ${px},${py} sits on rank ${i + 1}’s dot at ${rx},${ry}`);
        assert.ok(!(dx < 125 && dy >= 30 && dy <= 95), `${id} at ${px},${py} sits under rank ${i + 1}’s tag at ${rx},${ry}`);
      });
    }
  });

  test('ladderOf and achievementsOf: the server’s rows (whole ones, by number), else the fallback', () => {
    assert.deepEqual(ladderOf(serverLadder()), FALLBACK_LADDER.map((r) => ({ ...r })));
    assert.deepEqual(ladderOf([]), FALLBACK_LADDER.map((r) => ({ ...r })));
    assert.deepEqual(ladderOf(null), FALLBACK_LADDER.map((r) => ({ ...r })));
    assert.deepEqual(ladderOf([{ number: 2, name: 'B', xp: 10 }, { number: 1, name: 'A', xp: 0 }, { number: 'x', name: 'C', xp: 5 }]), [{ number: 1, name: 'A', xp: 0 }, { number: 2, name: 'B', xp: 10 }]);
    assert.deepEqual(achievementsOf(badgeCatalog()), FALLBACK_CATALOG.map((b) => ({ ...b })), 'the rank-ups are left out');
    assert.deepEqual(achievementsOf([]), FALLBACK_CATALOG.map((b) => ({ ...b })));
    assert.deepEqual(achievementsOf([{ id: 'new-one', name: EVIL, description: EVIL }, { id: 'rank-3', name: 'x', description: 'y' }, { id: 7 }]), [{ id: 'new-one', name: EVIL, description: EVIL }]);
  });

  test('page-lib keeps the two lists from the GET, checked, and blank until loaded', () => {
    const p = normalizeProgress({ desk: 'games', history: {}, summary: SUMMARY, ladder: serverLadder(), badge_catalog: badgeCatalog() });
    assert.deepEqual(p.ladder, serverLadder());
    assert.deepEqual(p.badge_catalog, badgeCatalog());
    assert.deepEqual(blankProgress(), { desk: 'games', history: {}, summary: null, ladder: [], badge_catalog: [] });
    assert.deepEqual(normalizeProgress({ ladder: 'x', badge_catalog: [{ id: EVIL, name: 'n', description: 'd' }, { id: 'ok', name: 'n', description: 'd', extra: 1 }] }).ladder, []);
    assert.deepEqual(normalizeProgress({ badge_catalog: [{ id: EVIL, name: 'n', description: 'd' }, { id: 'ok', name: 'n', description: 'd', extra: 1 }] }).badge_catalog, [{ id: 'ok', name: 'n', description: 'd' }], 'an id is a plain slug; extra keys are dropped');
    assert.deepEqual(normalizeProgress({ ladder: [{ number: 1, name: 'A', xp: 0, more: true }, { number: 2 }] }).ladder, [{ number: 1, name: 'A', xp: 0 }]);
  });

  test('radarGeometry: seven points from the top clockwise, rings at 2 to 10, labels anchored by side', () => {
    const g = radarGeometry([7, 5, 6, 4, 3, 5, 8]);
    assert.equal(g.points.length, 7);
    assert.equal(g.axes.length, 7);
    assert.equal(g.rings.length, 5);
    assert.deepEqual(g.points[0], { x: 158, y: 126 - 78 * 0.7, lx: 158, ly: 28, anchor: 'middle' });
    assert.equal(g.points[1].anchor, 'start');
    assert.equal(g.points[6].anchor, 'end');
    assert.equal(g.area.split(' ').length, 7);
    assert.match(g.rings[4], /^158,48 /, 'the outer ring reaches the full radius at the top');
    const low = radarGeometry([1, 1, 1, 1, 1, 1, 1]);
    assert.equal(low.points[0].y, 126 - 7.8);
    assert.equal(radarGeometry([EVIL, 99, null, 10, 1, 1, 1]).points[0].y, 126 - 7.8, 'anything but a level 1 to 10 reads as level 1');
  });
});

describe('progress-lib: the view from a seeded history', () => {
  const v = view();

  test('the rank and its XP figures, from the summary and the ladder', () => {
    assert.equal(SUMMARY.xp, 485);
    assert.deepEqual(v.rank, {
      number: 4, name: 'Grid Walker', next_name: 'Cliff Climber', next_number: 5, xp_in: 35, xp_span: 250, to_next: 215, pct: 14, top: "Devil's Plan contestant",
      since: '2026-11-30', sinceText: '30 Nov', line: '35 of 250 XP · 215 to Cliff Climber',
    });
    assert.equal(v.xp, 485);
  });

  test('the ladder: climbed stops dated by the round whose XP crossed the threshold, the current one, the ones ahead, the summit', () => {
    assert.equal(v.ladder.length, 10);
    assert.deepEqual(v.ladder.map((s) => `${s.number}:${s.state}:${s.dateText}`), ['1:climbed:16 Nov', '2:climbed:18 Nov', '3:climbed:21 Nov', '4:now:30 Nov', '5:ahead:', '6:ahead:', '7:ahead:', '8:ahead:', '9:ahead:', '10:ahead:']);
    assert.deepEqual(v.ladder.map((s) => s.date).slice(0, 4), ['2026-11-16', '2026-11-18', '2026-11-21', '2026-11-30'], 'rank 1 is the first play; the rest come from the rank badges');
    const one = v.ladder[0];
    assert.deepEqual([one.px, one.py, one.x, one.y], [130, 768, 7.78, 81.62]);
    assert.equal(one.tag, '1 · Newcomer');
    assert.equal(one.sub, '16 Nov');
    assert.equal(one.aria, 'Rank 1, Newcomer, reached 16 November');
    const now = v.ladder[3];
    assert.equal(now.tag, 'Grid Walker');
    assert.equal(now.sub, '35 of 250 XP · 215 to Cliff Climber');
    assert.equal(now.aria, 'Rank 4, Grid Walker, your rank since 30 November. 35 of 250 XP; 215 to Cliff Climber');
    assert.equal(v.ladder[4].aria, 'Rank 5, Cliff Climber, at 700 XP');
    const summit = v.ladder[9];
    assert.ok(summit.summit);
    assert.equal(summit.sub, 'summit');
    assert.equal(summit.aria, "Rank 10, Devil's Plan contestant, the summit, at 3500 XP");
    assert.ok(v.ladder.slice(0, 9).every((s) => !s.summit));
  });

  test('the path: the climbed polyline through the current stop, the stretch to the next with the walked part, the rest ahead', () => {
    assert.deepEqual(v.path, {
      climbed: '130,768 400,748 690,715 900,640',
      stretch: { x1: 900, y1: 640, x2: 790, y2: 505, pct: 14 },
      ahead: '790,505 520,455 300,385 610,355 430,258 355,168',
    });
  });

  test('the seven skills in the PRD’s order, the way to level 10, the best time with its date, the strongest', () => {
    assert.deepEqual(v.skills.map((k) => `${k.name} ${k.level} ${k.pct}% ${k.best ? `${k.best.text} ${k.best.dateText}` : '-'}`), [
      'Logic 2 15% 3:10 30 Nov', 'Numbers 1 5% 4:10 1 Dec', 'Words 1 5% 3:00 18 Nov', 'Patterns 1 0% -', 'Memory 1 5% 21:40 21 Nov', 'Spatial 1 5% 3:20 21 Nov', 'Deduction 1 5% 2:30 22 Nov',
    ]);
    assert.equal(v.strongest, 'logic');
    assert.deepEqual(v.skills.map((k) => k.strongest), [true, false, false, false, false, false, false]);
    assert.deepEqual(v.skills[0].best, { time_s: 190, text: '3:10', date: '2026-11-30', dateText: '30 Nov' }, 'the best is the smallest solved time, dated by that round');
    assert.equal(v.skills[3].best, null, 'a kind never solved has no best');
    assert.deepEqual(v.byLevel.map((k) => k.name), ['Logic', 'Numbers', 'Words', 'Memory', 'Spatial', 'Deduction', 'Patterns'], 'strongest first: level, then points, then the PRD’s order');
  });

  test('the streak, the clean solves, the first play and the day number', () => {
    assert.deepEqual(v.streak, { days: 2, text: '2 days', chip: '2-day streak' });
    assert.equal(v.clean_solves, 7);
    assert.equal(v.since, '2026-11-16');
    assert.equal(v.sinceText, '16 Nov');
    assert.equal(v.dayNumber, 17);
    assert.equal(v.dayLine, 'Wednesday 2 December · Day 17');
    assert.equal(v.wila, 'Two days running. Six clean solves to Cliff Climber.');
    assert.equal(v.title, 'Your climb so far, Snow');
  });

  test('the badges: earned newest first with their pins, still to earn with how far, and the head line', () => {
    assert.deepEqual(v.badges.earned.map((b) => `${b.id} ${b.dateText}`), ['streak-7 22 Nov', 'weekend-both 21 Nov', 'tower 20 Nov', 'first-solve 16 Nov', 'first-clean 16 Nov']);
    const tower = v.badges.earned.find((b) => b.id === 'tower');
    assert.equal(tower.name, 'The Tower');
    assert.equal(tower.description, BADGES.tower.description);
    assert.deepEqual([tower.px, tower.py, tower.x, tower.y, tower.pinned], [470, 158, 28.11, 16.79, true]);
    assert.equal(tower.aria, "Badge: The Tower, earned 20 November. Cleared Friday's long game, all three puzzles.");
    assert.deepEqual(v.badges.toEarn.map((b) => `${b.id}: ${b.how} / ${b.when}`), ['clean-10: 3 to go / 3 more', 'clean-50: 43 to go / 43 more', 'streak-30: 28 days to go / 28 days']);
    assert.equal(v.badges.count, 5);
    assert.equal(v.badges.total, 8);
    assert.equal(v.badges.line, '5 of 8 badges · 7 clean solves');
  });

  test('the timeline: next up (the next rank with the ways to it, then the badges to earn), then everything earned newest first, badges before rank-ups on a day', () => {
    assert.deepEqual(v.timeline.next.map((t) => `${t.kind} ${t.when} | ${t.what} | ${t.detail}`), [
      'rank 215 XP | Cliff Climber, rank 5 | six clean solves',
      'badge 3 more | Ten clean | ',
      'badge 43 more | Fifty clean | ',
      'badge 28 days | Thirty days | ',
    ]);
    assert.deepEqual(v.timeline.earned.map((t) => `${t.dateText} ${t.kind} ${t.what}${t.detail ? ` · ${t.detail}` : ''}`), [
      '30 Nov rank Grid Walker · rank 4, 450 XP',
      '22 Nov badge Seven days',
      '21 Nov badge Weekend double',
      '21 Nov rank Pattern Spotter · rank 3, 250 XP',
      '20 Nov badge The Tower · all three, 24:10',
      '18 Nov rank Puzzle Rookie · rank 2, 100 XP',
      '16 Nov badge First solve · Newcomer, day one',
      '16 Nov badge Clean start',
    ]);
    assert.equal(v.timeline.earned[0].number, 4);
    assert.equal(v.timeline.earned[0].date, '2026-11-30');
  });

  test('the recent rounds: the last seven counting rounds, newest first, practice left out', () => {
    assert.deepEqual(v.recent.map((r) => r.text), [
      'Tue · Numbers · 1 hint · 4:10 · +20',
      'Mon · Logic · clean · 3:10 · +40',
      'Sun · Deduction · clean · 2:30 · +40',
      'Sat · Long game · clean · 21:40 · +120',
      'Sat · Spatial · clean · 3:20 · +40',
      'Fri · The Tower · clean · 24:10 · +120',
      'Thu · Patterns · gave up · 2:00 · +5',
    ]);
    assert.deepEqual(v.recent.map((r) => r.ok), [true, true, true, true, true, true, false]);
    assert.equal(v.recent[0].key, '2026-12-01/day/1');
    assert.deepEqual(Object.keys(v.recent[0]).sort(), ['date', 'day', 'key', 'ok', 'result', 'text', 'time', 'what', 'xp']);
  });

  test('the radar follows the seven levels', () => {
    assert.deepEqual(v.radar, radarGeometry([2, 1, 1, 1, 1, 1, 1]));
  });

  test('a rank name, a badge name and a kind from the server or the file are passed through as text, never changed', () => {
    const ladder = serverLadder().map((r) => (r.number === 4 ? { ...r, name: EVIL } : r.number === 5 ? { ...r, name: `${EVIL}5` } : r));
    const catalog = badgeCatalog().map((b) => (b.id === 'tower' ? { ...b, name: EVIL, description: EVIL } : b.id === 'clean-10' ? { ...b, name: EVIL } : b));
    const history = { ...HISTORY, [`${WED}/day/1`]: line(WED, { kind: EVIL }) };
    const e = progressView({ summary: SUMMARY, history, ladder, catalog, today: WED });
    assert.equal(e.rank.name, EVIL);
    assert.equal(e.rank.next_name, `${EVIL}5`);
    assert.equal(e.ladder[3].tag, EVIL);
    assert.ok(e.ladder[3].aria.includes(EVIL));
    assert.equal(e.badges.earned.find((b) => b.id === 'tower').name, EVIL);
    assert.equal(e.badges.toEarn.find((b) => b.id === 'clean-10').name, EVIL);
    assert.ok(e.wila.includes(`${EVIL}5`));
    assert.equal(e.recent[0].what, `${EVIL[0].toUpperCase()}${EVIL.slice(1)}`);
    assert.ok(e.timeline.earned.some((t) => t.what === EVIL));
  });
});

describe('progress-lib: edges', () => {
  test('an empty history, no summary, no lists: Newcomer at the first stop, everything ahead, every badge to earn, no rounds', () => {
    const v = progressView({ today: WED });
    assert.equal(v.rank.number, 1);
    assert.equal(v.rank.name, 'Newcomer');
    assert.deepEqual([v.rank.xp_in, v.rank.xp_span, v.rank.to_next, v.rank.pct], [0, 100, 100, 0]);
    assert.deepEqual(v.ladder.map((s) => s.state), ['now', 'ahead', 'ahead', 'ahead', 'ahead', 'ahead', 'ahead', 'ahead', 'ahead', 'ahead']);
    assert.equal(v.ladder[0].aria, 'Rank 1, Newcomer, your rank. 0 of 100 XP; 100 to Puzzle Rookie');
    assert.deepEqual(v.path, { climbed: '130,768', stretch: { x1: 130, y1: 768, x2: 400, y2: 748, pct: 0 }, ahead: '400,748 690,715 900,640 790,505 520,455 300,385 610,355 430,258 355,168' });
    assert.ok(v.skills.every((k) => k.level === 1 && k.pct === 0 && k.best === null && !k.strongest));
    assert.equal(v.strongest, '');
    assert.deepEqual(v.streak, { days: 0, text: 'No streak yet', chip: 'No streak yet' });
    assert.equal(v.clean_solves, 0);
    assert.equal(v.since, null);
    assert.equal(v.sinceText, '');
    assert.equal(v.dayNumber, 0);
    assert.equal(v.dayLine, 'Wednesday 2 December · Before your first game');
    assert.equal(v.wila, 'Your climb starts with today’s game.');
    assert.deepEqual(v.badges.earned, []);
    assert.equal(v.badges.toEarn.length, 8);
    assert.equal(v.badges.line, '0 of 8 badges · 0 clean solves');
    assert.equal(v.timeline.next.length, 9);
    assert.equal(v.timeline.next[0].detail, 'three clean solves, or one Tower');
    assert.deepEqual(v.timeline.earned, []);
    assert.deepEqual(v.recent, []);
    assert.equal(progressView().rank.number, 1, 'no arguments at all is fine');
  });

  test('a summary from the server with no rounds: the same empty page, today’s date from a moment', () => {
    const v = progressView({ summary: summarize({}, { today: WED }), today: Date.parse('2026-12-02T15:00:00-05:00') });
    assert.equal(v.rank.number, 1);
    assert.equal(v.wila, 'Your climb starts with today’s game.');
    assert.equal(v.dayLine, 'Wednesday 2 December · Before your first game');
  });

  test('at the top rank: no stretch, nothing ahead, the summit line', () => {
    const history = keyed(...Array.from({ length: 30 }, (_, i) => line(`2026-10-${String(i + 1).padStart(2, '0')}`, { puzzles: 3, solved: 3, time_s: 1200 })));
    const summary = summarize(history, { today: '2026-11-01' });
    assert.equal(summary.rank.number, 10);
    const v = progressView({ summary, history, ladder: serverLadder(), catalog: badgeCatalog(), today: '2026-11-01' });
    assert.deepEqual([v.rank.next_name, v.rank.xp_span, v.rank.to_next, v.rank.pct, v.rank.line], [null, 0, 0, 100, 'Top rank reached']);
    assert.equal(v.ladder[9].state, 'now');
    assert.equal(v.ladder[9].sub, 'Top rank');
    assert.equal(v.ladder[9].aria, "Rank 10, Devil's Plan contestant, your rank since 30 October. The summit: top rank reached");
    assert.deepEqual(v.path.stretch, null);
    assert.equal(v.path.ahead, '');
    assert.equal(v.path.climbed.split(' ').length, 10);
    assert.equal(v.wila, 'The summit. Every round from here is for the glory.');
    assert.equal(v.timeline.next.find((t) => t.kind === 'rank'), undefined);
  });

  test('a summary that says a rank the ladder lacks, or odd numbers: nothing breaks', () => {
    const v = progressView({ summary: { rank: { number: 42, name: 'Beyond', xp_in: 'x', xp_span: -1 }, levels: { logic: { level: 99, points: 'a', pct: 101 } }, streak: { days: 'six' }, best: { logic: 'fast' }, badges: { tower: 'yesterday', 'rank-2': '2026-11-01' }, clean_solves: -1 }, history: 'nope', ladder: 'nope', catalog: 'nope', today: WED });
    assert.equal(v.rank.number, 1, 'the ladder’s first step when the summary’s rank isn’t on it');
    assert.deepEqual([v.rank.xp_in, v.rank.xp_span], [0, 100]);
    assert.equal(v.skills[0].level, 1);
    assert.equal(v.skills[0].best, null);
    assert.equal(v.streak.days, 0);
    assert.equal(v.clean_solves, 0);
    assert.deepEqual(v.badges.earned, [], 'a badge without a real date is not earned');
    assert.deepEqual(v.recent, []);
  });

  test('the progress couldn’t be read: the view says so in one line, in both looks; nothing when it could', () => {
    assert.equal(view().notice, '');
    assert.equal(progressView({ today: WED }).notice, '', 'an empty history is not a failure');
    const v = progressView({ today: WED, failed: true });
    assert.equal(v.notice, LOAD_FAILED_LINE);
    assert.equal(LOAD_FAILED_LINE, 'Your progress couldn’t be loaded just now, so this shows a blank climb. Try again in a bit.');
    assert.equal(v.rank.number, 1, 'the rest of the view is the blank start the line speaks of');
    assert.equal(progressView({ summary: SUMMARY, history: HISTORY, today: WED, failed: 'yes' }).notice, '', 'only a true flag');
  });

  test('a best time with no matching round (the summary came from another tab’s rounds) has no date', () => {
    const v = progressView({ summary: SUMMARY, history: {}, ladder: serverLadder(), catalog: badgeCatalog(), today: WED });
    assert.deepEqual(v.skills[0].best, { time_s: 190, text: '3:10', date: null, dateText: '' });
    assert.equal(v.since, '2026-11-16', 'the first play then comes from the summary');
    assert.equal(v.ladder[0].date, '2026-11-16');
  });
});
