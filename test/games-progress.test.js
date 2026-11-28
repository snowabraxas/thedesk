// server/games-progress.js: the Games rules (XP, rank, levels, streak, bests, badges, next difficulty),
// the checks on a history line and a PUT, the merge by key, and the progress store (temp DESK_HOME).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import {
  BADGES, FIRST_WEEK_DAYS, KINDS, MAX_LINES, MAX_PROGRESS_BYTES, RANKS, addDays, badgesFor, bestFor, checkHistoryLine, checkProgressPut, countingRounds,
  createProgressStore, daysBetween, levelsFor, mergeHistory, nextFor, progressPath, rankFor, streakFor, summarize, totalXp, weekdayOf, xpFor,
} from '../server/games-progress.js';
import { CorruptStateError, STALE_TEMP_MS, StateTooLargeError } from '../server/state-store.js';

const homes = [];
const tempHome = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-progress-'));
  homes.push(dir);
  return dir;
};
after(() => homes.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

// A week in December 2026: Monday 30 November to Sunday 6 December.
const MON = '2026-11-30';
const TUE = '2026-12-01';
const WED = '2026-12-02';
const THU = '2026-12-03';
const FRI = '2026-12-04';
const SAT = '2026-12-05';
const SUN = '2026-12-06';
const MON2 = '2026-12-07';
const NOW = () => Date.parse('2026-12-02T15:00:00-05:00');

/** A clean weekday solve on `date`, with any field changed. */
const line = (date, over = {}) => ({
  date, slot: 'day', round: 1, kind: 'logic', format: 'mini-grid', difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 213, puzzles: 1, solved: 1, at: `${date}T13:05:00-05:00`, ...over,
});
const keyOf = (l) => `${l.date}/${l.slot}/${l.round}`;
const history = (...lines) => Object.fromEntries(lines.map((l) => [keyOf(l), l]));
/** `n` days of rounds from `from`; `over` is an object or a function of the day's index. */
const days = (from, n, over = {}) => Array.from({ length: n }, (_, i) => line(addDays(from, i), typeof over === 'function' ? over(i) : over));
const dates = (rounds) => rounds.map((l) => `${l.date}/${l.slot}`);

describe('dates', () => {
  test('addDays, daysBetween and weekdayOf work on calendar dates; a bad date is harmless', () => {
    assert.equal(addDays(MON, 7), MON2);
    assert.equal(addDays(MON, -1), '2026-11-29');
    assert.equal(addDays('2028-02-28', 1), '2028-02-29');
    assert.equal(addDays('2026-02-30', 1), null);
    assert.equal(daysBetween(MON, MON2), 7);
    assert.equal(daysBetween(MON2, MON), -7);
    assert.equal(daysBetween('nope', MON), 0);
    assert.deepEqual([MON, FRI, SAT, SUN].map(weekdayOf), [1, 5, 6, 0]);
  });
});

describe('counting rounds', () => {
  test('round 1 of each date and slot, in date order; later rounds are practice; both weekend slots count', () => {
    const h = history(line(TUE), line(SAT, { slot: 'long', puzzles: 3, solved: 3 }), line(MON), line(MON, { round: 2 }), line(SAT), line(TUE, { round: 3 }));
    assert.deepEqual(dates(countingRounds(h)), [`${MON}/day`, `${TUE}/day`, `${SAT}/day`, `${SAT}/long`]);
  });

  test("two slots on one day follow the time they were played; a line that doesn't pass the check is skipped", () => {
    const h = history(line(SAT, { slot: 'long', at: `${SAT}T09:00:00-05:00` }), line(SAT, { at: `${SAT}T11:00:00-05:00` }), line(SUN, { result: 'won' }));
    h['not-a-key'] = line(SUN);
    assert.deepEqual(dates(countingRounds(h)), [`${SAT}/long`, `${SAT}/day`]);
    assert.deepEqual(countingRounds(null), []);
    assert.deepEqual(countingRounds([]), []);
  });
});

describe('XP', () => {
  test('per counting round: solved x 40 when clean, solved x 20 otherwise, 5 when nothing was solved', () => {
    assert.equal(xpFor(line(MON)), 40);
    assert.equal(xpFor(line(MON, { result: 'assisted', hints: 2 })), 20);
    assert.equal(xpFor(line(MON, { result: 'revealed', solved: 0 })), 5);
    assert.equal(xpFor(line(MON, { result: 'gave-up', solved: 0 })), 5);
    assert.equal(xpFor(line(FRI, { puzzles: 3, solved: 3 })), 120, "Friday's Tower cleared cleanly");
    assert.equal(xpFor(line(FRI, { result: 'assisted', puzzles: 3, solved: 3 })), 60);
    assert.equal(xpFor(line(FRI, { result: 'timed-out', puzzles: 3, solved: 2 })), 40, 'two of three solved, then the timer ran out');
    assert.equal(xpFor({}), 5);
  });

  test('the total counts round 1 of each date and slot only', () => {
    const h = history(line(MON), line(MON, { round: 2 }), line(TUE, { result: 'gave-up', solved: 0 }), line(SAT), line(SAT, { slot: 'long', puzzles: 3, solved: 3 }));
    assert.equal(totalXp(h), 40 + 5 + 40 + 120);
    assert.equal(totalXp({}), 0);
  });
});

describe('rank', () => {
  test('the ladder has 10 steps, from 0 XP up', () => {
    assert.equal(RANKS.length, 10);
    assert.deepEqual(RANKS.map((r) => r.number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.deepEqual(RANKS.map((r) => r.xp), [0, 100, 250, 450, 700, 1000, 1400, 1900, 2600, 3500]);
  });

  test('the edges: a step is reached at its XP exactly, with how far in and how far to the next', () => {
    assert.deepEqual(rankFor(0), { number: 1, name: 'Newcomer', next_name: 'Puzzle Rookie', xp_in: 0, xp_span: 100 });
    assert.deepEqual(rankFor(99), { number: 1, name: 'Newcomer', next_name: 'Puzzle Rookie', xp_in: 99, xp_span: 100 });
    assert.deepEqual(rankFor(100), { number: 2, name: 'Puzzle Rookie', next_name: 'Pattern Spotter', xp_in: 0, xp_span: 150 });
    assert.equal(rankFor(249).number, 2);
    assert.equal(rankFor(250).number, 3);
    assert.equal(rankFor(3499).number, 9);
    assert.deepEqual(rankFor(3500), { number: 10, name: "Devil's Plan contestant", next_name: null, xp_in: 0, xp_span: 0 });
    assert.deepEqual(rankFor(9999), { number: 10, name: "Devil's Plan contestant", next_name: null, xp_in: 6499, xp_span: 0 });
  });

  test('anything that is not positive XP reads as 0', () => {
    for (const xp of [-5, NaN, undefined, '100']) assert.equal(rankFor(xp).xp_in, 0, String(xp));
  });
});

describe('levels', () => {
  test('all seven kinds, level 1 with nothing played', () => {
    const levels = levelsFor({});
    assert.deepEqual(Object.keys(levels), KINDS);
    for (const kind of KINDS) assert.deepEqual(levels[kind], { level: 1, points: 0, pct: 0 });
  });

  test('difficulty x 10 for a clean solve, x 5 for an assisted one, 0 otherwise; a level per 100 points; pct is the way into the level', () => {
    const h = history(
      line(MON),
      line(TUE, { difficulty: 6 }),
      line(WED, { difficulty: 8, result: 'assisted', hints: 1 }),
      line(THU, { difficulty: 9, result: 'gave-up', solved: 0 }),
      line(FRI, { difficulty: 9, result: 'revealed', solved: 1 }),
      line(FRI, { round: 2, difficulty: 10 }),
      line(SAT, { kind: 'spatial', format: 'nonogram', difficulty: 3 }),
    );
    const levels = levelsFor(h);
    assert.deepEqual(levels.logic, { level: 2, points: 150, pct: 50 }, '50 + 60 + 40; the give-up, the reveal and the practice round add nothing');
    assert.deepEqual(levels.spatial, { level: 1, points: 30, pct: 30 });
    assert.deepEqual(levels.numbers, { level: 1, points: 0, pct: 0 });
  });

  test('a level ends at 99 points in; the top level is 10 and reads full', () => {
    assert.deepEqual(levelsFor(history(...days(MON, 2, { difficulty: 10 }), line(WED, { difficulty: 9, result: 'assisted' }), line(THU, { difficulty: 10, result: 'assisted' }))).logic, { level: 3, points: 295, pct: 95 });
    assert.deepEqual(levelsFor(history(...days(MON, 9, { difficulty: 10 }))).logic, { level: 10, points: 900, pct: 100 });
    assert.deepEqual(levelsFor(history(...days(MON, 12, { difficulty: 10 }))).logic, { level: 10, points: 1200, pct: 100 });
  });
});

describe('streak', () => {
  test('counted back from today when today has a round', () => {
    assert.deepEqual(streakFor(history(...days(MON, 3)), WED), { days: 3, last: WED });
  });

  test('from yesterday when today has no round yet', () => {
    assert.deepEqual(streakFor(history(...days(MON, 3)), THU), { days: 3, last: WED });
  });

  test('0 when the last round is older than yesterday; last still says when', () => {
    assert.deepEqual(streakFor(history(...days(MON, 3)), FRI), { days: 0, last: WED });
  });

  test('a gap ends it; any result keeps it; both weekend slots are one day; practice rounds alone count for nothing', () => {
    assert.deepEqual(streakFor(history(line(MON), line(WED, { result: 'gave-up', solved: 0 }), line(THU)), THU), { days: 2, last: THU });
    assert.deepEqual(streakFor(history(line(FRI), line(SAT), line(SAT, { slot: 'long', puzzles: 3, solved: 3 }), line(SUN)), SUN), { days: 3, last: SUN });
    assert.deepEqual(streakFor(history(line(MON), line(TUE, { round: 2 })), TUE), { days: 1, last: MON });
    assert.deepEqual(streakFor({}, MON), { days: 0, last: null });
    assert.deepEqual(streakFor(history(line(MON)), 'not a date'), { days: 0, last: MON });
  });
});

describe('best time per kind', () => {
  test('the smallest time among counting rounds with every puzzle solved; unsolved and practice rounds are ignored', () => {
    const h = history(
      line(MON, { time_s: 300 }),
      line(TUE, { time_s: 250, result: 'assisted' }),
      line(WED, { time_s: 20, result: 'gave-up', solved: 0 }),
      line(THU, { time_s: 10, result: 'revealed', solved: 1 }),
      line(THU, { round: 2, time_s: 90 }),
      line(FRI, { time_s: 500, puzzles: 3, solved: 2, result: 'timed-out' }),
      line(SAT, { kind: 'spatial', format: 'nonogram', time_s: 400 }),
    );
    assert.deepEqual(bestFor(h), { logic: 250, spatial: 400 });
    assert.deepEqual(bestFor({}), {});
  });
});

describe('badges', () => {
  test('BADGES names every id, with a one-line description, rank-2 to rank-10 included', () => {
    const ids = ['first-solve', 'first-clean', 'tower', 'clean-10', 'clean-50', 'streak-7', 'streak-30', 'weekend-both', ...RANKS.slice(1).map((r) => `rank-${r.number}`)];
    assert.deepEqual(Object.keys(BADGES).sort(), ids.sort());
    for (const [id, badge] of Object.entries(BADGES)) {
      assert.ok(badge.name && typeof badge.name === 'string', id);
      assert.ok(badge.description && !badge.description.includes('\n'), id);
    }
  });

  test('first-solve and first-clean carry the date of the round that earned them', () => {
    assert.deepEqual(badgesFor(history(line(MON, { result: 'gave-up', solved: 0 }))), {});
    assert.deepEqual(badgesFor(history(line(MON, { result: 'assisted' }), line(TUE))), { 'first-solve': MON, 'first-clean': TUE });
    assert.deepEqual(badgesFor(history(line(MON, { result: 'clean', solved: 0 }))), {}, 'a "clean" line with nothing solved earns nothing');
  });

  test("tower: Friday's long game with every puzzle solved", () => {
    assert.equal(badgesFor(history(line(FRI, { puzzles: 3, solved: 3, result: 'assisted' }))).tower, FRI);
    assert.equal(badgesFor(history(line(FRI, { puzzles: 3, solved: 2, result: 'timed-out' }))).tower, undefined);
    assert.equal(badgesFor(history(line(FRI))).tower, undefined, 'a one-puzzle Friday is not the Tower');
    assert.equal(badgesFor(history(line(THU, { puzzles: 3, solved: 3 }))).tower, undefined);
  });

  test('clean-10 and clean-50 on the 10th and 50th clean solve', () => {
    const b = badgesFor(history(...days(MON, 60, (i) => (i % 2 ? { result: 'assisted' } : {}))));
    assert.equal(b['clean-10'], addDays(MON, 18), 'the 10th clean solve is on day 19 (every other day)');
    assert.equal(b['clean-50'], undefined, 'only 30 clean solves');
    assert.equal(badgesFor(history(...days(MON, 50)))['clean-50'], addDays(MON, 49));
  });

  test('streak-7 and streak-30 on the day the run is completed; a gap starts over', () => {
    assert.equal(badgesFor(history(...days(MON, 6)))['streak-7'], undefined);
    assert.equal(badgesFor(history(...days(MON, 7)))['streak-7'], SUN);
    const gap = history(...days(MON, 6), ...days(addDays(MON, 7), 6));
    assert.equal(badgesFor(gap)['streak-7'], undefined);
    const b = badgesFor(history(...days(MON, 30, { result: 'gave-up', solved: 0 })));
    assert.deepEqual([b['streak-7'], b['streak-30']], [SUN, addDays(MON, 29)], 'showing up counts');
  });

  test('weekend-both: both weekend slots solved on one day', () => {
    assert.equal(badgesFor(history(line(SAT), line(SAT, { slot: 'long', puzzles: 3, solved: 3, result: 'assisted' })))['weekend-both'], SAT);
    assert.equal(badgesFor(history(line(SAT), line(SAT, { slot: 'long', puzzles: 3, solved: 1, result: 'gave-up' })))['weekend-both'], undefined);
    assert.equal(badgesFor(history(line(SAT), line(SUN, { slot: 'long', puzzles: 3, solved: 3 })))['weekend-both'], undefined, 'one slot each day is not both on one day');
  });

  test('rank-2 to rank-10 carry the date the rank was reached', () => {
    const b = badgesFor(history(...days(MON, 3)));
    assert.equal(b['rank-2'], WED, '40 + 40 + 40 passes 100 on the third day');
    assert.equal(b['rank-3'], undefined);
    const all = badgesFor(history(...days(MON, 90)));
    for (const rank of RANKS.slice(1)) assert.equal(all[`rank-${rank.number}`], addDays(MON, Math.ceil(rank.xp / 40) - 1), rank.name);
  });

  test('a long run with Fridays and weekends earns every badge once, and nothing outside BADGES', () => {
    const run = [];
    for (let i = 0; i < 100; i++) {
      const date = addDays(MON, i);
      const weekday = weekdayOf(date);
      run.push(line(date, weekday === 5 ? { puzzles: 3, solved: 3 } : {}));
      if (weekday === 6 || weekday === 0) run.push(line(date, { slot: 'long', puzzles: 3, solved: 3 }));
    }
    const b = badgesFor(history(...run));
    assert.deepEqual(Object.keys(b).sort(), Object.keys(BADGES).sort());
    assert.ok(Object.values(b).every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
  });
});

describe('next difficulty', () => {
  test('5 with no history, long one notch above, nothing to avoid', () => {
    assert.deepEqual(nextFor({}, WED), { difficulty: 5, long_difficulty: 6, avoid_kind: null, first_play: null });
  });

  test('5 through the first 7 calendar days from the first play, whatever the results', () => {
    const wins = history(...days(MON, 7));
    for (let i = 0; i < FIRST_WEEK_DAYS; i++) assert.equal(nextFor(wins, addDays(MON, i)).difficulty, 5, `day ${i + 1}`);
    assert.equal(nextFor(history(...days(MON, 7, { result: 'gave-up', solved: 0 })), SUN).difficulty, 5);
    assert.equal(nextFor(wins, '2026-11-01').difficulty, 5, 'a date before the first play (a clock set back) is the first week too');
  });

  test('from the 8th day: the counting rounds from that day on, in date order, one notch up for a clean or assisted result, one down otherwise', () => {
    // The first week (all losses here) is a warm-up: it never moves the dial.
    const week1 = days(MON, 7, { result: 'gave-up', solved: 0 });
    const d = (n) => addDays(MON, 7 + n);
    const h = history(...week1, line(d(0)), line(d(1), { result: 'gave-up', solved: 0 }), line(d(2), { result: 'assisted', hints: 2 }), line(d(3), { result: 'timed-out', solved: 0 }), line(d(4), { result: 'revealed', solved: 0 }), line(d(5)), line(d(5), { slot: 'long', puzzles: 3, solved: 3 }));
    assert.equal(nextFor(history(...week1), SUN).difficulty, 5, 'still the first week');
    assert.equal(nextFor(history(...week1), MON2).difficulty, 5, 'day 8 with nothing played yet: the warm-up week does not count');
    const next = nextFor(h, d(6));
    assert.deepEqual([next.difficulty, next.long_difficulty], [6, 7], '5 +1 -1 +1 -1 -1 +1 +1: both weekend slots count');
    assert.equal(nextFor(history(...days(MON, 8), line(MON2, { round: 2, result: 'gave-up', solved: 0 })), addDays(MON, 20)).difficulty, 6, 'practice rounds do not move it');
  });

  test('clamped to 1 and 10 at every step; long never passes 10', () => {
    // 14 days: the first 7 are the warm-up, the next 7 move the dial.
    const up = nextFor(history(...days(MON, 14)), addDays(MON, 14));
    assert.deepEqual([up.difficulty, up.long_difficulty], [10, 10]);
    const down = nextFor(history(...days(MON, 14, { result: 'gave-up', solved: 0 })), addDays(MON, 14));
    assert.deepEqual([down.difficulty, down.long_difficulty], [1, 2]);
    // Clamped at each step, not at the end: after the warm-up, 6 misses then 2 wins is 3, not 1.
    const mixed = history(...days(MON, 7), ...days(addDays(MON, 7), 6, { result: 'gave-up', solved: 0 }), ...days(addDays(MON, 13), 2));
    assert.equal(nextFor(mixed, addDays(MON, 15)).difficulty, 3);
  });

  test('avoid_kind is the kind of the latest counting round, and first_play the earliest date, whatever the key order', () => {
    const h = history(line(WED, { kind: 'spatial', format: 'nonogram' }), line(MON), line(TUE, { kind: 'patterns', format: 'iq-patterns' }), line(WED, { round: 2, kind: 'memory' }));
    assert.deepEqual(nextFor(h, THU), { difficulty: 5, long_difficulty: 6, avoid_kind: 'spatial', first_play: MON });
    const weekend = history(line(SAT, { kind: 'logic', at: `${SAT}T16:00:00-05:00` }), line(SAT, { slot: 'long', kind: 'numbers', format: 'iq-patterns', puzzles: 3, solved: 3, at: `${SAT}T10:00:00-05:00` }));
    assert.equal(nextFor(weekend, SUN).avoid_kind, 'logic', 'the day slot was played later');
  });
});

describe('summarize', () => {
  test('the whole summary, with computed_at from the clock and today from it in Toronto when not given', () => {
    const h = history(line(MON), line(TUE, { result: 'assisted', hints: 1, time_s: 300 }));
    const s = summarize(h, { today: WED, now: NOW });
    assert.deepEqual(Object.keys(s), ['xp', 'rank', 'levels', 'streak', 'best', 'badges', 'clean_solves', 'next', 'computed_at']);
    assert.equal(s.xp, 60);
    assert.equal(s.rank.name, 'Newcomer');
    assert.equal(s.levels.logic.points, 75);
    assert.deepEqual(s.streak, { days: 2, last: TUE });
    assert.deepEqual(s.best, { logic: 213 });
    assert.deepEqual(s.badges, { 'first-solve': MON, 'first-clean': MON });
    assert.equal(s.clean_solves, 1);
    assert.deepEqual(s.next, { difficulty: 5, long_difficulty: 6, avoid_kind: 'logic', first_play: MON });
    assert.equal(s.computed_at, '2026-12-02T20:00:00.000Z');
    // 2 December 2026 at 03:00 UTC is still the evening of 1 December in Toronto.
    const late = summarize(h, { now: () => Date.parse('2026-12-02T03:00:00Z') });
    assert.deepEqual(late.streak, { days: 2, last: TUE }, 'today is the 1st, which has a round');
    assert.deepEqual(summarize({}, { today: WED, now: NOW }).streak, { days: 0, last: null });
  });
});

describe('checkHistoryLine', () => {
  const KEY = `${WED}/day/1`;
  const bad = (over, key = KEY) => checkHistoryLine(key, { ...line(WED), ...over });

  test('a good line passes, extra keys and all; every slot, mode, result, kind and format is allowed', () => {
    assert.equal(checkHistoryLine(KEY, line(WED)), null);
    assert.equal(checkHistoryLine(KEY, { ...line(WED), later: { anything: true } }), null);
    assert.equal(checkHistoryLine(`${SAT}/long/12`, line(SAT, { slot: 'long', round: 12, kind: 'deduction', format: 'iq-patterns', mode: 'race', result: 'timed-out', puzzles: 3, solved: 2, hints: 99, time_s: 86400, at: `${SAT}T17:03Z` })), null);
    assert.equal(checkHistoryLine(`${WED}/day/999`, line(WED, { round: 999 })), null);
  });

  test('the key: a real calendar date, a slot of day or long, a round from 1 to 999', () => {
    for (const key of ['2026-02-30/day/1', '2026-12-02/night/1', '2026-12-02/day/0', '2026-12-02/day/1000', '2026-12-02/day', '2026-12-02/day/01', 'day/1', '', 7]) {
      assert.match(bad({}, key), /^history\[.*\]: the key must be "<date>\/<slot>\/<round>"/, String(key));
    }
  });

  test('keys that would reach Object.prototype are refused by name', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      assert.equal(checkHistoryLine(key, line(WED)), `history["${key}"]: can't be "${key}": __proto__, constructor and prototype are names JavaScript reserves`);
    }
  });

  test("the line must be an object whose date, slot and round are the key's", () => {
    assert.equal(checkHistoryLine(KEY, 'clean'), `history["${KEY}"]: must be an object`);
    assert.equal(checkHistoryLine(KEY, null), `history["${KEY}"]: must be an object`);
    assert.equal(bad({ date: THU }), `history["${KEY}"].date: must be the key's date, "${WED}" (got "${THU}")`);
    assert.equal(bad({ slot: 'long' }), `history["${KEY}"].slot: must be the key's slot, "day" (got "long")`);
    assert.equal(bad({ round: 2 }), `history["${KEY}"].round: must be the key's round, 1 (got 2)`);
    assert.equal(bad({ round: '1' }), `history["${KEY}"].round: must be the key's round, 1 (got "1")`);
  });

  test('one refusal per field, in the house style', () => {
    assert.equal(bad({ kind: 'trivia' }), `history["${KEY}"].kind: must be one of "logic", "numbers", "words", "patterns", "memory", "spatial", "deduction" (got "trivia")`);
    assert.equal(bad({ format: 'sudoku' }), `history["${KEY}"].format: must be one of "mini-grid", "nonogram", "iq-patterns" (got "sudoku")`);
    assert.equal(bad({ mode: 'duo' }), `history["${KEY}"].mode: must be one of "solo", "team", "race" (got "duo")`);
    assert.equal(bad({ result: 'won' }), `history["${KEY}"].result: must be one of "clean", "assisted", "revealed", "timed-out", "gave-up" (got "won")`);
    for (const difficulty of [0, 11, 5.5, '5', undefined]) assert.equal(bad({ difficulty }), `history["${KEY}"].difficulty: must be a whole number from 1 to 10 (got ${JSON.stringify(difficulty) ?? 'undefined'})`);
    for (const hints of [-1, 100, 1.5]) assert.match(bad({ hints }), /\.hints: must be a whole number from 0 to 99 \(got /);
    for (const time_s of [-1, 86401, 0.5, null]) assert.match(bad({ time_s }), /\.time_s: must be a whole number from 0 to 86400 \(got /);
    for (const puzzles of [2, 0, '3']) assert.equal(bad({ puzzles }), `history["${KEY}"].puzzles: must be 1 or 3 (got ${JSON.stringify(puzzles)})`);
    assert.equal(bad({ solved: 2 }), `history["${KEY}"].solved: must be a whole number from 0 to 1 (got 2)`);
    assert.equal(bad({ puzzles: 3, solved: 4 }), `history["${KEY}"].solved: must be a whole number from 0 to 3 (got 4)`);
    assert.equal(bad({ solved: -1 }), `history["${KEY}"].solved: must be a whole number from 0 to 1 (got -1)`);
    // Clean and assisted mean every puzzle solved; the other results may have solved any number.
    assert.equal(bad({ puzzles: 3, solved: 2, result: 'clean' }), `history["${KEY}"].solved: must equal puzzles (3) when the result is "clean" (got 2)`);
    assert.equal(bad({ solved: 0, result: 'assisted' }), `history["${KEY}"].solved: must equal puzzles (1) when the result is "assisted" (got 0)`);
    assert.equal(bad({ puzzles: 3, solved: 2, result: 'gave-up' }), null);
    assert.equal(bad({ solved: 1, result: 'revealed' }), null);
    for (const at of ['2026-12-02T13:05:00', '2026-12-02', 'yesterday', 1764250000000, undefined]) assert.match(bad({ at }), /\.at: must be an ISO time with a zone, like "2026-12-02T13:05:00-05:00" \(got /);
  });

  test('a value from a page is quoted safely and cut short', () => {
    const message = bad({ kind: `x${'\u001b[31m'}${'y'.repeat(200)}` });
    assert.ok(!message.includes('\u001b'), 'no control bytes');
    assert.ok(message.length < 250, 'cut short');
  });
});

describe('checkProgressPut', () => {
  test('a JSON object with a history of lines; desk and summary from a page are ignored', () => {
    assert.deepEqual(checkProgressPut({ history: {} }), { ok: true });
    assert.deepEqual(checkProgressPut({ desk: 'news', summary: { xp: 9999 }, history: history(line(MON)) }), { ok: true });
    for (const value of [null, [], 'x', 7, { history: [] }, { history: null }, {}, { desk: 'games' }]) {
      const r = checkProgressPut(value);
      assert.equal(r.ok, false, JSON.stringify(value));
      assert.equal(typeof r.error, 'string');
    }
    assert.equal(checkProgressPut({}).error, 'history must be an object of rounds keyed "<date>/<slot>/<round>"');
  });

  test('every line is checked and the first bad one names the place', () => {
    const r = checkProgressPut({ history: { ...history(line(MON)), [`${TUE}/day/1`]: line(TUE, { hints: 'none' }) } });
    assert.deepEqual(r, { ok: false, error: `history["${TUE}/day/1"].hints: must be a whole number from 0 to 99 (got "none")` });
    assert.equal(checkProgressPut(JSON.parse('{"history": {"__proto__": {"polluted": true}}}')).ok, false);
  });

  test('at most 20 000 lines in one save, refused before any line is looked at', () => {
    const many = Object.fromEntries(Array.from({ length: MAX_LINES + 1 }, (_, i) => [`k${i}`, 'not even a line']));
    assert.deepEqual(checkProgressPut({ history: many }), { ok: false, error: `history can hold at most ${MAX_LINES} rounds in one save (got ${MAX_LINES + 1})` });
  });
});

describe('mergeHistory', () => {
  test("a union by key: the file's line is kept untouched, new keys come after in the incoming order", () => {
    const current = history(line(MON), line(TUE));
    const incoming = { [`${WED}/day/1`]: line(WED), [`${MON}/day/1`]: line(MON, { time_s: 1, result: 'assisted' }), [`${TUE}/day/2`]: line(TUE, { round: 2 }) };
    const merged = mergeHistory(current, incoming);
    assert.deepEqual(Object.keys(merged), [`${MON}/day/1`, `${TUE}/day/1`, `${WED}/day/1`, `${TUE}/day/2`]);
    assert.deepEqual(merged[`${MON}/day/1`], line(MON), 'the retried line did not change the saved one');
    assert.equal(Object.getPrototypeOf(merged), Object.prototype);
  });

  test('nothing on one side, or junk, is an empty side', () => {
    assert.deepEqual(mergeHistory(undefined, history(line(MON))), history(line(MON)));
    assert.deepEqual(mergeHistory(history(line(MON)), undefined), history(line(MON)));
    assert.deepEqual(mergeHistory('x', []), {});
  });

  test('a __proto__ key (in the file or in a save) is never kept and never becomes a prototype', () => {
    const merged = mergeHistory(JSON.parse('{"__proto__": {"polluted": true}, "constructor": 1}'), JSON.parse('{"__proto__": {"polluted": true}, "prototype": 2}'));
    assert.deepEqual(merged, {});
    assert.equal(merged.polluted, undefined);
    assert.equal({}.polluted, undefined);
  });

  test('over 20 000 lines the oldest by date are dropped, and the log says so; under it nothing is dropped and nothing logged', () => {
    const logged = [];
    const log = { error: (m) => logged.push(m) };
    const start = '1900-01-01'; // 20 000 days from here end in 1954, well before MON
    const many = Object.fromEntries(Array.from({ length: MAX_LINES }, (_, i) => {
      const date = addDays(start, i);
      return [`${date}/day/1`, line(date)];
    }));
    assert.equal(Object.keys(mergeHistory(many, {}, { log })).length, MAX_LINES);
    assert.deepEqual(logged, []);
    const merged = mergeHistory(many, history(line(MON), line(MON, { round: 2 })), { log });
    const keys = Object.keys(merged);
    assert.equal(keys.length, MAX_LINES);
    assert.ok(!keys.includes(`${start}/day/1`) && !keys.includes(`${addDays(start, 1)}/day/1`), 'the two oldest went');
    assert.ok(keys.includes(`${MON}/day/1`) && keys.includes(`${MON}/day/2`), 'the new ones stayed');
    assert.deepEqual(logged, [`The Desk: progress.json would hold more than ${MAX_LINES} rounds, so the oldest 2 were dropped.`]);
    assert.equal(mergeHistory(many, history(line(MON))).length, undefined, 'no log given: still works');
  });
});

describe('the progress store', () => {
  const quiet = { error() {}, info() {} };
  const files = (home) => fs.readdirSync(path.dirname(progressPath(home))).sort();
  const onDisk = (home) => JSON.parse(fs.readFileSync(progressPath(home), 'utf8'));

  test('reads {} history when there is no file, creating nothing; the path is desks/games/progress.json', async () => {
    const home = tempHome();
    const store = createProgressStore(home, { log: quiet, now: NOW });
    assert.equal(store.filePath, path.join(home, 'desks', 'games', 'progress.json'));
    assert.deepEqual(await store.read(), { desk: 'games', history: {} });
    assert.equal(fs.existsSync(path.join(home, 'desks')), false);
  });

  test('a write merges, writes { desk, history, summary } whole, and resolves to the summary it wrote', async () => {
    const home = tempHome();
    const store = createProgressStore(home, { log: quiet, now: NOW });
    const summary = await store.write({ desk: 'games', summary: { xp: 9999 }, history: history(line(MON)) });
    assert.equal(summary.xp, 40);
    const file = fs.readFileSync(progressPath(home), 'utf8');
    assert.ok(file.endsWith('}\n') && file.includes('\n  "history": {'), 'pretty-printed with a final newline');
    const saved = JSON.parse(file);
    assert.deepEqual(Object.keys(saved), ['desk', 'history', 'summary']);
    assert.equal(saved.desk, 'games');
    assert.deepEqual(saved.history, history(line(MON)));
    assert.deepEqual(saved.summary, summary, 'the page-sent summary was ignored; the server wrote its own');
    assert.deepEqual(saved.summary.next, { difficulty: 5, long_difficulty: 6, avoid_kind: 'logic', first_play: MON }, 'for the agent');
    assert.deepEqual(await store.read(), { desk: 'games', history: history(line(MON)) });
    assert.deepEqual(files(home), ['progress.json']);
  });

  test('20 writes at once, each with its own round: every round lands, and a retried line never changes the saved one', async () => {
    const home = tempHome();
    const store = createProgressStore(home, { log: quiet, now: NOW });
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.write({ history: history(line(MON, { round: i + 1, time_s: i })) })));
    const { history: saved } = await store.read();
    assert.equal(Object.keys(saved).length, 20);
    await store.write({ history: history(line(MON, { round: 1, time_s: 999 })) });
    assert.equal((await store.read()).history[`${MON}/day/1`].time_s, 0);
    assert.deepEqual(files(home), ['progress.json']);
  });

  test("the summary on disk is today's: the clock decides the streak and the first week", async () => {
    const home = tempHome();
    let clock = Date.parse('2026-12-02T15:00:00-05:00');
    const store = createProgressStore(home, { log: quiet, now: () => clock });
    await store.write({ history: history(line(MON), line(TUE)) });
    assert.deepEqual(onDisk(home).summary.streak, { days: 2, last: TUE }, 'from yesterday: today has no round yet');
    clock = Date.parse('2026-12-09T15:00:00-05:00');
    await store.write({ history: history(line(WED), line(MON2), line('2026-12-08')) });
    assert.deepEqual(onDisk(home).summary.streak, { days: 2, last: '2026-12-08' }, 'from yesterday: 7 and 8 December');
    assert.equal(onDisk(home).summary.next.difficulty, 7, 'the 8th day and later: 5 + the 2 wins after the warm-up week');
  });

  test("a file that can't be read is never written over: write and read reject with CorruptStateError", async () => {
    const home = tempHome();
    fs.mkdirSync(path.dirname(progressPath(home)), { recursive: true });
    for (const text of ['{"desk": "games", "history": {', '[1, 2]', '"games"', '{"desk": "games", "history": [1]}']) {
      fs.writeFileSync(progressPath(home), text);
      const store = createProgressStore(home, { log: quiet, now: NOW });
      await assert.rejects(store.write({ history: history(line(MON)) }), CorruptStateError, text);
      await assert.rejects(store.read(), CorruptStateError, text);
      assert.equal(fs.readFileSync(progressPath(home), 'utf8'), text);
    }
    assert.deepEqual(files(home), ['progress.json'], 'no temp file left');
  });

  test('a file with a byte-order mark, or without a history key, still loads', async () => {
    const home = tempHome();
    fs.mkdirSync(path.dirname(progressPath(home)), { recursive: true });
    fs.writeFileSync(progressPath(home), `\uFEFF{"desk": "games", "history": ${JSON.stringify(history(line(MON)))}}`);
    assert.deepEqual(await createProgressStore(home, { log: quiet, now: NOW }).read(), { desk: 'games', history: history(line(MON)) });
    fs.writeFileSync(progressPath(home), '{"desk": "games"}');
    assert.deepEqual(await createProgressStore(home, { log: quiet, now: NOW }).read(), { desk: 'games', history: {} });
  });

  test('the 1 MB cap is on { desk, history } as a page sends it, not on the summary or the indentation', async () => {
    const home = tempHome();
    const store = createProgressStore(home, { log: quiet, now: NOW });
    const shell = Buffer.byteLength(JSON.stringify({ desk: 'games', history: history(line(MON, { pad: '' })) }));
    const justUnder = { history: history(line(MON, { pad: 'x'.repeat(MAX_PROGRESS_BYTES - shell) })) };
    assert.equal(Buffer.byteLength(JSON.stringify({ desk: 'games', ...justUnder })), MAX_PROGRESS_BYTES);
    await store.write(justUnder);
    assert.ok(fs.statSync(progressPath(home)).size > MAX_PROGRESS_BYTES, 'the file itself is bigger: summary and indentation');
    const before = fs.readFileSync(progressPath(home), 'utf8');
    await assert.rejects(store.write({ history: history(line(TUE)) }), StateTooLargeError);
    assert.equal(fs.readFileSync(progressPath(home), 'utf8'), before);
    assert.deepEqual(files(home), ['progress.json']);
  });

  test('settled() resolves once every queued save is on disk; a GET-style read waits for the save before it', async () => {
    const home = tempHome();
    let release;
    const gate = new Promise((r) => (release = r));
    const fsp = { ...fs.promises, open: async (...a) => { await gate; return fs.promises.open(...a); } };
    const store = createProgressStore(home, { fsp, log: quiet, now: NOW });
    const writing = store.write({ history: history(line(MON)) });
    const reading = store.read();
    let done = false;
    const settled = store.settled().then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(done, false, 'still writing');
    release();
    await settled;
    await writing;
    assert.deepEqual((await reading).history, history(line(MON)), 'the read saw the save that was queued before it');
  });

  test('a failed write rejects, keeps the file as it was, leaves no temp file, and the next write works', async () => {
    const home = tempHome();
    let failNext = false;
    const fsp = { ...fs.promises, rename: async (...a) => { if (failNext) { failNext = false; throw Object.assign(new Error('rename failed'), { code: 'EIO' }); } return fs.promises.rename(...a); } };
    const store = createProgressStore(home, { fsp, log: quiet, now: NOW });
    await store.write({ history: history(line(MON)) });
    const before = fs.readFileSync(progressPath(home), 'utf8');
    failNext = true;
    await assert.rejects(store.write({ history: history(line(TUE)) }), /rename failed/);
    assert.equal(fs.readFileSync(progressPath(home), 'utf8'), before);
    assert.deepEqual(files(home), ['progress.json']);
    await store.write({ history: history(line(TUE)) });
    assert.deepEqual(Object.keys((await store.read()).history), [`${MON}/day/1`, `${TUE}/day/1`]);
  });

  test('on start, stale .progress.json.*.tmp files are swept; fresh ones, other files and progress.json stay; once more a minute later', async () => {
    const home = tempHome();
    const dir = path.dirname(progressPath(home));
    fs.mkdirSync(dir, { recursive: true });
    const old = (Date.now() - STALE_TEMP_MS - 5000) / 1000;
    const names = { stale: '.progress.json.aaaaaaaaaaaa.tmp', fresh: '.progress.json.bbbbbbbbbbbb.tmp', other: '.today.json.cccccccccccc.tmp', file: 'progress.json' };
    for (const f of Object.values(names)) fs.writeFileSync(path.join(dir, f), '{}');
    fs.utimesSync(path.join(dir, names.stale), old, old);
    fs.utimesSync(path.join(dir, names.other), old, old);
    let clock = Date.now();
    const store = createProgressStore(home, { log: quiet, now: () => clock, sweepAgainAfter: 30 });
    assert.equal(await store.swept, 1);
    assert.deepEqual(fs.readdirSync(dir).sort(), [names.fresh, names.other, names.file].sort());
    clock += STALE_TEMP_MS + 1000;
    assert.equal(await store.sweptAgain, 1, 'the fresh one is stale a minute later');
    assert.deepEqual(fs.readdirSync(dir).sort(), [names.other, names.file].sort());
    assert.equal(await createProgressStore(tempHome(), { log: quiet }).swept, 0, 'no folder yet: nothing to do');
  });
});
