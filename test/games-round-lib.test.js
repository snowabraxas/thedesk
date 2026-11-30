// app/desks/games/round-lib.js: one round of a day's game, driven by a clock the test holds. The
// puzzles come from the engine's makeDay with fixed seeds, so every run plays the same boards.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { makeDay } from '../server/games-engine.js';
import { checkHistoryLine } from '../server/games-progress.js';
import {
  LAST_CELL_MSG, LOW_SECS, MODES, NO_HINT_MSG, XP, boardView, check, clockText, cycleCell, dims, giveUp, nextTip, optionText, pickOption, pieceText, resultOf, retry, reveal,
  rewardText, roundView, setCell, setMode, shortClock, startRound, teamTip, tick, useHint, weekdayOf, wilaRace, xpOf,
} from '../app/desks/games/round-lib.js';

const T0 = Date.parse('2026-12-02T13:00:00-05:00');
const s = (n) => n * 1000;
const WED = '2026-12-02';
const FRI = '2026-12-04';
const SAT = '2026-12-05';

const MINI4 = makeDay({ format: 'mini-grid', difficulty: 3, date: WED, seed: 7 });
const MINI6 = makeDay({ format: 'mini-grid', difficulty: 7, date: WED, seed: 11 });
const NONO = makeDay({ format: 'nonogram', difficulty: 2, date: WED, seed: 5 });
const NONO10 = makeDay({ format: 'nonogram', difficulty: 10, date: WED, seed: 9 });
const MATRIX = makeDay({ format: 'iq-patterns', difficulty: 5, date: WED, seed: 3 });
const SEQUENCE = makeDay({ format: 'iq-patterns', difficulty: 8, date: WED, seed: 1 }); // seed 1 makes a number sequence (not a matrix)
const TOWER = makeDay({ format: 'mini-grid', difficulty: 5, date: FRI, long: true, seed: 42 });
const WEEKEND = makeDay({ format: 'nonogram', difficulty: 5, date: SAT, long: true, seed: 42 });

const clone = (v) => structuredClone(v);
const keyOf = (l) => `${l.date}/${l.slot}/${l.round}`;
const passes = (line) => assert.equal(checkHistoryLine(keyOf(line), line), null, JSON.stringify(line));

/** Fills the current mini grid from its solution; wrongAt: one cell set one off. */
function fillGrid(state, { wrongAt = null, leave = [] } = {}) {
  const puzzle = state.day.puzzles[state.index];
  const ps = state.puzzles[state.index];
  const size = puzzle.board.size;
  const sol = puzzle.solution.grid.flat();
  sol.forEach((v, i) => {
    if (ps.given[i] || leave.includes(i)) return;
    setCell(state, i, wrongAt === i ? (v % size) + 1 : v);
  });
}
/** Fills the current nonogram from its solution (filled cells only; blanks stay blank). */
function fillNonogram(state, { extra = null } = {}) {
  const puzzle = state.day.puzzles[state.index];
  const sol = puzzle.solution.cells.join('');
  for (let i = 0; i < sol.length; i++) if (sol[i] === '#' || extra === i) setCell(state, i, 1);
}
const firstBlank = (puzzle) => puzzle.solution.cells.join('').indexOf('.');
const firstEmpty = (state) => state.puzzles[state.index].given.indexOf(false);
const answerOf = (day) => day.puzzles[0].solution.answer;
const wrongOption = (day) => (answerOf(day) === 0 ? 1 : 0);

describe('round-lib: starting a round', () => {
  test('a fresh round: the givens are on the board, the clock is full, nothing used', () => {
    const st = startRound(MINI4, { now: T0 });
    assert.equal(st.status, 'playing');
    assert.equal(st.round, 1);
    assert.equal(st.mode, 'solo');
    assert.equal(st.slot, 'day');
    assert.equal(st.limit, 480);
    assert.equal(st.left, 480);
    assert.equal(st.startedAt, T0);
    assert.equal(st.puzzles.length, 1);
    const ps = st.puzzles[0];
    assert.equal(ps.format, 'mini-grid');
    assert.deepEqual(ps.cells, MINI4.puzzles[0].board.givens.flat());
    assert.deepEqual(ps.given, ps.cells.map((v) => v > 0));
    assert.equal(ps.hintsUsed, 0);
    assert.equal(st.hints, 0);
    assert.equal(st.misses, 0);
    assert.equal(st.msg, '');
  });

  test('options: mode, round and slot are taken when valid, else the defaults', () => {
    const st = startRound(NONO, { mode: 'race', round: 3, slot: 'long', now: T0 });
    assert.equal(st.mode, 'race');
    assert.equal(st.round, 3);
    assert.equal(st.slot, 'long');
    const bad = startRound(NONO, { mode: 'turbo', round: 0, slot: 'night', now: T0 });
    assert.equal(bad.mode, 'solo');
    assert.equal(bad.round, 1);
    assert.equal(bad.slot, 'day');
  });

  test('a nonogram starts blank; an IQ puzzle has no cells, every option in play', () => {
    const n = startRound(NONO, { now: T0 });
    assert.equal(n.puzzles[0].cells.length, 25);
    assert.ok(n.puzzles[0].cells.every((v) => v === 0));
    const iq = startRound(MATRIX, { now: T0 });
    assert.equal(iq.puzzles[0].cells.length, 0);
    assert.equal(iq.puzzles[0].pick, -1);
    assert.deepEqual(iq.puzzles[0].out, Array(6).fill(false));
  });

  test('a long game has three fresh boards on one clock', () => {
    const st = startRound(TOWER, { now: T0 });
    assert.equal(st.puzzles.length, 3);
    assert.equal(st.limit, 1500);
    assert.equal(st.index, 0);
  });

  test('a time limit outside the contract falls back to 480 s; a missing day file does not throw', () => {
    assert.equal(startRound({ ...MINI4, time_limit_s: 5 }, { now: T0 }).limit, 480);
    assert.equal(startRound({ ...MINI4, time_limit_s: 'soon' }, { now: T0 }).limit, 480);
    const st = startRound(null, { now: T0 });
    assert.equal(st.puzzles.length, 0);
    assert.equal(check(st, T0), '');
    assert.equal(useHint(st), NO_HINT_MSG);
  });

  test('dims per format', () => {
    assert.deepEqual(dims(MINI6.puzzles[0]), { rows: 6, cols: 6 });
    assert.deepEqual(dims(NONO10.puzzles[0]), { rows: 10, cols: 10 });
    assert.deepEqual(dims(MATRIX.puzzles[0]), { rows: 0, cols: 0 });
  });
});

