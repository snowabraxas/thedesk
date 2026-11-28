// One round of a day's game, as pure logic: no DOM, no timers, no network. The page's clock drives
// it (every function that needs the time takes `now`, in ms), so the tests can play a whole round
// in Node and the window can keep counting real time while the tab is hidden.
//
// A round moves: playing → done (every puzzle solved) | stuck (time ran out, or she gave up) →
// revealed (she asked to see the answer). resultOf() turns any state that isn't playing into the
// history line progress.json keeps (docs/notes/sprint-3-games-build.md), and rewardText() says what
// that line earns, by the same XP rules as server/games-progress.js.
//
// Everything in the day file (titles, rules, hints, Wila's tips) is untrusted text: it is passed
// through as strings for window-html.js to escape, and never used to build markup here.

export const MODES = ['solo', 'team', 'race'];
export const MODE_LABEL = { solo: 'Solo', team: 'With Wila', race: 'Race Wila' };
export const SLOTS = ['day', 'long'];
export const FORMATS = ['mini-grid', 'nonogram', 'iq-patterns'];
export const RESULTS = ['clean', 'assisted', 'revealed', 'timed-out', 'gave-up'];
/** XP per round, as the server counts it: solved × 40 clean, solved × 20 otherwise, 5 for showing up. */
export const XP = { clean: 40, solved: 20, showedUp: 5 };
/** The timer turns rosy at and under this many seconds left. */
export const LOW_SECS = 60;
/** A time limit outside the contract's range falls back to this (seconds). */
export const DEFAULT_LIMIT_S = 480;
export const NO_HINT_MSG = 'No hints left for this one: you have everything you need.';
/** A hint that would fill the last square is refused: it would hand over the whole answer. */
export const LAST_CELL_MSG = 'That’s the last square: it’s yours to find.';
export const OPTION_LETTERS = 'ABCDEFGHIJKL';
export const SHAPES = ['circle', 'square', 'triangle'];
export const COLORS = ['teal', 'rosy', 'moss'];
export const FILLS = ['solid', 'outline'];

// What one puzzle of each format is called, in the title and the messages.
const UNIT = { 'mini-grid': 'grid', nonogram: 'picture', 'iq-patterns': 'puzzle' };
const WEEKDAY_NAME = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

/* ================= small helpers ================= */

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v : '');
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const pad2 = (n) => String(n).padStart(2, '0');

/** "08:00" for the timer pill. */
export function clockText(secs) {
  const s = Math.max(0, Math.floor(Number.isFinite(secs) ? secs : 0));
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}
/** "8:00": the same without the leading zero, for a sentence. */
export const shortClock = (secs) => clockText(secs).replace(/^0/, '');

/** The weekday of a YYYY-MM-DD, "mon" to "sun" (null when it isn't a date). */
export function weekdayOf(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(date));
  if (!m) return null;
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()];
}

/** Current puzzle and its play state. */
const cur = (state) => ({ puzzle: list(state.day?.puzzles)[state.index] || {}, ps: state.puzzles[state.index] });
const formatOf = (puzzle) => (FORMATS.includes(puzzle?.format) ? puzzle.format : null);
const unitOf = (state) => UNIT[formatOf(list(state.day?.puzzles)[0])] || 'puzzle';
const isLong = (state) => state.puzzles.length > 1;
/** "the answer", or "the picture" for a nonogram, in the stuck messages. */
const answerWord = (state) => (formatOf(cur(state).puzzle) === 'nonogram' ? 'picture' : 'answer');

/** Rows and columns of a grid puzzle. */
export function dims(puzzle) {
  const b = puzzle?.board || {};
  if (puzzle?.format === 'mini-grid') return { rows: b.size, cols: b.size };
  if (puzzle?.format === 'nonogram') return { rows: b.rows, cols: b.cols };
  return { rows: 0, cols: 0 };
}

// The solution, flat and row-major: numbers for a mini grid, booleans (filled) for a nonogram.
function flatSolution(puzzle) {
  const { rows, cols } = dims(puzzle);
  if (puzzle.format === 'mini-grid') {
    const grid = list(puzzle.solution?.grid);
    return Array.from({ length: rows * cols }, (_, i) => list(grid[Math.floor(i / cols)])[i % cols] ?? 0);
  }
  const cells = list(puzzle.solution?.cells);
  return Array.from({ length: rows * cols }, (_, i) => str(cells[Math.floor(i / cols)])[i % cols] === '#');
}

