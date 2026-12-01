// The Games desk's puzzle engine (server/games-engine.js): seeded random, generators, solvers,
// hints, difficulty and the engine's own checks, against docs/notes/sprint-3-games-build.md.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ENGINE_VERSION,
  FORMATS,
  FORMAT_KIND,
  KINDS,
  LONG_TIME_LIMIT_S,
  SEQUENCE_KINDS,
  checkDay,
  checkPuzzle,
  createRandom,
  defaultSeed,
  hash32,
  hintsFor,
  iqFits,
  makeDay,
  makePuzzle,
  makeSequence,
  measureDifficulty,
  solve,
  weekdayOf,
} from '../server/games-engine.js';

const clone = (v) => JSON.parse(JSON.stringify(v));
const puzzleOf = (format, difficulty, seed) => makePuzzle(format, { difficulty, seed }).puzzle;

// The note's example matrix: shape by row, count by column, colour along the diagonals, fill the same.
const SHAPES = ['circle', 'square', 'triangle'];
const COLORS = ['teal', 'rosy', 'moss'];
const exampleMatrix = () => {
  const cells = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) cells.push({ shape: SHAPES[r], count: c + 1, color: COLORS[(r + c) % 3], fill: 'solid' });
  const answer = cells[8];
  cells[8] = null;
  return { board: { type: 'matrix', cells, options: [{ ...answer, color: 'teal' }, { ...answer, count: 1 }, { ...answer, fill: 'outline' }, answer, { ...answer, shape: 'circle' }, { ...answer, color: 'moss' }] }, spec: { shape: 'row', count: 'col', color: 'diag', fill: 'const' }, answer: 3 };
};