describe('round-lib: the clock', () => {
  test('clockText pads minutes and seconds; shortClock drops the leading zero', () => {
    assert.equal(clockText(480), '08:00');
    assert.equal(clockText(59), '00:59');
    assert.equal(clockText(0), '00:00');
    assert.equal(clockText(-5), '00:00');
    assert.equal(clockText(3600), '60:00');
    assert.equal(clockText(NaN), '00:00');
    assert.equal(shortClock(432), '7:12');
    assert.equal(shortClock(1500), '25:00');
  });

  test('tick counts real elapsed time from the start', () => {
    const st = startRound(MINI4, { now: T0 });
    tick(st, T0 + s(90));
    assert.equal(st.left, 390);
    assert.equal(st.elapsed, 90);
    assert.equal(st.status, 'playing');
    tick(st, T0 + s(479) + 999);
    assert.equal(st.left, 1);
  });

  test('at the limit the round is stuck, timed out, with the design’s message, and the clock stops at the limit', () => {
    const st = startRound(MINI4, { now: T0 });
    tick(st, T0 + s(480));
    assert.equal(st.status, 'stuck');
    assert.equal(st.stuckBy, 'timed-out');
    assert.equal(st.left, 0);
    assert.equal(st.msg, 'Time’s up. Want to see the answer, or have another go?');
    assert.equal(st.endedAt, T0 + s(480));
    // a tab that sat hidden for an hour: the next tick still says the round ended at the limit
    const late = startRound(NONO, { now: T0 });
    tick(late, T0 + s(5000));
    assert.equal(late.status, 'stuck');
    assert.equal(late.msg, 'Time’s up. Want to see the picture, or have another go?');
    assert.equal(resultOf(late).time_s, 360);
    assert.equal(resultOf(late).result, 'timed-out');
  });

  test('a finished round’s clock stays where it ended', () => {
    const st = startRound(MINI4, { now: T0 });
    fillGrid(st);
    check(st, T0 + s(100));
    assert.equal(st.status, 'done');
    tick(st, T0 + s(400));
    assert.equal(st.left, 380);
    assert.equal(roundView(st, T0 + s(2000)).clock, '06:20');
  });

  test('check after the limit times the round out instead of solving it', () => {
    const st = startRound(MINI4, { now: T0 });
    fillGrid(st);
    check(st, T0 + s(481));
    assert.equal(st.status, 'stuck');
    assert.equal(st.stuckBy, 'timed-out');
    assert.equal(st.puzzles[0].solved, false);
  });
});

describe('round-lib: cells and options', () => {
  test('setCell and cycleCell on a mini grid; given cells and bad values are ignored', () => {
    const st = startRound(MINI4, { now: T0 });
    const given = st.puzzles[0].given.indexOf(true);
    const empty = firstEmpty(st);
    assert.equal(setCell(st, given, 2), false);
    assert.equal(setCell(st, empty, 5), false, 'a 4x4 takes 0 to 4');
    assert.equal(setCell(st, empty, 1.5), false);
    assert.equal(setCell(st, 99, 1), false);
    assert.equal(setCell(st, empty, 3), true);
    assert.equal(st.puzzles[0].cells[empty], 3);
    assert.equal(cycleCell(st, empty), true);
    assert.equal(st.puzzles[0].cells[empty], 4);
    cycleCell(st, empty);
    assert.equal(st.puzzles[0].cells[empty], 0, 'size wraps to empty');
    assert.equal(cycleCell(st, given), false);
  });

  test('a 6x6 takes 1 to 6', () => {
    const st = startRound(MINI6, { now: T0 });
    const empty = firstEmpty(st);
    assert.equal(setCell(st, empty, 6), true);
    assert.equal(setCell(st, empty, 7), false);
  });

  test('a nonogram cell cycles blank → filled → marked empty → blank; setCell takes 0, 1, 2', () => {
    const st = startRound(NONO, { now: T0 });
    cycleCell(st, 0);
    assert.equal(st.puzzles[0].cells[0], 1);
    cycleCell(st, 0);
    assert.equal(st.puzzles[0].cells[0], 2);
    cycleCell(st, 0);
    assert.equal(st.puzzles[0].cells[0], 0);
    assert.equal(setCell(st, 0, 3), false);
    assert.equal(setCell(st, 0, 2), true);
  });

  test('changing a cell clears its wrong mark and the message', () => {
    const st = startRound(MINI4, { now: T0 });
    const i = firstEmpty(st);
    fillGrid(st, { wrongAt: i });
    check(st, T0 + s(10));
    assert.equal(st.puzzles[0].wrong[i], true);
    assert.notEqual(st.msg, '');
    setCell(st, i, MINI4.puzzles[0].solution.grid.flat()[i]);
    assert.equal(st.puzzles[0].wrong[i], false);
    assert.equal(st.msg, '');
  });

  test('a finished or stuck round ignores cell changes and picks', () => {
    const st = startRound(MINI4, { now: T0 });
    giveUp(st, T0 + s(10));
    assert.equal(setCell(st, firstEmpty(st), 1), false);
    assert.equal(cycleCell(st, firstEmpty(st)), false);
    const iq = startRound(MATRIX, { now: T0 });
    giveUp(iq, T0 + s(10));
    assert.equal(pickOption(iq, 0), false);
  });

  test('pickOption chooses an option, not a greyed-out one, and clears the message', () => {
    const st = startRound(MATRIX, { now: T0 });
    st.msg = 'something';
    assert.equal(pickOption(st, 2), true);
    assert.equal(st.puzzles[0].pick, 2);
    assert.equal(st.msg, '');
    st.puzzles[0].out[4] = true;
    assert.equal(pickOption(st, 4), false);
    assert.equal(pickOption(st, 6), false);
    assert.equal(pickOption(st, -1), false);
  });

  test('setMode changes the mode any time and says whether it did', () => {
    const st = startRound(MINI4, { now: T0 });
    assert.equal(setMode(st, 'team'), true);
    assert.equal(setMode(st, 'team'), false);
    assert.equal(setMode(st, 'loud'), false);
    assert.equal(st.mode, 'team');
    assert.deepEqual(MODES, ['solo', 'team', 'race']);
  });
});

