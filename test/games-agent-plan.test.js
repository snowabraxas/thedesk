// The Games agent's pure decisions (agents/games/plan.js): the plan per weekday, the Friday to
// prepare, the format pick, the next difficulty from progress.json, the brief line, and the
// "nothing but wila changed" check.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { FORMATS, makeDay } from '../server/games-engine.js';
import { BANK_MIN, KIND_FORMAT, START_DIFFICULTY, briefLine, describeDay, formatOrder, fridayAfter, pickFormat, planFor, previousDay, readNext, stableJson, wilaOnlyChange, withoutWila, yesterdayKind } from '../agents/games/plan.js';

const WEEK = { '2026-12-07': 'mon', '2026-12-08': 'tue', '2026-12-09': 'wed', '2026-12-10': 'thu', '2026-12-11': 'fri', '2026-12-12': 'sat', '2026-12-13': 'sun' };

const tmpDirs = [];
after(() => tmpDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

describe('planFor', () => {
  test('every day of one week: one small game Monday to Thursday, the long game on Friday, both on the weekend', () => {
    for (const [date, weekday] of Object.entries(WEEK)) {
      const plan = planFor(date);
      assert.equal(plan.date, date);
      assert.equal(plan.weekday, weekday);
      const slots = plan.slots.map((s) => `${s.slot}:${s.long}:${s.file}:${s.copy}`);
      if (weekday === 'sat' || weekday === 'sun') {
        assert.deepEqual(slots, [`today:false:today.json:days/${date}.json`, `long:true:today-long.json:days/${date}-long.json`], date);
      } else if (weekday === 'fri') {
        assert.deepEqual(slots, [`today:true:today.json:days/${date}.json`], date);
      } else {
        assert.deepEqual(slots, [`today:false:today.json:days/${date}.json`], date);
      }
    }
    assert.throws(() => planFor('2026-02-30'), /planFor needs a calendar date/);
  });

  test('previousDay: the day before, across a month, a year and a leap day', () => {
    assert.equal(previousDay('2026-12-07'), '2026-12-06');
    assert.equal(previousDay('2026-12-01'), '2026-11-30');
    assert.equal(previousDay('2027-01-01'), '2026-12-31');
    assert.equal(previousDay('2028-03-01'), '2028-02-29');
    assert.throws(() => previousDay('2026-02-30'), /previousDay needs a calendar date/);
  });

  test('fridayAfter: the next Friday strictly after the date, across a month and a year end', () => {
    assert.equal(fridayAfter('2026-12-10'), '2026-12-11', 'Thursday night prepares the next morning');
    assert.equal(fridayAfter('2026-12-11'), '2026-12-18', 'on a Friday, the next one');
    assert.equal(fridayAfter('2026-12-12'), '2026-12-18');
    assert.equal(fridayAfter('2026-12-07'), '2026-12-11');
    assert.equal(fridayAfter('2026-12-31'), '2027-01-01');
    assert.equal(fridayAfter('2028-02-25'), '2028-03-03', 'across a leap February');
    assert.throws(() => fridayAfter('nope'), /fridayAfter needs a calendar date/);
  });
});

describe('formatOrder and pickFormat', () => {
  test('avoids yesterday\'s kind: the format that kind maps to is never first while another remains', () => {
    for (const [kind, format] of Object.entries(KIND_FORMAT)) {
      for (const date of Object.keys(WEEK)) {
        const order = formatOrder({ date, slot: 'today', avoidKind: kind });
        assert.equal(order.length, 3);
        assert.deepEqual([...order].sort(), [...FORMATS].sort(), 'every format is in the order');
        assert.notEqual(order[0], format, `${date} avoiding ${kind}`);
        assert.equal(order[2], format, 'the dropped format comes last, as the fallback');
      }
    }
    assert.equal(KIND_FORMAT.numbers, 'iq-patterns', 'a number sequence is an IQ day too');
  });

  test('deterministic per date, and not the same format every day', () => {
    const picks = Object.keys(WEEK).map((date) => pickFormat({ date, slot: 'today' }));
    assert.deepEqual(picks, Object.keys(WEEK).map((date) => pickFormat({ date, slot: 'today' })), 'the same call again gives the same pick');
    assert.ok(new Set(picks).size > 1, `a week uses more than one format: ${picks.join(', ')}`);
    assert.notEqual(pickFormat({ date: '2026-12-12', slot: 'today' }), pickFormat({ date: '2026-12-12', slot: 'long', avoidFormats: [pickFormat({ date: '2026-12-12', slot: 'today' })] }), 'the weekend long game differs from the small one');
  });

  test('falls back to every format when all are avoided; kinds without a format drop nothing; avoidFormats is honoured', () => {
    const all = formatOrder({ date: '2026-12-07', slot: 'today', avoidKind: 'logic', avoidFormats: ['nonogram', 'iq-patterns'] });
    assert.deepEqual([...all].sort(), [...FORMATS].sort());
    assert.deepEqual(all, formatOrder({ date: '2026-12-07', slot: 'today' }), 'the same order as with nothing avoided');
    for (const kind of ['words', 'memory', 'deduction', null, undefined, 'not-a-kind']) {
      assert.deepEqual(formatOrder({ date: '2026-12-07', slot: 'today', avoidKind: kind }), formatOrder({ date: '2026-12-07', slot: 'today' }), String(kind));
    }
    const order = formatOrder({ date: '2026-12-07', slot: 'long', avoidFormats: ['mini-grid'] });
    assert.notEqual(order[0], 'mini-grid');
    assert.equal(order[2], 'mini-grid');
  });
});

describe('readNext', () => {
  const house = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-plan-'));
    tmpDirs.push(dir);
    return dir;
  };

  test('no progress.json: 5, 5 and nothing to avoid', async () => {
    assert.deepEqual(await readNext(house()), { difficulty: START_DIFFICULTY, long_difficulty: START_DIFFICULTY, avoid_kind: null, found: false });
    assert.equal(START_DIFFICULTY, 5);
  });

  test('summary.next is read; odd values fall back one by one; broken files are ignored', async () => {
    const dir = house();
    const file = path.join(dir, 'progress.json');
    fs.writeFileSync(file, JSON.stringify({ desk: 'games', history: {}, summary: { next: { difficulty: 7, long_difficulty: 8, avoid_kind: 'spatial', first_play: '2026-11-28' } } }));
    assert.deepEqual(await readNext(dir), { difficulty: 7, long_difficulty: 8, avoid_kind: 'spatial', found: true });
    fs.writeFileSync(file, JSON.stringify({ desk: 'games', summary: { next: { difficulty: '7', long_difficulty: 11, avoid_kind: 'chess' } } }));
    assert.deepEqual(await readNext(dir), { difficulty: 5, long_difficulty: 5, avoid_kind: null, found: true });
    fs.writeFileSync(file, JSON.stringify({ desk: 'games', summary: {} }));
    assert.equal((await readNext(dir)).found, false);
    fs.writeFileSync(file, '{"desk": "games",');
    assert.equal((await readNext(dir)).difficulty, 5);
    fs.writeFileSync(file, '"just text"');
    assert.equal((await readNext(dir)).difficulty, 5);
    fs.writeFileSync(file, 'null');
    assert.equal((await readNext(dir)).difficulty, 5);
  });
});

