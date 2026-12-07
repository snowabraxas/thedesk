// The chessboard in the room (G-7): how the Games desk's signals turn into the board's state (waiting,
// done, solved), its tag (also its name for screen readers) and its row in the phone's desk list.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { boardWords } from '../app/desks/games/board-lib.js';
import { readSignals } from '../app/tv-lib.js';

const NBSP = ' ';
const EVIL = `<img src=x onerror=alert(1)>"'&<script>alert(2)</script>`;
const QUIET = { waiting: false, done: false, solved: false, tag: 'Games', short: 'Games', row: '', rowShown: '' };
const SLOTS = ['none', 'solved', 'played'];
const weekday = (day) => ({ loaded: true, game: true, weekend: false, day, long: 'none' });
const weekend = (day, long) => ({ loaded: true, game: true, weekend: true, day, long });
/** Every state the board can be in. */
const everyState = () => [
  ...SLOTS.map(weekday),
  ...SLOTS.flatMap((day) => SLOTS.map((long) => weekend(day, long))),
  { loaded: true, game: false, weekend: false, day: 'none', long: 'none' },
];

describe('boardWords: a weekday', () => {
  test('no round yet: waiting, and the tag and row say so', () => {
    assert.deepEqual(boardWords(weekday('none')), {
      waiting: true, done: false, solved: false, tag: 'Games · today’s game is waiting', short: 'Games', row: 'Today’s game is waiting', rowShown: `Today’s${NBSP}game is${NBSP}waiting`,
    });
  });

  test('solved: done and solved, "Solved today"', () => {
    assert.deepEqual(boardWords(weekday('solved')), { waiting: false, done: true, solved: true, tag: 'Games · solved today', short: 'Games', row: 'Solved today', rowShown: `Solved${NBSP}today` });
  });

  test('played but not solved (revealed, timed out, given up): done, not solved, "Played today"', () => {
    assert.deepEqual(boardWords(weekday('played')), { waiting: false, done: true, solved: false, tag: 'Games · played today', short: 'Games', row: 'Played today', rowShown: `Played${NBSP}today` });
  });

  test('no game could be served (the route answered today: null): neither waiting nor done, "No game today"', () => {
    const none = { loaded: true, game: false, weekend: false, day: 'none', long: 'none' };
    assert.deepEqual(boardWords(none), { waiting: false, done: false, solved: false, tag: 'Games · no game today', short: 'Games', row: 'No game today', rowShown: `No${NBSP}game${NBSP}today` });
    // Whatever the slots say: with no game there is nothing to play.
    assert.equal(boardWords({ ...none, day: 'solved' }).row, 'No game today');
  });
});

describe('boardWords: the weekend, two games', () => {
  test('both waiting: "2 games waiting"', () => {
    assert.deepEqual(boardWords(weekend('none', 'none')), { waiting: true, done: false, solved: false, tag: 'Games · 2 games waiting', short: 'Games', row: '2 games waiting', rowShown: `2${NBSP}games waiting` });
  });

  test('one of the two done, solved or not, in either slot: still waiting, "1 of 2 done"', () => {
    for (const [day, long] of [['solved', 'none'], ['played', 'none'], ['none', 'solved'], ['none', 'played']]) {
      assert.deepEqual(boardWords(weekend(day, long)), { waiting: true, done: false, solved: false, tag: 'Games · 1 of 2 done', short: 'Games', row: '1 of 2 done', rowShown: `1${NBSP}of${NBSP}2 done` }, `${day}/${long}`);
    }
  });

  test('both done: "Both solved" only when both were solved, else "Both done"', () => {
    assert.deepEqual(boardWords(weekend('solved', 'solved')), { waiting: false, done: true, solved: true, tag: 'Games · both solved', short: 'Games', row: 'Both solved', rowShown: `Both${NBSP}solved` });
    for (const [day, long] of [['solved', 'played'], ['played', 'solved'], ['played', 'played']]) {
      assert.deepEqual(boardWords(weekend(day, long)), { waiting: false, done: true, solved: false, tag: 'Games · both done', short: 'Games', row: 'Both done', rowShown: `Both${NBSP}done` }, `${day}/${long}`);
    }
  });

  test('every combination of the two slots: waiting while either has no round, done once neither has, solved when both are', () => {
    for (const day of SLOTS) for (const long of SLOTS) {
      const w = boardWords(weekend(day, long));
      assert.equal(w.waiting, day === 'none' || long === 'none', `${day}/${long} waiting`);
      assert.equal(w.done, day !== 'none' && long !== 'none', `${day}/${long} done`);
      assert.equal(w.solved, day === 'solved' && long === 'solved', `${day}/${long} solved`);
      assert.notEqual(w.waiting, w.done, 'never both, never neither, while there is a game');
      assert.ok(w.row, 'always something to say on a weekend with a game');
    }
  });

  test('a weekday never reads the long slot', () => {
    assert.deepEqual(boardWords({ ...weekday('none'), long: 'solved' }), boardWords(weekday('none')));
    assert.deepEqual(boardWords({ ...weekday('solved'), long: 'none' }), boardWords(weekday('solved')));
  });
});

