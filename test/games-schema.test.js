// G-2: the Games contract (data/schema/games.schema.json, the three format schemas,
// progress.schema.json and server/games-schema.js), against docs/notes/sprint-3-games-build.md.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { REPO_ROOT } from '../server/config.js';
import { FORMATS as ENGINE_FORMATS, KINDS as ENGINE_KINDS, MAX_HINTS as ENGINE_MAX_HINTS, ID_PATTERN, createRandom, hintsFor, makeDay, makeSequence } from '../server/games-engine.js';
import {
  FORMATS,
  GAMES_FORMAT_SCHEMA_PATHS,
  GAMES_SCHEMA_PATH,
  KINDS,
  LIMITS,
  MAX_HINTS,
  MAX_HISTORY_LINES,
  MAX_PUZZLES,
  MAX_TIPS,
  MODES,
  PROGRESS_SCHEMA_PATH,
  RESULTS,
  SLOTS,
  WEEKDAYS,
  checkDayFile,
  checkGamesFile,
  checkProgressFile,
  isProgressFile,
  validateDay,
  validateProgress,
  withoutDeskMarks,
} from '../server/games-schema.js';
import { DATE_TIME_PARTS, MAX_ERRORS, VISIBLE_CHAR_PATTERN } from '../server/schema-common.js';

const SAMPLES_DIR = path.join(REPO_ROOT, 'data', 'samples', 'games');
const VALID = { ok: true, errors: [] };
const clone = (v) => JSON.parse(JSON.stringify(v));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** A fresh day from the engine, as JSON would give it (no shared objects between tests). */
const dayOf = (format, { difficulty = 5, seed = 1, long = false, date = long ? '2026-12-04' : '2026-12-02' } = {}) => clone(makeDay({ format, difficulty, date, long, seed }));

/** A day whose one puzzle is a number sequence (makeDay picks matrices or sequences by seed; this pins a sequence). */
function sequenceDay(kind = 'arithmetic') {
  const day = dayOf('iq-patterns', { difficulty: 8, seed: 1 });
  const made = clone(makeSequence(kind, createRandom(1)));
  day.puzzles[0] = { ...day.puzzles[0], board: made.board, solution: made.solution, hints: hintsFor('iq-patterns', made.board, made.solution) };
  day.kind = 'numbers';
  day.title = 'Number sequence';
  day.wila.teammate_tips = ['Write down the gaps between the numbers first.'];
  return day;
}

/** The note's example history line. */
const line = (over = {}) => ({ date: '2026-12-02', slot: 'day', round: 1, kind: 'logic', format: 'mini-grid', difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 213, puzzles: 1, solved: 1, at: '2026-12-02T13:05:00.000Z', ...over });
const progressOf = (history = { '2026-12-02/day/1': line() }, extra = {}) => ({ desk: 'games', history, ...extra });

// Every object in a schema, with its place, for the "additionalProperties written out" check.
function objectNodes(schema, at = '') {
  const found = [];
  const walk = (node, where) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((item, i) => walk(item, `${where}[${i}]`));
    if (node.type === 'object') found.push({ where, node });
    for (const [key, value] of Object.entries(node)) if (key !== 'enum' && key !== 'const' && key !== 'examples') walk(value, where ? `${where}.${key}` : key);
  };
  walk(schema, at);
  return found;
}