describe('round-lib: hints', () => {
  test('a mini-grid hint sets the cell to the solution and is counted; its text is the message', () => {
    const st = startRound(MINI4, { now: T0 });
    const h = MINI4.puzzles[0].hints[0];
    const text = useHint(st);
    assert.equal(text, h.text);
    assert.equal(st.msg, h.text);
    const i = h.reveals.row * 4 + h.reveals.col;
    assert.equal(st.puzzles[0].cells[i], MINI4.puzzles[0].solution.grid[h.reveals.row][h.reveals.col]);
    assert.equal(st.hints, 1);
    assert.equal(st.puzzles[0].hintsUsed, 1);
    assert.deepEqual(st.puzzles[0].hintTexts, [h.text]);
  });

  test('a hint whose cell she already has right is skipped, not counted; the next one applies', () => {
    const st = startRound(MINI4, { now: T0 });
    const [h0, h1] = MINI4.puzzles[0].hints;
    setCell(st, h0.reveals.row * 4 + h0.reveals.col, h0.reveals.value);
    assert.equal(useHint(st), h1.text);
    assert.equal(st.hints, 1);
    assert.equal(st.puzzles[0].hintNext, 2);
  });

  test('a hint fixes a wrong value and clears its mark', () => {
    const st = startRound(MINI4, { now: T0 });
    const h = MINI4.puzzles[0].hints[0];
    const i = h.reveals.row * 4 + h.reveals.col;
    setCell(st, i, (h.reveals.value % 4) + 1);
    st.puzzles[0].wrong[i] = true;
    useHint(st);
    assert.equal(st.puzzles[0].cells[i], h.reveals.value);
    assert.equal(st.puzzles[0].wrong[i], false);
  });

  test('no hints left: a message saying so, nothing counted', () => {
    const st = startRound(MINI4, { now: T0 });
    const n = MINI4.puzzles[0].hints.length;
    for (let k = 0; k < n; k++) useHint(st);
    assert.equal(st.hints, n);
    assert.equal(useHint(st), NO_HINT_MSG);
    assert.equal(st.hints, n);
    assert.equal(st.msg, NO_HINT_MSG);
  });

  test('a nonogram hint fills the cell or marks it empty', () => {
    const st = startRound(NONO, { now: T0 });
    const hints = NONO.puzzles[0].hints;
    const filled = hints.find((h) => h.reveals.filled);
    const empty = hints.find((h) => !h.reveals.filled);
    assert.ok(filled && empty, 'the seed gives both kinds');
    for (let k = 0; k < hints.length; k++) {
      useHint(st);
      const h = hints[k];
      assert.equal(st.puzzles[0].cells[h.reveals.row * 5 + h.reveals.col], h.reveals.filled ? 1 : 2, h.text);
    }
    assert.equal(st.hints, hints.length);
  });

  test('a nonogram hint for a cell already filled is skipped; one for a blank cell that should stay empty marks it', () => {
    const st = startRound(NONO, { now: T0 });
    const [h0] = NONO.puzzles[0].hints;
    setCell(st, h0.reveals.row * 5 + h0.reveals.col, h0.reveals.filled ? 1 : 2);
    useHint(st);
    assert.equal(st.puzzles[0].hintNext, 2);
    assert.equal(st.hints, 1);
  });

  test('IQ: a rule-part hint shows its text; the eliminate hint greys out two wrong options and drops a greyed pick', () => {
    const st = startRound(MATRIX, { now: T0 });
    const hints = MATRIX.puzzles[0].hints;
    const rule = hints.filter((h) => 'rule_part' in h.reveals);
    const elim = hints.find((h) => 'eliminate' in h.reveals);
    pickOption(st, elim.reveals.eliminate[0]);
    for (const h of rule) assert.equal(useHint(st), h.text);
    assert.equal(st.hints, rule.length);
    assert.deepEqual(st.puzzles[0].out, Array(6).fill(false));
    assert.equal(useHint(st), elim.text);
    for (const k of elim.reveals.eliminate) assert.equal(st.puzzles[0].out[k], true);
    assert.equal(st.puzzles[0].out[answerOf(MATRIX)], false, 'never the answer');
    assert.equal(st.puzzles[0].pick, -1, 'a greyed pick is dropped');
    assert.equal(st.hints, hints.length);
    assert.equal(useHint(st), NO_HINT_MSG);
  });

  test('IQ: an eliminate hint whose options are already out reveals nothing and is skipped', () => {
    const st = startRound(SEQUENCE, { now: T0 });
    const elim = SEQUENCE.puzzles[0].hints.find((h) => 'eliminate' in h.reveals);
    for (const k of elim.reveals.eliminate) st.puzzles[0].out[k] = true;
    const n = SEQUENCE.puzzles[0].hints.length - 1;
    for (let k = 0; k < n; k++) useHint(st);
    assert.equal(st.hints, n);
    assert.equal(useHint(st), NO_HINT_MSG);
    assert.equal(st.hints, n);
  });

  test('a hint that names the answer or a given cell is refused (the file is checked, but never trusted)', () => {
    const day = clone(MATRIX);
    day.puzzles[0].hints = [{ text: 'bad', reveals: { eliminate: [answerOf(MATRIX)] } }];
    const st = startRound(day, { now: T0 });
    assert.equal(useHint(st), NO_HINT_MSG);
    assert.equal(st.puzzles[0].out[answerOf(MATRIX)], false);
    const grid = clone(MINI4);
    const g = grid.puzzles[0].board.givens.flat().findIndex((v) => v > 0);
    grid.puzzles[0].hints = [{ text: 'given', reveals: { row: Math.floor(g / 4), col: g % 4, value: 1 } }, { text: 'out', reveals: { row: 9, col: 9, value: 1 } }];
    const gs = startRound(grid, { now: T0 });
    assert.equal(useHint(gs), NO_HINT_MSG);
    assert.equal(gs.hints, 0);
  });

  test('no hint after the round ends', () => {
    const st = startRound(MINI4, { now: T0 });
    giveUp(st, T0 + s(5));
    assert.equal(useHint(st), '');
    assert.equal(st.hints, 0);
  });

  test('mini grid: a hint that would fill the last square is refused, not counted and not used up', () => {
    const h = MINI4.puzzles[0].hints[0];
    const last = h.reveals.row * 4 + h.reveals.col;
    const st = startRound(MINI4, { now: T0 });
    fillGrid(st, { leave: [last] });
    assert.equal(useHint(st), LAST_CELL_MSG);
    assert.equal(st.msg, LAST_CELL_MSG);
    assert.equal(st.hints, 0);
    assert.equal(st.puzzles[0].hintsUsed, 0);
    assert.equal(st.puzzles[0].cells[last], 0, 'the square stays empty');
    assert.equal(st.puzzles[0].hintNext, 0, 'the hint is not used up');
    assert.equal(useHint(st), LAST_CELL_MSG, 'asking again says the same');
    assert.equal(st.status, 'playing');
    // the last square filled wrongly, every other one right: fixing it would finish the puzzle too
    const wrongLast = startRound(MINI4, { now: T0 });
    fillGrid(wrongLast, { wrongAt: last });
    assert.equal(useHint(wrongLast), LAST_CELL_MSG);
    assert.equal(wrongLast.hints, 0);
    // two squares left: the hint applies and counts
    const other = st.puzzles[0].given.findIndex((g, k) => !g && k !== last);
    const two = startRound(MINI4, { now: T0 });
    fillGrid(two, { leave: [last, other] });
    assert.equal(useHint(two), h.text);
    assert.equal(two.hints, 1);
    assert.equal(two.puzzles[0].cells[last], h.reveals.value);
    // one square left but another one wrong: the hint doesn't finish the puzzle, so it applies
    const wrongElsewhere = startRound(MINI4, { now: T0 });
    fillGrid(wrongElsewhere, { leave: [last], wrongAt: other });
    assert.equal(useHint(wrongElsewhere), h.text);
    assert.equal(wrongElsewhere.hints, 1);
  });

  test('nonogram: a hint that would complete the picture is refused, not counted and not used up', () => {
    const puzzle = NONO.puzzles[0];
    const h = puzzle.hints[0];
    const target = h.reveals.row * 5 + h.reveals.col;
    const sol = puzzle.solution.cells.join('');
    const fillAllBut = (st, skip) => {
      for (let i = 0; i < sol.length; i++) if (sol[i] === '#' && !skip.includes(i)) setCell(st, i, 1);
    };
    // Everything right except what the first hint reveals (a filled square left blank; or, for a
    // "stays empty" hint, the picture already complete): the hint would finish it.
    const st = startRound(NONO, { now: T0 });
    fillAllBut(st, h.reveals.filled ? [target] : []);
    assert.equal(useHint(st), LAST_CELL_MSG);
    assert.equal(st.msg, LAST_CELL_MSG);
    assert.equal(st.hints, 0);
    assert.equal(st.puzzles[0].cells[target], 0, 'the square is untouched');
    assert.equal(st.puzzles[0].hintNext, 0, 'the hint is not used up');
    assert.equal(useHint(st), LAST_CELL_MSG);
    assert.equal(check(st, T0 + s(1)), h.reveals.filled ? '1 more square to fill.' : 'Solved with 5:59 left on the clock.', 'the round goes on as it was');
    // one more filled square missing: the first hint applies and counts
    const another = [...sol].findIndex((c, i) => c === '#' && i !== target);
    const two = startRound(NONO, { now: T0 });
    fillAllBut(two, h.reveals.filled ? [target, another] : [another]);
    assert.equal(useHint(two), h.text);
    assert.equal(two.hints, 1);
    assert.equal(two.puzzles[0].cells[target], h.reveals.filled ? 1 : 2);
  });
});