/** A piece of an IQ matrix in words: "3 rosy triangles", "1 outline teal circle". */
export function pieceText(p) {
  if (!isObj(p)) return 'nothing';
  const count = isInt(p.count, 1, 3) ? p.count : 1;
  const shape = SHAPES.includes(p.shape) ? p.shape : 'shape';
  const color = COLORS.includes(p.color) ? p.color : '';
  const fill = p.fill === 'outline' ? 'outline ' : '';
  return `${count} ${fill}${color ? `${color} ` : ''}${shape}${count > 1 ? 's' : ''}`;
}
/** An answer option in words: the piece, or the number of a sequence. */
export function optionText(puzzle, i) {
  const o = list(puzzle?.board?.options)[i];
  if (puzzle?.board?.type === 'sequence') return Number.isFinite(o) ? String(o) : '?';
  return pieceText(o);
}
/** "D: 3 rosy triangles" */
const optionWords = (puzzle, i) => `${OPTION_LETTERS[i] || i + 1}: ${optionText(puzzle, i)}`;

/* ================= the round ================= */

function freshPuzzle(puzzle) {
  const format = formatOf(puzzle);
  const { rows, cols } = dims(puzzle);
  const n = format === 'iq-patterns' ? 0 : rows * cols;
  let cells = Array(n).fill(0);
  let given = Array(n).fill(false);
  if (format === 'mini-grid') {
    cells = flatSolution(puzzle).map((_, i) => {
      const v = list(list(puzzle.board.givens)[Math.floor(i / cols)])[i % cols];
      return isInt(v, 1, rows) ? v : 0;
    });
    given = cells.map((v) => v > 0);
  }
  return {
    format,
    cells, // mini grid: 0 empty or 1..size; nonogram: 0 blank, 1 filled, 2 marked empty
    given,
    wrong: Array(n).fill(false), // marked by the last check, cleared when the cell changes
    pick: -1, // IQ: the chosen option
    out: Array(list(puzzle?.board?.options).length).fill(false), // IQ: greyed-out options
    hintNext: 0, // the next hint in the puzzle's list to try
    hintsUsed: 0,
    hintTexts: [],
    misses: 0, // checks that found something wrong, or wrong picks
    solved: false,
  };
}

/**
 * A new round of `day` (a day file from GET /api/games/today, or a bank file).
 * @param {object} day
 * @param {{ mode?: 'solo'|'team'|'race', round?: number, now?: number, slot?: 'day'|'long' }} [options]
 */
export function startRound(day, { mode = 'solo', round = 1, now = Date.now(), slot = 'day' } = {}) {
  const safeDay = isObj(day) ? day : {};
  const limit = isInt(safeDay.time_limit_s, 60, 3600) ? safeDay.time_limit_s : DEFAULT_LIMIT_S;
  return {
    day: safeDay,
    slot: SLOTS.includes(slot) ? slot : 'day',
    mode: MODES.includes(mode) ? mode : 'solo',
    round: isInt(round, 1, 999) ? round : 1,
    startedAt: now,
    endedAt: null, // when the round left 'playing' (its clock stops there)
    endMode: null, // the mode at that moment: a mode change after the end doesn't change the line
    limit,
    elapsed: 0,
    left: limit,
    status: 'playing', // playing | stuck | done | revealed
    stuckBy: null, // 'timed-out' | 'gave-up' while stuck
    index: 0, // the current puzzle (0 to 2 in a long game)
    puzzles: list(safeDay.puzzles).map(freshPuzzle),
    hints: 0,
    misses: 0,
    msg: '',
    tipIndex: 0,
  };
}

const elapsedMs = (state, now) => Math.max(0, (state.status === 'playing' ? now : state.endedAt ?? now) - state.startedAt);

function end(state, status, at, stuckBy = null) {
  if (state.endedAt === null) state.endedAt = at;
  if (state.endMode === null) state.endMode = state.mode;
  state.status = status;
  state.stuckBy = stuckBy;
  state.elapsed = Math.floor(elapsedMs(state, at) / 1000);
  state.left = Math.max(0, state.limit - state.elapsed);
}

