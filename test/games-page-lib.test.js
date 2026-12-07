// app/desks/games/page-lib.js: the Games world page's logic (the Toronto week, the seven stops and
// their states, the lines, the next round, the aside's view). npm test runs with TZ=America/Toronto;
// the week helpers must not depend on it, so a few cases use moments near midnight UTC.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { summarize } from '../server/games-progress.js';
import {
  BIG_STOPS, DAYS, FIRST_RANK, KINDS, STOP_XY, addDays, asideView, blankProgress, dayLine, isCalendarDate, isSolvedLine, kindLabel, longDate, mapLine, nextRound,
  normalizeProgress, pathPoints, playLabel, roundKey, slotState, solvedCount, stopToast, stopsFor, streakText, todayStop, torontoDate, weekOf, weekdayOf, wilaLineFor,
} from '../app/desks/games/page-lib.js';

const EVIL = `<img src=x onerror=alert(1)>"'&<script>alert(2)</script>`;
const WED = '2026-12-02';
const line = (date, over = {}) => ({
  date, slot: 'day', round: 1, kind: 'logic', format: 'mini-grid', difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 213, puzzles: 1, solved: 1,
  at: `${date}T13:05:00.000Z`, ...over,
});
const keyed = (...lines) => Object.fromEntries(lines.map((l) => [`${l.date}/${l.slot}/${l.round}`, l]));
const byDay = (stops) => Object.fromEntries(stops.map((s) => [s.day, s]));