describe('round-lib: check', () => {
  test('mini grid: wrong cells are marked and counted as a miss; empties are only reported', () => {
    const st = startRound(MINI4, { now: T0 });
    const i = firstEmpty(st);
    fillGrid(st, { wrongAt: i, leave: [] });
    assert.equal(check(st, T0 + s(10)), '1 square doesn’t fit yet.');
    assert.equal(st.puzzles[0].wrong[i], true);
    assert.equal(st.misses, 1);
    assert.equal(st.status, 'playing');
    const st2 = startRound(MINI4, { now: T0 });
    const empties = st2.puzzles[0].given.map((g, k) => (g ? -1 : k)).filter((k) => k >= 0).slice(0, 2);
    fillGrid(st2, { leave: empties });
    assert.equal(check(st2, T0 + s(10)), '2 squares still empty.');
    assert.equal(st2.misses, 0);
    fillGrid(st2, { leave: [empties[0]] });
    assert.equal(check(st2, T0 + s(10)), '1 square still empty.');
  });

  test('mini grid: a full, right grid is done, with the time left in the message', () => {
    const st = startRound(MINI4, { now: T0 });
    fillGrid(st);
    assert.equal(check(st, T0 + s(48)), 'Solved with 7:12 left on the clock.');
    assert.equal(st.status, 'done');
    assert.equal(st.puzzles[0].solved, true);
    assert.equal(st.endedAt, T0 + s(48));
  });

  test('nonogram: wrongly filled cells are marked; missing ones counted; then done', () => {
    const st = startRound(NONO, { now: T0 });
    const extra = firstBlank(NONO.puzzles[0]);
    fillNonogram(st, { extra });
    assert.equal(check(st, T0 + s(10)), '1 square shouldn’t be filled.');
    assert.equal(st.puzzles[0].wrong[extra], true);
    assert.equal(st.misses, 1);
    setCell(st, extra, 2);
    const some = NONO.puzzles[0].solution.cells.join('').indexOf('#');
    setCell(st, some, 0);
    assert.equal(check(st, T0 + s(10)), '1 more square to fill.');
    assert.equal(st.misses, 1, 'a missing square is not a miss');
    setCell(st, some, 1);
    assert.equal(check(st, T0 + s(100)), 'Solved with 4:20 left on the clock.');
    assert.equal(st.status, 'done');
  });

  test('IQ: nothing picked, a wrong pick (greyed out, a miss), then the right one', () => {
    const st = startRound(MATRIX, { now: T0 });
    assert.equal(check(st, T0 + s(5)), 'Pick an option first.');
    assert.equal(st.misses, 0);
    const wrong = wrongOption(MATRIX);
    pickOption(st, wrong);
    assert.equal(check(st, T0 + s(6)), 'Not that one. Check the row, the column and the colour.');
    assert.equal(st.puzzles[0].out[wrong], true);
    assert.equal(st.puzzles[0].pick, -1);
    assert.equal(st.misses, 1);
    const a = answerOf(MATRIX);
    pickOption(st, a);
    const msg = check(st, T0 + s(60));
    assert.equal(msg, `Yes: ${'ABCDEF'[a]}: ${optionText(MATRIX.puzzles[0], a)}. ${MATRIX.puzzles[0].solution.rule} Solved with 5:00 left on the clock.`);
    assert.equal(st.status, 'done');
  });

  test('IQ sequence: the option is its number; a miss says to look at the gaps', () => {
    const st = startRound(SEQUENCE, { now: T0 });
    pickOption(st, wrongOption(SEQUENCE));
    assert.equal(check(st, T0 + s(6)), 'Not that one. Look at the gaps between the numbers again.');
    const a = answerOf(SEQUENCE);
    assert.equal(optionText(SEQUENCE.puzzles[0], a), String(SEQUENCE.puzzles[0].board.options[a]));
    pickOption(st, a);
    assert.match(check(st, T0 + s(6)), /^Yes: [A-F]: -?\d+\. /);
  });

  test('pieceText and optionText in words', () => {
    assert.equal(pieceText({ shape: 'triangle', count: 3, color: 'rosy', fill: 'solid' }), '3 rosy triangles');
    assert.equal(pieceText({ shape: 'circle', count: 1, color: 'teal', fill: 'outline' }), '1 outline teal circle');
    assert.equal(pieceText({ shape: 'blob', count: 9, color: 'gold', fill: 'solid' }), '1 shape');
    assert.equal(pieceText(null), 'nothing');
    assert.equal(optionText({ board: { type: 'sequence', options: [1, 'x'] } }, 1), '?');
  });
});