describe('boardWords: quiet when there is nothing to say', () => {
  test('no signals, junk, a list, a string: the name alone, no row, never an error', () => {
    for (const junk of [null, undefined, 'x', 42, true, [], {}, () => {}, { loaded: 'yes' }]) assert.deepEqual(boardWords(junk), QUIET, String(junk));
  });

  test('not loaded (the first fetch has not answered, or has never worked): quiet, whatever else the signals say', () => {
    // The page says loaded only with today's answer and her progress both in: with the progress unread (a 500,
    // the file unreadable) the slots read "none" from a blank history, and a quiet board is the only honest one.
    assert.deepEqual(boardWords({ ...weekday('none'), loaded: false }), QUIET, 'today fetched, the progress not: never "today’s game is waiting"');
    assert.deepEqual(boardWords({ ...weekend('solved', 'solved'), loaded: false }), QUIET);
    assert.deepEqual(boardWords({ game: true, weekend: false, day: 'none', long: 'none' }), QUIET, 'loaded missing');
  });

  test('a slot state it does not know is quiet, never a guess', () => {
    assert.deepEqual(boardWords(weekday('won')), QUIET);
    assert.deepEqual(boardWords(weekday(null)), QUIET);
    assert.deepEqual(boardWords({ ...weekend('none', undefined) }), QUIET, 'a weekend needs both slots');
    assert.deepEqual(boardWords(weekend('solved', 2)), QUIET);
  });

  test('readSignals hands over null when asking throws, so a broken page leaves a quiet board', () => {
    assert.deepEqual(boardWords(readSignals(() => { throw new Error('boom'); })), QUIET);
    assert.deepEqual(boardWords(readSignals(undefined)), QUIET);
    assert.deepEqual(boardWords(readSignals(() => weekday('none'))), boardWords(weekday('none')));
  });

  test('another name goes into the tag and the quiet board alike', () => {
    assert.equal(boardWords(weekday('none'), 'Puzzles').tag, 'Puzzles · today’s game is waiting');
    assert.equal(boardWords(weekday('none'), 'Puzzles').short, 'Puzzles');
    assert.deepEqual(boardWords(null, 'Puzzles'), { ...QUIET, tag: 'Puzzles', short: 'Puzzles' });
  });
});

describe('boardWords: the words themselves', () => {
  test('short (the tag on a touch screen) is always the name, and always the start of the tag', () => {
    // So the words on screen are the first words of the button's name (WCAG 2.5.3) and "tap Games" works;
    // the mark on the board and the desk-list row say the state there.
    for (const s of everyState()) {
      const w = boardWords(s);
      assert.equal(w.short, 'Games', JSON.stringify(s));
      assert.ok(w.tag.startsWith(w.short), `${w.tag} starts with ${w.short}`);
    }
    assert.equal(boardWords(null).short, 'Games');
  });

  test('the tag is the name, a middle dot and the row with its first letter lowered; the quiet board has no dot', () => {
    for (const s of everyState()) {
      const w = boardWords(s);
      assert.equal(w.tag, `Games · ${w.row[0].toLowerCase()}${w.row.slice(1)}`, JSON.stringify(s));
      assert.doesNotMatch(w.tag, /Games · [A-Z]/, 'the row reads as a sentence; the tag as a label');
    }
    assert.equal(boardWords(null).tag, 'Games');
  });

  test('rowShown pairs the words with no-break spaces and allows one break in the long rows, so a 320px row wraps to two tidy lines and never overflows; row keeps normal spaces for the aria-label', () => {
    // At 320 (touch) "Today’s game is waiting" is 150px in a 137px box: whole, it overflowed into the row's
    // padding; paired, it wraps to "Today’s game" / "is waiting" (N6: the state wraps, the name never shrinks).
    const PAIRS = { 'Today’s game is waiting': ['Today’s game', 'is waiting'], '2 games waiting': ['2 games', 'waiting'], '1 of 2 done': ['1 of 2', 'done'] };
    for (const s of everyState()) {
      const w = boardWords(s);
      assert.doesNotMatch(w.row, / /, w.row);
      assert.equal(w.rowShown.replace(/ /g, ' '), w.row, 'the same words');
      const parts = w.rowShown.split(' ');
      assert.ok(parts.length <= 2, `at most one break: ${w.rowShown}`);
      assert.deepEqual(parts.map((p) => p.replace(/ /g, ' ')), PAIRS[w.row] || [w.row], w.row);
      for (const p of parts) assert.ok(p.length, 'never a break at either end');
    }
    assert.equal(boardWords(null).rowShown, '');
  });

  test('every row and tag is one of the house’s own lines: plain words, a curly apostrophe, never a day file’s text', () => {
    const rows = new Set(everyState().map((s) => boardWords(s).row));
    assert.deepEqual([...rows].sort(), ['1 of 2 done', '2 games waiting', 'Both done', 'Both solved', 'No game today', 'Played today', 'Solved today', 'Today’s game is waiting']);
    for (const row of rows) assert.doesNotMatch(row, /'/, `straight apostrophe in ${row}`);
    // Signals carrying text (a kind, a nudge, anything an agent wrote) change nothing: only the five known keys are read.
    const evil = { ...weekday('none'), kind: EVIL, nudge: EVIL, name: EVIL, row: EVIL, tag: EVIL, day: 'none' };
    assert.deepEqual(boardWords(evil), boardWords(weekday('none')));
    const w = boardWords({ ...weekend('solved', 'played'), wila: { nudge: EVIL } });
    assert.doesNotMatch(w.tag + w.row + w.rowShown, /[<>&"]/);
  });

  test('a solved board is always a done board, and a waiting board is never done', () => {
    for (const s of everyState()) {
      const w = boardWords(s);
      if (w.solved) assert.ok(w.done, JSON.stringify(s));
      if (w.waiting) assert.ok(!w.done, JSON.stringify(s));
    }
  });
});