describe('page-lib: dates and the Toronto week', () => {
  test('weekOf gives Monday to Sunday, across a year end', () => {
    assert.deepEqual(weekOf('2026-12-31'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    assert.deepEqual(weekOf('2027-01-01'), weekOf('2026-12-31'));
    assert.deepEqual(weekOf('2027-01-03'), weekOf('2026-12-31'), 'the Sunday belongs to the week that started in December');
  });

  test('a Sunday is the last day of its week, not the first of the next', () => {
    assert.deepEqual(weekOf('2026-12-06'), ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
    assert.equal(weekOf('2026-11-30')[0], '2026-11-30', 'a Monday starts its own week');
  });

  test('a moment is read in Toronto: late Sunday evening UTC is still Sunday there', () => {
    // 03:00 UTC on Monday 7 December is 22:00 on Sunday 6 December in Toronto.
    const ms = Date.parse('2026-12-07T03:00:00Z');
    assert.equal(torontoDate(ms), '2026-12-06');
    assert.equal(torontoDate(new Date(ms)), '2026-12-06');
    assert.equal(weekOf(ms)[6], '2026-12-06');
    assert.equal(torontoDate('2026-12-02'), '2026-12-02', 'a date is taken as it is');
  });

  test('weekdayOf, addDays, longDate and isCalendarDate', () => {
    assert.equal(weekdayOf(WED), 'wed');
    assert.equal(weekdayOf('2026-12-06'), 'sun');
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(addDays('2027-01-01', -1), '2026-12-31');
    assert.equal(longDate(WED), 'Wednesday 2 December');
    assert.ok(isCalendarDate('2026-02-28'));
    assert.ok(!isCalendarDate('2026-02-30'));
    assert.ok(!isCalendarDate('2026-12-2'));
    assert.ok(!isCalendarDate(EVIL));
  });
});

describe('page-lib: the stops', () => {
  const history = keyed(
    line('2026-11-30', { kind: 'words' }), // Monday: clean
    line('2026-12-01', { kind: 'numbers', result: 'gave-up', solved: 0 }), // Tuesday: a round, but not solved
  );

  test('seven stops, Monday to Sunday, with their dates, places and sizes', () => {
    const stops = stopsFor({ date: WED, history });
    assert.deepEqual(stops.map((s) => s.day), DAYS);
    assert.deepEqual(stops.map((s) => s.date), weekOf(WED));
    for (const s of stops) {
      assert.deepEqual([s.px, s.py], STOP_XY[s.day]);
      assert.equal(s.big, BIG_STOPS.includes(s.day));
    }
    const mon = byDay(stops).mon;
    assert.equal(mon.x, 12.56, '210 of 1672, in per cent');
    assert.equal(mon.y, 82.04, '772 of 941, in per cent');
    assert.deepEqual(BIG_STOPS, ['fri', 'sun']);
  });

  test('every state: solved, missed, today, ahead; then today-solved', () => {
    const s = byDay(stopsFor({ date: WED, history }));
    assert.equal(s.mon.state, 'solved');
    assert.equal(s.tue.state, 'missed', 'a past day whose rounds solved nothing');
    assert.equal(s.wed.state, 'today');
    assert.equal(s.thu.state, 'ahead');
    assert.equal(s.fri.state, 'ahead');
    assert.equal(s.sun.state, 'ahead');
    const later = keyed(...Object.values(history), line(WED, { slot: 'long', result: 'assisted', hints: 2 }));
    const t = byDay(stopsFor({ date: WED, history: later }));
    assert.equal(t.wed.state, 'today-solved', 'either slot counts, and assisted counts as solved');
    assert.equal(todayStop(stopsFor({ date: WED, history: later })).day, 'wed');
  });

  test('a day is solved only by a round that solved every puzzle (clean or assisted)', () => {
    for (const result of ['revealed', 'timed-out', 'gave-up']) {
      const h = keyed(line('2026-11-30', { result, solved: 0 }));
      assert.equal(byDay(stopsFor({ date: WED, history: h })).mon.state, 'missed', result);
    }
    const practice = keyed(line('2026-11-30', { result: 'gave-up', solved: 0 }), line('2026-11-30', { round: 2, result: 'assisted', hints: 1 }));
    assert.equal(byDay(stopsFor({ date: WED, history: practice })).mon.state, 'solved', 'any round of the day');
    assert.ok(isSolvedLine({ result: 'clean' }) && isSolvedLine({ result: 'assisted' }) && !isSolvedLine({ result: 'revealed' }) && !isSolvedLine(null));
  });

  test('labels: the recorded kind, "?" for a day not played yet, and the fixed names for the Tower and the island', () => {
    const s = byDay(stopsFor({ date: WED, history }));
    assert.equal(s.mon.label, 'Mon · Words');
    assert.equal(s.tue.label, 'Tue · Numbers', 'the kind of a round that did not solve it still names the day');
    assert.equal(s.wed.label, 'Wed · ?');
    assert.equal(s.thu.label, 'Thu · ?');
    assert.equal(s.fri.label, 'Fri · The Tower');
    assert.equal(s.sat.label, 'Sat · Weekend island');
    assert.equal(s.sun.label, 'Sun · Castle');
    // Today's label takes the day file's kind until a round is recorded.
    assert.equal(byDay(stopsFor({ date: WED, history, kind: 'spatial' })).wed.label, 'Wed · Spatial');
    assert.equal(byDay(stopsFor({ date: '2026-12-04', history, kind: 'logic' })).fri.label, 'Fri · The Tower');
  });

  test('a kind the page does not know is passed through as text (escaped later), never turned into markup here', () => {
    const h = keyed(line('2026-11-30', { kind: 'riddles' }), line('2026-12-01', { kind: EVIL }));
    const s = byDay(stopsFor({ date: WED, history: h }));
    assert.equal(s.mon.label, 'Mon · Riddles');
    assert.equal(s.tue.label, `Tue · ${EVIL[0].toUpperCase()}${EVIL.slice(1)}`);
    assert.equal(kindLabel('deduction'), 'Deduction');
    assert.equal(kindLabel(''), '');
    assert.equal(kindLabel(42), '');
  });

  test('marks and aria: ✓ when solved, ★ on the Tower and the Castle, ● today', () => {
    const s = byDay(stopsFor({ date: WED, history }));
    assert.equal(s.mon.mark, '✓');
    assert.equal(s.tue.mark, '');
    assert.equal(s.wed.mark, '●');
    assert.equal(s.thu.mark, '');
    assert.equal(s.fri.mark, '★');
    assert.equal(s.sun.mark, '★');
    assert.equal(s.mon.aria, 'Monday, Words, solved');
    assert.equal(s.tue.aria, 'Tuesday, Numbers, not played');
    assert.equal(s.wed.aria, 'Wednesday, today’s game');
    assert.equal(s.thu.aria, 'Thursday, opens that day');
    assert.equal(s.fri.aria, 'Friday, The Tower, opens that day');
    const fri = byDay(stopsFor({ date: '2026-12-04', history: keyed(line('2026-12-04', { puzzles: 3, solved: 3 })) })).fri;
    assert.equal(fri.state, 'today-solved');
    assert.equal(fri.mark, '✓');
    assert.equal(fri.aria, 'Friday, The Tower, today’s game, solved');
  });

  test('the path, the solved count and a week with nothing in it', () => {
    const stops = stopsFor({ date: WED, history });
    assert.equal(pathPoints(stops), '210,772 560,726 700,482 575,300 348,150 1330,345 1440,245');
    assert.equal(solvedCount(stops), 1);
    const blank = stopsFor({ date: '2026-12-06' });
    assert.equal(solvedCount(blank), 0);
    assert.deepEqual(blank.map((s) => s.state), ['missed', 'missed', 'missed', 'missed', 'missed', 'missed', 'today']);
    assert.equal(stopsFor({ date: WED, history: null }).length, 7, 'a missing history is an empty one');
  });

  test('stops never trip on hostile history (keys that lie about their line, prototype names)', () => {
    const h = { '2026-11-30/day/1': line('2026-12-01'), __proto__: null, 'constructor': line('2026-11-30'), '2026-11-30/day/2': 'nope' };
    const s = byDay(stopsFor({ date: WED, history: h }));
    assert.equal(s.mon.state, 'missed', 'a line filed under another date’s key does not count');
    assert.equal(s.tue.state, 'missed');
  });
});

describe('page-lib: rounds and the progress', () => {
  test('nextRound is one past the highest round recorded for that date and slot', () => {
    assert.equal(nextRound({}, WED, 'day'), 1);
    assert.equal(nextRound(null, WED, 'day'), 1);
    const h = keyed(line(WED), line(WED, { round: 2, result: 'assisted' }));
    assert.equal(nextRound(h, WED, 'day'), 3);
    assert.equal(nextRound(h, WED, 'long'), 1, 'slots count separately');
    assert.equal(nextRound(h, '2026-12-03', 'day'), 1, 'dates count separately');
    const gap = keyed(line(WED), line(WED, { round: 3 }));
    assert.equal(nextRound(gap, WED, 'day'), 4, 'never reuses a key, even after a gap');
    const lying = { '2026-12-02/day/5': line(WED, { round: 1 }) };
    assert.equal(nextRound(lying, WED, 'day'), 1, 'a key whose line disagrees is ignored');
  });

  test('slotState (G-7): none without a round, solved once any round of the date and slot solved every puzzle, played otherwise', () => {
    assert.equal(slotState({}, WED, 'day'), 'none');
    assert.equal(slotState(null, WED, 'day'), 'none');
    assert.equal(slotState(keyed(line(WED)), WED, 'day'), 'solved');
    assert.equal(slotState(keyed(line(WED, { result: 'assisted', hints: 2 })), WED, 'day'), 'solved', 'assisted solved every puzzle too');
    for (const result of ['revealed', 'timed-out', 'gave-up']) assert.equal(slotState(keyed(line(WED, { result, solved: 0 })), WED, 'day'), 'played', result);
    // Round 2 solved after round 1 was given up: the day has a solved round, as the map shows it (stopsFor).
    const twice = keyed(line(WED, { result: 'gave-up', solved: 0 }), line(WED, { round: 2 }));
    assert.equal(slotState(twice, WED, 'day'), 'solved');
    assert.equal(nextRound(twice, WED, 'day'), 3, 'and the next round is still counted past both');
    assert.equal(slotState(keyed(line(WED, { result: 'gave-up', solved: 0 }), line(WED, { round: 2, result: 'timed-out', solved: 0 })), WED, 'day'), 'played', 'two stuck rounds are still only played');
    assert.equal(slotState(keyed(line(WED), line(WED, { round: 2, result: 'gave-up', solved: 0 })), WED, 'day'), 'solved', 'a practice round given up does not undo the solve');
  });

  test('slotState reads the history the way nextRound does: by date and slot, lines filed under their own key', () => {
    assert.equal(slotState(keyed(line(WED)), WED, 'long'), 'none', 'slots count separately');
    assert.equal(slotState(keyed(line(WED, { slot: 'long' })), WED, 'long'), 'solved');
    assert.equal(slotState(keyed(line(WED, { slot: 'long', result: 'gave-up', solved: 1 })), WED, 'long'), 'played');
    assert.equal(slotState(keyed(line(WED)), '2026-12-03', 'day'), 'none', 'dates count separately');
    assert.equal(slotState({ '2026-12-02/day/5': line(WED, { round: 1 }) }, WED, 'day'), 'none', 'a key whose line disagrees is ignored');
    assert.equal(slotState({ '2026-12-02/day/1': 'solved' }, WED, 'day'), 'none', 'a line that is not an object is ignored');
    assert.equal(slotState(keyed(line(WED)), WED, 'night'), 'none', 'an unknown slot has no rounds');
    assert.equal(slotState(keyed(line(WED)), new Date('2026-12-02T15:00:00-05:00'), 'day'), 'solved', 'a moment is read as its Toronto date');
  });

  test('roundKey builds the key the server expects, or nothing', () => {
    assert.equal(roundKey(line(WED)), '2026-12-02/day/1');
    assert.equal(roundKey(line(WED, { slot: 'long', round: 2 })), '2026-12-02/long/2');
    assert.equal(roundKey(line(WED, { slot: 'night' })), '');
    assert.equal(roundKey(line('2026-13-02')), '');
    assert.equal(roundKey(line(WED, { round: 0 })), '');
    assert.equal(roundKey(null), '');
  });

  test('normalizeProgress keeps only lines filed under their own key, and a summary only when it is an object', () => {
    const raw = { desk: 'games', history: { '2026-12-02/day/1': line(WED), '2026-12-02/day/2': line(WED), 'x': line(WED), 'constructor': 'x' }, summary: { xp: 40 } };
    const p = normalizeProgress(raw);
    assert.deepEqual(Object.keys(p.history), ['2026-12-02/day/1']);
    assert.deepEqual(p.summary, { xp: 40 });
    assert.deepEqual(normalizeProgress(null), blankProgress());
    assert.deepEqual(normalizeProgress([]), blankProgress());
    assert.equal(normalizeProgress({ summary: 'soon' }).summary, null);
  });
});

describe('page-lib: the lines', () => {
  test('dayLine: the date, the stop number, and Spare or Sample', () => {
    assert.equal(dayLine({ date: WED }), 'Wednesday 2 December · Stop 3 of 7');
    assert.equal(dayLine({ date: '2026-11-30' }), 'Monday 30 November · Stop 1 of 7');
    assert.equal(dayLine({ date: WED, day: { spare: true } }), 'Wednesday 2 December · Stop 3 of 7 · Spare');
    assert.equal(dayLine({ date: WED, day: { spare: true, sample: true } }), 'Wednesday 2 December · Stop 3 of 7 · Sample', 'a sample is a spare too; say the more telling one');
    assert.equal(dayLine({ date: WED, day: { spare: 'yes' } }), 'Wednesday 2 December · Stop 3 of 7', 'only a true flag counts');
    assert.equal(dayLine({ date: WED, sources: { today: 'spare:mini-grid-d5-1.json', long: null }, day: {} }), 'Wednesday 2 December · Stop 3 of 7 · Spare', 'the route’s source works too');
    assert.equal(dayLine({ date: WED, sources: { today: 'live', long: null } }), 'Wednesday 2 December · Stop 3 of 7');
  });

  test('dayLine on Friday and the weekend', () => {
    assert.equal(dayLine({ date: '2026-12-04' }), 'Friday 4 December · The long game at the Tower');
    assert.equal(dayLine({ date: '2026-12-05' }), 'Saturday 5 December · Weekend island');
    assert.equal(dayLine({ date: '2026-12-05', slot: 'long', sources: { today: 'live', long: 'sample:x.json' } }), 'Saturday 5 December · Weekend island · The long game · Sample');
    assert.equal(dayLine({ date: '2026-12-06', slot: 'day', day: { spare: true } }), 'Sunday 6 December · Weekend island · Spare');
  });

  test('mapLine counts the stops behind you and names today’s', () => {
    const two = keyed(line('2026-11-30'), line('2026-12-01', { kind: 'numbers' }));
    assert.equal(mapLine(stopsFor({ date: WED, history: two })), 'Two stops behind you. Today’s stop is by the old tree on the high ledge.');
    assert.equal(mapLine(stopsFor({ date: WED })), 'No stops down yet this week. Today’s stop is by the old tree on the high ledge.');
    assert.equal(mapLine(stopsFor({ date: '2026-11-30' })), 'Today’s stop is the first, at the foot of the cliffs.');
    assert.equal(mapLine(stopsFor({ date: '2026-12-04', history: keyed(line('2026-11-30')) })), 'One stop behind you. Today you climb to the Tower for the long game.');
    assert.equal(mapLine(stopsFor({ date: '2026-12-04', history: keyed(line('2026-12-04', { puzzles: 3, solved: 3 })) })), 'No stops down yet this week. The Tower is cleared. The weekend island opens tomorrow.');
    assert.match(mapLine(stopsFor({ date: '2026-12-05' })), /^No stops down yet this week\. The weekend island is open/);
    assert.match(mapLine(stopsFor({ date: WED, history: keyed(line(WED)) })), /Today’s stop is solved/);
  });

  test('playLabel: Climb the Tower on Friday, Play again once solved, Play today’s game otherwise', () => {
    assert.equal(playLabel('fri'), 'Climb the Tower');
    assert.equal(playLabel('2026-12-04'), 'Climb the Tower');
    assert.equal(playLabel('wed'), 'Play today’s game');
    assert.equal(playLabel('2026-12-05'), 'Play today’s game');
    assert.equal(playLabel('fri', 'today-solved'), 'Play again');
    assert.equal(playLabel('wed', 'today-solved'), 'Play again');
  });

  test('wilaLineFor: the day file’s nudge as text, else a house line', () => {
    assert.equal(wilaLineFor({ wila: { nudge: 'Logic today, about 8 minutes.' } }), 'Logic today, about 8 minutes.');
    assert.equal(wilaLineFor({ wila: { nudge: EVIL } }), EVIL, 'passed through as text: the markup layer escapes');
    assert.equal(wilaLineFor({ wila: { nudge: '   ' } }), 'Today’s game is ready. Solo, or shall I join?');
    assert.equal(wilaLineFor({ wila: { nudge: 42 } }, 'today-solved'), 'Solved. Another round is practice: no XP, all glory.');
    assert.equal(wilaLineFor(null), 'Today’s game hasn’t landed yet. I’ll keep a spare warm.');
    assert.equal(wilaLineFor({}, 'nonsense'), 'Today’s game is ready. Solo, or shall I join?');
  });

  test('stopToast explains a stop that is not today’s', () => {
    const s = byDay(stopsFor({ date: WED, history: keyed(line('2026-11-30')) }));
    assert.equal(stopToast(s.mon), 'Monday’s stop is solved. Replaying past days comes in a later sprint.');
    assert.equal(stopToast(s.tue), 'Tuesday went by without a game. Past days can’t be replayed yet.');
    assert.equal(stopToast(s.thu), 'Thursday’s stop opens on Thursday.');
    assert.equal(stopToast(s.fri), 'The Tower opens on Friday.');
    assert.equal(stopToast(s.sat), 'The weekend island opens on Saturday.');
    assert.equal(stopToast(s.sun), 'The weekend island opens on Sunday.');
  });

  test('streakText', () => {
    assert.equal(streakText({ streak: { days: 6, last: WED } }), '6 days');
    assert.equal(streakText({ streak: { days: 1, last: WED } }), '1 day');
    assert.equal(streakText({ streak: { days: 0, last: null } }), 'No streak yet');
    assert.equal(streakText(null), 'No streak yet');
    assert.equal(streakText({ streak: { days: '6' } }), 'No streak yet');
  });
});

describe('page-lib: the aside', () => {
  test('from the server’s own summary: rank, XP to the next rank, seven skill bars with the strongest marked, the week’s dots', () => {
    // Nine clean solves at difficulty 5 (XP 360: rank 3 Pattern Spotter, 110 of 200 to Grid Walker), deduction played most.
    const dates = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01'];
    const kinds = ['deduction', 'logic', 'deduction', 'numbers', 'deduction', 'spatial', 'deduction', 'logic', 'patterns'];
    const history = keyed(...dates.map((d, i) => line(d, { kind: kinds[i] })));
    const summary = summarize(history, { today: WED, now: () => Date.parse('2026-12-02T15:00:00Z') });
    const stops = stopsFor({ date: WED, history });
    const v = asideView(summary, stops);
    assert.equal(summary.xp, 360);
    assert.deepEqual(v.rank, { number: 3, name: 'Pattern Spotter', next_name: 'Grid Walker', xp_in: 110, xp_span: 200, pct: 55, line: '110 of 200 XP to Grid Walker' });
    assert.deepEqual(v.skills.map((k) => k.kind), KINDS);
    assert.deepEqual(v.skills.map((k) => k.name), ['Logic', 'Numbers', 'Words', 'Patterns', 'Memory', 'Spatial', 'Deduction']);
    const d = v.skills.find((k) => k.kind === 'deduction');
    assert.equal(d.level, 3, '200 points: level 3');
    assert.equal(d.pct, 20, 'two levels up, nothing into the third');
    assert.ok(d.strongest);
    assert.equal(v.skills.filter((k) => k.strongest).length, 1);
    const logic = v.skills.find((k) => k.kind === 'logic');
    assert.deepEqual([logic.level, logic.pct, logic.strongest], [2, 10, false]);
    assert.deepEqual(v.skills.find((k) => k.kind === 'words'), { kind: 'words', name: 'Words', level: 1, pct: 0, strongest: false });
    assert.deepEqual(v.week.map((w) => `${w.name}:${w.state}:${w.mark}`), ['Mon:solved:✓', 'Tue:solved:✓', 'Wed:today:●', 'Thu:ahead:', 'Fri:ahead:★', 'Sat:ahead:', 'Sun:ahead:★']);
  });

  test('the top rank, a level’s progress inside it, and level 10 reads full', () => {
    const top = asideView({ rank: { number: 10, name: 'Devil’s Plan contestant', next_name: null, xp_in: 120, xp_span: 0 }, levels: { logic: { level: 7, points: 650, pct: 50 }, words: { level: 10, points: 950, pct: 100 } } });
    assert.deepEqual(top.rank, { number: 10, name: 'Devil’s Plan contestant', next_name: null, xp_in: 120, xp_span: 0, pct: 100, line: 'Top rank reached' });
    assert.equal(top.skills.find((k) => k.kind === 'logic').pct, 65, 'six levels up and half way through the seventh');
    assert.equal(top.skills.find((k) => k.kind === 'words').pct, 100);
    assert.ok(top.skills.find((k) => k.kind === 'words').strongest);
  });

  test('before the summary has loaded: the first rank, every kind at level 1, nothing strongest', () => {
    const v = asideView(null, stopsFor({ date: WED }));
    assert.deepEqual(v.rank, { ...FIRST_RANK, pct: 0, line: '0 of 100 XP to Puzzle Rookie' });
    assert.ok(v.skills.every((k) => k.level === 1 && k.pct === 0 && !k.strongest));
    assert.equal(v.week.length, 7);
    assert.deepEqual(asideView(undefined).week, []);
  });

  test('a hostile summary is read as data, never trusted: names pass as text, numbers are ranged', () => {
    const v = asideView({ rank: { number: 7, name: EVIL, next_name: EVIL, xp_in: -5, xp_span: 'lots' }, levels: { logic: { level: 99, points: 'many', pct: 500 }, bogus: { level: 5, points: 999 } } });
    assert.equal(v.rank.name, EVIL);
    assert.equal(v.rank.next_name, EVIL);
    assert.deepEqual([v.rank.xp_in, v.rank.xp_span, v.rank.pct], [0, 0, 100]);
    assert.equal(v.skills.find((k) => k.kind === 'logic').level, 1);
    assert.equal(v.skills.length, 7, 'only the seven kinds');
    assert.ok(v.skills.every((k) => !k.strongest));
    assert.deepEqual(asideView({ rank: 'seven' }).rank.number, 1);
  });
});