describe('the schemas', () => {
  const schemas = { games: readJson(GAMES_SCHEMA_PATH), progress: readJson(PROGRESS_SCHEMA_PATH), ...Object.fromEntries(Object.entries(GAMES_FORMAT_SCHEMA_PATHS).map(([f, p]) => [f, readJson(p)])) };

  test('each is JSON Schema 2020-12 with an $id, and every object says additionalProperties', () => {
    for (const [name, schema] of Object.entries(schemas)) {
      assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema', name);
      assert.match(schema.$id, /^the-desk\/(games(-[a-z-]+)?|progress)\.schema\.json$/, name);
      assert.ok(schema.description.length > 80, `${name} explains itself to an agent`);
      for (const { where, node } of objectNodes(schema, name)) {
        assert.ok(Object.hasOwn(node, 'additionalProperties'), `${where} writes additionalProperties out`);
        if (where === 'progress.properties.history') assert.deepEqual(node.additionalProperties, { $ref: '#/$defs/line' }, 'history holds lines only');
        else assert.equal(node.additionalProperties, true, where);
      }
    }
  });

  test('the day schema applies each format schema by format, and shares its words with the engine', () => {
    const puzzle = schemas.games.$defs.puzzle;
    assert.equal(puzzle.properties.id.pattern, ID_PATTERN.source, 'the id pattern is the engine\'s (with the __proto__ lookahead)');
    assert.deepEqual(puzzle.allOf.map((branch) => [branch.if.properties.format.const, branch.then.$ref]), [
      ['mini-grid', 'games-mini-grid.schema.json'],
      ['nonogram', 'games-nonogram.schema.json'],
      ['iq-patterns', 'games-iq-patterns.schema.json'],
    ]);
    assert.deepEqual(FORMATS, ENGINE_FORMATS);
    assert.deepEqual(KINDS, ENGINE_KINDS);
    assert.equal(MAX_HINTS, ENGINE_MAX_HINTS);
    assert.deepEqual(WEEKDAYS, ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
    for (const field of [schemas.games.properties.title, puzzle.properties.rules, schemas.games.$defs.hint.properties.text, schemas['iq-patterns'].properties.solution.properties.rule]) {
      assert.equal(field.pattern, VISIBLE_CHAR_PATTERN, 'text you can see');
    }
    assert.equal(schemas.progress.$defs.line.properties.at.pattern, DATE_TIME_PARTS.source);
  });

  test('the limits come from the schemas', () => {
    assert.equal(MAX_PUZZLES, 3);
    assert.equal(MAX_HINTS, 12);
    assert.equal(MAX_TIPS, 6);
    assert.deepEqual(LIMITS, { title: 80, note: 300, rules: 300, hint: 200, nudge: 200, tip: 200, difficulty: [1, 10], time_limit_s: [60, 3600], race_pace_s: [30, 3600], round: [1, 999] });
    assert.deepEqual(SLOTS, ['day', 'long']);
    assert.deepEqual(MODES, ['solo', 'team', 'race']);
    assert.deepEqual(RESULTS, ['clean', 'assisted', 'revealed', 'timed-out', 'gave-up']);
    assert.equal(MAX_HISTORY_LINES, 20000);
  });
});

describe('validateDay: accepts', () => {
  test('a day from the engine, every format at every difficulty', () => {
    for (const format of FORMATS) for (let difficulty = 1; difficulty <= 10; difficulty++) assert.deepEqual(validateDay(dayOf(format, { difficulty, seed: difficulty })), VALID, `${format} ${difficulty}`);
  });

  test('a long day of each format: Friday\'s Tower and a weekend long game', () => {
    for (const format of FORMATS) {
      assert.deepEqual(validateDay(dayOf(format, { long: true, difficulty: 6 })), VALID, `${format} Friday`);
      assert.deepEqual(validateDay(dayOf(format, { long: true, date: '2026-12-05', difficulty: 6 })), VALID, `${format} Saturday`);
    }
  });

  test('a number sequence of every kind', () => {
    for (const kind of ['arithmetic', 'geometric', 'second-difference', 'alternating', 'interleaved', 'fibonacci-like']) assert.deepEqual(validateDay(sequenceDay(kind)), VALID, kind);
  });

  test('no note, no seed, no tips, another of the seven kinds, and extra keys the page does not use', () => {
    const day = dayOf('nonogram');
    delete day.note;
    delete day.seed;
    day.wila.teammate_tips = [];
    day.kind = 'deduction';
    day.made_by = 'games agent';
    day.puzzles[0].tags = ['x'];
    day.puzzles[0].board.theme = 'plants';
    day.puzzles[0].hints[0].level = 1;
    day.wila.mood = 'bright';
    assert.deepEqual(validateDay(day), VALID);
  });

  test('text at the limits, counting characters rather than bytes', () => {
    const day = dayOf('mini-grid');
    day.title = 'é'.repeat(80);
    day.note = '🌿'.repeat(300);
    day.puzzles[0].rules = 'r'.repeat(300);
    day.puzzles[0].hints[0].text = 'h'.repeat(200);
    day.wila.nudge = 'n'.repeat(200);
    day.wila.teammate_tips = Array.from({ length: 6 }, () => 't'.repeat(200));
    day.difficulty = 10;
    day.time_limit_s = 3600;
    day.wila.race_pace_s = 3600;
    assert.deepEqual(validateDay(day), VALID);
    day.difficulty = 1;
    day.time_limit_s = 60;
    day.wila.race_pace_s = 30;
    assert.deepEqual(validateDay(day), VALID);
  });

  test('"spare" and "sample" keys pass the check (they are stripped later, see checkDayFile)', () => {
    assert.deepEqual(validateDay({ ...dayOf('iq-patterns'), spare: true, sample: true }), VALID);
  });

  test('a valid https:// link anywhere, and a url that is not text, are fine', () => {
    const day = dayOf('mini-grid');
    day.more = { url: 'https://example.com/@snow?by=a@b#top' };
    day.puzzles[0].url = 42;
    assert.deepEqual(validateDay(day), VALID);
  });

  test('every file in data/samples/games is a valid day: 9 small (3 per format at 3, 5 and 7) plus 2 long, dated 2026-11-28', () => {
    const names = fs.readdirSync(SAMPLES_DIR).filter((n) => n.endsWith('.json')).sort();
    assert.equal(names.length, 11);
    const seen = [];
    for (const name of names) {
      const m = /^(mini-grid|nonogram|iq-patterns)-d(\d+)(-long)?-(\d+)\.json$/.exec(name);
      assert.ok(m, name);
      const day = readJson(path.join(SAMPLES_DIR, name));
      assert.deepEqual(validateDay(day), VALID, name);
      assert.equal(day.date, '2026-11-28', name);
      assert.equal(day.weekday, 'sat', name);
      assert.equal(day.long, Boolean(m[3]), name);
      assert.equal(day.puzzles[0].format, m[1], name);
      assert.equal(String(day.difficulty), m[2], name);
      assert.equal(String(day.seed), m[4], name);
      assert.ok(!('spare' in day) && !('sample' in day), 'only the server marks a sample');
      seen.push(`${m[1]} d${m[2]}${m[3] ?? ''}`);
    }
    assert.deepEqual(seen.sort(), ['iq-patterns d3', 'iq-patterns d5', 'iq-patterns d7', 'mini-grid d3', 'mini-grid d5', 'mini-grid d6-long', 'mini-grid d7', 'nonogram d3', 'nonogram d5', 'nonogram d5-long', 'nonogram d7']);
  });
});

describe('validateDay: the schema, rule by rule', () => {
  test('refuses things that are not a JSON object', () => {
    for (const value of [null, [], 'games', 42, undefined]) assert.deepEqual(validateDay(value), { ok: false, errors: ['games: must be a JSON object'] });
  });

  test('the required fields, each named', () => {
    const day = dayOf('mini-grid');
    for (const field of ['desk', 'date', 'weekday', 'long', 'kind', 'title', 'difficulty', 'time_limit_s', 'puzzles', 'wila']) delete day[field];
    assert.deepEqual(validateDay(day).errors, ['desk', 'date', 'weekday', 'long', 'kind', 'title', 'difficulty', 'time_limit_s', 'puzzles', 'wila'].map((f) => `games: missing required field "${f}"`));
  });

  test('desk, date, weekday, long and kind', () => {
    const day = { ...dayOf('mini-grid'), desk: 'chess', date: '2 Dec 2026', weekday: 'Wednesday', long: 'no', kind: 'chess' };
    assert.deepEqual(validateDay(day).errors, [
      'desk: must be "games"',
      'date: must be a date like YYYY-MM-DD (got "2 Dec 2026")',
      'weekday: must be one of "mon", "tue", "wed", "thu", "fri", "sat", "sun" (got "Wednesday")',
      'long: must be true or false',
      'kind: must be one of "logic", "numbers", "words", "patterns", "memory", "spatial", "deduction" (got "chess")',
    ]);
  });

  test('title: blank, too long, or not text', () => {
    for (const [title, expected] of [
      ['', 'title: must not be empty or only spaces (got "")'],
      ['  \t', 'title: must not be empty or only spaces (got "  \\t")'],
      ['\u200b\u2800', 'title: must not be empty or only spaces (got "\\u200b\u2800")'],
      ['t'.repeat(81), 'title: must be at most 80 characters (it has 81)'],
      [7, 'title: must be text'],
    ]) {
      assert.deepEqual(validateDay({ ...dayOf('mini-grid'), title }).errors, [expected], JSON.stringify(title));
    }
  });

  test('difficulty 1 to 10 and time_limit_s 60 to 3600, whole numbers', () => {
    const base = dayOf('mini-grid');
    assert.deepEqual(validateDay({ ...base, difficulty: 0, time_limit_s: 59, wila: { ...base.wila, race_pace_s: 30 } }).errors, ['difficulty: must be >= 1', 'time_limit_s: must be >= 60']);
    assert.deepEqual(validateDay({ ...base, time_limit_s: 59 }).errors, ['time_limit_s: must be >= 60', 'wila.race_pace_s: must be at most time_limit_s, 59 (got 336)'], 'two values, two lines');
    assert.deepEqual(validateDay({ ...base, difficulty: 11, time_limit_s: 3601, wila: { ...base.wila, race_pace_s: 3600 } }).errors, ['difficulty: must be <= 10', 'time_limit_s: must be <= 3600']);
    assert.deepEqual(validateDay({ ...base, difficulty: 5.5, time_limit_s: '480' }).errors, ['difficulty: must be a whole number', 'time_limit_s: must be a whole number']);
  });

  test('note at most 300 characters, seed a whole number from 0', () => {
    const base = dayOf('mini-grid');
    assert.deepEqual(validateDay({ ...base, note: 'n'.repeat(301), seed: -1 }).errors, ['note: must be at most 300 characters (it has 301)', 'seed: must be >= 0']);
    assert.deepEqual(validateDay({ ...base, note: ['x'], seed: 1.5 }).errors, ['note: must be text', 'seed: must be a whole number']);
  });

  test('puzzles: at least 1, at most 3', () => {
    const base = dayOf('mini-grid');
    assert.deepEqual(validateDay({ ...base, puzzles: [] }).errors, ['puzzles: needs at least 1 puzzle (has 0)']);
    const four = dayOf('mini-grid', { long: true });
    four.puzzles.push({ ...four.puzzles[0], id: 'p4' });
    assert.deepEqual(validateDay(four).errors, ['puzzles: can have at most 3 puzzles (has 4); 1, or 3 for a long game']);
    assert.deepEqual(validateDay({ ...base, puzzles: 'one' }).errors, ['puzzles: must be a list']);
  });

  test('a puzzle: its required fields, id, format, rules and solutions_found', () => {
    const day = dayOf('nonogram');
    const p = day.puzzles[0];
    delete p.board;
    delete p.solution;
    assert.deepEqual(validateDay(day).errors, ['puzzles[0]: missing required field "board"', 'puzzles[0]: missing required field "solution"']);

    const words = 'must be 1 to 40 letters, digits, dashes or underscores';
    for (const [id, expected] of [
      ['p 1', `puzzles[0].id: ${words} (got "p 1")`],
      ['x'.repeat(41), `puzzles[0].id: ${words} (got "${'x'.repeat(41)}")`],
      ['', `puzzles[0].id: ${words} (got "")`],
      ['__proto__', 'puzzles[0].id: can\'t be "__proto__": __proto__, constructor and prototype are names JavaScript reserves; use another id'],
      ['constructor', 'puzzles[0].id: can\'t be "constructor": __proto__, constructor and prototype are names JavaScript reserves; use another id'],
    ]) {
      const d = dayOf('nonogram');
      d.puzzles[0].id = id;
      assert.deepEqual(validateDay(d).errors, [expected], id);
    }

    const other = dayOf('nonogram');
    other.puzzles[0].format = 'sudoku';
    other.puzzles[0].rules = ' ';
    other.puzzles[0].solutions_found = 2;
    assert.deepEqual(validateDay(other).errors, [
      'puzzles[0].format: must be one of "mini-grid", "nonogram", "iq-patterns" (got "sudoku")',
      'puzzles[0].rules: must not be empty or only spaces (got " ")',
      'puzzles[0].solutions_found: must be 1',
    ]);
    const long = dayOf('nonogram');
    long.puzzles[0].rules = 'r'.repeat(301);
    assert.deepEqual(validateDay(long).errors, ['puzzles[0].rules: must be at most 300 characters (it has 301)']);
    const notObject = dayOf('nonogram');
    notObject.puzzles[0] = 'a puzzle';
    assert.deepEqual(validateDay(notObject).errors, ['puzzles[0]: must be an object']);
  });

  test('hints: 1 to 12, each with text you can see (at most 200) and a reveals object', () => {
    const none = dayOf('mini-grid');
    none.puzzles[0].hints = [];
    assert.deepEqual(validateDay(none).errors, ['puzzles[0].hints: needs at least 1 hint (has 0)']);

    const many = dayOf('mini-grid');
    many.puzzles[0].hints = Array.from({ length: 13 }, () => many.puzzles[0].hints[0]);
    assert.deepEqual(validateDay(many).errors, ['puzzles[0].hints: can have at most 12 hints (has 13); keep the first 12']);

    const bad = dayOf('mini-grid', { difficulty: 4 });
    bad.puzzles[0].hints[0].text = '';
    bad.puzzles[0].hints[1].text = 'h'.repeat(201);
    bad.puzzles[0].hints[2] = { text: 'A hint.' };
    assert.deepEqual(validateDay(bad).errors, [
      'puzzles[0].hints[0].text: must not be empty or only spaces (got "")',
      'puzzles[0].hints[1].text: must be at most 200 characters (it has 201)',
      'puzzles[0].hints[2]: missing required field "reveals"',
    ]);
    const shape = dayOf('mini-grid');
    shape.puzzles[0].hints[0].reveals = 'row 1';
    shape.puzzles[0].hints[1] = 'a hint';
    assert.deepEqual(validateDay(shape).errors, ['puzzles[0].hints[0].reveals: must be an object', 'puzzles[0].hints[1]: must be an object']);
  });

  test('wila: nudge at most 200, 0 to 6 tips of at most 200, race pace 30 to 3600', () => {
    const base = dayOf('mini-grid');
    assert.deepEqual(validateDay({ ...base, wila: {} }).errors, ['wila: missing required field "nudge"', 'wila: missing required field "teammate_tips"', 'wila: missing required field "race_pace_s"']);
    assert.deepEqual(validateDay({ ...base, wila: { nudge: 'n'.repeat(201), teammate_tips: Array(7).fill('x'), race_pace_s: 29 } }).errors, [
      'wila.nudge: must be at most 200 characters (it has 201)',
      'wila.teammate_tips: can have at most 6 tips (has 7); keep the 6 best',
      'wila.race_pace_s: must be >= 30',
    ]);
    assert.deepEqual(validateDay({ ...base, time_limit_s: 3600, wila: { nudge: 7, teammate_tips: ['fine', 't'.repeat(201), 3], race_pace_s: 3601 } }).errors, [
      'wila.nudge: must be text',
      'wila.teammate_tips[1]: must be at most 200 characters (it has 201)',
      'wila.teammate_tips[2]: must be text',
      'wila.race_pace_s: must be <= 3600',
    ]);
    assert.deepEqual(validateDay({ ...base, wila: 'Wila' }).errors, ['wila: must be an object']);
  });

  test('mini-grid: size 4 or 6, a box of 2 numbers, givens and grid as rows of numbers, reveals { row, col, value }', () => {
    const size = dayOf('mini-grid');
    size.puzzles[0].board.size = 5;
    assert.deepEqual(validateDay(size).errors, ['puzzles[0].board.size: must be one of 4, 6 (got 5)']);

    const box = dayOf('mini-grid');
    box.puzzles[0].board.box = [4, 1];
    assert.deepEqual(validateDay(box).errors, ['puzzles[0].board.box[0]: must be <= 3', 'puzzles[0].board.box[1]: must be >= 2']);

    const givens = dayOf('mini-grid');
    givens.puzzles[0].board.givens[1] = [0, 0, 9];
    givens.puzzles[0].board.givens[2] = [0, 0, -1, 0];
    assert.deepEqual(validateDay(givens).errors, [
      'puzzles[0].board.givens[1]: must have at least 4 items (it has 3)',
      'puzzles[0].board.givens[1][2]: must be <= 6',
      'puzzles[0].board.givens[2][2]: must be >= 0',
    ]);

    const rows = dayOf('mini-grid');
    rows.puzzles[0].board.givens = rows.puzzles[0].board.givens.slice(0, 3);
    rows.puzzles[0].solution.grid = 'grid';
    assert.deepEqual(validateDay(rows).errors, ['puzzles[0].board.givens: needs at least 4 rows (has 3)', 'puzzles[0].solution.grid: must be a list']);

    const missing = dayOf('mini-grid');
    delete missing.puzzles[0].board.givens;
    delete missing.puzzles[0].solution.grid;
    assert.deepEqual(validateDay(missing).errors, ['puzzles[0].board: missing required field "givens"', 'puzzles[0].solution: missing required field "grid"']);

    const reveals = dayOf('mini-grid');
    reveals.puzzles[0].hints[0].reveals = { row: 0, col: 1 };
    reveals.puzzles[0].hints[1].reveals = { row: 6, col: -1, value: 7 };
    assert.deepEqual(validateDay(reveals).errors, [
      'puzzles[0].hints[0].reveals: missing required field "value"',
      'puzzles[0].hints[1].reveals.row: must be <= 5',
      'puzzles[0].hints[1].reveals.col: must be >= 0',
      'puzzles[0].hints[1].reveals.value: must be <= 6',
    ]);
  });

  test('nonogram: rows and cols 5 to 10, clue lists, cells of # and ., reveals { row, col, filled }', () => {
    const size = dayOf('nonogram');
    size.puzzles[0].board.rows = 11;
    size.puzzles[0].board.cols = 4;
    assert.deepEqual(validateDay(size).errors, ['puzzles[0].board.rows: must be <= 10', 'puzzles[0].board.cols: must be >= 5']);

    const clues = dayOf('nonogram');
    clues.puzzles[0].board.row_clues[0] = [];
    clues.puzzles[0].board.col_clues[1] = [11];
    clues.puzzles[0].board.col_clues[2] = 'two';
    assert.deepEqual(validateDay(clues).errors, [
      'puzzles[0].board.row_clues[0]: must not be empty',
      'puzzles[0].board.col_clues[1][0]: must be <= 10',
      'puzzles[0].board.col_clues[2]: must be a list',
    ]);

    const lists = dayOf('nonogram');
    lists.puzzles[0].board.row_clues = lists.puzzles[0].board.row_clues.slice(0, 4);
    delete lists.puzzles[0].board.col_clues;
    assert.deepEqual(validateDay(lists).errors, ['puzzles[0].board: missing required field "col_clues"', 'puzzles[0].board.row_clues: needs at least 5 clues (has 4)']);

    const cells = dayOf('nonogram', { difficulty: 1 });
    cells.puzzles[0].solution.cells[2] = '##x##';
    cells.puzzles[0].solution.cells[3] = '####';
    cells.puzzles[0].solution.cells[4] = 5;
    assert.deepEqual(validateDay(cells).errors, [
      'puzzles[0].solution.cells[2]: must be 5 to 10 characters, # for a filled square and . for an empty one (got "##x##")',
      'puzzles[0].solution.cells[3]: must be 5 to 10 characters, # for a filled square and . for an empty one (got "####")',
      'puzzles[0].solution.cells[4]: must be text',
    ]);

    const reveals = dayOf('nonogram');
    reveals.puzzles[0].hints[0].reveals = { row: 0, col: 10, filled: 'yes' };
    assert.deepEqual(validateDay(reveals).errors, ['puzzles[0].hints[0].reveals.col: must be <= 9', 'puzzles[0].hints[0].reveals.filled: must be true or false']);
  });

  test('iq-patterns matrix: 9 cells (8 pieces then null), 6 piece options, the rule spec, answer 0 to 5, reveals', () => {
    const cells = dayOf('iq-patterns', { difficulty: 3 });
    const p = cells.puzzles[0];
    p.board.cells[2].shape = 'hexagon';
    p.board.cells[3].count = 4;
    p.board.cells[4].color = 'red';
    p.board.cells[5].fill = 'striped';
    delete p.board.cells[6].shape;
    p.board.cells[8] = {};
    assert.deepEqual(validateDay(cells).errors, [
      'puzzles[0].board.cells[2].shape: must be one of "circle", "square", "triangle" (got "hexagon")',
      'puzzles[0].board.cells[3].count: must be <= 3',
      'puzzles[0].board.cells[4].color: must be one of "teal", "rosy", "moss" (got "red")',
      'puzzles[0].board.cells[5].fill: must be one of "solid", "outline" (got "striped")',
      'puzzles[0].board.cells[6]: missing required field "shape"',
      'puzzles[0].board.cells[8]: must be null',
    ]);

    const count = dayOf('iq-patterns', { difficulty: 3 });
    count.puzzles[0].board.cells.push(null);
    count.puzzles[0].board.options.pop();
    assert.deepEqual(validateDay(count).errors, ['puzzles[0].board.cells: must have at most 9 items (it has 10)', 'puzzles[0].board.options: needs at least 6 options (has 5)']);

    const type = dayOf('iq-patterns', { difficulty: 3 });
    type.puzzles[0].board.type = 'grid';
    assert.deepEqual(validateDay(type).errors, ['puzzles[0].board.type: must be one of "matrix", "sequence" (got "grid")']);

    const spec = dayOf('iq-patterns', { difficulty: 3 });
    spec.puzzles[0].solution.rule_spec = { shape: 'row', count: 'spiral', color: 'diag', fill: 'rowcycle' };
    spec.puzzles[0].solution.answer = 6;
    spec.puzzles[0].solution.rule = '';
    assert.deepEqual(validateDay(spec).errors, [
      'puzzles[0].solution.rule_spec.count: must be one of "row", "col", "diag", "rowcycle", "const" (got "spiral")',
      'puzzles[0].solution.rule_spec.fill: must be one of "row", "col", "diag", "const" (got "rowcycle")',
      'puzzles[0].solution.answer: must be <= 5',
      'puzzles[0].solution.rule: must not be empty or only spaces (got "")',
    ]);

    const reveals = dayOf('iq-patterns', { difficulty: 3 });
    reveals.puzzles[0].hints[0].reveals = { rule_part: 7 };
    reveals.puzzles[0].hints[1].reveals = { eliminate: [0, 1, 2, 3, 4] };
    assert.deepEqual(validateDay(reveals).errors, ['puzzles[0].hints[0].reveals.rule_part: must be text', 'puzzles[0].hints[1].reveals.eliminate: must have at most 4 items (it has 5)']);
  });

  test('iq-patterns sequence: 5 to 7 items, 6 number options, the rule kind', () => {
    const day = sequenceDay('geometric');
    const p = day.puzzles[0];
    p.board.items = p.board.items.slice(0, 4);
    p.board.options[0] = 10000;
    p.board.options[1] = 'x';
    p.solution.rule_spec = { kind: 'magic', steps: [1] };
    assert.deepEqual(validateDay(day).errors, [
      'puzzles[0].board.items: must have at least 5 items (it has 4)',
      'puzzles[0].board.options[0]: must be <= 9999',
      'puzzles[0].board.options[1]: must be a whole number',
      'puzzles[0].solution.rule_spec.kind: must be one of "arithmetic", "geometric", "second-difference", "alternating", "interleaved", "fibonacci-like" (got "magic")',
      'puzzles[0].solution.rule_spec.steps: must have at least 2 items (it has 1)',
    ]);
    const missing = sequenceDay('arithmetic');
    delete missing.puzzles[0].board.items;
    delete missing.puzzles[0].solution.rule_spec;
    assert.deepEqual(validateDay(missing).errors, ['puzzles[0].board: missing required field "items"', 'puzzles[0].solution: missing required field "rule_spec"']);
  });
});

describe('validateDay: the rules a schema can\'t say', () => {
  test('the date must be on the calendar, and weekday its weekday', () => {
    for (const date of ['2026-02-30', '2026-13-01', '2026-12-00']) assert.deepEqual(validateDay({ ...dayOf('mini-grid'), date }).errors, [`date: must be a calendar day like 2026-12-02 (got "${date}")`], date);
    assert.deepEqual(validateDay({ ...dayOf('mini-grid'), weekday: 'thu' }).errors, ['weekday: must be "wed", the weekday of 2026-12-02 (got "thu")']);
    assert.deepEqual(validateDay({ ...dayOf('mini-grid'), date: '2026-12-03' }).errors, ['weekday: must be "thu", the weekday of 2026-12-03 (got "wed")']);
    assert.deepEqual(validateDay({ ...dayOf('mini-grid'), date: '2028-02-29', weekday: 'tue' }), VALID, 'a leap day');
  });

  test('long means exactly 3 puzzles, otherwise 1', () => {
    assert.deepEqual(validateDay({ ...dayOf('nonogram'), long: true }).errors, ['puzzles: must have 3 puzzles when long is true (has 1)']);
    assert.deepEqual(validateDay({ ...dayOf('nonogram', { long: true }), long: false }).errors, ['puzzles: must have 1 puzzle when long is false (has 3)']);
    const two = dayOf('nonogram', { long: true });
    two.puzzles.pop();
    assert.deepEqual(validateDay(two).errors, ['puzzles: must have 3 puzzles when long is true (has 2)']);
  });

  test('ids are unique, naming both places', () => {
    const day = dayOf('mini-grid', { long: true });
    day.puzzles[2].id = 'p1';
    assert.deepEqual(validateDay(day).errors, ['puzzles[2].id: duplicate id "p1" (also used by puzzles[0])']);
    day.puzzles[1].id = 'p1';
    assert.deepEqual(validateDay(day).errors, ['puzzles[1].id: duplicate id "p1" (also used by puzzles[0])', 'puzzles[2].id: duplicate id "p1" (also used by puzzles[0])']);
  });

  test('the race pace is at most the time limit', () => {
    const day = dayOf('mini-grid');
    day.wila.race_pace_s = day.time_limit_s + 1;
    assert.deepEqual(validateDay(day).errors, [`wila.race_pace_s: must be at most time_limit_s, ${day.time_limit_s} (got ${day.time_limit_s + 1})`]);
    day.wila.race_pace_s = day.time_limit_s;
    assert.deepEqual(validateDay(day), VALID);
  });

  test('another desk\'s file is named plainly', () => {
    const errors = validateDay({ desk: 'news', edition: '2026-12-02', stories: [] }).errors;
    assert.equal(errors[0], 'this looks like a News file: run npm run validate-news');
    assert.ok(errors.includes('desk: must be "games"'));
    assert.equal(validateDay({ desk: 'product-feed', articles: [] }).errors[0], 'this looks like a Product Feed file: run npm run validate-feed');
  });

  test('every url anywhere in the file must be a whole https:// link', () => {
    const day = dayOf('mini-grid');
    day.extra = { url: 'http://example.com/x' };
    day.puzzles[0].hints[0].url = 'https://user:secret@example.com/';
    day.wila.links = [{ url: 'https://' }, { url: 'javascript:alert(1)' }];
    day.deep = { a: { b: { c: [{ url: 'https://127.0.0.1/' }] } } };
    const { errors } = validateDay(day);
    assert.deepEqual(errors, [
      'puzzles[0].hints[0].url: must not have a user name or password before the site name (got "https://***@example.com/")',
      'wila.links[0].url: must be a whole link that starts with https://, with a site name and no spaces (got "https://")',
      'wila.links[1].url: must start with https:// (got "javascript:alert(1)")',
      'extra.url: must start with https:// (got "http://example.com/x")',
      'deep.a.b.c[0].url: must name a public site like example.com in plain letters, digits, dots, dashes or underscores (xn-- for other alphabets), not localhost or an IP address (got "https://127.0.0.1/")',
    ]);
    assert.ok(!errors.join('\n').includes('secret'), 'a password is never printed');
  });

  test('a key on the way to a url is printed safely, and a file nested absurdly deep is refused', () => {
    const day = dayOf('mini-grid');
    day['x\u001b[31m'] = { url: 'http://example.com' };
    assert.deepEqual(validateDay(day).errors, ['x\\u001b[31m.url: must start with https:// (got "http://example.com")']);
    let deep = { url: 'http://example.com' };
    for (let i = 0; i < 70; i++) deep = { down: deep };
    assert.deepEqual(validateDay({ ...dayOf('mini-grid'), deep }).errors, [`deep${'.down'.repeat(64)}: nested too deep to check (more than 64 levels)`]);
  });
});

describe('validateDay: the solver re-run', () => {
  test('a mini grid with two solutions is refused even when solutions_found says 1', () => {
    const day = dayOf('mini-grid', { difficulty: 3 });
    day.puzzles[0].board.givens = day.puzzles[0].board.givens.map((row) => row.map(() => 0));
    day.puzzles[0].hints = [day.puzzles[0].hints[0]];
    assert.equal(day.puzzles[0].solutions_found, 1);
    assert.deepEqual(validateDay(day).errors, ['puzzles[0].board: has more than one solution (needs exactly 1)']);
  });

  test('a nonogram with two solutions is refused', () => {
    const day = dayOf('nonogram', { difficulty: 1 });
    day.puzzles[0].board = { rows: 5, cols: 5, row_clues: [[1], [1], [0], [0], [0]], col_clues: [[1], [1], [0], [0], [0]] };
    day.puzzles[0].solution = { cells: ['#....', '.#...', '.....', '.....', '.....'] };
    day.puzzles[0].hints = [{ text: 'Row 3: its clue is 0, so the whole row stays empty.', reveals: { row: 2, col: 0, filled: false } }];
    assert.deepEqual(validateDay(day).errors, ['puzzles[0].board: has more than one solution (needs exactly 1)']);
  });

  test('an IQ puzzle where two options fit is refused', () => {
    const day = dayOf('iq-patterns', { difficulty: 2 });
    const p = day.puzzles[0];
    const other = p.board.options.findIndex((_, i) => i !== p.solution.answer);
    p.board.options[other] = clone(p.board.options[p.solution.answer]);
    const { errors } = validateDay(day);
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], /^puzzles\[0\]\.board: more than one option fits the rule \(options \d, \d\); needs exactly 1$/);
  });

  test('a wrong solution is refused: a grid that repeats, one that ignores a given, wrong nonogram clues, a wrong IQ answer', () => {
    const grid = dayOf('mini-grid', { difficulty: 2 });
    const g = grid.puzzles[0].solution.grid;
    [g[1][1], g[1][2]] = [g[1][2], g[1][1]];
    const r = validateDay(grid);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => /^puzzles\[0\]\.solution\.grid: (row|column|box) \d repeats \d$/.test(e)), r.errors.join('\n'));

    const given = dayOf('mini-grid', { difficulty: 1 });
    given.puzzles[0].solution.grid = [[1, 2, 3, 4], [3, 4, 1, 2], [2, 1, 4, 3], [4, 3, 2, 1]];
    const r2 = validateDay(given);
    assert.ok(r2.errors.some((e) => /^puzzles\[0\]\.solution\.grid\[\d\]\[\d\]: must be \d, the given there \(got \d\)$/.test(e)), r2.errors.join('\n'));

    const nono = dayOf('nonogram', { difficulty: 1 });
    nono.puzzles[0].solution.cells[0] = '#####';
    assert.equal(validateDay(nono).errors[0], 'puzzles[0].board.row_clues[0]: must be the runs of solution.cells[0], [5] (got [2])');

    const iq = dayOf('iq-patterns', { difficulty: 5 });
    iq.puzzles[0].solution.answer = (iq.puzzles[0].solution.answer + 1) % 6;
    const r3 = validateDay(iq);
    assert.equal(r3.errors.length, 1, r3.errors.join('\n'));
    assert.match(r3.errors[0], /^puzzles\[0\]\.solution\.answer: must be \d, the one option that fits the rule \(got \d\)$/);
  });

  test('a broken board is refused, and the engine stays quiet about a board the schema already refused', () => {
    const box = dayOf('mini-grid', { difficulty: 1 });
    box.puzzles[0].board.box = [2, 3];
    assert.deepEqual(validateDay(box).errors, ['puzzles[0].board.box: must be [2, 2] for a 4×4 grid (got [2,3])']);

    const clue = dayOf('nonogram', { difficulty: 1 });
    clue.puzzles[0].board.row_clues[0] = [3, 2];
    assert.deepEqual(validateDay(clue).errors, ['puzzles[0].board.row_clues[0]: must be [0] or runs of 1 or more that fit in 5 cells with a gap between them (got [3,2])']);

    const seq = sequenceDay('fibonacci-like');
    seq.puzzles[0].board.items[0] = 'x';
    assert.deepEqual(validateDay(seq).errors, ['puzzles[0].board.items[0]: must be a whole number from -999 to 9999 (got "x")']);

    const size = dayOf('mini-grid', { difficulty: 1 });
    size.puzzles[0].board.size = 5;
    size.puzzles[0].solution.grid[0][0] = 9;
    assert.deepEqual(validateDay(size).errors, ['puzzles[0].board.size: must be one of 4, 6 (got 5)', 'puzzles[0].solution.grid[0][0]: must be <= 6'], 'the schema\'s lines only');
  });

  test('hints that reveal everything, a wrong hint, or a hint on a given are refused', () => {
    const whole = dayOf('mini-grid', { difficulty: 1 });
    whole.puzzles[0].hints = [];
    whole.puzzles[0].board.givens.forEach((row, i) => row.forEach((v, j) => {
      if (!v) whole.puzzles[0].hints.push({ text: 'Here.', reveals: { row: i, col: j, value: whole.puzzles[0].solution.grid[i][j] } });
    }));
    assert.deepEqual(validateDay(whole).errors, ['puzzles[0].hints: reveal every empty cell, which is the whole answer']);

    const given = dayOf('mini-grid', { difficulty: 1 });
    given.puzzles[0].hints[0] = { text: 'Row 1, column 1.', reveals: { row: 0, col: 0, value: given.puzzles[0].solution.grid[0][0] } };
    assert.deepEqual(validateDay(given).errors, ['puzzles[0].hints[0].reveals: row 0, col 0 is a given, so a hint can\'t reveal it']);

    const nono = dayOf('nonogram', { difficulty: 1 });
    const rv = nono.puzzles[0].hints[0].reveals;
    rv.filled = !rv.filled;
    assert.deepEqual(validateDay(nono).errors, [`puzzles[0].hints[0].reveals.filled: must be ${!rv.filled}, as in the solution at row ${rv.row}, col ${rv.col} (got ${rv.filled})`]);

    const iq = dayOf('iq-patterns', { difficulty: 2, seed: 3 });
    const answer = iq.puzzles[0].solution.answer;
    const wrongs = [0, 1, 2, 3, 4, 5].filter((i) => i !== answer);
    iq.puzzles[0].hints = [{ text: 'Hint.', reveals: { eliminate: wrongs.slice(0, 3) } }, { text: 'Hint.', reveals: { eliminate: wrongs.slice(3) } }];
    assert.deepEqual(validateDay(iq).errors, ['puzzles[0].hints: grey out every wrong option, which names the answer']);
    iq.puzzles[0].hints = [{ text: 'Hint.', reveals: { eliminate: [answer] } }];
    assert.deepEqual(validateDay(iq).errors, [`puzzles[0].hints[0].reveals.eliminate: greys out option ${answer}, the answer`]);
    iq.puzzles[0].hints = [{ text: 'Hint.', reveals: { answer } }];
    assert.deepEqual(validateDay(iq).errors, [`puzzles[0].hints[0].reveals: must be { rule_part } or { eliminate } (got {"answer":${answer}})`]);
  });

  test('a value gets one line: the schema\'s, with the engine\'s same-place line left out', () => {
    const day = dayOf('mini-grid', { difficulty: 4 });
    day.puzzles[0].hints[0].text = 'h'.repeat(201);
    day.puzzles[0].hints[1].reveals = {};
    day.title = '';
    day.wila.teammate_tips = Array(7).fill('x');
    assert.deepEqual(validateDay(day).errors, [
      'title: must not be empty or only spaces (got "")',
      'puzzles[0].hints[1].reveals: missing required field "row"',
      'puzzles[0].hints[1].reveals: missing required field "col"',
      'puzzles[0].hints[1].reveals: missing required field "value"',
      'puzzles[0].hints[0].text: must be at most 200 characters (it has 201)',
      'wila.teammate_tips: can have at most 6 tips (has 7); keep the 6 best',
    ]);
  });

  test('a long day is checked puzzle by puzzle, each with its place', () => {
    const day = dayOf('nonogram', { long: true, difficulty: 5, date: '2026-12-05' });
    day.puzzles[1].solutions_found = 0;
    day.puzzles[2].board.rows = 3;
    day.puzzles[2].board.row_clues = day.puzzles[2].board.row_clues.slice(0, 3);
    assert.deepEqual(validateDay(day).errors, ['puzzles[1].solutions_found: must be 1', 'puzzles[2].board.rows: must be >= 5', 'puzzles[2].board.row_clues: needs at least 5 clues (has 3)']);
  });
});