describe('yesterdayKind', () => {
  test('the kind of a valid days/<yesterday>.json; null when it is missing or invalid', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-plan-'));
    tmpDirs.push(dir);
    assert.equal(await yesterdayKind(dir, '2026-12-10'), null, 'no days/ folder');
    fs.mkdirSync(path.join(dir, 'days'));
    const file = path.join(dir, 'days', '2026-12-09.json');
    fs.writeFileSync(file, JSON.stringify(makeDay({ format: 'nonogram', difficulty: 5, date: '2026-12-09' })));
    assert.deepEqual(await yesterdayKind(dir, '2026-12-10'), { kind: 'spatial', file });
    assert.equal(await yesterdayKind(dir, '2026-12-11'), null, 'the day after reads another file');
    fs.writeFileSync(file, '{"desk": "games",');
    assert.equal(await yesterdayKind(dir, '2026-12-10'), null, 'a broken file avoids nothing');
    const bad = makeDay({ format: 'nonogram', difficulty: 5, date: '2026-12-09' });
    bad.puzzles[0].solution.cells = bad.puzzles[0].solution.cells.map((row) => row.replace('#', '.'));
    fs.writeFileSync(file, JSON.stringify(bad));
    assert.equal(await yesterdayKind(dir, '2026-12-10'), null, 'a file that fails the contract avoids nothing');
  });
});

