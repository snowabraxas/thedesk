// The chessboard in the room (G-7): whether today's game is waiting or done, in words, from the Games
// desk's signals. Pure: no DOM, no network. Imported by app.js in the browser and by
// test/games-board-lib.test.js in Node; tv-lib.js (the TV) is its model.
//
// The signals come from games.signals() (desks/games/page.js): { loaded, game, weekend, day, long },
// where `loaded` says the first load has finished with both today's answer and Snow's progress in (a
// failed progress read keeps the board quiet until a later read works: without her progress the house
// can't claim she hasn't played), `game` that a game could be
// served (false when the route answered `today: null`, sources.today "none"), `weekend` that a long
// game exists too (Saturday and Sunday: two games, the `day` slot and the `long` slot), and `day` and
// `long` are each that slot's state for today's date from the progress history (slotState in
// page-lib.js): 'none' (no round recorded), 'solved' (a recorded round solved every puzzle: clean or
// assisted) or 'played' (a recorded round that wasn't: revealed, timed-out, gave-up).
// Nothing from a day file (kinds, Wila's nudge) reaches these words: they are the house's own.

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NBSP = ' ';
const SLOT_STATES = ['none', 'solved', 'played'];
const lowerFirst = (s) => s[0].toLowerCase() + s.slice(1);
// Where the long rows may break when drawn (the short ones fit a 320px row whole).
const PAIRS = { 'Today’s game is waiting': ['Today’s game', 'is waiting'], '2 games waiting': ['2 games', 'waiting'], '1 of 2 done': ['1 of 2', 'done'] };
const shown = (row) => (PAIRS[row] || [row]).map((part) => part.replace(/ /g, NBSP)).join(' ');

/**
 * How the chessboard shows in the room, and what its name and its desk-list row say.
 * - waiting: a game of the day is still to be played (the weekday's, or one of the weekend's two)
 * - done: every game of the day has a round recorded (solved or not)
 * - solved: every game of the day has a solved round
 * - row: the words in the phone's desk list (and in the row's name for screen readers):
 *   "Today’s game is waiting", "Solved today", "Played today", "No game today"; the weekend's
 *   "2 games waiting", "1 of 2 done", "Both solved", "Both done"
 * - rowShown: the row as drawn: its words paired with no-break spaces, with one break allowed in the long
 *   rows ("Today’s game" / "is waiting", "2 games" / "waiting", "1 of 2" / "done"), so a narrow row (a
 *   320px phone) wraps to two tidy lines and never breaks mid-pair or overflows its box (N6)
 * - tag: the label above the chessboard, which is also its name for screen readers, so the state
 *   never relies on colour or the mark alone: "Games · today’s game is waiting", "Games · solved today"...
 * - short: the label on a touch screen, where every tag shows at once and the room is small: always
 *   the name (the mark on the board and the desk-list row say the state there, as the laptop's badge
 *   does for the Product Feed). Always the start of `tag`, so the words on screen are the first
 *   words of the button's name.
 * Anything unusable (no signals, junk, not loaded yet, a fetch that never worked) is a quiet board,
 * never an error: the name alone, no row.
 * @returns {{ waiting: boolean, done: boolean, solved: boolean, tag: string, short: string, row: string, rowShown: string }}
 */
export function boardWords(signals, name = 'Games') {
  const quiet = { waiting: false, done: false, solved: false, tag: name, short: name, row: '', rowShown: '' };
  const s = isPlainObject(signals) ? signals : null;
  if (!s || s.loaded !== true) return quiet;
  let waiting = false;
  let done = false;
  let solved = false;
  let row;
  if (s.game !== true) row = 'No game today';
  else if (!SLOT_STATES.includes(s.day) || (s.weekend === true && !SLOT_STATES.includes(s.long))) return quiet;
  else if (s.weekend !== true) {
    waiting = s.day === 'none';
    done = !waiting;
    solved = s.day === 'solved';
    row = waiting ? 'Today’s game is waiting' : solved ? 'Solved today' : 'Played today';
  } else {
    const played = [s.day, s.long].filter((x) => x !== 'none').length;
    waiting = played < 2;
    done = played === 2;
    solved = s.day === 'solved' && s.long === 'solved';
    row = played === 0 ? '2 games waiting' : played === 1 ? '1 of 2 done' : solved ? 'Both solved' : 'Both done';
  }
  return { waiting, done, solved, tag: `${name} · ${lowerFirst(row)}`, short: name, row, rowShown: shown(row) };
}