/** Moves the clock to `now`: time left, and 'stuck' (timed out) once the limit has passed. */
export function tick(state, now) {
  const ms = elapsedMs(state, now);
  if (state.status === 'playing' && ms >= state.limit * 1000) {
    end(state, 'stuck', state.startedAt + state.limit * 1000, 'timed-out');
    state.msg = `Time’s up. Want to see the ${answerWord(state)}, or have another go?`;
    return state;
  }
  state.elapsed = Math.floor(ms / 1000);
  state.left = Math.max(0, state.limit - state.elapsed);
  return state;
}

/** The mode chips: any time (the line keeps the mode the round ended in). Returns whether it changed. */
export function setMode(state, mode) {
  if (!MODES.includes(mode) || state.mode === mode) return false;
  state.mode = mode;
  return true;
}

/* ---------- the board ---------- */

const canEdit = (state, i) => {
  const { ps } = cur(state);
  return state.status === 'playing' && ps && ps.cells.length > i && i >= 0 && !ps.given[i];
};

/** Sets a cell: a mini grid takes 0 (clear) to size; a nonogram 0 blank, 1 filled, 2 marked empty. Given cells and finished rounds ignore it. */
export function setCell(state, index, value) {
  if (!canEdit(state, index)) return false;
  const { puzzle, ps } = cur(state);
  const top = ps.format === 'mini-grid' ? dims(puzzle).rows : 2;
  if (!isInt(value, 0, top)) return false;
  ps.cells[index] = value;
  ps.wrong[index] = false;
  state.msg = '';
  return true;
}

/** A tap: a mini grid cycles empty → 1 → … → size → empty; a nonogram blank → filled → marked empty → blank. */
export function cycleCell(state, index) {
  if (!canEdit(state, index)) return false;
  const { puzzle, ps } = cur(state);
  const top = ps.format === 'mini-grid' ? dims(puzzle).rows : 2;
  return setCell(state, index, (ps.cells[index] + 1) % (top + 1));
}

/** IQ: choose an option (not a greyed-out one). */
export function pickOption(state, i) {
  const { ps } = cur(state);
  if (state.status !== 'playing' || !ps || !isInt(i, 0, ps.out.length - 1) || ps.out[i]) return false;
  ps.pick = i;
  state.msg = '';
  return true;
}

/* ---------- hints ---------- */

// Applies one hint from the day file. Returns false when it would reveal nothing new (the cell is
// already right, the options are already out), so it isn't counted and the next one is tried; and
// 'last' when every other square is already right, so this hint would finish the puzzle for her.
function applyHint(puzzle, ps, hint) {
  const r = isObj(hint?.reveals) ? hint.reveals : {};
  const { rows, cols } = dims(puzzle);
  if (ps.format === 'mini-grid' || ps.format === 'nonogram') {
    if (!isInt(r.row, 0, rows - 1) || !isInt(r.col, 0, cols - 1)) return false;
    const i = r.row * cols + r.col;
    if (ps.given[i]) return false;
    const flat = flatSolution(puzzle);
    const sol = flat[i];
    const target = ps.format === 'mini-grid' ? (isInt(sol, 1, rows) ? sol : r.value) : sol ? 1 : 2;
    if (!isInt(target, 0, ps.format === 'mini-grid' ? rows : 2) || ps.cells[i] === target) return false;
    const rightElsewhere = ps.cells.every((v, k) => k === i || (ps.format === 'mini-grid' ? v === flat[k] : (v === 1) === flat[k]));
    if (rightElsewhere) return 'last';
    ps.cells[i] = target;
    ps.wrong[i] = false;
    return true;
  }
  if (ps.format === 'iq-patterns') {
    if (typeof r.rule_part === 'string') return true;
    const answer = puzzle.solution?.answer;
    const fresh = list(r.eliminate).filter((k) => isInt(k, 0, ps.out.length - 1) && k !== answer && !ps.out[k]);
    if (!fresh.length) return false;
    for (const k of fresh) ps.out[k] = true;
    if (ps.pick >= 0 && ps.out[ps.pick]) ps.pick = -1;
    return true;
  }
  return false;
}

/**
 * The next unused hint of the current puzzle, applied and counted; its text is the message. None
 * left: NO_HINT_MSG. One that would fill the last square: LAST_CELL_MSG, not counted and not used up.
 */
