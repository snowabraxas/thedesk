// The Games desk's puzzle engine: makes and checks puzzles in code, so the Games agent never has
// to invent one. Pure logic: no files, no Math.random. Every random choice goes through
// createRandom (mulberry32), so one seed gives the same puzzle on every machine.
//
// Three formats, each with a generator, a solver that counts solutions up to 2, hints from the
// solver's own steps, and the difficulty rules of docs/notes/sprint-3-games-build.md:
//   mini-grid    Sudoku-style 4×4 (box 2×2) and 6×6 (box 2 rows × 3 columns)
//   nonogram     5×5 to 10×10, always solvable by row and column logic alone
//   iq-patterns  3×3 matrices with a missing piece, and number sequences, six options, one fits
//
// checkPuzzle and checkDay are the engine's own checks of a file's shape and logic. They never
// trust `solutions_found`: the solver is re-run, and a puzzle is accepted only when it finds
// exactly one solution. Both are safe on any input: nothing throws, and sizes outside the
// contract are refused before anything expensive runs.
import { MAX_ERRORS, isBlank, isCalendarDate, plain, show } from './schema-common.js';

export const ENGINE_VERSION = '1.0.0';
export const FORMATS = ['mini-grid', 'nonogram', 'iq-patterns'];
export const KINDS = ['logic', 'numbers', 'words', 'patterns', 'memory', 'spatial', 'deduction'];
/** Each format's default kind (a number sequence is `numbers`, see SEQUENCE_KIND). */
export const FORMAT_KIND = { 'mini-grid': 'logic', nonogram: 'spatial', 'iq-patterns': 'patterns' };
export const SEQUENCE_KIND = 'numbers';
export const SEQUENCE_KINDS = ['arithmetic', 'geometric', 'second-difference', 'alternating', 'interleaved', 'fibonacci-like'];
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** The long game (Friday's Tower, the weekend's long game): three puzzles, 25 minutes. */
export const LONG_TIME_LIMIT_S = 1500;
export const MAX_HINTS = 12;
export const ID_PATTERN = /^(?!(?:__proto__|constructor|prototype)$)[A-Za-z0-9_-]{1,40}$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, lo = -Infinity, hi = Infinity) => Number.isInteger(v) && v >= lo && v <= hi;
const range = (n) => Array.from({ length: n }, (_, i) => i);
const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const numberWord = (n) => NUMBER_WORDS[n] ?? String(n);

// ---- Seeded random -----------------------------------------------------------------------

const toSeed = (seed) => (Number.isFinite(Number(seed)) ? Math.floor(Number(seed)) >>> 0 : 0);

/**
 * mulberry32: a small generator with a 32-bit state, the same sequence for a seed on every
 * machine and Node version. Returns a function giving floats in [0, 1), with helpers that all
 * draw from it: int(n) gives 0..n-1, between(lo, hi) is inclusive, pick(list), shuffle(list)
 * (a copy, Fisher-Yates) and chance(p).
 */
export function createRandom(seed) {
  let state = toSeed(seed);
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (n) => Math.floor(next() * n);
  next.between = (lo, hi) => lo + next.int(hi - lo + 1);
  next.pick = (list) => list[next.int(list.length)];
  next.chance = (p) => next() < p;
  next.shuffle = (list) => {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = next.int(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  return next;
}

/** FNV-1a over the text's code points: a stable 32-bit hash, the same everywhere. */
export function hash32(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text)) {
    const point = ch.codePointAt(0);
    for (let k = 0; k < 4; k++) {
      h ^= (point >>> (8 * k)) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
  }
  return h >>> 0;
}

/** The seed a day gets when none is given: the same date, format and difficulty always make the same day. */
export function defaultSeed(date, format, difficulty) {
  return hash32(`${date}|${format}|${difficulty}`);
}

/** 'mon'..'sun' for a YYYY-MM-DD (UTC arithmetic on the date itself, no timezone), or null when it isn't a calendar date. */
export function weekdayOf(date) {
  if (!isCalendarDate(date)) return null;
  const [y, m, d] = date.split('-').map(Number);
  const at = new Date(Date.UTC(2000, 0, 1));
  at.setUTCFullYear(y, m - 1, d);
  return WEEKDAYS[at.getUTCDay()];
}

// ==== mini-grid ===========================================================================

const GRID_BOX = { 4: [2, 2], 6: [2, 3] };
const GRID_TIME_S = { 4: 480, 6: 720 };
// Difficulty 1 to 5: 4×4 with about 9, 8, 7, 6, 5 givens; 6 to 10: 6×6 with about 20, 18, 16, 14, 12.
const GRID_LEVELS = [null, [4, 9], [4, 8], [4, 7], [4, 6], [4, 5], [6, 20], [6, 18], [6, 16], [6, 14], [6, 12]];
const GRID_ATTEMPTS = 8;
const GRID_BUDGET = 100000;

const boxOf = (size, box, r, c) => Math.floor(r / box[0]) * (size / box[1]) + Math.floor(c / box[1]);
const popcount = (x) => {
  let n = 0;
  for (let v = x; v; v &= v - 1) n++;
  return n;
};
const bitsOf = (mask, size) => range(size + 1).filter((v) => v >= 1 && mask & (1 << v));
const gridRules = (size, box) => `Fill the grid so every row, column and ${box[0]}×${box[1]} box holds 1 to ${size} once.`;

/**
 * Counts the solutions of a mini grid up to `limit` (so count is 0, 1 or 2), backtracking on
 * the empty cell with the fewest candidates. `exhausted` is true when the node budget ran out
 * before the count was settled (then count is only a lower bound).
 */
function gridSolve(size, box, givens, { limit = 2, budget = GRID_BUDGET } = {}) {
  const n = size * size;
  const cells = new Array(n).fill(0);
  const boxIndex = range(n).map((i) => boxOf(size, box, Math.floor(i / size), i % size));
  const rowUsed = new Array(size).fill(0);
  const colUsed = new Array(size).fill(0);
  const boxUsed = new Array(size).fill(0);
  const full = (1 << (size + 1)) - 2; // bits 1..size
  for (let i = 0; i < n; i++) {
    const v = givens[Math.floor(i / size)][i % size];
    if (!v) continue;
    const r = Math.floor(i / size);
    const c = i % size;
    const bit = 1 << v;
    if ((rowUsed[r] | colUsed[c] | boxUsed[boxIndex[i]]) & bit) return { count: 0, solutions: [], exhausted: false };
    cells[i] = v;
    rowUsed[r] |= bit;
    colUsed[c] |= bit;
    boxUsed[boxIndex[i]] |= bit;
  }
  let count = 0;
  let nodes = 0;
  let exhausted = false;
  const solutions = [];
  const search = () => {
    if (++nodes > budget) {
      exhausted = true;
      return;
    }
    let best = -1;
    let bestMask = 0;
    let bestN = 99;
    for (let i = 0; i < n && bestN > 1; i++) {
      if (cells[i]) continue;
      const cand = full & ~(rowUsed[Math.floor(i / size)] | colUsed[i % size] | boxUsed[boxIndex[i]]);
      const k = popcount(cand);
      if (k === 0) return;
      if (k < bestN) {
        best = i;
        bestMask = cand;
        bestN = k;
      }
    }
    if (best === -1) {
      count++;
      solutions.push(range(size).map((r) => cells.slice(r * size, r * size + size)));
      return;
    }
    const r = Math.floor(best / size);
    const c = best % size;
    const b = boxIndex[best];
    for (let v = 1; v <= size; v++) {
      const bit = 1 << v;
      if (!(bestMask & bit)) continue;
      cells[best] = v;
      rowUsed[r] |= bit;
      colUsed[c] |= bit;
      boxUsed[b] |= bit;
      search();
      cells[best] = 0;
      rowUsed[r] &= ~bit;
      colUsed[c] &= ~bit;
      boxUsed[b] &= ~bit;
      if (count >= limit || exhausted) return;
    }
  };
  search();
  return { count, solutions, exhausted };
}

/** A full seeded grid: the standard pattern, with its bands, stacks, rows, columns and labels shuffled. */
function fullGrid(size, box, random) {
  const [bh, bw] = box;
  const base = (r, c) => (bw * (r % bh) + Math.floor(r / bh) + c) % size;
  const rows = random.shuffle(range(size / bh)).flatMap((band) => random.shuffle(range(bh)).map((i) => band * bh + i));
  const cols = random.shuffle(range(size / bw)).flatMap((stack) => random.shuffle(range(bw)).map((i) => stack * bw + i));
  const labels = random.shuffle(range(size));
  return rows.map((r) => cols.map((c) => labels[base(r, c)] + 1));
}

/**
 * Removes givens from a full grid in seeded order while the count-to-2 solver still says 1,
 * stopping at the difficulty's target. A few attempts; the one with the fewest givens wins.
 */
function makeMiniGrid(difficulty, random) {
  const [size, target] = GRID_LEVELS[difficulty];
  const box = GRID_BOX[size];
  let best = null;
  for (let attempt = 0; attempt < GRID_ATTEMPTS; attempt++) {
    const grid = fullGrid(size, box, random);
    const givens = grid.map((row) => row.slice());
    let count = size * size;
    for (const i of random.shuffle(range(size * size))) {
      if (count <= target) break;
      const r = Math.floor(i / size);
      const c = i % size;
      const v = givens[r][c];
      givens[r][c] = 0;
      if (gridSolve(size, box, givens).count === 1) count--;
      else givens[r][c] = v;
    }
    if (!best || count < best.count) best = { grid, givens, count };
    if (count <= target) break;
  }
  return {
    board: { size, box: box.slice(), givens: best.givens },
    solution: { grid: best.grid },
    rules: gridRules(size, box),
    kind: FORMAT_KIND['mini-grid'],
    title: 'Mini grid',
    time_limit_s: GRID_TIME_S[size],
  };
}

/** Candidate masks for every cell of a partly filled grid (0 for a filled cell). */
function gridCandidates(size, box, state) {
  const rowUsed = new Array(size).fill(0);
  const colUsed = new Array(size).fill(0);
  const boxUsed = new Array(size).fill(0);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const v = state[r][c];
      if (!v) continue;
      rowUsed[r] |= 1 << v;
      colUsed[c] |= 1 << v;
      boxUsed[boxOf(size, box, r, c)] |= 1 << v;
    }
  }
  const full = (1 << (size + 1)) - 2;
  return state.map((row, r) => row.map((v, c) => (v ? 0 : full & ~(rowUsed[r] | colUsed[c] | boxUsed[boxOf(size, box, r, c)]))));
}