describe('games engine: constants and seeded random', () => {
  test('the contract words', () => {
    assert.deepEqual(FORMATS, ['mini-grid', 'nonogram', 'iq-patterns']);
    assert.deepEqual(KINDS, ['logic', 'numbers', 'words', 'patterns', 'memory', 'spatial', 'deduction']);
    assert.deepEqual(FORMAT_KIND, { 'mini-grid': 'logic', nonogram: 'spatial', 'iq-patterns': 'patterns' });
    assert.deepEqual(SEQUENCE_KINDS, ['arithmetic', 'geometric', 'second-difference', 'alternating', 'interleaved', 'fibonacci-like']);
    assert.match(ENGINE_VERSION, /^\d+\.\d+\.\d+$/);
    assert.equal(LONG_TIME_LIMIT_S, 1500);
  });

  test('createRandom is mulberry32: the same seed gives the same floats everywhere', () => {
    const r = createRandom(1);
    assert.deepEqual([r(), r(), r()], [0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
    const again = createRandom(1);
    assert.deepEqual([again(), again(), again()], [0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
    assert.notEqual(createRandom(2)(), 0.6270739405881613);
  });

  test('its helpers stay in range and shuffle is a permutation', () => {
    const r = createRandom(7);
    for (let i = 0; i < 200; i++) {
      const n = r.int(5);
      assert.ok(Number.isInteger(n) && n >= 0 && n < 5);
      const b = r.between(-2, 2);
      assert.ok(Number.isInteger(b) && b >= -2 && b <= 2);
      assert.ok(['a', 'b'].includes(r.pick(['a', 'b'])));
    }
    const list = [1, 2, 3, 4, 5, 6];
    const shuffled = r.shuffle(list);
    assert.deepEqual(list, [1, 2, 3, 4, 5, 6], 'the original is untouched');
    assert.deepEqual(shuffled.slice().sort(), list);
  });

  test('defaultSeed is a stable 32-bit hash of date, format and difficulty', () => {
    assert.equal(defaultSeed('2026-12-02', 'nonogram', 5), 2566106254);
    assert.equal(defaultSeed('2026-12-02', 'nonogram', 5), 2566106254);
    assert.notEqual(defaultSeed('2026-12-02', 'nonogram', 6), 2566106254);
    assert.notEqual(defaultSeed('2026-12-03', 'nonogram', 5), 2566106254);
    assert.notEqual(defaultSeed('2026-12-02', 'mini-grid', 5), 2566106254);
    assert.equal(hash32(''), 2166136261, 'the FNV-1a offset basis');
    const seed = defaultSeed('2027-01-01', 'iq-patterns', 1);
    assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff);
  });

  test('weekdayOf uses the calendar date alone', () => {
    assert.equal(weekdayOf('2026-12-02'), 'wed');
    assert.equal(weekdayOf('2026-11-28'), 'sat');
    assert.equal(weekdayOf('2026-11-29'), 'sun');
    assert.equal(weekdayOf('2026-12-04'), 'fri');
    assert.equal(weekdayOf('2028-02-29'), 'tue');
    assert.equal(weekdayOf('2026-02-30'), null);
    assert.equal(weekdayOf('yesterday'), null);
    assert.equal(weekdayOf(20261202), null);
  });
});

describe('games engine: every format, every difficulty', () => {
  const GRID_SIZE = (d) => (d <= 5 ? 4 : 6);
  const NONO_SIZE = (d) => [null, 5, 5, 6, 7, 8, 8, 9, 9, 10, 10][d];

  for (const format of FORMATS) {
    test(`${format}: difficulties 1 to 10 each have exactly one solution, hints, and the difficulty they asked for`, () => {
      for (let difficulty = 1; difficulty <= 10; difficulty++) {
        for (const seed of [1, 2]) {
          const made = makePuzzle(format, { difficulty, seed, id: 'p1' });
          const { puzzle } = made;
          const where = `${format} d${difficulty} seed ${seed}`;
          assert.deepEqual(checkPuzzle(puzzle, where), { ok: true }, where);
          assert.deepEqual(Object.keys(puzzle), ['id', 'format', 'rules', 'board', 'solution', 'solutions_found', 'hints'], where);
          assert.equal(puzzle.solutions_found, 1);
          const counted = solve(format, puzzle.board, { ruleSpec: puzzle.solution.rule_spec });
          assert.equal(counted.count, 1, where);
          assert.ok(puzzle.hints.length >= 1 && puzzle.hints.length <= 12, where);
          assert.equal(measureDifficulty(format, puzzle), difficulty, where);
          assert.deepEqual(hintsFor(format, puzzle.board, puzzle.solution), puzzle.hints, 'hints are a pure function of the board and solution');
          if (format === 'mini-grid') {
            assert.equal(puzzle.board.size, GRID_SIZE(difficulty), where);
            assert.equal(made.time_limit_s, puzzle.board.size === 4 ? 480 : 720);
            assert.equal(made.kind, 'logic');
            assert.equal(made.title, 'Mini grid');
          } else if (format === 'nonogram') {
            assert.equal(puzzle.board.rows, NONO_SIZE(difficulty), where);
            assert.equal(puzzle.board.cols, NONO_SIZE(difficulty), where);
            assert.equal(made.time_limit_s, 360 + (puzzle.board.rows - 5) * 108);
            assert.equal(made.kind, 'spatial');
          } else {
            assert.equal(made.time_limit_s, 360);
            if (difficulty <= 6) assert.equal(puzzle.board.type, 'matrix', where);
            assert.equal(made.kind, puzzle.board.type === 'matrix' ? 'patterns' : 'numbers');
            assert.ok(KINDS.includes(made.kind));
          }
        }
      }
    });
  }

  test('the same seed makes the same puzzle; different seeds make different ones', () => {
    for (const format of FORMATS) {
      assert.deepEqual(puzzleOf(format, 5, 11), puzzleOf(format, 5, 11));
      assert.notDeepEqual(puzzleOf(format, 5, 11).board, puzzleOf(format, 5, 12).board);
    }
  });

  test('makePuzzle refuses a bad format or difficulty', () => {
    assert.throws(() => makePuzzle('chess', { difficulty: 5 }), /format must be one of mini-grid, nonogram, iq-patterns \(got "chess"\)/);
    assert.throws(() => makePuzzle('nonogram', { difficulty: 11 }), /difficulty must be a whole number from 1 to 10/);
    assert.throws(() => makePuzzle('nonogram', { difficulty: '5' }), TypeError);
  });
});

describe('games engine: mini-grid', () => {
  test('a 4×4 at difficulty 1 and a 6×6 at 10, in the contract shape', () => {
    const easy = puzzleOf('mini-grid', 1, 1);
    assert.deepEqual(easy.board, { size: 4, box: [2, 2], givens: [[4, 3, 1, 0], [2, 0, 3, 0], [0, 0, 0, 3], [3, 0, 4, 1]] });
    assert.deepEqual(easy.solution, { grid: [[4, 3, 1, 2], [2, 1, 3, 4], [1, 4, 2, 3], [3, 2, 4, 1]] });
    assert.equal(easy.rules, 'Fill the grid so every row, column and 2×2 box holds 1 to 4 once.');
    assert.equal(easy.board.givens.flat().filter(Boolean).length, 9);
    const hard = puzzleOf('mini-grid', 10, 1);
    assert.equal(hard.board.size, 6);
    assert.deepEqual(hard.board.box, [2, 3]);
    assert.equal(hard.rules, 'Fill the grid so every row, column and 2×3 box holds 1 to 6 once.');
    assert.equal(hard.board.givens.flat().filter(Boolean).length, 12);
  });

  test('givens follow the difficulty table (9, 8, 7, 6, 5 then 20, 18, 16, 14, 12)', () => {
    const targets = [null, 9, 8, 7, 6, 5, 20, 18, 16, 14, 12];
    for (let d = 1; d <= 10; d++) for (const seed of [3, 4, 5]) assert.equal(puzzleOf('mini-grid', d, seed).board.givens.flat().filter(Boolean).length, targets[d], `d${d} seed ${seed}`);
  });

  test('hints walk the solver: a non-given cell each, its solution value, at most half the empty cells and 6', () => {
    for (const [d, seed] of [[1, 1], [5, 2], [8, 3], [10, 4]]) {
      const { board, solution, hints } = puzzleOf('mini-grid', d, seed);
      const empty = board.givens.flat().filter((v) => !v).length;
      assert.ok(hints.length >= 1 && hints.length <= Math.min(6, Math.floor(empty / 2)), `d${d}: ${hints.length} hints for ${empty} empty cells`);
      const seen = new Set();
      for (const hint of hints) {
        const { row, col, value } = hint.reveals;
        assert.equal(board.givens[row][col], 0);
        assert.equal(solution.grid[row][col], value);
        assert.match(hint.text, new RegExp(`^Row ${row + 1}, column ${col + 1} is ${value}: .+\\.$`));
        assert.ok(!seen.has(`${row},${col}`));
        seen.add(`${row},${col}`);
      }
      assert.match(hints[0].text, /only number left for that square|only square in|choices/);
    }
  });

  test('solve counts to 2: no givens is 2, conflicting givens is 0, and the budget is reported', () => {
    const empty = { size: 4, box: [2, 2], givens: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] };
    assert.equal(solve('mini-grid', empty).count, 2);
    assert.equal(solve('mini-grid', empty, { limit: 1 }).count, 1);
    const clash = { size: 4, box: [2, 2], givens: [[1, 1, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] };
    assert.deepEqual(solve('mini-grid', clash), { count: 0, solutions: [], exhausted: false });
    const tight = solve('mini-grid', empty, { budget: 1 });
    assert.equal(tight.exhausted, true);
  });

  test('solve refuses a board outside the contract before any work (a raw call can never allocate a huge grid)', () => {
    const t0 = performance.now();
    assert.throws(() => solve('nonogram', { rows: 1e9, cols: 1e9, row_clues: [], col_clues: [] }), /board\.rows and board\.cols must be whole numbers from 5 to 10/);
    assert.throws(() => solve('nonogram', { rows: 40, cols: 40, row_clues: [], col_clues: [] }), /from 5 to 10/);
    assert.throws(() => solve('mini-grid', { size: 1000, box: [2, 2], givens: [] }), /board\.size must be 4 or 6/);
    assert.throws(() => solve('mini-grid', { size: 4, box: [2, 2], givens: [[0, 0, 0, 0]] }), /board\.givens must be 4 rows of 4/);
    assert.throws(() => solve('iq-patterns', { type: 'matrix', cells: [], options: [] }), /ruleSpec must be an object/);
    assert.throws(() => solve('nonogram', null), /board must be an object/);
    assert.ok(performance.now() - t0 < 50);
  });
});

describe('games engine: nonogram', () => {
  test('a 5×5 at difficulty 1, in the contract shape, with clues that are the runs', () => {
    const p = puzzleOf('nonogram', 1, 1);
    assert.deepEqual(p.board, { rows: 5, cols: 5, row_clues: [[2], [2, 1], [5], [4], [5]], col_clues: [[4], [5], [1, 3], [4], [1, 1]] });
    assert.deepEqual(p.solution, { cells: ['.##..', '##.#.', '#####', '####.', '#####'] });
    assert.equal(p.rules, 'The numbers say how many squares in a row or column are filled, in order. Tap once to fill, twice to mark a square empty.');
    assert.deepEqual(p.hints[0], { text: "Row 2: the 2 covers column 2 wherever it sits, so it's filled.", reveals: { row: 1, col: 1, filled: true } });
  });

  test('hints name a line and a cell, match the solution, and never repeat a cell', () => {
    for (const [d, seed] of [[2, 1], [5, 2], [9, 3], [10, 4]]) {
      const { board, solution, hints } = puzzleOf('nonogram', d, seed);
      assert.equal(hints.length, 6, `d${d}`);
      const seen = new Set();
      for (const hint of hints) {
        const { row, col, filled } = hint.reveals;
        assert.equal(solution.cells[row][col] === '#', filled);
        assert.match(hint.text, /^(Row|Column) \d+: .+\.$/);
        assert.ok(!seen.has(`${row},${col}`));
        seen.add(`${row},${col}`);
      }
    }
  });

  test('an empty line gets the clue [0] and a hint that says so', () => {
    // Seeds are cheap to scan: find a generated puzzle with an empty line.
    let found = null;
    for (let seed = 1; seed < 400 && !found; seed++) {
      const p = puzzleOf('nonogram', 2, seed);
      if (p.board.row_clues.some((c) => c[0] === 0) || p.board.col_clues.some((c) => c[0] === 0)) found = p;
    }
    assert.ok(found, 'some seed makes a puzzle with an empty line');
    assert.deepEqual(checkPuzzle(found), { ok: true });
  });

  test('solve counts a two-solution board as 2', () => {
    const board = { rows: 5, cols: 5, row_clues: [[1], [1], [0], [0], [0]], col_clues: [[1], [1], [0], [0], [0]] };
    const r = solve('nonogram', board);
    assert.equal(r.count, 2);
    assert.equal(r.solutions.length, 2);
    assert.deepEqual(r.solutions[0].cells.length, 5);
    assert.equal(solve('nonogram', board, { limit: 1 }).count, 1);
    const impossible = { rows: 5, cols: 5, row_clues: [[5], [0], [0], [0], [0]], col_clues: [[0], [0], [0], [0], [0]] };
    assert.equal(solve('nonogram', impossible).count, 0);
  });
});

describe('games engine: iq-patterns', () => {
  test("iqFits on the note's example: shape by row, count by column, colour along the diagonals", () => {
    const { board, spec, answer } = exampleMatrix();
    assert.equal(iqFits(board, spec, board.options[answer]), true);
    for (let i = 0; i < 6; i++) if (i !== answer) assert.equal(iqFits(board, spec, board.options[i]), false, `option ${i}`);
    assert.deepEqual(solve('iq-patterns', board, { ruleSpec: spec }), { count: 1, solutions: [answer], exhausted: false });
    // The givens must follow the rule too: with count said to be constant, nothing fits.
    assert.equal(iqFits(board, { ...spec, count: 'const' }, board.options[answer]), false);
    assert.equal(iqFits(board, { ...spec, count: 'row' }, board.options[answer]), false);
  });

  test('iqFits follows a rowcycle: each row cycles through the three values from its own start', () => {
    const { board } = exampleMatrix();
    const cycle = ['circle', 'square', 'triangle'];
    const offsets = [0, 2, 1];
    board.cells = board.cells.map((cell, i) => (cell ? { ...cell, shape: cycle[(offsets[Math.floor(i / 3)] + (i % 3)) % 3] } : null));
    const spec = { shape: 'rowcycle', count: 'col', color: 'diag', fill: 'const' };
    const expected = cycle[(offsets[2] + 2) % 3];
    const piece = { shape: expected, count: 3, color: 'rosy', fill: 'solid' };
    assert.equal(iqFits(board, spec, piece), true);
    assert.equal(iqFits(board, spec, { ...piece, shape: cycle[(offsets[2] + 1) % 3] }), false);
    assert.equal(iqFits(board, { ...spec, fill: 'rowcycle' }, piece), false, 'fill has two values, it cannot cycle through three');
  });

  test('iqFits on every sequence kind, with hand-made sequences', () => {
    const seq = (items, options = [0]) => ({ type: 'sequence', items, options });
    assert.equal(iqFits(seq([2, 5, 8, 11, null]), { kind: 'arithmetic', step: 3 }, 14), true);
    assert.equal(iqFits(seq([2, 5, 8, 11, null]), { kind: 'arithmetic', step: 3 }, 15), false);
    assert.equal(iqFits(seq([2, 4, 8, 16, null]), { kind: 'geometric', ratio: 2 }, 32), true);
    assert.equal(iqFits(seq([2, 4, 8, 16, null]), { kind: 'geometric', ratio: 2 }, 24), false);
    assert.equal(iqFits(seq([1, 2, 4, 7, null]), { kind: 'second-difference', step: 1, growth: 1 }, 11), true);
    assert.equal(iqFits(seq([1, 2, 4, 7, null]), { kind: 'second-difference', step: 1, growth: 1 }, 10), false);
    assert.equal(iqFits(seq([1, 3, 4, 6, 7, null]), { kind: 'alternating', steps: [2, 1] }, 9), true);
    assert.equal(iqFits(seq([1, 3, 4, 6, 7, null]), { kind: 'alternating', steps: [2, 1] }, 8), false);
    assert.equal(iqFits(seq([1, 10, 2, 20, 3, null]), { kind: 'interleaved', steps: [1, 10] }, 30), true);
    assert.equal(iqFits(seq([1, 10, 2, 20, 3, null]), { kind: 'interleaved', steps: [1, 10] }, 4), false);
    assert.equal(iqFits(seq([2, 3, 5, 8, null]), { kind: 'fibonacci-like' }, 13), true);
    assert.equal(iqFits(seq([2, 3, 5, 8, null]), { kind: 'fibonacci-like' }, 12), false);
    // The givens must follow the rule, and malformed input never fits or throws.
    assert.equal(iqFits(seq([2, 5, 9, 11, null]), { kind: 'arithmetic', step: 3 }, 14), false);
    assert.equal(iqFits(seq([2, 5, 8, 11, null]), { kind: 'triangular' }, 14), false);
    assert.equal(iqFits(seq([2, 5, 8, 11, null]), { kind: 'arithmetic', step: '3' }, 14), false);
    assert.equal(iqFits(seq([2, 5, 8, 11, null]), { kind: 'arithmetic', step: 3 }, 14.5), false);
    assert.equal(iqFits(null, { kind: 'arithmetic', step: 3 }, 14), false);
    assert.equal(iqFits({ type: 'cube' }, {}, 1), false);
    assert.equal(iqFits({ type: 'matrix', cells: 'x' }, {}, {}), false);
  });

  test('makeSequence makes every kind with exactly one fitting option, within the number range', () => {
    for (const kind of SEQUENCE_KINDS) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const { board, solution } = makeSequence(kind, createRandom(seed));
        assert.equal(solution.rule_spec.kind, kind);
        assert.ok(board.items.length >= 5 && board.items.length <= 7);
        assert.equal(board.items.at(-1), null);
        assert.ok(board.items.slice(0, -1).every((v) => Number.isInteger(v) && v >= -999 && v <= 9999), `${kind} seed ${seed}: ${board.items}`);
        assert.equal(board.options.length, 6);
        assert.equal(new Set(board.options).size, 6, 'six different options');
        assert.deepEqual(solve('iq-patterns', board, { ruleSpec: solution.rule_spec }), { count: 1, solutions: [solution.answer], exhausted: false }, `${kind} seed ${seed}`);
        assert.ok(solution.rule.length > 0 && solution.rule.length <= 300);
      }
    }
    assert.throws(() => makeSequence('triangular'), /unknown sequence kind "triangular"/);
  });

  test('difficulty 7 to 10 brings number sequences of the harder kinds and matrices with a rowcycle', () => {
    const kinds = new Set();
    let matrices = 0;
    for (let d = 7; d <= 10; d++) {
      for (let seed = 1; seed <= 12; seed++) {
        const p = puzzleOf('iq-patterns', d, seed);
        if (p.board.type === 'sequence') {
          kinds.add(p.solution.rule_spec.kind);
          assert.notEqual(p.solution.rule_spec.kind, 'arithmetic');
        } else {
          matrices++;
          assert.ok(Object.values(p.solution.rule_spec).includes('rowcycle'), `d${d} seed ${seed}`);
        }
      }
    }
    assert.ok(matrices > 0);
    assert.deepEqual([...kinds].sort(), ['alternating', 'fibonacci-like', 'geometric', 'interleaved', 'second-difference']);
  });

  test('matrix rules by difficulty: one or two parts at 1 to 3, three at 4 to 6 with the diagonal from 4', () => {
    for (let d = 1; d <= 6; d++) {
      for (let seed = 1; seed <= 6; seed++) {
        const spec = puzzleOf('iq-patterns', d, seed).solution.rule_spec;
        const rules = Object.values(spec);
        const varying = rules.filter((r) => r !== 'const').length;
        assert.equal(varying, d <= 3 ? (d === 1 ? 1 : 2) : 3, `d${d} seed ${seed}: ${JSON.stringify(spec)}`);
        assert.equal(rules.includes('diag'), d >= 4, `d${d} seed ${seed}`);
        assert.ok(!rules.includes('rowcycle'));
      }
    }
  });

  test('hints: one per varying rule part, then two wrong options greyed out, never the answer', () => {
    const p = puzzleOf('iq-patterns', 4, 2);
    const parts = p.hints.filter((h) => 'rule_part' in h.reveals).map((h) => h.reveals.rule_part);
    assert.deepEqual(parts, Object.keys(p.solution.rule_spec).filter((attr) => p.solution.rule_spec[attr] !== 'const'));
    assert.match(p.hints[0].text, /^Hint: each (row|column) keeps the same |^Hint: the .* changes along the diagonals\.$/);
    const last = p.hints.at(-1);
    assert.equal(last.reveals.eliminate.length, 2);
    assert.ok(!last.reveals.eliminate.includes(p.solution.answer));
    assert.equal(p.rules, 'Each row and column follows a rule. Find the rules, then pick the piece that completes the grid.');
    const s = makeSequence('geometric', createRandom(2));
    const hints = hintsFor('iq-patterns', s.board, s.solution);
    assert.deepEqual(hints[0], { text: 'Hint: each number is the one before it multiplied by the same amount.', reveals: { rule_part: 'kind' } });
    assert.ok(!hints[0].text.includes(String(s.board.options[s.solution.answer])));
  });
});

describe('games engine: checkPuzzle', () => {
  test('accepts the engine\'s own puzzles and returns exactly { ok: true }', () => {
    for (const format of FORMATS) assert.deepEqual(checkPuzzle(puzzleOf(format, 5, 1)), { ok: true });
  });

  test('rejects a board with two solutions, whatever solutions_found says', () => {
    const grid = clone(puzzleOf('mini-grid', 3, 1));
    grid.board.givens = grid.board.givens.map((row) => row.map(() => 0));
    grid.hints = [grid.hints[0]];
    assert.deepEqual(checkPuzzle(grid, 'puzzles[0]'), { ok: false, errors: ['puzzles[0].board: has more than one solution (needs exactly 1)'] });

    const nono = {
      id: 'p1',
      format: 'nonogram',
      rules: 'x',
      board: { rows: 5, cols: 5, row_clues: [[1], [1], [0], [0], [0]], col_clues: [[1], [1], [0], [0], [0]] },
      solution: { cells: ['#....', '.#...', '.....', '.....', '.....'] },
      solutions_found: 1,
      hints: [{ text: 'Row 3: its clue is 0, so the whole row stays empty.', reveals: { row: 2, col: 0, filled: false } }],
    };
    assert.deepEqual(checkPuzzle(nono), { ok: false, errors: ['puzzle.board: has more than one solution (needs exactly 1)'] });

    const iq = clone(puzzleOf('iq-patterns', 2, 1));
    const wrong = iq.board.options.findIndex((_, i) => i !== iq.solution.answer);
    iq.board.options[wrong] = clone(iq.board.options[iq.solution.answer]);
    const r = checkPuzzle(iq);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => /^puzzle\.board: more than one option fits the rule \(options \d, \d\); needs exactly 1$/.test(e)), r.errors.join('\n'));
  });

  test('rejects a wrong solution', () => {
    const grid = clone(puzzleOf('mini-grid', 2, 1));
    const [a, b] = [grid.solution.grid[1][1], grid.solution.grid[1][2]];
    grid.solution.grid[1][1] = b;
    grid.solution.grid[1][2] = a;
    const r = checkPuzzle(grid);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => /^puzzle\.solution\.grid: (row|column|box) \d repeats \d$/.test(e)), r.errors.join('\n'));

    const given = clone(puzzleOf('mini-grid', 1, 1));
    given.solution.grid = [[1, 2, 3, 4], [3, 4, 1, 2], [2, 1, 4, 3], [4, 3, 2, 1]];
    const r2 = checkPuzzle(given);
    assert.ok(r2.errors.some((e) => /^puzzle\.solution\.grid\[0\]\[0\]: must be 4, the given there \(got 1\)$/.test(e)), r2.errors.join('\n'));

    const nono = clone(puzzleOf('nonogram', 1, 1));
    nono.solution.cells[0] = '#####';
    assert.deepEqual(checkPuzzle(nono).errors.slice(0, 1), ['puzzle.board.row_clues[0]: must be the runs of solution.cells[0], [5] (got [2])']);

    const iq = clone(puzzleOf('iq-patterns', 5, 1));
    iq.solution.answer = (iq.solution.answer + 1) % 6;
    const r3 = checkPuzzle(iq);
    assert.ok(r3.errors.some((e) => /^puzzle\.solution\.answer: must be \d, the one option that fits the rule \(got \d\)$/.test(e)), r3.errors.join('\n'));
  });

  test('rejects a broken board: a bad size, a bad clue, a bad piece', () => {
    const grid = clone(puzzleOf('mini-grid', 1, 1));
    grid.board.size = 5;
    assert.deepEqual(checkPuzzle(grid), { ok: false, errors: ['puzzle.board.size: must be 4 or 6 (got 5)'] });
    grid.board.size = 4;
    grid.board.box = [4, 1];
    assert.deepEqual(checkPuzzle(grid).errors, ['puzzle.board.box: must be [2, 2] for a 4×4 grid (got [4,1])']);
    grid.board.box = [2, 2];
    grid.board.givens[1] = [0, 0, 9, 0];
    assert.deepEqual(checkPuzzle(grid).errors, ['puzzle.board.givens[1]: must be 4 whole numbers from 0 to 4 (got [0,0,9,0])']);

    const nono = clone(puzzleOf('nonogram', 1, 1));
    nono.board.row_clues[0] = [6];
    assert.deepEqual(checkPuzzle(nono).errors, ['puzzle.board.row_clues[0]: must be [0] or runs of 1 or more that fit in 5 cells with a gap between them (got [6])']);
    nono.board.row_clues[0] = [3, 2];
    assert.deepEqual(checkPuzzle(nono).errors, ['puzzle.board.row_clues[0]: must be [0] or runs of 1 or more that fit in 5 cells with a gap between them (got [3,2])']);
    nono.board.row_clues[0] = [2];
    nono.board.rows = 11;
    assert.deepEqual(checkPuzzle(nono).errors, ['puzzle.board.rows: must be a whole number from 5 to 10 (got 11)']);
    nono.board.rows = 5;
    nono.solution.cells[2] = '##x##';
    assert.deepEqual(checkPuzzle(nono).errors, ['puzzle.solution.cells[2]: must be 5 characters, # filled and . empty (got "##x##")']);

    const iq = clone(puzzleOf('iq-patterns', 3, 1));
    iq.board.cells[2].shape = 'hexagon';
    assert.match(checkPuzzle(iq).errors[0], /^puzzle\.board\.cells\[2\]: must be a piece with shape \(circle, square, triangle\)/);
    const seq = clone(makeSequence('arithmetic', createRandom(1)));
    const p = { id: 'p1', format: 'iq-patterns', rules: 'x', board: seq.board, solution: seq.solution, solutions_found: 1, hints: hintsFor('iq-patterns', seq.board, seq.solution) };
    assert.deepEqual(checkPuzzle(p), { ok: true });
    p.board.items[0] = 10000;
    assert.deepEqual(checkPuzzle(p).errors, ['puzzle.board.items[0]: must be a whole number from -999 to 9999 (got 10000)']);
  });

  test('rejects a hint that reveals a given, a wrong hint, and hints that reveal everything', () => {
    const grid = clone(puzzleOf('mini-grid', 1, 1));
    grid.hints[0] = { text: 'Row 1, column 1 is 4.', reveals: { row: 0, col: 0, value: grid.solution.grid[0][0] } };
    assert.deepEqual(checkPuzzle(grid).errors, ['puzzle.hints[0].reveals: row 0, col 0 is a given, so a hint can\'t reveal it']);
    const [r, c] = [grid.hints[1].reveals.row, grid.hints[1].reveals.col];
    grid.hints[0] = { text: 'Row x', reveals: { row: r, col: c, value: (grid.solution.grid[r][c] % 4) + 1 } };
    const bad = checkPuzzle(grid).errors;
    assert.deepEqual(bad, [`puzzle.hints[0].reveals.value: must be ${grid.solution.grid[r][c]}, the solution at row ${r}, col ${c} (got ${grid.hints[0].reveals.value})`, `puzzle.hints[1].reveals: repeats the cell of an earlier hint (row ${r}, col ${c})`]);

    const whole = clone(puzzleOf('mini-grid', 1, 1));
    whole.hints = [];
    whole.board.givens.forEach((row, i) => row.forEach((v, j) => {
      if (!v) whole.hints.push({ text: 'Here.', reveals: { row: i, col: j, value: whole.solution.grid[i][j] } });
    }));
    assert.deepEqual(checkPuzzle(whole).errors, ['puzzle.hints: reveal every empty cell, which is the whole answer']);

    const nono = clone(puzzleOf('nonogram', 1, 1));
    nono.hints[0].reveals.filled = !nono.hints[0].reveals.filled;
    assert.deepEqual(checkPuzzle(nono).errors, [`puzzle.hints[0].reveals.filled: must be ${!nono.hints[0].reveals.filled}, as in the solution at row ${nono.hints[0].reveals.row}, col ${nono.hints[0].reveals.col} (got ${nono.hints[0].reveals.filled})`]);
    nono.hints[0].reveals = { row: 9, col: 0, filled: true };
    assert.deepEqual(checkPuzzle(nono).errors, ['puzzle.hints[0].reveals: must be { row, col, filled } with row from 0 to 4, col from 0 to 4 and filled true or false (got {"row":9,"col":0,"filled":true})']);

    const iq = clone(puzzleOf('iq-patterns', 2, 3));
    const answer = iq.solution.answer;
    iq.hints = [{ text: 'Hint.', reveals: { eliminate: [answer] } }];
    assert.deepEqual(checkPuzzle(iq).errors, [`puzzle.hints[0].reveals.eliminate: greys out option ${answer}, the answer`]);
    const wrongs = [0, 1, 2, 3, 4, 5].filter((i) => i !== answer);
    iq.hints = [{ text: 'Hint.', reveals: { eliminate: wrongs.slice(0, 3) } }, { text: 'Hint.', reveals: { eliminate: wrongs.slice(3) } }];
    assert.deepEqual(checkPuzzle(iq).errors, ['puzzle.hints: grey out every wrong option, which names the answer']);
    iq.hints = [{ text: 'Hint.', reveals: { rule_part: 'fill' } }];
    assert.deepEqual(checkPuzzle(iq).errors, ['puzzle.hints[0].reveals.rule_part: "fill" doesn\'t vary in this puzzle']);
    iq.hints = [{ text: 'Hint.', reveals: { answer } }];
    assert.deepEqual(checkPuzzle(iq).errors, [`puzzle.hints[0].reveals: must be { rule_part } or { eliminate } (got {"answer":${answer}})`]);
    iq.hints = [];
    assert.deepEqual(checkPuzzle(iq).errors, ['puzzle.hints: must be a list of 1 to 12 hints (has 0)']);
  });

  test('checks the common fields: id, rules, solutions_found, hint text, format', () => {
    const p = clone(puzzleOf('nonogram', 3, 1));
    p.id = '__proto__';
    p.rules = ' ';
    p.solutions_found = 2;
    p.hints[0].text = 'x'.repeat(201);
    p.hints[1].text = '';
    assert.deepEqual(checkPuzzle(p, 'puzzles[1]').errors, [
      'puzzles[1].id: must be 1 to 40 letters, digits, _ or - (got "__proto__")',
      'puzzles[1].rules: must not be empty or only spaces (got " ")',
      'puzzles[1].solutions_found: must be 1 (got 2)',
      'puzzles[1].hints[0].text: must be at most 200 characters (it has 201)',
      'puzzles[1].hints[1].text: must not be empty or only spaces (got "")',
    ]);
    assert.deepEqual(checkPuzzle({ ...clone(puzzleOf('nonogram', 3, 1)), format: 'sudoku' }).errors, ['puzzle.format: must be one of "mini-grid", "nonogram", "iq-patterns" (got "sudoku")']);
  });

  test('never throws on garbage, and refuses sizes outside the contract before any solving', () => {
    const garbage = [null, undefined, 'x', 7, [], {}, { format: 'nonogram' }, { format: 'nonogram', board: null, solution: {} }, { format: 'mini-grid', board: { size: 4, givens: 'x' }, solution: { grid: 1 } }, { format: 'iq-patterns', board: { type: 'matrix', cells: null, options: null }, solution: { rule_spec: null } }, { format: 'iq-patterns', board: { type: 'sequence', items: [null], options: [] }, solution: {} }];
    for (const g of garbage) {
      const r = checkPuzzle(g);
      assert.equal(r.ok, false);
      assert.ok(r.errors.length >= 1 && r.errors.every((e) => typeof e === 'string' && e.startsWith('puzzle')), JSON.stringify(r));
    }
    const started = performance.now();
    const huge = { id: 'p1', format: 'nonogram', rules: 'x', board: { rows: 1e9, cols: 1e9, row_clues: [], col_clues: [] }, solution: { cells: [] }, solutions_found: 1, hints: [{ text: 'x', reveals: {} }] };
    assert.deepEqual(checkPuzzle(huge).errors, ['puzzle.board.rows: must be a whole number from 5 to 10 (got 1000000000)', 'puzzle.board.cols: must be a whole number from 5 to 10 (got 1000000000)']);
    const big = { id: 'p1', format: 'mini-grid', rules: 'x', board: { size: 1000, box: [2, 2], givens: [] }, solution: { grid: [] }, solutions_found: 1, hints: [{ text: 'x', reveals: {} }] };
    assert.deepEqual(checkPuzzle(big).errors, ['puzzle.board.size: must be 4 or 6 (got 1000)']);
    assert.ok(performance.now() - started < 200);
    assert.equal(measureDifficulty('nonogram', huge), null);
    assert.equal(measureDifficulty('mini-grid', null), null);
    assert.equal(measureDifficulty('chess', {}), null);
  });
});