describe('validateDay: runaway files and the cap', () => {
  test('a far too long list fails fast with one plain line', () => {
    for (const [make, expected] of [
      [(d) => (d.puzzles = Array.from({ length: 100_000 }, () => ({}))), 'puzzles: far too long (100000 puzzles); at most 3 allowed (1, or 3 for a long game), so nothing else was checked'],
      [(d) => (d.puzzles[0].hints = Array.from({ length: 100_000 }, () => ({}))), 'puzzles[0].hints: far too long (100000 hints); at most 12 allowed (keep the first 12), so nothing else was checked'],
      [(d) => (d.wila.teammate_tips = Array.from({ length: 100_000 }, () => 'x')), 'wila.teammate_tips: far too long (100000 tips); at most 6 allowed (keep the 6 best), so nothing else was checked'],
    ]) {
      const day = dayOf('mini-grid');
      make(day);
      const started = performance.now();
      assert.deepEqual(validateDay(day), { ok: false, errors: [expected] });
      assert.ok(performance.now() - started < 50, `${performance.now() - started} ms`);
    }
  });

  test('lists at most MAX_ERRORS problems', () => {
    const day = dayOf('mini-grid', { long: true });
    for (const p of day.puzzles) p.hints = Array.from({ length: 12 }, () => ({ text: '', reveals: {} }));
    const { errors } = validateDay(day);
    assert.equal(errors.length, MAX_ERRORS);
  });

  test('never throws on garbage', () => {
    for (const g of [{ desk: 'games', puzzles: 'none', wila: null }, { desk: 'games', puzzles: [null, 1, 'x'], wila: 'w' }, { puzzles: [{ format: 'mini-grid', board: null, solution: 1, hints: 2 }] }, { puzzles: [{ format: 'iq-patterns', board: { type: 'matrix', cells: null, options: null }, solution: { rule_spec: null } }] }]) {
      const r = validateDay(g);
      assert.equal(r.ok, false);
      assert.ok(r.errors.length >= 1 && r.errors.every((e) => typeof e === 'string'), JSON.stringify(r));
    }
  });
});