describe('round-lib: give up, reveal, retry and the result line', () => {
  test('give up: stuck, gave-up, the design’s message; the line says gave-up and passes the server’s check', () => {
    const st = startRound(MINI4, { mode: 'team', now: T0 });
    giveUp(st, T0 + s(33));
    assert.equal(st.status, 'stuck');
    assert.equal(st.stuckBy, 'gave-up');
    assert.equal(st.msg, 'No problem. See the answer, or have another go?');
    const line = resultOf(st);
    passes(line);
    assert.deepEqual(line, { date: WED, slot: 'day', round: 1, kind: 'logic', format: 'mini-grid', difficulty: 3, mode: 'team', result: 'gave-up', hints: 0, time_s: 33, puzzles: 1, solved: 0, at: new Date(T0 + s(33)).toISOString() });
    assert.equal(giveUp(st, T0 + s(40)).endedAt, T0 + s(33), 'giving up twice changes nothing');
    const n = startRound(NONO, { now: T0 });
    giveUp(n, T0 + s(1));
    assert.equal(n.msg, 'No problem. See the picture, or have another go?');
  });

  test('reveal after a give-up: the board shows the solution and the round is revealed', () => {
    const st = startRound(MINI4, { now: T0 });
    giveUp(st, T0 + s(20));
    reveal(st, T0 + s(25));
    assert.equal(st.status, 'revealed');
    assert.deepEqual(st.puzzles[0].cells, MINI4.puzzles[0].solution.grid.flat());
    assert.equal(st.msg, 'Here’s the answer. Tomorrow’s game is a new kind.');
    const line = resultOf(st);
    passes(line);
    assert.equal(line.result, 'revealed');
    assert.equal(line.time_s, 20, 'the clock stopped at the give-up');
    assert.equal(line.solved, 0);
    const n = startRound(NONO, { now: T0 });
    reveal(n, T0 + s(5));
    assert.equal(n.status, 'revealed');
    assert.deepEqual(n.puzzles[0].cells, NONO.puzzles[0].solution.cells.join('').split('').map((c) => (c === '#' ? 1 : 0)));
    assert.equal(n.msg, 'Here’s the picture. Tomorrow’s game is a new kind.');
    assert.equal(resultOf(n).result, 'revealed', 'reveal while playing counts as revealed');
    const iq = startRound(MATRIX, { now: T0 });
    giveUp(iq, T0 + s(5));
    reveal(iq, T0 + s(9));
    const a = answerOf(MATRIX);
    assert.equal(iq.puzzles[0].pick, a);
    assert.equal(iq.msg, `The answer is ${'ABCDEF'[a]}: ${optionText(MATRIX.puzzles[0], a)}. ${MATRIX.puzzles[0].solution.rule}`);
  });

  test('reveal after a time-out is revealed too; a done round cannot be revealed', () => {
    const st = startRound(MINI4, { now: T0 });
    tick(st, T0 + s(480));
    reveal(st, T0 + s(490));
    assert.equal(resultOf(st).result, 'revealed');
    assert.equal(resultOf(st).time_s, 480);
    const done = startRound(MINI4, { now: T0 });
    fillGrid(done);
    check(done, T0 + s(10));
    reveal(done, T0 + s(11));
    assert.equal(done.status, 'done');
  });

  test('clean: every puzzle first try, no hints, no wrong checks; a hint or a wrong check makes it assisted', () => {
    const clean = startRound(MINI4, { now: T0 });
    fillGrid(clean);
    check(clean, T0 + s(213));
    const line = resultOf(clean);
    passes(line);
    assert.equal(line.result, 'clean');
    assert.equal(line.time_s, 213);
    assert.equal(line.solved, 1);

    const hinted = startRound(MINI4, { now: T0 });
    useHint(hinted);
    fillGrid(hinted);
    check(hinted, T0 + s(100));
    assert.equal(resultOf(hinted).result, 'assisted');
    assert.equal(resultOf(hinted).hints, 1);

    const missed = startRound(MINI4, { now: T0 });
    const i = firstEmpty(missed);
    fillGrid(missed, { wrongAt: i });
    check(missed, T0 + s(50));
    setCell(missed, i, MINI4.puzzles[0].solution.grid.flat()[i]);
    check(missed, T0 + s(60));
    assert.equal(missed.status, 'done');
    assert.equal(resultOf(missed).result, 'assisted');
    assert.equal(resultOf(missed).hints, 0);

    const empties = startRound(MINI4, { now: T0 });
    fillGrid(empties, { leave: [firstEmpty(empties)] });
    check(empties, T0 + s(50));
    fillGrid(empties);
    check(empties, T0 + s(60));
    assert.equal(resultOf(empties).result, 'clean', 'a check that only found empties is not a wrong try');
  });

  test('an IQ miss makes the solve assisted', () => {
    const st = startRound(MATRIX, { now: T0 });
    pickOption(st, wrongOption(MATRIX));
    check(st, T0 + s(5));
    pickOption(st, answerOf(MATRIX));
    check(st, T0 + s(9));
    assert.equal(resultOf(st).result, 'assisted');
  });

  test('resultOf is null while playing; the line keeps the mode the round ended in', () => {
    const st = startRound(MINI4, { mode: 'race', now: T0 });
    assert.equal(resultOf(st), null);
    fillGrid(st);
    check(st, T0 + s(30));
    setMode(st, 'solo');
    assert.equal(st.mode, 'solo');
    assert.equal(resultOf(st).mode, 'race');
  });

  test('retry: round + 1, the same mode and slot, a fresh board and clock', () => {
    const st = startRound(MINI4, { mode: 'team', slot: 'day', now: T0 });
    useHint(st);
    nextTip(st);
    giveUp(st, T0 + s(10));
    const again = retry(st, T0 + s(20));
    assert.equal(again.round, 2);
    assert.equal(again.mode, 'team');
    assert.equal(again.startedAt, T0 + s(20));
    assert.equal(again.status, 'playing');
    assert.equal(again.hints, 0);
    assert.equal(again.tipIndex, 0);
    assert.deepEqual(again.puzzles[0].cells, MINI4.puzzles[0].board.givens.flat());
    const third = retry(again, T0 + s(30));
    assert.equal(third.round, 3);
    fillGrid(third);
    check(third, T0 + s(40));
    passes(resultOf(third));
    assert.equal(keyOf(resultOf(third)), `${WED}/day/3`);
  });

  test('a weekend long slot keeps its slot in the line', () => {
    const st = startRound(WEEKEND, { slot: 'long', now: T0 });
    giveUp(st, T0 + s(1));
    const line = resultOf(st);
    passes(line);
    assert.equal(line.slot, 'long');
    assert.equal(line.puzzles, 3);
    assert.equal(line.kind, 'spatial');
  });
});