export function useHint(state) {
  if (state.status !== 'playing') return '';
  const { puzzle, ps } = cur(state);
  const hints = list(puzzle.hints);
  while (ps && ps.hintNext < hints.length) {
    const hint = hints[ps.hintNext++];
    const applied = applyHint(puzzle, ps, hint);
    if (applied === 'last') {
      ps.hintNext--;
      state.msg = LAST_CELL_MSG;
      return LAST_CELL_MSG;
    }
    if (!applied) continue;
    const text = str(hint.text).trim() || 'Hint applied.';
    ps.hintsUsed++;
    ps.hintTexts.push(text);
    state.hints++;
    state.msg = text;
    return text;
  }
  state.msg = NO_HINT_MSG;
  return NO_HINT_MSG;
}

/* ---------- check, give up, reveal, retry ---------- */

function miss(state, ps) {
  ps.misses++;
  state.misses++;
}

// The current puzzle is right: on to the next one on the same clock, or the round is done.
function solvedPuzzle(state, now, yes) {
  const { ps } = cur(state);
  ps.solved = true;
  ps.wrong.fill(false);
  const n = state.puzzles.length;
  const k = state.index + 1;
  const unit = unitOf(state);
  if (k < n) {
    state.index++;
    state.msg = yes ? `${yes} On to ${unit} ${k + 1} of ${n}.` : `${cap(unit)} ${k} ${unit === 'grid' ? 'cleared' : 'done'}. On to ${unit} ${k + 1} of ${n}.`;
    return;
  }
  end(state, 'done', now);
  const clock = `with ${shortClock(state.left)} left on the clock.`;
  const all = n > 1 ? `All three ${unit}s ${unit === 'grid' ? 'cleared' : unit === 'picture' ? 'done' : 'solved'} ${clock}` : `Solved ${clock}`;
  let msg = yes ? `${yes} ${n > 1 ? all : `Solved ${clock}`}` : all;
  if (state.mode === 'race') msg += wilaRace(state, now).fraction < 1 ? ' You beat Wila to it.' : ' Wila got there first.';
  state.msg = msg;
}

/** Checks the current puzzle. Mini grid: wrong cells are marked; nonogram: wrongly filled cells; IQ: a wrong pick is greyed out. Returns the message. */
export function check(state, now) {
  tick(state, now);
  if (state.status !== 'playing') return state.msg;
  const { puzzle, ps } = cur(state);
  if (!ps) return state.msg;
  if (ps.format === 'mini-grid') {
    const sol = flatSolution(puzzle);
    let wrong = 0;
    let empty = 0;
    ps.cells.forEach((v, i) => {
      if (!v) empty++;
      else if (!ps.given[i] && v !== sol[i]) {
        ps.wrong[i] = true;
        wrong++;
      }
    });
    if (wrong) {
      miss(state, ps);
      state.msg = `${wrong} ${wrong === 1 ? 'square doesn’t' : 'squares don’t'} fit yet.`;
    } else if (empty) state.msg = `${plural(empty, 'square')} still empty.`;
    else solvedPuzzle(state, now);
  } else if (ps.format === 'nonogram') {
    const sol = flatSolution(puzzle);
    let wrong = 0;
    let missing = 0;
    ps.cells.forEach((v, i) => {
      if (v === 1 && !sol[i]) {
        ps.wrong[i] = true;
        wrong++;
      }
      if (v !== 1 && sol[i]) missing++;
    });
    if (wrong) {
      miss(state, ps);
      state.msg = `${wrong} ${wrong === 1 ? 'square shouldn’t' : 'squares shouldn’t'} be filled.`;
    } else if (missing) state.msg = `${missing} more ${missing === 1 ? 'square' : 'squares'} to fill.`;
    else solvedPuzzle(state, now);
  } else if (ps.format === 'iq-patterns') {
    if (ps.pick < 0) state.msg = 'Pick an option first.';
    else if (ps.pick === puzzle.solution?.answer) {
      const rule = str(puzzle.solution?.rule).trim();
      solvedPuzzle(state, now, `Yes: ${optionWords(puzzle, ps.pick)}.${rule ? ` ${rule}` : ''}`);
    } else {
      ps.out[ps.pick] = true;
      ps.pick = -1;
      miss(state, ps);
      state.msg = puzzle.board?.type === 'sequence' ? 'Not that one. Look at the gaps between the numbers again.' : 'Not that one. Check the row, the column and the colour.';
    }
  } else state.msg = 'This puzzle can’t be checked.';
  return state.msg;
}