describe('validateProgress', () => {
  test('accepts the note\'s example, several lines, a summary and extra keys', () => {
    assert.deepEqual(validateProgress(progressOf()), VALID);
    const history = {
      '2026-12-02/day/1': line(),
      '2026-12-02/day/2': line({ round: 2, result: 'assisted', hints: 2, time_s: 300, mode: 'team' }),
      '2026-12-04/day/1': line({ date: '2026-12-04', kind: 'spatial', format: 'nonogram', puzzles: 3, solved: 3, result: 'clean', at: '2026-12-04T20:00:00-05:00' }),
      '2026-12-05/long/1': line({ date: '2026-12-05', slot: 'long', puzzles: 3, solved: 1, result: 'gave-up', mode: 'race', at: '2026-12-05T15:00Z' }),
      '2026-12-05/day/1': line({ date: '2026-12-05', result: 'timed-out', solved: 0, time_s: 480, hints: 1, difficulty: 10 }),
      '2026-12-06/day/1': line({ date: '2026-12-06', result: 'revealed', solved: 0, at: '2026-12-06T13:05:00.5+14:00' }),
    };
    assert.deepEqual(validateProgress(progressOf(history, { summary: { rank: { number: 1 } }, version: 1 })), VALID);
    assert.deepEqual(validateProgress(progressOf({})), VALID, 'no rounds yet');
  });

  test('refuses things that are not a JSON object, and names a day file', () => {
    for (const value of [null, [], 'progress', 42, undefined]) assert.deepEqual(validateProgress(value), { ok: false, errors: ['progress: must be a JSON object'] });
    const errors = validateProgress(dayOf('mini-grid')).errors;
    assert.equal(errors[0], 'this looks like a day of games, not progress.json');
    assert.ok(errors.includes('progress: missing required field "history"'));
  });

  test('desk and history', () => {
    assert.deepEqual(validateProgress({ desk: 'news', history: [] }).errors, ['desk: must be "games"', 'history: must be an object']);
    assert.deepEqual(validateProgress({ desk: 'games' }).errors, ['progress: missing required field "history"']);
    assert.deepEqual(validateProgress(progressOf({ '2026-12-02/day/1': 'a round' })).errors, ['history["2026-12-02/day/1"]: must be an object']);
  });

  test('a line\'s required fields, each named', () => {
    const errors = validateProgress(progressOf({ '2026-12-02/day/1': {} })).errors;
    assert.deepEqual(errors, ['date', 'slot', 'round', 'kind', 'format', 'difficulty', 'mode', 'result', 'hints', 'time_s', 'puzzles', 'solved', 'at'].map((f) => `history["2026-12-02/day/1"]: missing required field "${f}"`));
  });

  test('a line\'s fields, one by one, with the key quoted safely', () => {
    const at = 'history["2026-12-02/day/1"]';
    for (const [over, expected] of [
      [{ date: '2 Dec' }, `${at}.date: must be a date like YYYY-MM-DD (got "2 Dec")`],
      [{ slot: 'night' }, `${at}.slot: must be one of "day", "long" (got "night")`],
      [{ round: 0 }, `${at}.round: must be >= 1`],
      [{ round: 1000 }, `${at}.round: must be <= 999`],
      [{ kind: 'chess' }, `${at}.kind: must be one of "logic", "numbers", "words", "patterns", "memory", "spatial", "deduction" (got "chess")`],
      [{ format: 'sudoku' }, `${at}.format: must be one of "mini-grid", "nonogram", "iq-patterns" (got "sudoku")`],
      [{ difficulty: 11 }, `${at}.difficulty: must be <= 10`],
      [{ mode: 'duo' }, `${at}.mode: must be one of "solo", "team", "race" (got "duo")`],
      [{ result: 'won' }, `${at}.result: must be one of "clean", "assisted", "revealed", "timed-out", "gave-up" (got "won")`],
      [{ hints: 100 }, `${at}.hints: must be <= 99`],
      [{ time_s: -1 }, `${at}.time_s: must be >= 0`],
      [{ time_s: 86401 }, `${at}.time_s: must be <= 86400`],
      [{ puzzles: 2 }, `${at}.puzzles: must be one of 1, 3 (got 2)`],
      [{ solved: 4, puzzles: 3 }, `${at}.solved: must be <= 3`],
      [{ solved: 1.5 }, `${at}.solved: must be a whole number`],
      [{ at: '2026-12-02 13:05' }, `${at}.at: must be a date and time with a timezone, like 2026-12-02T13:05:00Z or 2026-12-02T08:05:00-05:00 (got "2026-12-02 13:05")`],
      [{ at: 1765127040000 }, `${at}.at: must be text`],
    ]) {
      assert.deepEqual(validateProgress(progressOf({ '2026-12-02/day/1': line(over) })).errors, [expected], JSON.stringify(over));
    }
  });

  test('the rules a schema can\'t say: real dates and times, solved at most puzzles, the key is the line\'s date/slot/round', () => {
    assert.deepEqual(validateProgress(progressOf({ '2026-02-30/day/1': line({ date: '2026-02-30' }) })).errors, ['history["2026-02-30/day/1"].date: must be a real calendar date like YYYY-MM-DD (got "2026-02-30")']);
    assert.deepEqual(validateProgress(progressOf({ '2026-12-02/day/1': line({ at: '2026-12-02T24:00:00Z' }) })).errors, ['history["2026-12-02/day/1"].at: must be a real date and time, like 2026-12-02T13:05:00Z (got "2026-12-02T24:00:00Z")']);
    assert.deepEqual(validateProgress(progressOf({ '2026-12-02/day/1': line({ solved: 2 }) })).errors, ['history["2026-12-02/day/1"].solved: must be at most puzzles, 1 (got 2)']);
    assert.deepEqual(validateProgress(progressOf({ '2026-12-02/day/1': line({ solved: 3, puzzles: 3 }) })), VALID);
    for (const key of ['2026-12-02/day/2', '2026-12-03/day/1', '2026-12-02/long/1', 'day-1', '']) {
      assert.deepEqual(validateProgress(progressOf({ [key]: line() })).errors, [`history[${JSON.stringify(key)}]: its key must be "2026-12-02/day/1", the line's <date>/<slot>/<round>`], key);
    }
    const keyWithControl = `2026-12-02/day/1\u001b[31m`;
    assert.deepEqual(validateProgress(progressOf({ [keyWithControl]: line() })).errors, ['history["2026-12-02/day/1\\u001b[31m"]: its key must be "2026-12-02/day/1", the line\'s <date>/<slot>/<round>']);
    assert.deepEqual(validateProgress(progressOf({ '2026-12-02/day/1': line({ slot: 'long' }) })).errors, ['history["2026-12-02/day/1"]: its key must be "2026-12-02/long/1", the line\'s <date>/<slot>/<round>']);
  });

  test('a far too long history fails fast with one line, and the list of problems is capped', () => {
    const huge = Object.fromEntries(Array.from({ length: MAX_HISTORY_LINES + 1 }, (_, i) => [`k${i}`, {}]));
    const started = performance.now();
    assert.deepEqual(validateProgress(progressOf(huge)), { ok: false, errors: [`history: far too long (${MAX_HISTORY_LINES + 1} lines); at most ${MAX_HISTORY_LINES} allowed, so nothing else was checked`] });
    assert.ok(performance.now() - started < 200);
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, {}]));
    assert.equal(validateProgress(progressOf(many)).errors.length, MAX_ERRORS);
  });
});