describe('round-lib: the long game', () => {
  test('three grids on one clock: each solve loads the next; the last one ends the round clean', () => {
    const st = startRound(TOWER, { now: T0 });
    assert.equal(roundView(st, T0).title, 'The Tower: grid 1 of 3');
    fillGrid(st);
    assert.equal(check(st, T0 + s(100)), 'Grid 1 cleared. On to grid 2 of 3.');
    assert.equal(st.index, 1);
    assert.equal(st.status, 'playing');
    assert.equal(st.startedAt, T0, 'the same clock');
    assert.equal(roundView(st, T0 + s(100)).title, 'The Tower: grid 2 of 3');
    assert.equal(roundView(st, T0 + s(100)).clock, '23:20');
    assert.deepEqual(st.puzzles[1].cells, TOWER.puzzles[1].board.givens.flat(), 'a fresh second board');
    fillGrid(st);
    assert.equal(check(st, T0 + s(200)), 'Grid 2 cleared. On to grid 3 of 3.');
    fillGrid(st);
    assert.equal(check(st, T0 + s(300)), 'All three grids cleared with 20:00 left on the clock.');
    assert.equal(st.status, 'done');
    const line = resultOf(st);
    passes(line);
    assert.equal(line.puzzles, 3);
    assert.equal(line.solved, 3);
    assert.equal(line.result, 'clean');
    assert.equal(line.time_s, 300);
    assert.equal(rewardText(line), 'The Tower, cleared · +120 XP');
  });

  test('a hint on grid 1 makes the whole run assisted; hints count across the run', () => {
    const st = startRound(TOWER, { now: T0 });
    useHint(st);
    for (let k = 0; k < 3; k++) {
      fillGrid(st);
      check(st, T0 + s(100 * (k + 1)));
    }
    assert.equal(st.status, 'done');
    useHint(st);
    assert.equal(resultOf(st).hints, 1);
    assert.equal(resultOf(st).result, 'assisted');
    assert.equal(rewardText(resultOf(st)), 'The Tower, cleared with 1 hint · +60 XP');
  });

  test('giving up on grid 2 keeps the one solved; the reward says 1 of 3', () => {
    const st = startRound(TOWER, { now: T0 });
    fillGrid(st);
    check(st, T0 + s(100));
    giveUp(st, T0 + s(150));
    const line = resultOf(st);
    passes(line);
    assert.equal(line.solved, 1);
    assert.equal(line.result, 'gave-up');
    assert.equal(rewardText(line), '1 of 3 grids · +20 XP');
    reveal(st, T0 + s(160));
    assert.deepEqual(st.puzzles[1].cells, TOWER.puzzles[1].solution.grid.flat(), 'the current grid is revealed');
    assert.equal(resultOf(st).result, 'revealed');
    assert.equal(resultOf(st).solved, 1);
  });

  test('the time limit covers the whole run', () => {
    const st = startRound(TOWER, { now: T0 });
    fillGrid(st);
    check(st, T0 + s(1400));
    tick(st, T0 + s(1500));
    assert.equal(st.status, 'stuck');
    assert.equal(resultOf(st).result, 'timed-out');
    assert.equal(resultOf(st).solved, 1);
    assert.equal(resultOf(st).time_s, 1500);
  });

  test('a weekend long game of nonograms: pictures, and the long game rather than the Tower', () => {
    const st = startRound(WEEKEND, { slot: 'long', now: T0 });
    const v = roundView(st, T0);
    assert.equal(v.title, 'The long game: picture 1 of 3');
    assert.equal(v.kicker, 'Saturday · The long game');
    assert.equal(v.ribbon, 'Weekend long game');
    fillNonogram(st);
    assert.equal(check(st, T0 + s(10)), 'Picture 1 done. On to picture 2 of 3.');
    fillNonogram(st);
    check(st, T0 + s(20));
    fillNonogram(st);
    assert.equal(check(st, T0 + s(30)), 'All three pictures done with 24:30 left on the clock.');
    assert.equal(rewardText(resultOf(st)), 'The long game, cleared · +120 XP');
  });
});

describe('round-lib: the reward', () => {
  const line = (over) => ({ date: WED, slot: 'day', round: 1, kind: 'logic', format: 'mini-grid', difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 100, puzzles: 1, solved: 1, at: '2026-12-02T18:00:00.000Z', ...over });

  test('XP by the server’s rules', () => {
    assert.equal(xpOf(line()), XP.clean);
    assert.equal(xpOf(line({ result: 'assisted' })), XP.solved);
    assert.equal(xpOf(line({ result: 'clean', puzzles: 3, solved: 3 })), 120);
    assert.equal(xpOf(line({ result: 'gave-up', puzzles: 3, solved: 2 })), 40);
    assert.equal(xpOf(line({ result: 'revealed', solved: 0 })), XP.showedUp);
    assert.equal(xpOf(null), XP.showedUp);
  });

  test('the window’s reward lines', () => {
    assert.equal(rewardText(line()), 'Clean solve · +40 XP toward your rank');
    assert.equal(rewardText(line({ result: 'assisted', hints: 2 })), 'Solved with 2 hints · +20 XP');
    assert.equal(rewardText(line({ result: 'assisted', hints: 1 })), 'Solved with 1 hint · +20 XP');
    assert.equal(rewardText(line({ result: 'assisted', hints: 0 })), 'Solved, not first try · +20 XP');
    assert.equal(rewardText(line({ date: FRI, puzzles: 3, solved: 3 })), 'The Tower, cleared · +120 XP');
    assert.equal(rewardText(line({ date: SAT, slot: 'long', puzzles: 3, solved: 3 })), 'The long game, cleared · +120 XP');
    assert.equal(rewardText(line({ date: FRI, puzzles: 3, solved: 3, result: 'assisted', hints: 3 })), 'The Tower, cleared with 3 hints · +60 XP');
    assert.equal(rewardText(line({ date: FRI, puzzles: 3, solved: 3, result: 'assisted' })), 'The Tower, cleared, not first try · +60 XP');
    assert.equal(rewardText(line({ date: FRI, puzzles: 3, solved: 2, result: 'timed-out' })), '2 of 3 grids · +40 XP');
    assert.equal(rewardText(line({ date: FRI, puzzles: 3, solved: 1, result: 'revealed', format: 'nonogram' })), '1 of 3 pictures · +20 XP');
    assert.equal(rewardText(line({ result: 'revealed', solved: 0 })), 'Showed up · +5 XP');
    assert.equal(rewardText(line({ result: 'gave-up', solved: 0 })), 'Showed up · +5 XP');
    assert.equal(rewardText(null), '');
  });

  test('only round 1 counts: a replay says so instead of promising XP', () => {
    assert.equal(rewardText(line({ round: 2 })), 'Clean solve · practice round, no XP');
    assert.equal(rewardText(line({ round: 3, result: 'assisted', hints: 1 })), 'Solved with 1 hint · practice round, no XP');
  });

  test('weekdayOf', () => {
    assert.equal(weekdayOf(FRI), 'fri');
    assert.equal(weekdayOf(SAT), 'sat');
    assert.equal(weekdayOf('nope'), null);
  });
});