/** She gives up: the round is stuck until she sees the answer, tries again or leaves. */
export function giveUp(state, now = state.startedAt + state.elapsed * 1000) {
  if (state.status !== 'playing') return state;
  tick(state, now);
  if (state.status !== 'playing') return state;
  end(state, 'stuck', now, 'gave-up');
  state.msg = `No problem. See the ${answerWord(state)}, or have another go?`;
  return state;
}

/** Shows the current puzzle's solution and ends the round as 'revealed'. */
export function reveal(state, now = state.startedAt + state.elapsed * 1000) {
  if (state.status === 'done' || state.status === 'revealed') return state;
  const { puzzle, ps } = cur(state);
  if (state.status === 'playing') end(state, 'stuck', now, 'gave-up');
  end(state, 'revealed', state.endedAt, state.stuckBy);
  if (!ps) return state;
  if (ps.format === 'mini-grid') {
    ps.cells = flatSolution(puzzle).map((v, i) => (isInt(v, 1, dims(puzzle).rows) ? v : ps.cells[i]));
    state.msg = 'Here’s the answer. Tomorrow’s game is a new kind.';
  } else if (ps.format === 'nonogram') {
    ps.cells = flatSolution(puzzle).map((f) => (f ? 1 : 0));
    state.msg = 'Here’s the picture. Tomorrow’s game is a new kind.';
  } else if (ps.format === 'iq-patterns') {
    const answer = puzzle.solution?.answer;
    if (isInt(answer, 0, ps.out.length - 1)) ps.pick = answer;
    const rule = str(puzzle.solution?.rule).trim();
    state.msg = `The answer is ${optionWords(puzzle, answer)}.${rule ? ` ${rule}` : ''}`;
  }
  ps.wrong.fill(false);
  return state;
}

/** Another round of the same day: round + 1, the same mode, a fresh board and clock. */
export const retry = (state, now) => startRound(state.day, { mode: state.mode, round: state.round + 1, now, slot: state.slot });

/* ---------- the result ---------- */

/**
 * The history line for progress.json, or null while the round is still playing. A stuck round's
 * line says how it got stuck (timed-out, gave-up); seeing the answer makes it revealed.
 */
export function resultOf(state) {
  if (state.status === 'playing') return null;
  const day = state.day;
  const solved = state.puzzles.filter((p) => p.solved).length;
  const result = state.status === 'done' ? (state.hints === 0 && state.misses === 0 ? 'clean' : 'assisted') : state.status === 'revealed' ? 'revealed' : state.stuckBy;
  return {
    date: str(day.date),
    slot: state.slot,
    round: state.round,
    kind: str(day.kind),
    format: formatOf(list(day.puzzles)[0]) || '',
    difficulty: day.difficulty,
    mode: state.endMode || state.mode,
    result,
    hints: state.hints,
    time_s: Math.min(state.limit, Math.round(elapsedMs(state, state.endedAt) / 1000)),
    puzzles: state.puzzles.length,
    solved,
    at: new Date(state.endedAt).toISOString(),
  };
}

/** The XP a line earns when it counts (round 1 of its day and slot). */
export function xpOf(line) {
  const solved = isInt(line?.solved, 0, 3) ? line.solved : 0;
  if (!solved) return XP.showedUp;
  return solved * (line.result === 'clean' ? XP.clean : XP.solved);
}

/** The window's reward line: "Clean solve · +40 XP toward your rank", "Solved with 2 hints · +20 XP", "The Tower, cleared · +120 XP". */
export function rewardText(line) {
  if (!isObj(line)) return '';
  const long = line.puzzles === 3;
  const run = weekdayOf(line.date) === 'fri' ? 'The Tower' : 'The long game';
  const unit = UNIT[line.format] || 'puzzle';
  const hints = isInt(line.hints, 1, 99) ? ` with ${plural(line.hints, 'hint')}` : '';
  let what;
  if (line.result === 'clean') what = long ? `${run}, cleared` : 'Clean solve';
  else if (line.result === 'assisted') what = long ? `${run}, cleared${hints || ', not first try'}` : `Solved${hints || ', not first try'}`;
  else if (line.solved > 0) what = `${line.solved} of ${line.puzzles} ${unit}s`;
  else what = 'Showed up';
  if (line.round > 1) return `${what} · practice round, no XP`;
  const xp = xpOf(line);
  return `${what} · +${xp} XP${line.result === 'clean' && !long ? ' toward your rank' : ''}`;
}