const gridUnits = (size, box) => [
  ...range(size).map((r) => ({ name: `row ${r + 1}`, cells: range(size).map((c) => [r, c]) })),
  ...range(size).map((c) => ({ name: `column ${c + 1}`, cells: range(size).map((r) => [r, c]) })),
  ...range(size).map((b) => ({ name: 'its box', cells: range(size * size).map((i) => [Math.floor(i / size), i % size]).filter(([r, c]) => boxOf(size, box, r, c) === b) })),
];

/**
 * The solver's next step on a partly filled grid: a naked single, then a hidden single in a
 * row, column or box, then the empty cell with the fewest candidates (its value from the solution).
 */
function gridStep(size, box, state, grid) {
  const cand = gridCandidates(size, box, state);
  const say = (r, c, v, why) => ({ row: r, col: c, value: v, text: `Row ${r + 1}, column ${c + 1} is ${v}: ${why}.` });
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!state[r][c] && popcount(cand[r][c]) === 1) return say(r, c, bitsOf(cand[r][c], size)[0], "it's the only number left for that square");
    }
  }
  for (const unit of gridUnits(size, box)) {
    for (let v = 1; v <= size; v++) {
      const spots = unit.cells.filter(([r, c]) => !state[r][c] && cand[r][c] & (1 << v));
      if (spots.length === 1 && !unit.cells.some(([r, c]) => state[r][c] === v)) {
        const [r, c] = spots[0];
        return say(r, c, v, `it's the only square in ${unit.name} where ${v} can go`);
      }
    }
  }
  let best = null;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (state[r][c]) continue;
      const k = popcount(cand[r][c]);
      if (k > 0 && (!best || k < best.k)) best = { r, c, k };
    }
  }
  if (!best) return null;
  const choices = bitsOf(cand[best.r][best.c], size);
  return say(best.r, best.c, grid[best.r][best.c], `that square has only ${choices.length} choices (${choices.join(' or ')}), so it's the one to work out next`);
}

/** Hints from the solver's walk: at most half the empty cells, capped at 6, at least 1 when a cell is empty. */
function gridHints(board, solution) {
  const { size, box, givens } = board;
  const state = givens.map((row) => row.slice());
  const empty = givens.flat().filter((v) => !v).length;
  const cap = Math.max(1, Math.min(6, Math.floor(empty / 2)));
  const hints = [];
  while (hints.length < cap) {
    const step = gridStep(size, box, state, solution.grid);
    if (!step) break;
    hints.push({ text: step.text, reveals: { row: step.row, col: step.col, value: step.value } });
    state[step.row][step.col] = step.value;
  }
  return hints;
}