describe('briefLine and describeDay', () => {
  const small = makeDay({ format: 'mini-grid', difficulty: 5, date: '2026-12-12' });
  const long = makeDay({ format: 'nonogram', difficulty: 6, date: '2026-12-12', long: true });

  test('one game: its own nudge; a weekend: one sentence over both', () => {
    assert.equal(briefLine([small]), small.wila.nudge);
    assert.equal(briefLine([{ ...small, wila: { ...small.wila, nudge: 'Claude wrote this.' } }]), 'Claude wrote this.');
    assert.equal(briefLine([small, long]), 'Two games today: a small logic one, about 8 minutes, and a long spatial run, about 25.');
    assert.equal(briefLine([long, small]), 'Two games today: a small logic one, about 8 minutes, and a long spatial run, about 25.', 'whatever the order');
  });

  test('describeDay', () => {
    assert.equal(describeDay(small), 'logic d5 mini-grid, 8 min');
    assert.equal(describeDay(long), 'long spatial d6 nonogram (3 puzzles), 25 min');
  });

  test('the bank thresholds are the PRD\'s: at least 7 small spares and 2 long', () => {
    assert.deepEqual(BANK_MIN, { small: 7, long: 2 });
  });
});

describe('wilaOnlyChange', () => {
  const day = makeDay({ format: 'iq-patterns', difficulty: 5, date: '2026-12-07' });
  const rewritten = (patch = {}, wila = {}) => {
    // Claude's file: wila first and the keys in another order, which must not count as a change.
    const { wila: w, ...rest } = structuredClone(day);
    const out = { wila: { race_pace_s: 300, teammate_tips: ['Look at the first row.'], nudge: 'A pattern puzzle today, about 6 minutes.', ...wila } };
    for (const key of Object.keys(rest).reverse()) out[key] = rest[key];
    return { ...out, ...patch };
  };

  test('null when only wila changed, whatever the key order', () => {
    assert.equal(wilaOnlyChange(day, rewritten()), null);
    assert.equal(wilaOnlyChange(day, structuredClone(day)), null);
    assert.equal(stableJson(withoutWila(day)), stableJson(withoutWila(rewritten())));
    assert.notEqual(JSON.stringify(withoutWila(day)), JSON.stringify(withoutWila(rewritten())), 'the plain JSON differs by order');
  });

  test('a changed puzzle, title, difficulty or an added key is refused', () => {
    const puzzles = structuredClone(day.puzzles);
    puzzles[0].board.options.reverse();
    assert.equal(wilaOnlyChange(day, rewritten({ puzzles })), 'something other than wila changed');
    assert.equal(wilaOnlyChange(day, rewritten({ title: 'Another' })), 'something other than wila changed');
    assert.equal(wilaOnlyChange(day, rewritten({ difficulty: 1 })), 'something other than wila changed');
    assert.equal(wilaOnlyChange(day, rewritten({ spare: true })), 'something other than wila changed');
    assert.equal(wilaOnlyChange(day, rewritten({ note: 'hi' })), 'something other than wila changed');
  });

  test('a blank line, hidden characters or a non-list of tips is refused', () => {
    assert.equal(wilaOnlyChange(day, rewritten({}, { nudge: '   ' })), 'wila.nudge is blank or has hidden characters');
    assert.equal(wilaOnlyChange(day, rewritten({}, { nudge: 'Hi\u202ethere' })), 'wila.nudge is blank or has hidden characters');
    assert.equal(wilaOnlyChange(day, rewritten({}, { teammate_tips: ['fine', 'a\u0007b'] })), 'wila.teammate_tips[1] is blank or has hidden characters');
    assert.equal(wilaOnlyChange(day, rewritten({}, { teammate_tips: [''] })), 'wila.teammate_tips[0] is blank or has hidden characters');
    assert.equal(wilaOnlyChange(day, rewritten({}, { teammate_tips: 'one tip' })), 'wila.teammate_tips must be a list');
    assert.equal(wilaOnlyChange(day, rewritten({}, { teammate_tips: [] })), null, 'no tips is allowed');
  });

  test('stableJson sorts keys at every level and keeps arrays in order', () => {
    assert.equal(stableJson({ b: [{ z: 1, a: 2 }, 3], a: null, c: 'x' }), '{"a":null,"b":[{"a":2,"z":1},3],"c":"x"}');
    assert.equal(stableJson(undefined), 'null');
  });
});