describe('round-lib: Wila', () => {
  test('the teammate tips: the first, then the next on request, round and round; never counted as a hint', () => {
    const st = startRound(MINI6, { mode: 'team', now: T0 });
    const tips = MINI6.wila.teammate_tips;
    assert.ok(tips.length >= 2);
    assert.equal(teamTip(st), tips[0]);
    assert.equal(nextTip(st), tips[1]);
    for (let k = 1; k < tips.length; k++) nextTip(st);
    assert.equal(teamTip(st), tips[0], 'round and round');
    assert.equal(st.hints, 0);
    const none = startRound({ ...MINI6, wila: { nudge: '', teammate_tips: [], race_pace_s: 100 } }, { now: T0 });
    assert.equal(teamTip(none), '');
    assert.equal(nextTip(none), '');
    const one = startRound({ ...MINI6, wila: { teammate_tips: ['only'] } }, { now: T0 });
    assert.equal(nextTip(one), 'only');
    assert.equal(one.tipIndex, 0);
  });

  test('the race: a fraction of race_pace_s, squares for a mini grid, rows for a nonogram, an answer for IQ', () => {
    const st = startRound(MINI4, { mode: 'race', now: T0 });
    const pace = MINI4.wila.race_pace_s;
    const empties = MINI4.puzzles[0].board.givens.flat().filter((v) => !v).length;
    assert.deepEqual(wilaRace(st, T0), { fraction: 0, count: 0, total: empties, text: `0 of ${empties} squares`, bar: true });
    const half = wilaRace(st, T0 + (pace * 1000) / 2);
    assert.equal(half.fraction, 0.5);
    assert.equal(half.count, Math.floor(empties / 2));
    const past = wilaRace(st, T0 + s(pace + 100));
    assert.equal(past.fraction, 1);
    assert.equal(past.text, `${empties} of ${empties} squares`);
    const n = startRound(NONO10, { mode: 'race', now: T0 });
    assert.equal(wilaRace(n, T0 + s(NONO10.wila.race_pace_s)).text, '10 of 10 rows');
    const iq = startRound(MATRIX, { mode: 'race', now: T0 });
    assert.equal(wilaRace(iq, T0 + s(10)).text, 'Wila is still thinking…');
    assert.equal(wilaRace(iq, T0 + s(10)).bar, false);
    assert.equal(wilaRace(iq, T0 + s(MATRIX.wila.race_pace_s)).text, 'Wila has locked in an answer');
    const tower = startRound(TOWER, { mode: 'race', now: T0 });
    assert.equal(wilaRace(tower, T0).total, TOWER.puzzles.reduce((a, p) => a + p.board.givens.flat().filter((v) => !v).length, 0));
    const iqLong = startRound(makeDay({ format: 'iq-patterns', difficulty: 4, date: FRI, long: true, seed: 2 }), { mode: 'race', now: T0 });
    assert.equal(wilaRace(iqLong, T0 + s(700)).text, 'Wila has answered 2 of 3');
  });

  test('the race freezes when the round ends and has no effect on the result; a bad pace falls back to the limit', () => {
    const st = startRound(MINI4, { mode: 'race', now: T0 });
    fillGrid(st);
    check(st, T0 + s(10));
    assert.equal(wilaRace(st, T0 + s(10_000)).fraction, wilaRace(st, T0 + s(10)).fraction);
    assert.equal(resultOf(st).result, 'clean');
    assert.match(st.msg, / You beat Wila to it\.$/);
    const slow = startRound(MINI4, { mode: 'race', now: T0 });
    fillGrid(slow);
    check(slow, T0 + s(MINI4.wila.race_pace_s + 1));
    assert.match(slow.msg, / Wila got there first\.$/);
    const bad = startRound({ ...MINI4, wila: { race_pace_s: 'fast' } }, { mode: 'race', now: T0 });
    assert.equal(wilaRace(bad, T0 + s(240)).fraction, 0.5);
  });
});