describe('the files', () => {
  let dir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-schema-'));
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const write = (name, value) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    return file;
  };

  test('checkDayFile returns a valid day without "spare" or "sample", with its bytes', async () => {
    const day = { ...dayOf('nonogram'), spare: true, sample: true };
    const file = write('today.json', day);
    const r = await checkDayFile(file);
    assert.equal(r.ok, true, r.errors);
    assert.deepEqual(r.errors, []);
    assert.ok(!('spare' in r.day) && !('sample' in r.day));
    assert.deepEqual(r.day, dayOf('nonogram'));
    assert.deepEqual(r.bytes, fs.readFileSync(file));
    assert.deepEqual(withoutDeskMarks({ a: 1, spare: true, sample: false }), { a: 1 });
  });

  test('checkDayFile reports a missing, unreadable, broken or invalid file, never throws', async () => {
    const missing = path.join(dir, 'missing.json');
    assert.deepEqual(await checkDayFile(missing), { ok: false, errors: [`${missing}: file not found`] });
    assert.deepEqual(await checkDayFile(dir), { ok: false, errors: [`${dir}: not a file`] });
    const broken = write('broken.json', '{"desk": "games",');
    const r = await checkDayFile(broken);
    assert.equal(r.ok, false);
    assert.match(r.errors[0], new RegExp(`^${broken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: not valid JSON`));
    const invalid = write('invalid.json', { ...dayOf('mini-grid'), weekday: 'fri' });
    assert.deepEqual(await checkDayFile(invalid), { ok: false, errors: ['weekday: must be "wed", the weekday of 2026-12-02 (got "fri")'] });
    const big = write('big.json', JSON.stringify(dayOf('mini-grid')));
    assert.deepEqual(await checkDayFile(big, { maxBytes: 100 }), { ok: false, errors: [`${big}: too big (${fs.statSync(big).size} bytes, limit is 100)`] });
  });

  test('checkDayFile reads through the fsp it is given', async () => {
    const file = write('fsp.json', dayOf('iq-patterns'));
    let stats = 0;
    let reads = 0;
    const fsp = {
      stat: (p) => (stats++, fs.promises.stat(p)),
      readFile: (p) => (reads++, fs.promises.readFile(p)),
    };
    const r = await checkDayFile(file, { fsp });
    assert.equal(r.ok, true, r.errors);
    assert.deepEqual([stats, reads], [1, 1]);
  });

  test('checkProgressFile', async () => {
    const good = write('progress.json', progressOf());
    const r = await checkProgressFile(good);
    assert.equal(r.ok, true, r.errors);
    assert.deepEqual(r.progress, progressOf());
    assert.deepEqual(r.bytes, fs.readFileSync(good));
    const bad = write('bad-progress.json', progressOf({ 'x': line() }));
    assert.deepEqual(await checkProgressFile(bad), { ok: false, errors: ['history["x"]: its key must be "2026-12-02/day/1", the line\'s <date>/<slot>/<round>'] });
  });

  test('checkGamesFile picks the kind by the file name: progress.json is progress, anything else a day', async () => {
    assert.equal(isProgressFile('/h/desks/games/progress.json'), true);
    assert.equal(isProgressFile('/h/desks/games/Progress.JSON'), true);
    assert.equal(isProgressFile('/h/desks/games/today.json'), false);
    assert.equal(isProgressFile('/h/desks/games/bank/progress-notes.json'), false);

    const day = await checkGamesFile(write(path.join('bank', 'nonogram-d5-1.json'), dayOf('nonogram')));
    assert.equal(day.kind, 'day');
    assert.equal(day.ok, true, day.errors);
    assert.deepEqual(day.day, dayOf('nonogram'));

    const progress = await checkGamesFile(write(path.join('house', 'progress.json'), progressOf()));
    assert.equal(progress.kind, 'progress');
    assert.equal(progress.ok, true, progress.errors);
    assert.deepEqual(progress.progress, progressOf());

    const mixedUp = await checkGamesFile(write(path.join('mixed', 'progress.json'), dayOf('nonogram')));
    assert.equal(mixedUp.kind, 'progress');
    assert.equal(mixedUp.ok, false);
    assert.equal(mixedUp.errors[0], 'this looks like a day of games, not progress.json');

    const missing = await checkGamesFile(path.join(dir, 'nope', 'progress.json'));
    assert.deepEqual(missing, { ok: false, errors: [`${path.join(dir, 'nope', 'progress.json')}: file not found`], kind: 'progress' });
  });
});