describe('games engine: makeDay and checkDay', () => {
  test('a day file in the contract shape, with the default seed and Wila\'s lines', () => {
    const day = makeDay({ format: 'mini-grid', difficulty: 5, date: '2026-12-02' });
    assert.deepEqual(Object.keys(day), ['desk', 'date', 'weekday', 'long', 'kind', 'title', 'difficulty', 'time_limit_s', 'note', 'seed', 'puzzles', 'wila']);
    assert.equal(day.desk, 'games');
    assert.equal(day.weekday, 'wed');
    assert.equal(day.long, false);
    assert.equal(day.kind, 'logic');
    assert.equal(day.title, 'Mini grid');
    assert.equal(day.time_limit_s, 480);
    assert.equal(day.note, '');
    assert.equal(day.seed, defaultSeed('2026-12-02', 'mini-grid', 5));
    assert.equal(day.puzzles.length, 1);
    assert.equal(day.puzzles[0].id, 'p1');
    assert.equal(day.wila.nudge, "Today's game is ready: logic, about 8 minutes.");
    assert.equal(day.wila.race_pace_s, 336);
    assert.ok(day.wila.teammate_tips.length >= 2 && day.wila.teammate_tips.length <= 3);
    assert.match(day.wila.teammate_tips[0], /^Start with row \d: it already has \w+ numbers?\.$/);
    assert.deepEqual(checkDay(day), { ok: true, errors: [] });
    assert.deepEqual(makeDay({ format: 'mini-grid', difficulty: 5, date: '2026-12-02' }), day, 'the same day again');
    assert.deepEqual(makeDay({ format: 'mini-grid', difficulty: 5, date: '2026-12-02', seed: day.seed }), day, 'the seed alone is enough');
    assert.notDeepEqual(makeDay({ format: 'mini-grid', difficulty: 5, date: '2026-12-02', seed: 1 }).puzzles, day.puzzles);
  });

  test('a long day has three puzzles of the format from distinct sub-seeds, 1500 s and the Tower nudge on a Friday', () => {
    const day = makeDay({ format: 'nonogram', difficulty: 6, date: '2026-12-04', long: true, seed: 42 });
    assert.equal(day.long, true);
    assert.equal(day.weekday, 'fri');
    assert.deepEqual(day.puzzles.map((p) => p.id), ['p1', 'p2', 'p3']);
    assert.ok(day.puzzles.every((p) => p.format === 'nonogram' && p.board.rows === 8));
    assert.notDeepEqual(day.puzzles[0].board, day.puzzles[1].board);
    assert.notDeepEqual(day.puzzles[1].board, day.puzzles[2].board);
    assert.equal(day.time_limit_s, 1500);
    assert.equal(day.wila.race_pace_s, 1050);
    assert.equal(day.title, 'Tower run: three nonograms');
    assert.equal(day.wila.nudge, "Friday's Tower is ready: three nonograms, about 25 minutes.");
    assert.equal(day.wila.teammate_tips.length, 4);
    assert.deepEqual(checkDay(day), { ok: true, errors: [] });
    const weekend = makeDay({ format: 'iq-patterns', difficulty: 8, date: '2026-12-05', long: true, seed: 42 });
    assert.equal(weekend.wila.nudge, 'The long game is ready: three IQ puzzles, about 25 minutes.');
    assert.deepEqual(checkDay(weekend), { ok: true, errors: [] });
  });

  test('every format and difficulty makes a day that passes checkDay, with tips that never carry the answer', () => {
    for (const format of FORMATS) {
      for (const difficulty of [1, 5, 10]) {
        const day = makeDay({ format, difficulty, date: '2026-12-02', seed: difficulty });
        assert.deepEqual(checkDay(day), { ok: true, errors: [] }, `${format} d${difficulty}`);
        assert.ok(day.wila.teammate_tips.every((t) => t.length <= 200));
        assert.ok(day.wila.nudge.length <= 200);
        if (format === 'iq-patterns') {
          const answer = JSON.stringify(day.puzzles[0].board.options[day.puzzles[0].solution.answer]);
          assert.ok(day.wila.teammate_tips.every((t) => !t.includes(answer)));
        }
      }
    }
  });

  test('refuses bad arguments', () => {
    assert.throws(() => makeDay({ format: 'nonogram', difficulty: 5, date: '2026-02-30' }), /date must be a calendar day like 2026-12-02 \(got "2026-02-30"\)/);
    assert.throws(() => makeDay({ format: 'nonogram', difficulty: 0, date: '2026-12-02' }), TypeError);
    assert.throws(() => makeDay({ format: 'go', difficulty: 5, date: '2026-12-02' }), TypeError);
    assert.throws(() => makeDay({ format: 'nonogram', difficulty: 5, date: '2026-12-02', seed: -1 }), /seed must be a whole number/);
  });

  test('checkDay rejects a weekday that doesn\'t match, long with one puzzle, duplicate ids, and the ranges', () => {
    const base = makeDay({ format: 'mini-grid', difficulty: 5, date: '2026-12-02', seed: 1 });
    const wrongDay = { ...base, weekday: 'thu' };
    assert.deepEqual(checkDay(wrongDay), { ok: false, errors: ['weekday: must be "wed", the weekday of 2026-12-02 (got "thu")'] });

    assert.deepEqual(checkDay({ ...base, long: true }).errors, ['puzzles: must have 3 puzzles when long is true (has 1)']);
    const long = makeDay({ format: 'mini-grid', difficulty: 5, date: '2026-12-04', long: true, seed: 1 });
    assert.deepEqual(checkDay({ ...long, long: false }).errors, ['puzzles: must have 1 puzzle when long is false (has 3)']);
    assert.deepEqual(checkDay({ ...long, long: 'yes' }).errors, ['long: must be true or false (got "yes")']);

    const dup = clone(long);
    dup.puzzles[2].id = 'p1';
    assert.deepEqual(checkDay(dup).errors, ['puzzles[2].id: duplicate id "p1" (also used by puzzles[0])']);

    const ranges = { ...base, desk: 'news', date: '2026-13-01', kind: 'chess', title: '', difficulty: 11, time_limit_s: 30, note: 'n'.repeat(301), seed: 1.5, wila: { nudge: 7, teammate_tips: [1], race_pace_s: 10 } };
    assert.deepEqual(checkDay(ranges).errors, [
      'desk: must be "games" (got "news")',
      'date: must be a calendar day like 2026-12-02 (got "2026-13-01")',
      'kind: must be one of "logic", "numbers", "words", "patterns", "memory", "spatial", "deduction" (got "chess")',
      'title: must not be empty or only spaces (got "")',
      'difficulty: must be a whole number from 1 to 10 (got 11)',
      'time_limit_s: must be a whole number from 60 to 3600 (got 30)',
      `note: must be text of at most 300 characters (got "${'n'.repeat(58)}…)`,
      'seed: must be a whole number (got 1.5)',
      'wila.nudge: must be text of at most 200 characters (got 7)',
      'wila.teammate_tips[0]: must be text of at most 200 characters (got 1)',
      'wila.race_pace_s: must be a whole number from 30 to 3600 (got 10)',
    ]);
    assert.deepEqual(checkDay({ ...base, wila: { ...base.wila, race_pace_s: 481 } }).errors, ['wila.race_pace_s: must be at most time_limit_s, 480 (got 481)']);
    assert.deepEqual(checkDay({ ...base, wila: { ...base.wila, teammate_tips: Array(7).fill('x') } }).errors, ['wila.teammate_tips: must be a list of at most 6 lines (has 7)']);
    assert.deepEqual(checkDay({ ...base, kind: 'deduction' }), { ok: true, errors: [] }, 'the agent may write another of the seven kinds');
  });

  test('checkDay runs checkPuzzle on each puzzle with its place, and never throws', () => {
    const day = clone(makeDay({ format: 'nonogram', difficulty: 5, date: '2026-12-05', long: true, seed: 2 }));
    day.puzzles[1].solutions_found = 0;
    day.puzzles[2].board.rows = 3;
    assert.deepEqual(checkDay(day).errors, ['puzzles[1].solutions_found: must be 1 (got 0)', 'puzzles[2].board.rows: must be a whole number from 5 to 10 (got 3)']);
    for (const g of [null, 'games', 12, [], {}, { desk: 'games', puzzles: 'none', wila: null }, { desk: 'games', puzzles: Array(100).fill({}) }]) {
      const r = checkDay(g);
      assert.equal(r.ok, false);
      assert.ok(Array.isArray(r.errors) && r.errors.length >= 1);
    }
    assert.deepEqual(checkDay(null).errors, ['games: must be an object']);
    assert.ok(checkDay({ desk: 'games', puzzles: Array(100).fill({}) }).errors.includes('puzzles: far too long (100 puzzles); 1, or 3 for a long game, so nothing else was checked'));
  });
});