describe('round-lib: the view', () => {
  test('kicker, title, ribbon, rules, footer and the timer for a weekday game', () => {
    const st = startRound(MINI4, { now: T0 });
    const v = roundView(st, T0 + s(5));
    assert.equal(v.kicker, 'Today · Logic');
    assert.equal(v.title, 'Mini grid');
    assert.equal(v.ribbon, 'Today’s game');
    assert.equal(v.rules, MINI4.puzzles[0].rules);
    assert.equal(v.clock, '07:55');
    assert.equal(v.low, false);
    assert.equal(v.actions, 'playing');
    assert.equal(v.foot, 'Round 1 · checked: exactly one solution');
    assert.equal(v.reward, '');
    assert.equal(v.tip, '');
    assert.equal(v.race, null);
    assert.equal(v.format, 'mini-grid');
    assert.equal(v.puzzleCount, 1);
    assert.equal(v.hintsUsed, 0);
    assert.equal(roundView(st, T0 + s(480 - LOW_SECS)).low, true);
    assert.equal(roundView(startRound(MATRIX, { now: T0 }), T0).foot, 'Round 1 · checked: exactly one option fits');
    assert.equal(roundView(startRound(SEQUENCE, { now: T0 }), T0).kicker, 'Today · Numbers');
  });

  test('a spare or sample day says so in the footer', () => {
    assert.equal(roundView(startRound({ ...MINI4, spare: true }, { now: T0 }), T0).foot, 'Round 1 · spare puzzle, checked: exactly one solution');
    assert.equal(roundView(startRound({ ...MINI4, spare: true, sample: true }, { now: T0 }), T0).foot, 'Round 1 · sample puzzle, checked: exactly one solution');
  });

  test('the Friday long game: kicker, title and ribbon', () => {
    const v = roundView(startRound(TOWER, { now: T0 }), T0);
    assert.equal(v.kicker, 'Friday · The long game');
    assert.equal(v.title, 'The Tower: grid 1 of 3');
    assert.equal(v.ribbon, 'Friday long game');
    assert.equal(v.long, true);
  });

  test('the action row and the reward follow the status; Wila’s box follows the mode', () => {
    const st = startRound(MINI4, { mode: 'team', now: T0 });
    assert.equal(roundView(st, T0).tip, MINI4.wila.teammate_tips[0]);
    setMode(st, 'race');
    assert.equal(roundView(st, T0).tip, '');
    assert.equal(roundView(st, T0).race.total > 0, true);
    giveUp(st, T0 + s(3));
    assert.equal(roundView(st, T0 + s(3)).actions, 'stuck');
    assert.equal(roundView(st, T0 + s(3)).reward, '');
    reveal(st, T0 + s(4));
    const v = roundView(st, T0 + s(4));
    assert.equal(v.actions, 'ended');
    assert.equal(v.reward, 'Showed up · +5 XP');
    const team = startRound(MINI4, { mode: 'team', now: T0 });
    fillGrid(team);
    check(team, T0 + s(9));
    assert.equal(roundView(team, T0 + s(9)).tip, '', 'no tip once the round is over');
    assert.equal(roundView(team, T0 + s(9)).reward, 'Clean solve · +40 XP toward your rank');
  });

  test('a missing title, kind or rules leaves friendly defaults; agent strings pass through untouched (the markup layer escapes)', () => {
    const evil = '<img src=x onerror=alert(1)> & "quotes"';
    const day = clone(MINI4);
    day.title = evil;
    day.kind = evil;
    day.puzzles[0].rules = evil;
    day.puzzles[0].hints[0].text = evil;
    day.wila.teammate_tips = [evil];
    const st = startRound(day, { mode: 'team', now: T0 });
    const v = roundView(st, T0);
    assert.equal(v.title, evil);
    assert.equal(v.kicker, `Today · ${evil[0].toUpperCase()}${evil.slice(1)}`);
    assert.equal(v.rules, evil);
    assert.equal(v.tip, evil);
    assert.equal(useHint(st), evil);
    const bare = startRound({ ...MINI4, title: '  ', kind: 7 }, { now: T0 });
    assert.equal(roundView(bare, T0).title, 'Today’s game');
    assert.equal(roundView(bare, T0).kicker, 'Today · Game');
  });

  test('boardView: a 6x6 grid marks its 2 by 3 box edges; a 4x4 its 2 by 2', () => {
    const b6 = boardView(startRound(MINI6, { now: T0 }));
    assert.equal(b6.format, 'mini-grid');
    assert.equal(b6.size, 6);
    assert.equal(b6.cells.filter((c) => c.boxRight).length, 6);
    assert.equal(b6.cells.filter((c) => c.boxBottom).length, 12);
    assert.ok(b6.cells.filter((c) => c.boxRight).every((c) => c.col === 2));
    assert.ok(b6.cells.filter((c) => c.boxBottom).every((c) => c.row === 1 || c.row === 3));
    const b4 = boardView(startRound(MINI4, { now: T0 }));
    assert.equal(b4.cells.filter((c) => c.boxRight).length, 4);
    assert.equal(b4.cells.filter((c) => c.boxBottom).length, 4);
    assert.equal(b4.cells.filter((c) => c.given).length, MINI4.puzzles[0].board.givens.flat().filter(Boolean).length);
  });

  test('boardView: a nonogram’s clue lines light up when the filled runs match', () => {
    const st = startRound(NONO, { now: T0 });
    let b = boardView(st);
    assert.equal(b.rows, 5);
    assert.deepEqual(b.rowClues.map((r) => r.clue), NONO.puzzles[0].board.row_clues);
    assert.equal(b.rowClues.filter((r) => r.ok).length, 0);
    fillNonogram(st);
    b = boardView(st);
    assert.equal(b.rowClues.filter((r) => r.ok).length, 5);
    assert.equal(b.colClues.filter((c) => c.ok).length, 5);
    assert.equal(b.shown, false);
    check(st, T0 + s(1));
    assert.equal(boardView(st).shown, true);
    const partial = startRound(NONO, { now: T0 });
    const row0 = NONO.puzzles[0].solution.cells[0];
    [...row0].forEach((c, i) => c === '#' && setCell(partial, i, 1));
    assert.equal(boardView(partial).rowClues[0].ok, true);
    assert.equal(boardView(partial).rowClues[1].ok, NONO.puzzles[0].board.row_clues[1][0] === 0);
  });

  test('boardView: IQ options with letters, the pick, greyed ones, and the answer once the round is over', () => {
    const st = startRound(MATRIX, { now: T0 });
    pickOption(st, 2);
    st.puzzles[0].out[1] = true;
    let b = boardView(st);
    assert.equal(b.type, 'matrix');
    assert.deepEqual(b.options.map((o) => o.letter), ['A', 'B', 'C', 'D', 'E', 'F']);
    assert.equal(b.options[2].on, true);
    assert.equal(b.options[1].out, true);
    assert.equal(b.options.filter((o) => o.answer).length, 0);
    assert.equal(b.cells.length, 9);
    assert.equal(b.cells[8].missing, true);
    assert.equal(b.cells[8].text, 'missing piece');
    assert.equal(b.answerPiece, null);
    reveal(st, T0 + s(2));
    b = boardView(st);
    const a = answerOf(MATRIX);
    assert.equal(b.options[a].answer, true);
    assert.deepEqual(b.answerPiece, MATRIX.puzzles[0].board.options[a]);
    assert.equal(b.cells[8].text, pieceText(MATRIX.puzzles[0].board.options[a]));
    const seq = startRound(SEQUENCE, { now: T0 });
    const sb = boardView(seq);
    assert.equal(sb.type, 'sequence');
    assert.deepEqual(sb.items, SEQUENCE.puzzles[0].board.items);
    assert.equal(sb.answerText, '');
    reveal(seq, T0 + s(1));
    assert.equal(boardView(seq).answerText, String(SEQUENCE.puzzles[0].board.options[answerOf(SEQUENCE)]));
  });

  test('boardView: the IQ hint list leaves out the hint that is still the status line', () => {
    const st = startRound(MATRIX, { now: T0 });
    const [h0, h1] = MATRIX.puzzles[0].hints;
    assert.deepEqual(boardView(st).hintTexts, []);
    useHint(st);
    assert.deepEqual(boardView(st).hintTexts, [], 'the only hint is the message');
    useHint(st);
    assert.deepEqual(boardView(st).hintTexts, [h0.text]);
    pickOption(st, 0);
    assert.deepEqual(boardView(st).hintTexts, [h0.text, h1.text], 'once the message moves on, every hint is listed');
    assert.deepEqual(st.puzzles[0].hintTexts, [h0.text, h1.text], 'the state keeps them all');
  });

  test('boardView: an unknown format renders nothing but doesn’t break the round', () => {
    const day = clone(MINI4);
    day.puzzles[0].format = 'crossword';
    const st = startRound(day, { now: T0 });
    assert.deepEqual(boardView(st), { format: null });
    assert.equal(check(st, T0), 'This puzzle can’t be checked.');
    giveUp(st, T0 + s(1));
    assert.equal(resultOf(st).format, '');
  });
});