/* ---------- Wila ---------- */

/** The teammate tip showing now (With Wila), or '' when the day has none. Never a hint. */
export function teamTip(state) {
  const tips = list(state.day?.wila?.teammate_tips).map(str).filter((t) => t.trim());
  return tips.length ? tips[state.tipIndex % tips.length] : '';
}
/** The next tip, round and round. */
export function nextTip(state) {
  const n = list(state.day?.wila?.teammate_tips).length;
  if (n > 1) state.tipIndex = (state.tipIndex + 1) % n;
  return teamTip(state);
}

/**
 * Wila's progress when racing: she finishes at wila.race_pace_s. { fraction, count, total, text } where
 * total is the empty squares (mini grid) or rows (nonogram) across the run, or the puzzles (IQ). No
 * effect on the result.
 */
export function wilaRace(state, now) {
  const pace = state.day?.wila?.race_pace_s;
  const paceMs = (Number.isFinite(pace) && pace > 0 ? pace : state.limit) * 1000;
  const fraction = Math.min(1, elapsedMs(state, now) / paceMs);
  const puzzles = list(state.day?.puzzles);
  const format = formatOf(puzzles[0]);
  let total = 0;
  if (format === 'mini-grid') total = state.puzzles.reduce((s, p) => s + p.given.filter((g) => !g).length, 0);
  else if (format === 'nonogram') total = puzzles.reduce((s, p) => s + (isInt(p.board?.rows, 1, 10) ? p.board.rows : 0), 0);
  else total = puzzles.length;
  const count = Math.floor(fraction * total);
  let text;
  if (format === 'mini-grid') text = `${count} of ${total} squares`;
  else if (format === 'nonogram') text = `${count} of ${total} rows`;
  else if (total > 1) text = `Wila has answered ${count} of ${total}`;
  else text = fraction >= 1 ? 'Wila has locked in an answer' : 'Wila is still thinking…';
  return { fraction, count, total, text, bar: format === 'mini-grid' || format === 'nonogram' };
}

/* ---------- the view: everything the markup needs, as plain values ---------- */

const runs = (cells) => {
  const out = [];
  let n = 0;
  for (const c of cells) {
    if (c) n++;
    else if (n) {
      out.push(n);
      n = 0;
    }
  }
  if (n) out.push(n);
  return out.length ? out : [0];
};
const clueOf = (v) => (Array.isArray(v) && v.length && v.every((n) => isInt(n, 0, 10)) ? v : [0]);
const sameRuns = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** The board as plain values for window-html.js: cells, clues, pieces, options, and what's marked. */
export function boardView(state) {
  const { puzzle, ps } = cur(state);
  const format = ps?.format || null;
  const ended = state.status === 'done' || state.status === 'revealed';
  if (format === 'mini-grid') {
    const size = dims(puzzle).rows;
    const [boxRows, boxCols] = list(puzzle.board?.box).length === 2 ? puzzle.board.box : size === 6 ? [2, 3] : [2, 2];
    return {
      format,
      size,
      cells: ps.cells.map((v, i) => {
        const row = Math.floor(i / size);
        const col = i % size;
        return { i, row, col, value: v, given: ps.given[i], wrong: ps.wrong[i], boxRight: (col + 1) % boxCols === 0 && col + 1 < size, boxBottom: (row + 1) % boxRows === 0 && row + 1 < size };
      }),
    };
  }
  if (format === 'nonogram') {
    const { rows, cols } = dims(puzzle);
    const rowClues = Array.from({ length: rows }, (_, r) => clueOf(list(puzzle.board?.row_clues)[r]));
    const colClues = Array.from({ length: cols }, (_, c) => clueOf(list(puzzle.board?.col_clues)[c]));
    const filled = (i) => ps.cells[i] === 1;
    return {
      format,
      rows,
      cols,
      rowClues: rowClues.map((clue, r) => ({ clue, ok: sameRuns(clue, runs(Array.from({ length: cols }, (_, c) => filled(r * cols + c)))) })),
      colClues: colClues.map((clue, c) => ({ clue, ok: sameRuns(clue, runs(Array.from({ length: rows }, (_, r) => filled(r * cols + c)))) })),
      cells: ps.cells.map((v, i) => ({ i, row: Math.floor(i / cols), col: i % cols, value: v, wrong: ps.wrong[i] })),
      shown: ended,
    };
  }
  if (format === 'iq-patterns') {
    const board = isObj(puzzle.board) ? puzzle.board : {};
    const options = list(board.options);
    const answer = puzzle.solution?.answer;
    const answerShown = ended && isInt(answer, 0, options.length - 1);
    const base = {
      format,
      type: board.type === 'sequence' ? 'sequence' : 'matrix',
      pick: ps.pick,
      options: options.map((o, i) => ({ i, letter: OPTION_LETTERS[i] || String(i + 1), text: optionText(puzzle, i), piece: isObj(o) ? o : null, on: ps.pick === i, out: ps.out[i], answer: answerShown && answer === i })),
      // The hints used so far, for the list under the options: the latest one is left out while it is
      // still the status line (it would show twice), and joins the list once the message moves on.
      hintTexts: ps.hintTexts.length && state.msg === ps.hintTexts[ps.hintTexts.length - 1] ? ps.hintTexts.slice(0, -1) : ps.hintTexts.slice(),
    };
    if (base.type === 'sequence') return { ...base, items: list(board.items).map((v) => (Number.isFinite(v) ? v : null)), answerText: answerShown ? optionText(puzzle, answer) : '' };
    const cells = Array.from({ length: 9 }, (_, i) => list(board.cells)[i]);
    return {
      ...base,
      cells: cells.map((p, i) => ({ i, piece: isObj(p) ? p : null, missing: i === 8 || p === null, text: p === null || i === 8 ? (answerShown ? pieceText(options[answer]) : 'missing piece') : pieceText(p) })),
      answerPiece: answerShown && isObj(options[answer]) ? options[answer] : null,
    };
  }
  return { format: null };
}