const BOX_NAMES = { 4: ['top-left', 'top-right', 'bottom-left', 'bottom-right'], 6: ['top-left', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-right'] };

/** Where to start, from the givens alone: the fullest row, column and box. */
function gridTips(board) {
  const { size, box, givens } = board;
  const fullest = (lines) => lines.reduce((top, line) => (line.count > top.count ? line : top));
  const row = fullest(range(size).map((r) => ({ r, count: givens[r].filter(Boolean).length })));
  const col = fullest(range(size).map((c) => ({ c, count: givens.map((line) => line[c]).filter(Boolean).length })));
  const boxes = range(size).map((b) => ({ b, count: 0 }));
  givens.forEach((line, r) => line.forEach((v, c) => v && boxes[boxOf(size, box, r, c)].count++));
  const top = fullest(boxes);
  const tips = [];
  if (row.count > 0) tips.push(`Start with row ${row.r + 1}: it already has ${numberWord(row.count)} ${row.count === 1 ? 'number' : 'numbers'}.`);
  if (col.count > 0) tips.push(`Column ${col.c + 1} has ${numberWord(col.count)} ${col.count === 1 ? 'number' : 'numbers'} already: a good second step.`);
  const left = size - top.count;
  if (left > 0 && left < size) tips.push(`The ${BOX_NAMES[size][top.b]} box has only ${numberWord(left)} empty ${left === 1 ? 'square' : 'squares'}.`);
  return tips;
}

function measureMiniGrid(puzzle) {
  const size = puzzle?.board?.size;
  const givens = puzzle?.board?.givens;
  if (!GRID_BOX[size] || !Array.isArray(givens)) return null;
  const count = givens.flat().filter((v) => isInt(v, 1, size)).length;
  const levels = GRID_LEVELS.map((level, d) => (level && level[0] === size ? d : null)).filter((d) => d !== null);
  // The level whose target is the closest at or above the count; fewer givens than the last target is the last level.
  for (const d of levels) if (count >= GRID_LEVELS[d][1]) return d;
  return levels.at(-1);
}

// ==== nonogram ============================================================================

// Difficulty 1 to 2: 5×5; 3: 6×6; 4: 7×7; 5 to 6: 8×8; 7 to 8: 9×9; 9 to 10: 10×10. Within a
// size, the lower difficulty wants a puzzle the line solver finishes in few passes, the higher
// one more passes ('hard' starts at NONO_PASSES[size]).
const NONO_LEVELS = [null, [5, 'easy'], [5, 'hard'], [6, null], [7, null], [8, 'easy'], [8, 'hard'], [9, 'easy'], [9, 'hard'], [10, 'easy'], [10, 'hard']];
const NONO_PASSES = { 5: 3, 6: 3, 7: 3, 8: 4, 9: 4, 10: 4 };
// How full the picture is: denser pictures have longer runs and solve in fewer passes.
const NONO_DENSITY = { easy: 0.62, hard: 0.5, null: 0.56 };
const NONO_ATTEMPTS = 160;
const NONO_BUDGET = 4000;
const NONO_MIN = 5;
const NONO_MAX = 10;
const NONO_RULES = 'The numbers say how many squares in a row or column are filled, in order. Tap once to fill, twice to mark a square empty.';
const nonoTime = (size) => 360 + (size - 5) * 108; // 360 s at 5×5 up to 900 s at 10×10

/** The runs of a line given as a bit mask (bit i = cell i): [2, 1] for "##.#.", [0] for an empty line. */
function runsOfMask(mask, n) {
  const runs = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (mask & (1 << i)) run++;
    else if (run) {
      runs.push(run);
      run = 0;
    }
  }
  if (run) runs.push(run);
  return runs.length ? runs : [0];
}

const runsOfText = (text) => runsOfMask(maskOfText(text), text.length);
const maskOfText = (text) => [...text].reduce((mask, ch, i) => (ch === '#' ? mask | (1 << i) : mask), 0);
const textOfMask = (mask, n) => range(n).map((i) => (mask & (1 << i) ? '#' : '.')).join('');
const sameClue = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** True for a clue list the contract allows on a line of n cells: [0], or positive runs that fit with a gap between them. */
function isClue(clue, n) {
  if (!Array.isArray(clue) || clue.length === 0 || clue.length > n) return false;
  if (clue.length === 1 && clue[0] === 0) return true;
  if (!clue.every((v) => isInt(v, 1, n))) return false;
  return clue.reduce((sum, v) => sum + v, 0) + clue.length - 1 <= n;
}

// Every way to place a clue's runs on a line of n cells, as bit masks with the runs' starts.
// For the contract's lines (n at most 10) that is at most a few dozen, so a line is solved by
// scanning them, and the list is cached per clue.
const PLACEMENTS = new Map();
function placementsOf(n, clue) {
  const key = `${n}:${clue.join(',')}`;
  let list = PLACEMENTS.get(key);
  if (list) return list;
  list = [];
  if (clue.length === 1 && clue[0] === 0) list.push({ mask: 0, starts: [] });
  else {
    const need = new Array(clue.length + 1).fill(0); // cells from a run's start to the end of the last run
    for (let i = clue.length - 1; i >= 0; i--) need[i] = clue[i] + (i === clue.length - 1 ? 0 : need[i + 1] + 1);
    const place = (i, from, mask, starts) => {
      if (i === clue.length) {
        list.push({ mask, starts });
        return;
      }
      for (let s = from; s <= n - need[i]; s++) place(i + 1, s + clue[i] + 1, mask | (((1 << clue[i]) - 1) << s), [...starts, s]);
    };
    place(0, 0, 0, []);
  }
  PLACEMENTS.set(key, list);
  return list;
}

/**
 * What one line forces, given what's known on it: the cells filled in every placement that
 * agrees with the known cells, and the cells empty in every one. null when no placement fits.
 */
function lineForce(n, clue, filled, empty) {
  const full = (1 << n) - 1;
  let anyFill = 0;
  let anyEmpty = 0;
  let found = 0;
  for (const p of placementsOf(n, clue)) {
    if (p.mask & empty || filled & ~p.mask) continue;
    anyFill |= p.mask;
    anyEmpty |= full & ~p.mask;
    found++;
  }
  if (!found) return null;
  return { fill: anyFill & ~anyEmpty, blank: anyEmpty & ~anyFill, placements: found };
}

/** The run (clue index) that covers a cell in every placement that fits, or -1 when it varies. */
function runCovering(n, clue, filled, empty, cell) {
  let run = -1;
  for (const p of placementsOf(n, clue)) {
    if (p.mask & empty || filled & ~p.mask) continue;
    const j = p.starts.findIndex((s, i) => cell >= s && cell < s + clue[i]);
    if (run === -1) run = j;
    else if (run !== j) return -1;
  }
  return run;
}

// The board's state while solving: for each row, masks of its filled and empty cells (bit = column),
// and the same per column (bit = row), kept in step.
const newState = (rows, cols) => ({ rf: new Array(rows).fill(0), re: new Array(rows).fill(0), cf: new Array(cols).fill(0), ce: new Array(cols).fill(0) });
const cloneState = (st) => ({ rf: st.rf.slice(), re: st.re.slice(), cf: st.cf.slice(), ce: st.ce.slice() });
function setCell(st, r, c, filled) {
  if (filled) {
    st.rf[r] |= 1 << c;
    st.cf[c] |= 1 << r;
  } else {
    st.re[r] |= 1 << c;
    st.ce[c] |= 1 << r;
  }
}

/**
 * The line solver: rows then columns, over and over, until no line forces anything new.
 * `passes` counts the sweeps that made progress; `solved` is true when every cell is known
 * (which also proves the puzzle unique). With `trace`, `steps` lists what each line forced, in
 * order, with the line's known cells before the step, for the hints.
 */
function lineSolve(board, st, trace = false) {
  const { rows, cols, row_clues: rowClues, col_clues: colClues } = board;
  const steps = trace ? [] : null;
  let passes = 0;
  for (;;) {
    let changed = false;
    for (let r = 0; r < rows; r++) {
      const before = { filled: st.rf[r], empty: st.re[r] };
      const got = lineForce(cols, rowClues[r], before.filled, before.empty);
      if (!got) return { contradiction: true, solved: false, passes, steps };
      const newFill = got.fill & ~st.rf[r];
      const newBlank = got.blank & ~st.re[r];
      if (!(newFill | newBlank)) continue;
      changed = true;
      const cells = [];
      for (let c = 0; c < cols; c++) {
        if (newFill & (1 << c)) cells.push({ row: r, col: c, filled: true });
        else if (newBlank & (1 << c)) cells.push({ row: r, col: c, filled: false });
      }
      for (const cell of cells) setCell(st, cell.row, cell.col, cell.filled);
      if (steps) steps.push({ line: 'row', index: r, cells, before, placements: got.placements });
    }
    for (let c = 0; c < cols; c++) {
      const before = { filled: st.cf[c], empty: st.ce[c] };
      const got = lineForce(rows, colClues[c], before.filled, before.empty);
      if (!got) return { contradiction: true, solved: false, passes, steps };
      const newFill = got.fill & ~st.cf[c];
      const newBlank = got.blank & ~st.ce[c];
      if (!(newFill | newBlank)) continue;
      changed = true;
      const cells = [];
      for (let r = 0; r < rows; r++) {
        if (newFill & (1 << r)) cells.push({ row: r, col: c, filled: true });
        else if (newBlank & (1 << r)) cells.push({ row: r, col: c, filled: false });
      }
      for (const cell of cells) setCell(st, cell.row, cell.col, cell.filled);
      if (steps) steps.push({ line: 'col', index: c, cells, before, placements: got.placements });
    }
    if (!changed) break;
    passes++;
  }
  const full = (1 << cols) - 1;
  const solved = st.rf.every((f, r) => (f | st.re[r]) === full);
  return { contradiction: false, solved, passes, steps };
}

/**
 * Counts a nonogram's solutions up to `limit`: line propagation, then a branch on the first
 * unknown cell of the row with the fewest unknowns. `exhausted` when the budget ran out.
 */
function nonogramSolve(board, { limit = 2, budget = NONO_BUDGET } = {}) {
  const { rows, cols } = board;
  const full = (1 << cols) - 1;
  let count = 0;
  let nodes = 0;
  let exhausted = false;
  const solutions = [];
  const rec = (st) => {
    if (++nodes > budget) {
      exhausted = true;
      return;
    }
    const res = lineSolve(board, st);
    if (res.contradiction) return;
    if (res.solved) {
      count++;
      solutions.push({ cells: st.rf.map((mask) => textOfMask(mask, cols)) });
      return;
    }
    let bestRow = -1;
    let bestUnknown = cols + 1;
    for (let r = 0; r < rows; r++) {
      const unknown = cols - popcount(st.rf[r] | st.re[r]);
      if (unknown > 0 && unknown < bestUnknown) {
        bestRow = r;
        bestUnknown = unknown;
      }
    }
    const known = st.rf[bestRow] | st.re[bestRow];
    const c = range(cols).find((i) => !(known & (1 << i)));
    for (const filled of [true, false]) {
      const copy = cloneState(st);
      setCell(copy, bestRow, c, filled);
      rec(copy);
      if (count >= limit || exhausted) return;
    }
  };
  if (cols <= 0 || rows <= 0 || full < 0) return { count: 0, solutions: [], exhausted: false };
  rec(newState(rows, cols));
  return { count, solutions, exhausted };
}

const cluesOf = (picture, rows, cols) => ({
  row_clues: picture.map((mask) => runsOfMask(mask, cols)),
  col_clues: range(cols).map((c) => runsOfMask(picture.reduce((mask, row, r) => (row & (1 << c) ? mask | (1 << r) : mask), 0), rows)),
});

/**
 * A seeded picture at a sensible density, kept only when the line solver finishes it (which
 * makes it unique) in the pass range its difficulty wants; otherwise a few cells are flipped
 * and it is tried again, with a fresh picture now and then. The backtracking solver confirms
 * the count. The last resort is stripes, which any line solver finishes in one pass.
 */
function makeNonogram(difficulty, random) {
  const [size, want] = NONO_LEVELS[difficulty];
  const rows = size;
  const cols = size;
  const density = NONO_DENSITY[want];
  const level = (passes) => (passes >= NONO_PASSES[size] ? 'hard' : 'easy');
  let picture = null;
  let best = null;
  for (let attempt = 0; attempt < NONO_ATTEMPTS; attempt++) {
    if (!picture || attempt % 12 === 0) picture = range(rows).map(() => range(cols).reduce((mask, c) => (random.chance(density) ? mask | (1 << c) : mask), 0));
    else {
      picture = picture.slice();
      for (let k = random.between(1, 3); k > 0; k--) picture[random.int(rows)] ^= 1 << random.int(cols);
    }
    const board = { rows, cols, ...cluesOf(picture, rows, cols) };
    const solved = lineSolve(board, newState(rows, cols));
    if (!solved.solved) continue;
    const hit = want === null || level(solved.passes) === want;
    if (hit && nonogramSolve(board).count !== 1) continue; // can't happen for a line-solvable picture; belt and braces
    if (hit || !best) best = { board, picture, hit };
    if (hit) break;
  }
  if (best && !best.hit && nonogramSolve(best.board).count !== 1) best = null;
  if (!best) {
    const shift = random.int(2);
    picture = range(rows).map((r) => ((r + shift) % 2 ? (1 << cols) - 1 : 0));
    best = { board: { rows, cols, ...cluesOf(picture, rows, cols) }, picture };
  }
  return {
    board: best.board,
    solution: { cells: best.picture.map((mask) => textOfMask(mask, cols)) },
    rules: NONO_RULES,
    kind: FORMAT_KIND.nonogram,
    title: 'Nonogram',
    time_limit_s: nonoTime(size),
  };
}

/** The words for one cell a line forced, from the clue and what was known on the line before. */
function nonogramHintText(board, step, cell) {
  const isRow = step.line === 'row';
  const n = isRow ? board.cols : board.rows;
  const clue = isRow ? board.row_clues[step.index] : board.col_clues[step.index];
  const line = isRow ? `Row ${step.index + 1}` : `Column ${step.index + 1}`;
  const word = isRow ? 'row' : 'column';
  const other = isRow ? `column ${cell.col + 1}` : `row ${cell.row + 1}`;
  const outcome = cell.filled ? `${other} is filled` : `${other} stays empty`;
  if (clue.length === 1 && clue[0] === 0) return `${line}: its clue is 0, so the whole ${word} stays empty.`;
  if (step.placements === 1) {
    if (clue.length === 1 && clue[0] === n) return `${line}: the ${n} fills the whole ${word}.`;
    const known = step.before && (step.before.filled || step.before.empty);
    return `${line}: the clue ${clue.join(', ')} fits only one way${known ? ' now' : ''}, so ${outcome}.`;
  }
  if (cell.filled) {
    const run = runCovering(n, clue, step.before.filled, step.before.empty, isRow ? cell.col : cell.row);
    if (run >= 0) return `${line}: the ${clue[run]} covers ${other} wherever it sits, so it's filled.`;
    return `${line}: every way to place the clue fills ${other}.`;
  }
  return `${line}: no run can land on ${other}, so it stays empty.`;
}

/**
 * Hints from the line solver's walk on the empty board: the next cell a single line forces,
 * one line at a time (the first cell each line forced, then the second ones), at most half the
 * cells the solver has to find, capped at 6.
 */
function nonogramHints(board) {
  const { steps } = lineSolve(board, newState(board.rows, board.cols), true);
  const cap = Math.max(1, Math.min(6, Math.floor((board.rows * board.cols) / 2)));
  const hints = [];
  for (let k = 0; hints.length < cap; k++) {
    let any = false;
    for (const step of steps) {
      if (step.cells.length <= k) continue;
      any = true;
      const cell = step.cells[k];
      hints.push({ text: nonogramHintText(board, step, cell), reveals: { row: cell.row, col: cell.col, filled: cell.filled } });
      if (hints.length >= cap) break;
    }
    if (!any) break;
  }
  return hints;
}

/** Where to start, from the clues alone: the longest run, a line that fills exactly or is empty, and a habit. */
function nonogramTips(board) {
  const { rows, cols, row_clues: rowClues, col_clues: colClues } = board;
  const lines = [
    ...rowClues.map((clue, i) => ({ name: `Row ${i + 1}`, word: 'row', clue, n: cols, wide: `${cols}-wide` })),
    ...colClues.map((clue, i) => ({ name: `Column ${i + 1}`, word: 'column', clue, n: rows, wide: `${rows}-tall` })),
  ];
  const longest = lines.reduce((top, line) => (Math.max(...line.clue) > Math.max(...top.clue) ? line : top));
  const tips = [];
  const run = Math.max(...longest.clue);
  if (run === longest.n) tips.push(`${longest.name} says ${run}. In a ${longest.wide} grid, that ${longest.word} is full. Start there.`);
  else if (run > longest.n / 2) tips.push(`${longest.name} has a ${run}: wherever it sits in a ${longest.wide} grid, its middle squares overlap. Start there.`);
  else tips.push(`${longest.name} has the longest run, a ${run}: a good place to start.`);
  const exact = lines.find((line) => line !== longest && line.clue[0] !== 0 && line.clue.reduce((s, v) => s + v, 0) + line.clue.length - 1 === line.n);
  const empty = lines.find((line) => line.clue[0] === 0);
  if (exact) tips.push(`${exact.name}'s clue fills it exactly: there's only one way to place ${exact.clue.join(', ')}.`);
  else if (empty) tips.push(`${empty.name}'s clue is 0: mark the whole ${empty.word} empty first.`);
  tips.push("Mark the squares you know are empty as you go: it makes the next lines easier.");
  return tips;
}

function measureNonogram(puzzle) {
  const board = puzzle?.board;
  if (!isObject(board) || !isInt(board.rows, NONO_MIN, NONO_MAX) || board.cols !== board.rows) return null;
  if (!Array.isArray(board.row_clues) || !Array.isArray(board.col_clues)) return null;
  if (board.row_clues.length !== board.rows || board.col_clues.length !== board.cols) return null;
  if (!board.row_clues.every((c) => isClue(c, board.cols)) || !board.col_clues.every((c) => isClue(c, board.rows))) return null;
  const levels = NONO_LEVELS.map((level, d) => (level && level[0] === board.rows ? d : null)).filter((d) => d !== null);
  if (levels.length === 1) return levels[0];
  const solved = lineSolve(board, newState(board.rows, board.cols));
  if (!solved.solved) return levels[1];
  return solved.passes >= NONO_PASSES[board.rows] ? levels[1] : levels[0];
}

// ==== iq-patterns =========================================================================

const SHAPES = ['circle', 'square', 'triangle'];
const COUNTS = [1, 2, 3];
const COLORS = ['teal', 'rosy', 'moss'];
const FILLS = ['solid', 'outline'];
const ATTRS = ['shape', 'count', 'color', 'fill'];
const ATTR_VALUES = { shape: SHAPES, count: COUNTS, color: COLORS, fill: FILLS };
const ATTR_WORDS = { shape: 'shape', count: 'number of shapes', color: 'colour', fill: 'fill (solid or outline)' };
const RULE_NAMES = ['row', 'col', 'diag', 'rowcycle', 'const'];
const IQ_TIME_S = 360;
const IQ_OPTIONS = 6;
const SEQ_MIN = -999;
const SEQ_MAX = 9999;
const MATRIX_RULES = 'Each row and column follows a rule. Find the rules, then pick the piece that completes the grid.';
const SEQUENCE_RULES = 'Find the rule behind the numbers, then pick the one that comes next.';
const IQ_ATTEMPTS = 40;

const isPiece = (p) => isObject(p) && ATTRS.every((attr) => ATTR_VALUES[attr].includes(p[attr]));
const samePiece = (a, b) => ATTRS.every((attr) => a[attr] === b[attr]);
const isSeqNumber = (v) => isInt(v, SEQ_MIN, SEQ_MAX);

/** True when the matrix's eight pieces plus `piece` in the missing place follow `spec` for every attribute. */
function matrixFits(cells, spec, piece) {
  if (!Array.isArray(cells) || cells.length !== 9 || !isObject(spec) || !isPiece(piece)) return false;
  const full = cells.slice(0, 8).concat([piece]);
  if (!full.every(isPiece)) return false;
  for (const attr of ATTRS) {
    const v = (i) => full[i][attr];
    const same = (indexes) => indexes.every((i) => v(i) === v(indexes[0]));
    switch (spec[attr]) {
      case 'row':
        if (![0, 3, 6].every((start) => same([start, start + 1, start + 2]))) return false;
        break;
      case 'col':
        if (![0, 1, 2].every((start) => same([start, start + 3, start + 6]))) return false;
        break;
      case 'diag':
        if (![0, 1, 2].every((d) => same(range(9).filter((i) => (Math.floor(i / 3) + (i % 3)) % 3 === d)))) return false;
        break;
      case 'const':
        if (!same(range(9))) return false;
        break;
      case 'rowcycle': {
        if (ATTR_VALUES[attr].length !== 3) return false;
        const first = [v(0), v(1), v(2)];
        if (new Set(first).size !== 3) return false;
        const next = new Map([[first[0], first[1]], [first[1], first[2]], [first[2], first[0]]]);
        for (const start of [3, 6]) if (v(start + 1) !== next.get(v(start)) || v(start + 2) !== next.get(v(start + 1))) return false;
        break;
      }
      default:
        return false;
    }
  }
  return true;
}

/** True when the whole sequence (the given items plus `last`) follows `spec`. */
function sequenceFits(items, spec, last) {
  if (!Array.isArray(items) || items.length < 2 || !isObject(spec) || !isSeqNumber(last)) return false;
  const seq = items.slice(0, -1).concat([last]);
  if (!seq.every(isSeqNumber)) return false;
  const d = range(seq.length - 1).map((i) => seq[i + 1] - seq[i]);
  const steps = (key) => (Array.isArray(spec[key]) && spec[key].length === 2 && spec[key].every(Number.isInteger) ? spec[key] : null);
  switch (spec.kind) {
    case 'arithmetic':
      return Number.isInteger(spec.step) && d.every((x) => x === spec.step);
    case 'geometric':
      return Number.isInteger(spec.ratio) && spec.ratio !== 0 && range(seq.length - 1).every((i) => seq[i + 1] === seq[i] * spec.ratio);
    case 'second-difference':
      return Number.isInteger(spec.step) && Number.isInteger(spec.growth) && d.every((x, i) => x === spec.step + i * spec.growth);
    case 'alternating': {
      const pq = steps('steps');
      return pq !== null && d.every((x, i) => x === pq[i % 2]);
    }
    case 'interleaved': {
      const pq = steps('steps');
      return pq !== null && seq.length >= 3 && range(seq.length - 2).every((i) => seq[i + 2] - seq[i] === pq[i % 2]);
    }
    case 'fibonacci-like':
      return seq.length >= 3 && range(seq.length - 2).every((i) => seq[i + 2] === seq[i] + seq[i + 1]);
    default:
      return false;
  }
}

/**
 * True when `option` completes the board under the rule: for a matrix, the eight given pieces
 * and the option in the missing place follow every attribute's rule; for a sequence, the given
 * numbers and the option follow the kind. False for anything malformed. Never throws.
 */
export function iqFits(board, ruleSpec, option) {
  if (!isObject(board)) return false;
  if (board.type === 'matrix') return matrixFits(board.cells, ruleSpec, option);
  if (board.type === 'sequence') return sequenceFits(board.items, ruleSpec, option);
  return false;
}

/** The option indexes that fit the rule: the IQ solver. */
function iqSolve(board, ruleSpec, { limit = 2 } = {}) {
  const options = isObject(board) && Array.isArray(board.options) ? board.options.slice(0, IQ_OPTIONS) : [];
  const solutions = [];
  for (let i = 0; i < options.length && solutions.length < limit; i++) if (iqFits(board, ruleSpec, options[i])) solutions.push(i);
  return { count: solutions.length, solutions, exhausted: false };
}

// -- matrices --

// A rule spec per difficulty: which attributes vary and how. The shape of the generated spec is
// what measureDifficulty reads back (see measureIq).
function matrixSpecFor(difficulty, random) {
  const three = random.shuffle(['shape', 'count', 'color']);
  const rc = () => random.pick(['row', 'col']);
  const spec = { shape: 'const', count: 'const', color: 'const', fill: 'const' };
  const set = (attr, rule) => (spec[attr] = rule);
  switch (difficulty) {
    case 1:
      set(three[0], rc());
      break;
    case 2:
      set(three[0], 'row');
      set(three[1], 'col');
      break;
    case 3:
      set(three[0], rc());
      set('fill', spec[three[0]] === 'row' ? 'col' : 'row');
      break;
    case 4:
      set('color', 'diag');
      set(three.filter((a) => a !== 'color')[0], 'row');
      set(three.filter((a) => a !== 'color')[1], 'col');
      break;
    case 5:
      set('color', 'diag');
      set(three.filter((a) => a !== 'color')[0], rc());
      set('fill', spec[three.filter((a) => a !== 'color')[0]] === 'row' ? 'col' : 'row');
      break;
    case 6:
      set(three[0], 'diag');
      set(three[1], 'diag');
      set(three[2], rc());
      break;
    case 7:
      set(three[0], 'rowcycle');
      set(three[1], 'row');
      set(three[2], 'col');
      break;
    case 8:
      set(three[0], 'rowcycle');
      set(three[1], 'diag');
      set(three[2], rc());
      break;
    case 9:
      set(three[0], 'rowcycle');
      set(three[1], 'diag');
      set(three[2], 'row');
      set('fill', 'col');
      break;
    default:
      set(three[0], 'rowcycle');
      set(three[1], 'diag');
      set(three[2], 'diag');
      set('fill', rc());
      break;
  }
  return spec;
}

/** Fills the nine cells from a spec: a seeded value per row, column, diagonal or cycle offset. */
function matrixCells(spec, random) {
  const value = {};
  for (const attr of ATTRS) {
    const values = ATTR_VALUES[attr];
    const three = values.length === 3 ? random.shuffle(values) : [random.pick(values), random.pick(values), random.pick(values)];
    // A two-valued attribute (fill) that varies must really vary: not the same value on every line.
    if (values.length === 2 && spec[attr] !== 'const' && new Set(three).size === 1) three[random.int(3)] = values.find((v) => v !== three[0]);
    const offsets = random.shuffle([0, 1, 2]);
    const single = random.pick(values);
    value[attr] = (r, c) => {
      switch (spec[attr]) {
        case 'row':
          return three[r];
        case 'col':
          return three[c];
        case 'diag':
          return three[(r + c) % 3];
        case 'rowcycle':
          return three[(offsets[r] + c) % 3];
        default:
          return single;
      }
    };
  }
  return range(9).map((i) => Object.fromEntries(ATTRS.map((attr) => [attr, value[attr](Math.floor(i / 3), i % 3)])));
}

const matrixRuleText = (spec) => {
  const parts = ATTRS.filter((attr) => spec[attr] !== 'const').map((attr) => {
    const name = attr === 'color' ? 'colour' : attr;
    return { row: `${name} by row`, col: `${name} by column`, diag: `${name} along the diagonals`, rowcycle: `${name} cycling along each row` }[spec[attr]];
  });
  const text = parts.join(', ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
};

function makeMatrix(difficulty, random) {
  for (let attempt = 0; attempt < IQ_ATTEMPTS; attempt++) {
    const spec = matrixSpecFor(difficulty, random);
    const full = matrixCells(spec, random);
    const answer = full[8];
    const cells = full.slice(0, 8).concat([null]);
    // Distractors: the answer with one attribute changed (7 of them), 5 picked in seeded order.
    const variants = ATTRS.flatMap((attr) => ATTR_VALUES[attr].filter((v) => v !== answer[attr]).map((v) => ({ ...answer, [attr]: v })));
    const options = random.shuffle([answer, ...random.shuffle(variants).slice(0, IQ_OPTIONS - 1)]);
    const board = { type: 'matrix', cells, options };
    const fits = iqSolve(board, spec);
    if (fits.count !== 1 || !samePiece(options[fits.solutions[0]], answer)) continue;
    return {
      board,
      solution: { answer: fits.solutions[0], rule: matrixRuleText(spec), rule_spec: spec },
      rules: MATRIX_RULES,
      kind: FORMAT_KIND['iq-patterns'],
      title: 'IQ patterns',
      time_limit_s: IQ_TIME_S,
    };
  }
  throw new Error('iq-patterns: no matrix with exactly one fitting option (should never happen)');
}

// -- sequences --

const SEQUENCE_LEVEL = { arithmetic: 6, geometric: 7, alternating: 7, 'second-difference': 8, interleaved: 9, 'fibonacci-like': 10 };
const SEQUENCE_BY_DIFFICULTY = { 7: ['geometric', 'alternating'], 8: ['second-difference'], 9: ['interleaved'], 10: ['fibonacci-like'] };

const nonZero = (random, lo, hi) => {
  for (;;) {
    const v = random.between(lo, hi);
    if (v !== 0) return v;
  }
};

/** The items (last one null) and rule spec of a seeded sequence of a kind, 5 to 7 long, within the contract's range. */
function sequenceOf(kind, random) {
  const length = random.between(5, 7);
  const n = length; // the given items plus the answer
  let spec;
  let seq;
  switch (kind) {
    case 'arithmetic': {
      const step = nonZero(random, -9, 12);
      const start = random.between(-20, 60);
      spec = { kind, step };
      seq = range(n).map((i) => start + step * i);
      break;
    }
    case 'geometric': {
      const ratio = random.pick([2, 2, 3, -2]);
      const start = random.between(1, ratio === 3 ? 13 : ratio === -2 ? 7 : 40) * (random.chance(0.2) ? -1 : 1);
      spec = { kind, ratio };
      seq = range(n).map((i) => start * ratio ** i);
      break;
    }
    case 'second-difference': {
      const step = random.between(-5, 10);
      const growth = nonZero(random, -4, 4);
      const start = random.between(-20, 50);
      spec = { kind, step, growth };
      seq = range(n).map((i) => start + step * i + (growth * i * (i - 1)) / 2);
      break;
    }
    case 'alternating': {
      const p = nonZero(random, -9, 12);
      let q = nonZero(random, -9, 12);
      while (q === p) q = nonZero(random, -9, 12);
      const start = random.between(-20, 60);
      spec = { kind, steps: [p, q] };
      seq = [start];
      for (let i = 1; i < n; i++) seq.push(seq[i - 1] + (i % 2 ? p : q));
      break;
    }
    case 'interleaved': {
      const p = nonZero(random, -6, 9);
      const q = nonZero(random, -6, 9);
      const a = random.between(-10, 40);
      const b = random.between(-10, 40);
      spec = { kind, steps: [p, q] };
      seq = range(n).map((i) => (i % 2 === 0 ? a + (p * i) / 2 : b + (q * (i - 1)) / 2));
      break;
    }
    case 'fibonacci-like': {
      const a = random.between(1, 20);
      const b = random.between(1, 20);
      spec = { kind };
      seq = [a, b];
      for (let i = 2; i < n; i++) seq.push(seq[i - 2] + seq[i - 1]);
      break;
    }
    default:
      throw new TypeError(`unknown sequence kind ${show(kind)}`);
  }
  return { items: seq.slice(0, -1).concat([null]), answer: seq.at(-1), spec, seq };
}

/** Near-miss values: the last gap continued, the first gap, doubling, off by one or two, the two before added. */
function sequenceDistractors(seq, answer, spec, random) {
  const last = seq.at(-2);
  const prev = seq.at(-3);
  const gaps = range(seq.length - 2).map((i) => seq[i + 1] - seq[i]);
  const candidates = [
    last + gaps.at(-1),
    last + gaps[0],
    last + 2 * gaps.at(-1),
    last * 2,
    last + prev,
    answer + 1,
    answer - 1,
    answer + 2,
    answer - 2,
    answer + (spec.step ?? spec.ratio ?? 3),
    answer - (spec.step ?? spec.ratio ?? 3),
    last - gaps.at(-1),
  ];
  const picked = [];
  const fine = (v) => isSeqNumber(v) && v !== answer && !picked.includes(v);
  for (const v of random.shuffle(candidates)) if (fine(v) && picked.length < IQ_OPTIONS - 1) picked.push(v);
  for (let k = 3; picked.length < IQ_OPTIONS - 1; k++) for (const v of [answer + k, answer - k]) if (fine(v) && picked.length < IQ_OPTIONS - 1) picked.push(v);
  return picked;
}

const sequenceRuleText = (spec, seq) => {
  const gaps = range(Math.min(3, seq.length - 1)).map((i) => seq[i + 1] - seq[i]);
  const signed = (v) => (v < 0 ? `−${-v}` : `+${v}`);
  switch (spec.kind) {
    case 'arithmetic':
      return `Each number is ${Math.abs(spec.step)} ${spec.step < 0 ? 'less' : 'more'} than the one before.`;
    case 'geometric':
      return spec.ratio === 2 ? 'Each number is double the one before.' : spec.ratio === 3 ? 'Each number is three times the one before.' : `Each number is the one before times ${spec.ratio}.`;
    case 'second-difference':
      return `The gaps ${spec.growth > 0 ? 'grow' : 'shrink'} by ${Math.abs(spec.growth)} each time: ${gaps.map(signed).join(', ')}, and so on.`;
    case 'alternating':
      return `Two steps take turns: ${signed(spec.steps[0])}, then ${signed(spec.steps[1])}.`;
    case 'interleaved':
      return `Two sequences take turns: the odd places (1st, 3rd, 5th) go ${signed(spec.steps[0])} each time, the even places (2nd, 4th) go ${signed(spec.steps[1])}.`;
    default:
      return 'Each number is the sum of the two before it.';
  }
};

/**
 * A seeded number sequence of `kind` with six options, exactly one of which fits. Exported for
 * the tests and the agent; makePuzzle picks the kind by difficulty.
 */
export function makeSequence(kind, random = createRandom(1)) {
  if (!SEQUENCE_KINDS.includes(kind)) throw new TypeError(`unknown sequence kind ${show(kind)}`);
  for (let attempt = 0; attempt < IQ_ATTEMPTS; attempt++) {
    const { items, answer, spec, seq } = sequenceOf(kind, random);
    if (!seq.every(isSeqNumber)) continue;
    const options = random.shuffle([answer, ...sequenceDistractors(seq, answer, spec, random)]);
    const board = { type: 'sequence', items, options };
    const fits = iqSolve(board, spec);
    if (fits.count !== 1 || options[fits.solutions[0]] !== answer) continue;
    return { board, solution: { answer: fits.solutions[0], rule: sequenceRuleText(spec, seq), rule_spec: spec } };
  }
  throw new Error(`iq-patterns: no ${kind} sequence with exactly one fitting option (should never happen)`);
}

function makeIq(difficulty, random) {
  const kinds = SEQUENCE_BY_DIFFICULTY[difficulty];
  if (kinds && random.int(2) === 1) {
    const made = makeSequence(random.pick(kinds), random);
    return { ...made, rules: SEQUENCE_RULES, kind: SEQUENCE_KIND, title: 'Number sequence', time_limit_s: IQ_TIME_S };
  }
  return makeMatrix(difficulty, random);
}

const SEQUENCE_KIND_HINT = {
  arithmetic: 'Hint: the gap between each number and the next stays the same.',
  geometric: 'Hint: each number is the one before it multiplied by the same amount.',
  'second-difference': 'Hint: look at the gaps between the numbers: they change by the same amount each time.',
  alternating: 'Hint: two different steps take turns.',
  interleaved: 'Hint: two sequences are woven together: read every second number.',
  'fibonacci-like': 'Hint: each number comes from the two before it.',
};

/** One hint per varying rule part (never the answer), then one that greys out two wrong options. */
function iqHints(board, solution) {
  const spec = solution.rule_spec;
  const hints = [];
  if (board.type === 'matrix') {
    for (const attr of ATTRS) {
      const word = ATTR_WORDS[attr];
      const text = {
        row: `Hint: each row keeps the same ${word}.`,
        col: `Hint: each column keeps the same ${word}.`,
        diag: `Hint: the ${word} changes along the diagonals.`,
        rowcycle: `Hint: along each row the ${word} cycles through all three, starting from a different one each row.`,
      }[spec[attr]];
      if (text) hints.push({ text, reveals: { rule_part: attr } });
    }
  } else {
    hints.push({ text: SEQUENCE_KIND_HINT[spec.kind], reveals: { rule_part: 'kind' } });
    if (spec.kind === 'interleaved') hints.push({ text: 'Hint: the odd places (1st, 3rd, 5th) follow one rule; the even places (2nd, 4th) another.', reveals: { rule_part: 'steps' } });
  }
  const wrong = range(board.options.length).filter((i) => i !== solution.answer).slice(0, 2);
  hints.push({ text: "Hint: two of the options can't be right. I've greyed them out.", reveals: { eliminate: wrong } });
  return hints;
}

/** Nudges from what's on the board, never a rule or the answer. */
function iqTips(board) {
  if (board.type === 'matrix') {
    const varying = ATTRS.filter((attr) => new Set(board.cells.slice(0, 8).map((p) => p[attr])).size > 1);
    const names = varying.map((attr) => (attr === 'color' ? 'colour' : attr));
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || 'nothing';
    return [
      'Read across one row first: what stays the same, and what changes?',
      varying.length === 1 ? `Only one thing changes across the grid: ${list}. Follow it.` : `${numberWord(varying.length).replace(/^./, (ch) => ch.toUpperCase())} things change across the grid: ${list}. Take them one at a time.`,
      'The missing piece is in the last row and the last column, so both of their rules apply to it.',
    ];
  }
  const given = board.items.slice(0, -1);
  const gaps = range(given.length - 1).map((i) => given[i + 1] - given[i]);
  const shape = gaps.every((g) => g > 0) ? 'The numbers keep climbing: how fast?' : gaps.every((g) => g < 0) ? 'The numbers keep falling: how fast?' : 'The numbers go up and down: look for a pattern in the swings.';
  return ['Write down the gaps between the numbers first.', shape, 'Check whether the gaps stay the same, grow, or take turns.'];
}

function measureIq(puzzle) {
  const spec = puzzle?.solution?.rule_spec;
  const board = puzzle?.board;
  if (!isObject(spec) || !isObject(board)) return null;
  if (board.type === 'sequence') return SEQUENCE_LEVEL[spec.kind] ?? null;
  if (board.type !== 'matrix') return null;
  const rules = ATTRS.map((attr) => spec[attr]);
  const vary = rules.filter((r) => r !== 'const').length;
  const diag = rules.filter((r) => r === 'diag').length;
  const cycle = rules.filter((r) => r === 'rowcycle').length;
  const fillVaries = spec.fill !== 'const';
  if (cycle >= 1) {
    if (vary >= 4) return diag >= 2 ? 10 : 9;
    return diag >= 1 ? 8 : 7;
  }
  if (diag >= 2) return 6;
  if (diag === 1) return fillVaries ? 5 : 4;
  if (vary >= 3) return 3;
  if (vary === 2) return fillVaries ? 3 : 2;
  return 1;
}

// ==== the public engine ===================================================================

const MAKERS = { 'mini-grid': makeMiniGrid, nonogram: makeNonogram, 'iq-patterns': makeIq };
const TIPS = { 'mini-grid': gridTips, nonogram: nonogramTips, 'iq-patterns': iqTips };
const MEASURES = { 'mini-grid': measureMiniGrid, nonogram: measureNonogram, 'iq-patterns': measureIq };
const PLURALS = { 'mini-grid': 'mini grids', nonogram: 'nonograms', 'iq-patterns': 'IQ puzzles' };

function checkArgs(format, difficulty) {
  if (!FORMATS.includes(format)) throw new TypeError(`format must be one of ${FORMATS.join(', ')} (got ${show(format)})`);
  if (!isInt(difficulty, 1, 10)) throw new TypeError(`difficulty must be a whole number from 1 to 10 (got ${show(difficulty)})`);
}

/**
 * Counts a board's solutions up to `limit` (default 2, so count is 0, 1 or 2).
 * mini-grid: solutions are grids; nonogram: { cells }; iq-patterns: the option indexes that fit
 * `ruleSpec` (required for that format). `exhausted` is true when the search budget ran out,
 * in which case the count is only what was found so far.
 */
export function solve(format, board, { limit = 2, ruleSpec, budget } = {}) {
  const shape = solveShapeIssue(format, board, ruleSpec);
  if (shape) throw new TypeError(shape);
  switch (format) {
    case 'mini-grid':
      return gridSolve(board.size, board.box, board.givens, { limit, ...(budget ? { budget } : {}) });
    case 'nonogram':
      return nonogramSolve(board, { limit, ...(budget ? { budget } : {}) });
    case 'iq-patterns':
      return iqSolve(board, ruleSpec, { limit });
    default:
      throw new TypeError(`format must be one of ${FORMATS.join(', ')} (got ${show(format)})`);
  }
}

/**
 * Why solve() can't take a board as it is, or null. A raw call never allocates a 1e9 grid or
 * overflows the 31-bit line masks: sizes are the contract's before any solving starts.
 */
function solveShapeIssue(format, board, ruleSpec) {
  if (!isObject(board)) return 'board must be an object';
  if (format === 'mini-grid') {
    const { size, box, givens } = board;
    if (!(size === 4 || size === 6)) return 'board.size must be 4 or 6';
    if (!Array.isArray(box) || box.length !== 2 || !box.every((v) => isInt(v, 1, size)) || box[0] * box[1] !== size) return 'board.box must be [2, 2] for a 4×4 grid or [2, 3] for a 6×6 grid';
    const row = (r) => Array.isArray(r) && r.length === size && r.every((v) => isInt(v, 0, size));
    if (!Array.isArray(givens) || givens.length !== size || !givens.every(row)) return `board.givens must be ${size} rows of ${size} whole numbers from 0 to ${size}`;
  } else if (format === 'nonogram') {
    const { rows, cols, row_clues: rc, col_clues: cc } = board;
    if (!isInt(rows, 5, 10) || !isInt(cols, 5, 10)) return 'board.rows and board.cols must be whole numbers from 5 to 10';
    const clues = (list, n, len) => Array.isArray(list) && list.length === n && list.every((c) => Array.isArray(c) && c.length >= 1 && c.length <= len && c.every((v) => isInt(v, 0, len)));
    if (!clues(rc, rows, cols) || !clues(cc, cols, rows)) return 'board.row_clues and board.col_clues must be one clue list per line, each fitting the grid';
  } else if (format === 'iq-patterns') {
    if (!isObject(ruleSpec)) return 'ruleSpec must be an object for iq-patterns';
    if (!Array.isArray(board.options) || board.options.length > 12) return 'board.options must be a list of at most 12 options';
  }
  return null;
}

/** The hints for a checked board and its solution, from the solver's steps: never the whole answer, at least 1. */
export function hintsFor(format, board, solution) {
  switch (format) {
    case 'mini-grid':
      return gridHints(board, solution);
    case 'nonogram':
      return nonogramHints(board);
    case 'iq-patterns':
      return iqHints(board, solution);
    default:
      throw new TypeError(`format must be one of ${FORMATS.join(', ')} (got ${show(format)})`);
  }
}

/** The difficulty the engine reads off a puzzle's own measures (givens, size and passes, rule depth), or null. */
export function measureDifficulty(format, puzzle) {
  const measure = MEASURES[format];
  if (!measure) return null;
  try {
    return measure(puzzle);
  } catch {
    return null;
  }
}

/**
 * One checked puzzle in the contract's shape.
 * @returns {{ puzzle: object, kind: string, time_limit_s: number, title: string }}
 */
export function makePuzzle(format, { difficulty = 5, seed = 1, id = 'p1' } = {}) {
  checkArgs(format, difficulty);
  const random = createRandom(seed);
  const made = MAKERS[format](difficulty, random);
  const hints = hintsFor(format, made.board, made.solution);
  return {
    puzzle: { id, format, rules: made.rules, board: made.board, solution: made.solution, solutions_found: 1, hints },
    kind: made.kind,
    time_limit_s: made.time_limit_s,
    title: made.title,
  };
}

/**
 * A complete day file: one puzzle, or three of the same format (ids p1 to p3, each from its own
 * sub-seed) when `long`. The seed defaults to defaultSeed(date, format, difficulty).
 */
export function makeDay({ format, difficulty = 5, date, long = false, seed } = {}) {
  checkArgs(format, difficulty);
  if (!isCalendarDate(date)) throw new TypeError(`date must be a calendar day like 2026-12-02 (got ${show(date)})`);
  const daySeed = seed === undefined ? defaultSeed(date, format, difficulty) : seed;
  if (!isInt(daySeed, 0)) throw new TypeError(`seed must be a whole number (got ${show(seed)})`);
  const count = long ? 3 : 1;
  const made = range(count).map((i) => makePuzzle(format, { difficulty, seed: long ? hash32(`${daySeed}|p${i + 1}`) : daySeed, id: `p${i + 1}` }));
  const weekday = weekdayOf(date);
  const timeLimit = long ? LONG_TIME_LIMIT_S : made[0].time_limit_s;
  const minutes = Math.round(timeLimit / 60);
  const tips = TIPS[format](made[0].puzzle.board).slice(0, 3);
  if (long) tips.push(`Three puzzles in a row: pace yourself, about ${numberWord(Math.round(minutes / 3))} minutes each.`);
  const nudge = long
    ? `${weekday === 'fri' ? "Friday's Tower is ready" : 'The long game is ready'}: three ${PLURALS[format]}, about ${minutes} minutes.`
    : `Today's game is ready: ${made[0].kind}, about ${minutes} minutes.`;
  return {
    desk: 'games',
    date,
    weekday,
    long: Boolean(long),
    kind: made[0].kind,
    title: long ? `Tower run: three ${PLURALS[format]}` : made[0].title,
    difficulty,
    time_limit_s: timeLimit,
    note: '',
    seed: daySeed,
    puzzles: made.map((m) => m.puzzle),
    wila: { nudge, teammate_tips: tips, race_pace_s: Math.round(timeLimit * 0.7) },
  };
}

// ==== checks ==============================================================================

const inRange = (where, value, lo, hi, what = 'a whole number') => (isInt(value, lo, hi) ? null : `${where}: must be ${what} from ${lo} to ${hi} (got ${show(value)})`);
const textCheck = (where, value, max) => {
  if (typeof value !== 'string') return `${where}: must be text`;
  if (isBlank(value)) return `${where}: must not be empty or only spaces (got ${show(value)})`;
  if ([...value].length > max) return `${where}: must be at most ${max} characters (it has ${[...value].length})`;
  return null;
};
const cellWord = (cell) => `row ${cell.row}, col ${cell.col}`;

function solverVerdict(where, result) {
  if (result.exhausted) return `${where}.board: the solver couldn't finish counting its solutions (too many branches); make the puzzle easier`;
  if (result.count === 0) return `${where}.board: has no solution`;
  if (result.count > 1) return `${where}.board: has more than one solution (needs exactly 1)`;
  return null;
}

function checkMiniGrid(puzzle, where, errors) {
  const { board, solution, hints } = puzzle;
  const size = board.size;
  if (!GRID_BOX[size]) {
    errors.push(`${where}.board.size: must be 4 or 6 (got ${show(size)})`);
    return;
  }
  const box = GRID_BOX[size];
  if (!Array.isArray(board.box) || board.box.length !== 2 || board.box[0] !== box[0] || board.box[1] !== box[1]) errors.push(`${where}.board.box: must be [${box.join(', ')}] for a ${size}×${size} grid (got ${show(board.box)})`);
  const isRows = (list, lo, name) => {
    if (!Array.isArray(list) || list.length !== size) {
      errors.push(`${where}.${name}: must be ${size} rows of ${size} numbers`);
      return false;
    }
    let fine = true;
    list.forEach((row, r) => {
      if (!Array.isArray(row) || row.length !== size || !row.every((v) => isInt(v, lo, size))) {
        errors.push(`${where}.${name}[${r}]: must be ${size} whole numbers from ${lo} to ${size} (got ${show(row)})`);
        fine = false;
      }
    });
    return fine;
  };
  const givensOk = isRows(board.givens, 0, 'board.givens');
  const gridOk = isRows(solution.grid, 1, 'solution.grid');
  if (!givensOk || !gridOk) return;
  const grid = solution.grid;
  const units = gridUnits(size, box);
  let valid = true;
  for (const unit of units) {
    const seen = new Set();
    for (const [r, c] of unit.cells) {
      if (seen.has(grid[r][c])) {
        errors.push(`${where}.solution.grid: ${unit.name === 'its box' ? `box ${boxOf(size, box, r, c) + 1}` : unit.name} repeats ${grid[r][c]}`);
        valid = false;
        break;
      }
      seen.add(grid[r][c]);
    }
  }
  const givens = board.givens;
  let agrees = true;
  givens.forEach((row, r) => row.forEach((v, c) => {
    if (v && grid[r][c] !== v) {
      errors.push(`${where}.solution.grid[${r}][${c}]: must be ${v}, the given there (got ${grid[r][c]})`);
      agrees = false;
    }
  }));
  if (!valid || !agrees) return;
  const verdict = solverVerdict(where, gridSolve(size, box, givens));
  if (verdict) errors.push(verdict);
  const empty = givens.flat().filter((v) => !v).length;
  const seen = new Set();
  hints.forEach((hint, i) => {
    const at = `${where}.hints[${i}].reveals`;
    const rv = hint.reveals;
    if (!isObject(rv) || !isInt(rv.row, 0, size - 1) || !isInt(rv.col, 0, size - 1) || !isInt(rv.value, 1, size)) {
      errors.push(`${at}: must be { row, col, value } with row and col from 0 to ${size - 1} and value from 1 to ${size} (got ${show(rv)})`);
      return;
    }
    if (givens[rv.row][rv.col]) errors.push(`${at}: ${cellWord(rv)} is a given, so a hint can't reveal it`);
    else if (rv.value !== grid[rv.row][rv.col]) errors.push(`${at}.value: must be ${grid[rv.row][rv.col]}, the solution at ${cellWord(rv)} (got ${rv.value})`);
    const key = `${rv.row},${rv.col}`;
    if (seen.has(key)) errors.push(`${at}: repeats the cell of an earlier hint (${cellWord(rv)})`);
    seen.add(key);
  });
  if (seen.size >= empty) errors.push(`${where}.hints: reveal every empty cell, which is the whole answer`);
}

function checkNonogram(puzzle, where, errors) {
  const { board, solution, hints } = puzzle;
  const { rows, cols } = board;
  const sizeError = [inRange(`${where}.board.rows`, rows, NONO_MIN, NONO_MAX), inRange(`${where}.board.cols`, cols, NONO_MIN, NONO_MAX)].filter(Boolean);
  if (sizeError.length) {
    errors.push(...sizeError);
    return;
  }
  const clueLists = (list, count, n, name) => {
    if (!Array.isArray(list) || list.length !== count) {
      errors.push(`${where}.${name}: must be a list of ${count} clues (one per ${name === 'board.row_clues' ? 'row' : 'column'})`);
      return false;
    }
    let fine = true;
    list.forEach((clue, i) => {
      if (!isClue(clue, n)) {
        errors.push(`${where}.${name}[${i}]: must be [0] or runs of 1 or more that fit in ${n} cells with a gap between them (got ${show(clue)})`);
        fine = false;
      }
    });
    return fine;
  };
  const rowsOk = clueLists(board.row_clues, rows, cols, 'board.row_clues');
  const colsOk = clueLists(board.col_clues, cols, rows, 'board.col_clues');
  const cells = solution.cells;
  let cellsOk = true;
  if (!Array.isArray(cells) || cells.length !== rows) {
    errors.push(`${where}.solution.cells: must be ${rows} lines of ${cols} characters, # filled and . empty`);
    cellsOk = false;
  } else {
    cells.forEach((line, r) => {
      if (typeof line !== 'string' || line.length !== cols || !/^[#.]*$/.test(line)) {
        errors.push(`${where}.solution.cells[${r}]: must be ${cols} characters, # filled and . empty (got ${show(line)})`);
        cellsOk = false;
      }
    });
  }
  if (!rowsOk || !colsOk || !cellsOk) return;
  let match = true;
  cells.forEach((line, r) => {
    const runs = runsOfText(line);
    if (!sameClue(runs, board.row_clues[r])) {
      errors.push(`${where}.board.row_clues[${r}]: must be the runs of solution.cells[${r}], [${runs.join(', ')}] (got [${board.row_clues[r].join(', ')}])`);
      match = false;
    }
  });
  range(cols).forEach((c) => {
    const runs = runsOfText(cells.map((line) => line[c]).join(''));
    if (!sameClue(runs, board.col_clues[c])) {
      errors.push(`${where}.board.col_clues[${c}]: must be the runs of column ${c} of solution.cells, [${runs.join(', ')}] (got [${board.col_clues[c].join(', ')}])`);
      match = false;
    }
  });
  if (!match) return;
  const verdict = solverVerdict(where, nonogramSolve(board));
  if (verdict) errors.push(verdict);
  const seen = new Set();
  hints.forEach((hint, i) => {
    const at = `${where}.hints[${i}].reveals`;
    const rv = hint.reveals;
    if (!isObject(rv) || !isInt(rv.row, 0, rows - 1) || !isInt(rv.col, 0, cols - 1) || typeof rv.filled !== 'boolean') {
      errors.push(`${at}: must be { row, col, filled } with row from 0 to ${rows - 1}, col from 0 to ${cols - 1} and filled true or false (got ${show(rv)})`);
      return;
    }
    const filled = cells[rv.row][rv.col] === '#';
    if (rv.filled !== filled) errors.push(`${at}.filled: must be ${filled}, as in the solution at ${cellWord(rv)} (got ${rv.filled})`);
    const key = `${rv.row},${rv.col}`;
    if (seen.has(key)) errors.push(`${at}: repeats the cell of an earlier hint (${cellWord(rv)})`);
    seen.add(key);
  });
  if (seen.size >= rows * cols) errors.push(`${where}.hints: reveal every cell, which is the whole answer`);
}

function checkIq(puzzle, where, errors) {
  const { board, solution, hints } = puzzle;
  const type = board.type;
  if (type !== 'matrix' && type !== 'sequence') {
    errors.push(`${where}.board.type: must be "matrix" or "sequence" (got ${show(type)})`);
    return;
  }
  let fine = true;
  const fail = (line) => {
    errors.push(line);
    fine = false;
  };
  if (!Array.isArray(board.options) || board.options.length !== IQ_OPTIONS) fail(`${where}.board.options: must be a list of ${IQ_OPTIONS} options`);
  else board.options.forEach((option, i) => {
    if (type === 'matrix' ? !isPiece(option) : !isSeqNumber(option)) fail(`${where}.board.options[${i}]: must be ${type === 'matrix' ? 'a piece with shape, count, color and fill' : `a whole number from ${SEQ_MIN} to ${SEQ_MAX}`} (got ${show(option)})`);
  });
  if (type === 'matrix') {
    if (!Array.isArray(board.cells) || board.cells.length !== 9) fail(`${where}.board.cells: must be 9 cells, row by row, the last one null`);
    else {
      board.cells.forEach((cell, i) => {
        if (i < 8 && !isPiece(cell)) fail(`${where}.board.cells[${i}]: must be a piece with shape (circle, square, triangle), count (1 to 3), color (teal, rosy, moss) and fill (solid, outline) (got ${show(cell)})`);
      });
      if (board.cells[8] !== null) fail(`${where}.board.cells[8]: must be null, the missing piece (got ${show(board.cells[8])})`);
    }
  } else if (!Array.isArray(board.items) || board.items.length < 5 || board.items.length > 7) fail(`${where}.board.items: must be 5 to 7 numbers with the last one null`);
  else {
    board.items.forEach((item, i) => {
      if (i < board.items.length - 1 && !isSeqNumber(item)) fail(`${where}.board.items[${i}]: must be a whole number from ${SEQ_MIN} to ${SEQ_MAX} (got ${show(item)})`);
    });
    if (board.items.at(-1) !== null) fail(`${where}.board.items[${board.items.length - 1}]: must be null, the missing number (got ${show(board.items.at(-1))})`);
  }
  const rule = textCheck(`${where}.solution.rule`, solution.rule, 300);
  if (rule) fail(rule);
  const spec = solution.rule_spec;
  if (!isObject(spec)) fail(`${where}.solution.rule_spec: must be an object`);
  else if (type === 'matrix') {
    for (const attr of ATTRS) if (!RULE_NAMES.includes(spec[attr])) fail(`${where}.solution.rule_spec.${attr}: must be one of ${RULE_NAMES.map((r) => show(r)).join(', ')} (got ${show(spec[attr])})`);
    if (spec.fill === 'rowcycle') fail(`${where}.solution.rule_spec.fill: can't cycle through three values (fill has two)`);
  } else if (!SEQUENCE_KINDS.includes(spec.kind)) fail(`${where}.solution.rule_spec.kind: must be one of ${SEQUENCE_KINDS.map((k) => show(k)).join(', ')} (got ${show(spec.kind)})`);
  if (!isInt(solution.answer, 0, IQ_OPTIONS - 1)) fail(`${where}.solution.answer: must be an option index from 0 to ${IQ_OPTIONS - 1} (got ${show(solution.answer)})`);
  if (!fine) return;
  const fits = iqSolve(board, spec, { limit: IQ_OPTIONS });
  if (fits.count === 0) errors.push(`${where}.board: no option fits the rule (the given ${type === 'matrix' ? 'pieces' : 'numbers'} must follow it too)`);
  else if (fits.count > 1) errors.push(`${where}.board: more than one option fits the rule (options ${fits.solutions.join(', ')}); needs exactly 1`);
  else if (fits.solutions[0] !== solution.answer) errors.push(`${where}.solution.answer: must be ${fits.solutions[0]}, the one option that fits the rule (got ${solution.answer})`);
  const eliminated = new Set();
  hints.forEach((hint, i) => {
    const at = `${where}.hints[${i}].reveals`;
    const rv = hint.reveals;
    if (!isObject(rv)) {
      errors.push(`${at}: must be { rule_part } or { eliminate } (got ${show(rv)})`);
      return;
    }
    if ('rule_part' in rv) {
      if (type === 'matrix' ? !ATTRS.includes(rv.rule_part) : typeof rv.rule_part !== 'string' || !(rv.rule_part in spec)) errors.push(`${at}.rule_part: must name a part of the rule (${type === 'matrix' ? ATTRS.join(', ') : Object.keys(spec).join(', ')}) (got ${show(rv.rule_part)})`);
      else if (type === 'matrix' && spec[rv.rule_part] === 'const') errors.push(`${at}.rule_part: ${show(rv.rule_part)} doesn't vary in this puzzle`);
    } else if ('eliminate' in rv) {
      if (!Array.isArray(rv.eliminate) || rv.eliminate.length < 1 || rv.eliminate.length > IQ_OPTIONS - 2 || !rv.eliminate.every((v) => isInt(v, 0, IQ_OPTIONS - 1)) || new Set(rv.eliminate).size !== rv.eliminate.length) {
        errors.push(`${at}.eliminate: must list 1 to ${IQ_OPTIONS - 2} different option indexes from 0 to ${IQ_OPTIONS - 1} (got ${show(rv.eliminate)})`);
        return;
      }
      if (rv.eliminate.includes(solution.answer)) errors.push(`${at}.eliminate: greys out option ${solution.answer}, the answer`);
      for (const v of rv.eliminate) eliminated.add(v);
    } else errors.push(`${at}: must be { rule_part } or { eliminate } (got ${show(rv)})`);
  });
  if (eliminated.size >= IQ_OPTIONS - 1) errors.push(`${where}.hints: grey out every wrong option, which names the answer`);
}

const CHECKERS = { 'mini-grid': checkMiniGrid, nonogram: checkNonogram, 'iq-patterns': checkIq };

/**
 * The engine's check of one puzzle: its shape for the format (sizes, values, clues equal the
 * runs, the solution really solves the board and agrees with the givens), the solver re-run
 * (exactly one solution, `solutions_found` is never trusted), and every hint (consistent with
 * the solution, never a given, never the whole answer). Safe on any input.
 * @returns {{ ok: true } | { ok: false, errors: string[] }} errors are plain lines starting with `where`
 */
export function checkPuzzle(puzzle, where = 'puzzle') {
  const errors = [];
  try {
    if (!isObject(puzzle)) return { ok: false, errors: [`${where}: must be an object`] };
    if (typeof puzzle.id !== 'string' || !ID_PATTERN.test(puzzle.id)) errors.push(`${where}.id: must be 1 to 40 letters, digits, _ or - (got ${show(puzzle.id)})`);
    const rules = textCheck(`${where}.rules`, puzzle.rules, 300);
    if (rules) errors.push(rules);
    if (puzzle.solutions_found !== 1) errors.push(`${where}.solutions_found: must be 1 (got ${show(puzzle.solutions_found)})`);
    let hintsOk = true;
    if (!Array.isArray(puzzle.hints) || puzzle.hints.length < 1 || puzzle.hints.length > MAX_HINTS) {
      errors.push(`${where}.hints: must be a list of 1 to ${MAX_HINTS} hints${Array.isArray(puzzle.hints) ? ` (has ${puzzle.hints.length})` : ''}`);
      hintsOk = false;
    } else {
      puzzle.hints.forEach((hint, i) => {
        if (!isObject(hint)) {
          errors.push(`${where}.hints[${i}]: must be an object with text and reveals`);
          hintsOk = false;
          return;
        }
        const text = textCheck(`${where}.hints[${i}].text`, hint.text, 200);
        if (text) errors.push(text);
        if (!isObject(hint.reveals)) {
          errors.push(`${where}.hints[${i}].reveals: must be an object`);
          hintsOk = false;
        }
      });
    }
    if (!FORMATS.includes(puzzle.format)) errors.push(`${where}.format: must be one of ${FORMATS.map((f) => show(f)).join(', ')} (got ${show(puzzle.format)})`);
    else if (!isObject(puzzle.board)) errors.push(`${where}.board: must be an object`);
    else if (!isObject(puzzle.solution)) errors.push(`${where}.solution: must be an object`);
    else CHECKERS[puzzle.format]({ ...puzzle, hints: hintsOk ? puzzle.hints : [] }, where, errors);
  } catch (err) {
    errors.push(`${where}: couldn't be checked (${plain(err?.message ?? err)})`);
  }
  return errors.length ? { ok: false, errors: errors.slice(0, MAX_ERRORS) } : { ok: true };
}

/**
 * The engine's check of a whole day file: desk, a real date with its weekday, long (three
 * puzzles) or not (one), kind, title, difficulty, time limit, unique ids, every puzzle via
 * checkPuzzle, and Wila's lines with a race pace within the time limit. G-2's validator adds the
 * JSON schema on top. Safe on any input.
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function checkDay(day) {
  const errors = [];
  try {
    if (!isObject(day)) return { ok: false, errors: ['games: must be an object'] };
    if (day.desk !== 'games') errors.push(`desk: must be "games" (got ${show(day.desk)})`);
    if (!isCalendarDate(day.date)) errors.push(`date: must be a calendar day like 2026-12-02 (got ${show(day.date)})`);
    else if (day.weekday !== weekdayOf(day.date)) errors.push(`weekday: must be ${show(weekdayOf(day.date))}, the weekday of ${day.date} (got ${show(day.weekday)})`);
    if (typeof day.long !== 'boolean') errors.push(`long: must be true or false (got ${show(day.long)})`);
    if (!KINDS.includes(day.kind)) errors.push(`kind: must be one of ${KINDS.map((k) => show(k)).join(', ')} (got ${show(day.kind)})`);
    const title = textCheck('title', day.title, 80);
    if (title) errors.push(title);
    const difficulty = inRange('difficulty', day.difficulty, 1, 10);
    if (difficulty) errors.push(difficulty);
    const timeLimit = inRange('time_limit_s', day.time_limit_s, 60, 3600);
    if (timeLimit) errors.push(timeLimit);
    if (day.note !== undefined && (typeof day.note !== 'string' || [...day.note].length > 300)) errors.push(`note: must be text of at most 300 characters (got ${show(day.note)})`);
    if (day.seed !== undefined && !isInt(day.seed, 0)) errors.push(`seed: must be a whole number (got ${show(day.seed)})`);
    if (!Array.isArray(day.puzzles)) errors.push('puzzles: must be a list');
    else if (day.puzzles.length > 50) errors.push(`puzzles: far too long (${day.puzzles.length} puzzles); 1, or 3 for a long game, so nothing else was checked`);
    else {
      const want = day.long === true ? 3 : 1;
      if (typeof day.long === 'boolean' && day.puzzles.length !== want) errors.push(`puzzles: must have ${want} ${want === 1 ? 'puzzle' : 'puzzles'} when long is ${day.long} (has ${day.puzzles.length})`);
      const ids = new Map();
      day.puzzles.forEach((puzzle, i) => {
        const where = `puzzles[${i}]`;
        const result = checkPuzzle(puzzle, where);
        if (!result.ok) errors.push(...result.errors);
        const id = isObject(puzzle) ? puzzle.id : undefined;
        if (typeof id !== 'string') return;
        if (ids.has(id)) errors.push(`${where}.id: duplicate id ${show(id)} (also used by puzzles[${ids.get(id)}])`);
        else ids.set(id, i);
      });
    }
    if (!isObject(day.wila)) errors.push('wila: must be an object with nudge, teammate_tips and race_pace_s');
    else {
      const { nudge, teammate_tips: tips, race_pace_s: pace } = day.wila;
      if (typeof nudge !== 'string' || [...nudge].length > 200) errors.push(`wila.nudge: must be text of at most 200 characters (got ${show(nudge)})`);
      if (!Array.isArray(tips) || tips.length > 6) errors.push(`wila.teammate_tips: must be a list of at most 6 lines${Array.isArray(tips) ? ` (has ${tips.length})` : ''}`);
      else tips.forEach((tip, i) => {
        if (typeof tip !== 'string' || [...tip].length > 200) errors.push(`wila.teammate_tips[${i}]: must be text of at most 200 characters (got ${show(tip)})`);
      });
      const paceError = inRange('wila.race_pace_s', pace, 30, 3600);
      if (paceError) errors.push(paceError);
      else if (isInt(day.time_limit_s) && pace > day.time_limit_s) errors.push(`wila.race_pace_s: must be at most time_limit_s, ${day.time_limit_s} (got ${pace})`);
    }
  } catch (err) {
    errors.push(`games: couldn't be checked (${plain(err?.message ?? err)})`);
  }
  return { ok: errors.length === 0, errors: errors.slice(0, MAX_ERRORS) };
}