/**
 * Everything the window shows, as plain values (window-html.js escapes the strings): the clock,
 * kicker, title, ribbon, rules, board, Wila's box, the message, which action row, the reward and
 * the footer.
 */
export function roundView(state, now) {
  const day = state.day;
  const long = isLong(state);
  const puzzles = list(day.puzzles);
  const { puzzle } = cur(state);
  const weekday = weekdayOf(day.date) || day.weekday;
  const n = state.puzzles.length;
  const unit = unitOf(state);
  const ended = state.status === 'done' || state.status === 'revealed';
  const left = state.status === 'playing' ? Math.max(0, state.limit - Math.floor(elapsedMs(state, now) / 1000)) : state.left;
  const line = ended || state.status === 'stuck' ? resultOf(state) : null;
  const fri = weekday === 'fri';
  const title = long ? `${fri ? 'The Tower' : 'The long game'}: ${unit} ${Math.min(state.index + 1, n)} of ${n}` : str(day.title).trim() || 'Today’s game';
  const source = day.sample ? 'sample puzzle, ' : day.spare ? 'spare puzzle, ' : '';
  return {
    status: state.status,
    actions: state.status === 'playing' ? 'playing' : state.status === 'stuck' ? 'stuck' : 'ended',
    long,
    round: state.round,
    mode: state.mode,
    format: formatOf(puzzle),
    clock: clockText(left),
    left,
    low: left <= LOW_SECS,
    ribbon: long ? (fri ? 'Friday long game' : 'Weekend long game') : 'Today’s game',
    kicker: long ? `${WEEKDAY_NAME[weekday] || 'Today'} · The long game` : `Today · ${cap(str(day.kind).trim()) || 'Game'}`,
    title,
    rules: str(puzzle.rules).trim(),
    puzzleNo: Math.min(state.index + 1, n),
    puzzleCount: n,
    hintsUsed: state.hints,
    board: boardView(state),
    tip: state.mode === 'team' && state.status === 'playing' ? teamTip(state) : '',
    moreTips: list(day.wila?.teammate_tips).length > 1,
    race: state.mode === 'race' ? wilaRace(state, now) : null,
    msg: state.msg,
    reward: ended && line ? rewardText(line) : '',
    foot: `Round ${state.round} · ${source}checked: ${formatOf(puzzles[0]) === 'iq-patterns' ? 'exactly one option fits' : 'exactly one solution'}`,
  };
}
