// The game window in the page: mounts round-lib.js's state into a container, redraws it through
// window-html.js (which escapes every agent string), runs the one-second clock and wires the mouse
// and keyboard. The clock counts real time from now(), so a tab that sat in the background is right
// when it comes back. Nothing here builds markup from text: innerHTML only ever gets windowHtml().
//
// onRound(line) is called once per round, when it ends: solved (done), the answer shown (revealed),
// or, for a round that got stuck (time ran out, gave up) and is then left, through Try again or
// unmount, with its timed-out or gave-up line. The page saves the line to PUT /api/games/progress.
import { check, cycleCell, dims, giveUp, nextTip, pickOption, resultOf, retry as retryRound, reveal, roundView, setCell, setMode, startRound, tick, useHint, wilaRace, clockText, LOW_SECS } from './round-lib.js';
import { windowHtml } from './window-html.js';

const FOCUS_KEYS = ['cell', 'opt', 'act', 'mode'];
/** A finger held on a square this long clears it (a right-click does the same with a mouse). */
export const LONG_PRESS_MS = 500;
const PRESS_END = ['pointerup', 'pointercancel', 'pointerleave', 'pointermove'];

/**
 * @param {HTMLElement} container  where the window is drawn (emptied on unmount)
 * @param {{
 *   day: object,                      the day file
 *   slot?: 'day'|'long',
 *   mode?: 'solo'|'team'|'race',
 *   round?: number,                   the round number (the page counts the day's recorded rounds; a retry adds one)
 *   now?: () => number,               the clock, in ms (Date.now; a frozen one in the preview)
 *   onRound?: (line: object) => void, once per round, when it ends
 *   onMode?: (mode: string) => void,  when Snow picks another mode
 * }} options
 * @returns {{ unmount: () => void, state: () => object, retry: () => void, finish: () => void }}
 */
export function createGameWindow(container, { day, slot = 'day', mode = 'solo', round = 1, now = Date.now, onRound, onMode } = {}) {
  let state = startRound(day, { mode, slot, round, now: now() });
  let reported = false; // this round's line has gone to onRound
  let timer = null;
  let cursor = firstEditable(); // the cell or option that keeps the tab stop (roving tabindex)
  let puzzleIndex = state.index;
  let press = null; // a finger held on a square: { i, cleared, x, y, timer }

  function firstEditable() {
    const ps = state.puzzles[state.index];
    if (!ps) return 0;
    const i = ps.given.findIndex((g) => !g);
    return i < 0 ? 0 : i;
  }
  const currentPuzzle = () => (Array.isArray(state.day.puzzles) ? state.day.puzzles[state.index] : null) || {};

  /* ---------- drawing ---------- */

  // Redraws the whole window; the keyboard focus goes back to the same cell, option or button, or to
  // the new action row's first button when the one it was on is gone (Check became Play another round).
  function draw() {
    const a = document.activeElement;
    const key = a && container.contains(a) ? FOCUS_KEYS.find((k) => a.dataset[k] !== undefined) : null;
    const val = key ? a.dataset[key] : '';
    if (state.index !== puzzleIndex) {
      puzzleIndex = state.index;
      cursor = firstEditable();
    }
    container.innerHTML = windowHtml(state, { ...roundView(state, now()), cursor });
    if (key && !container.contains(document.activeElement)) {
      // A cell or option that the round's end (time's up) just disabled: on to the row's main action
      // (Try again), as Check hands over to Play another round.
      const boardDone = (key === 'cell' || key === 'opt') && state.status !== 'playing';
      const again = (boardDone && container.querySelector('.gw-actions .act.primary'))
        || container.querySelector(`[data-${key}="${CSS.escape(val)}"]`)
        || container.querySelector('.gw-actions [data-act]');
      if (again) again.focus({ preventScroll: true });
    }
  }

  // Each second only the clock and Wila's race move: no redraw, so hover, focus and selection stay put.
  function drawClock() {
    const t = container.querySelector('.gw-timer');
    if (t) {
      const clock = clockText(state.left);
      t.classList.toggle('low', state.left <= LOW_SECS);
      t.setAttribute('aria-label', `Time left ${clock}`);
      const span = t.querySelector('.gw-clock');
      if (span) span.textContent = clock;
    }
    if (state.mode === 'race') {
      const race = wilaRace(state, now());
      const count = container.querySelector('.gw-racecount');
      if (count) count.textContent = race.text;
      const fill = container.querySelector('.gw-barfill');
      if (fill) fill.style.width = `${Math.round(race.fraction * 100)}%`;
    }
  }

  /* ---------- the clock and the round's end ---------- */

  function startTimer() {
    if (timer === null && state.status === 'playing') timer = setInterval(onTick, 1000);
  }
  function stopTimer() {
    if (timer !== null) clearInterval(timer);
    timer = null;
  }
  function onTick() {
    const before = state.status;
    tick(state, now());
    if (state.status !== before) {
      afterChange();
      draw();
    } else drawClock();
  }
  // After anything that may have ended the round: stop the clock and report a finished round once.
  function afterChange() {
    if (state.status === 'playing') return;
    stopTimer();
    if ((state.status === 'done' || state.status === 'revealed') && !reported) {
      reported = true;
      if (onRound) onRound(resultOf(state));
    }
  }
  /** A stuck round that is being left (Try again, the page closing): its timed-out or gave-up line, once. */
  function finish() {
    if (state.status === 'stuck' && !reported) {
      reported = true;
      if (onRound) onRound(resultOf(state));
    }
  }

  /* ---------- actions ---------- */

  function act(name) {
    if (name === 'hint') useHint(state);
    else if (name === 'giveup') giveUp(state, now());
    else if (name === 'check') check(state, now());
    else if (name === 'reveal') reveal(state, now());
    else if (name === 'retry') return retry();
    else if (name === 'tip') nextTip(state);
    else return;
    afterChange();
    draw();
  }

  function retry() {
    finish();
    state = retryRound(state, now());
    reported = false;
    puzzleIndex = state.index;
    cursor = firstEditable();
    draw();
    startTimer();
  }

  function changeMode(m) {
    if (!setMode(state, m)) return;
    if (onMode) onMode(m);
    draw();
  }

  // Roving tabindex: one cell (or option) is in the tab order; the arrows move between them.
  function moveCursor(key, to) {
    const items = [...container.querySelectorAll(`[data-${key}]`)];
    const target = items.find((el) => Number(el.dataset[key]) === to);
    if (!target) return;
    for (const el of items) el.setAttribute('tabindex', el === target ? '0' : '-1');
    cursor = to;
    target.focus({ preventScroll: true });
  }

  function onClick(e) {
    const b = e.target.closest('button');
    if (!b || !container.contains(b)) return;
    if (b.dataset.cell !== undefined) {
      const i = Number(b.dataset.cell);
      // The click that ends a long press is not a tap: the press already cleared the square.
      if (press && press.cleared && press.i === i) {
        press = null;
        return;
      }
      if (cycleCell(state, i)) draw();
    } else if (b.dataset.opt !== undefined) {
      if (pickOption(state, Number(b.dataset.opt))) draw();
    } else if (b.dataset.act) act(b.dataset.act);
    else if (b.dataset.mode) changeMode(b.dataset.mode);
  }

  // Clearing a square without cycling through every number: a right-click, or a finger held on it
  // for about LONG_PRESS_MS. Only a square that held something counts as changed.
  function clearCell(i) {
    const ps = state.puzzles[state.index];
    if (!ps || !ps.cells.length) return false;
    const had = ps.cells[i] !== 0;
    return setCell(state, i, 0) && had;
  }
  function onContextmenu(e) {
    const b = e.target.closest('button');
    if (!b || !container.contains(b) || b.dataset.cell === undefined) return;
    e.preventDefault();
    const i = Number(b.dataset.cell);
    // A finger's long press reaches here too (the browser's own long-press menu): that is the clear.
    if (press && press.i === i) {
      clearTimeout(press.timer);
      press.cleared = true;
    }
    if (clearCell(i)) draw();
  }
  function onPointerdown(e) {
    if (press) clearTimeout(press.timer);
    press = null;
    const b = e.target.closest('button');
    if (!b || !container.contains(b) || b.dataset.cell === undefined || e.pointerType !== 'touch' || !e.isPrimary) return;
    const i = Number(b.dataset.cell);
    press = { i, cleared: false, x: e.clientX, y: e.clientY, timer: setTimeout(() => { press.cleared = true; if (clearCell(i)) draw(); }, LONG_PRESS_MS) };
  }
  // Lifting the finger before the time, or sliding it away, keeps the tap a tap (its click follows).
  function onPointerend(e) {
    if (!press || press.cleared) return;
    if (e.type === 'pointermove' && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 10) return;
    clearTimeout(press.timer);
    if (e.type !== 'pointerup') press = null;
  }

  function onKeydown(e) {
    const b = e.target.closest('button');
    if (!b || e.altKey || e.ctrlKey || e.metaKey) return;
    if (b.dataset.cell !== undefined) onCellKey(e, Number(b.dataset.cell));
    else if (b.dataset.opt !== undefined) onOptionKey(e, Number(b.dataset.opt));
  }

  // Space and Enter are left to the browser: they click the button, which cycles the cell.
  function onCellKey(e, i) {
    const puzzle = currentPuzzle();
    const { rows, cols } = dims(puzzle);
    const ps = state.puzzles[state.index];
    const format = ps && ps.format;
    const row = Math.floor(i / cols);
    const col = i % cols;
    let to = null;
    switch (e.key) {
      case 'ArrowLeft': to = col > 0 ? i - 1 : i; break;
      case 'ArrowRight': to = col < cols - 1 ? i + 1 : i; break;
      case 'ArrowUp': to = row > 0 ? i - cols : i; break;
      case 'ArrowDown': to = row < rows - 1 ? i + cols : i; break;
      case 'Home': to = row * cols; break;
      case 'End': to = row * cols + cols - 1; break;
      default: break;
    }
    if (to !== null) {
      e.preventDefault();
      moveCursor('cell', to);
      return;
    }
    let changed = false;
    if (format === 'mini-grid') {
      if (/^[1-9]$/.test(e.key) && Number(e.key) <= rows) changed = setCell(state, i, Number(e.key));
      else if (e.key === '0' || e.key === 'Backspace' || e.key === 'Delete') changed = setCell(state, i, 0);
      else return;
    } else if (format === 'nonogram') {
      const v = ps.cells[i];
      if (e.key === 'x' || e.key === 'X') changed = setCell(state, i, v === 2 ? 0 : 2);
      else if (e.key === 'f' || e.key === 'F') changed = setCell(state, i, v === 1 ? 0 : 1);
      else if (e.key === 'Backspace' || e.key === 'Delete') changed = setCell(state, i, 0);
      else return;
    } else return;
    e.preventDefault();
    if (changed) draw();
  }

  function onOptionKey(e, i) {
    const n = container.querySelectorAll('[data-opt]').length;
    if (!n) return;
    let to = null;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') to = (i - 1 + n) % n;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = (i + 1) % n;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = n - 1;
    if (to === null) return;
    e.preventDefault();
    moveCursor('opt', to);
  }

  // A click or a Tab onto a cell or option makes it the one that keeps the tab stop.
  function onFocusin(e) {
    const el = e.target;
    if (!(el instanceof Element)) return;
    const key = el.dataset.cell !== undefined ? 'cell' : el.dataset.opt !== undefined ? 'opt' : null;
    if (!key) return;
    const i = Number(el.dataset[key]);
    if (i === cursor) return;
    for (const other of container.querySelectorAll(`[data-${key}]`)) other.setAttribute('tabindex', other === el ? '0' : '-1');
    cursor = i;
  }

  container.addEventListener('click', onClick);
  container.addEventListener('contextmenu', onContextmenu);
  container.addEventListener('pointerdown', onPointerdown);
  for (const type of PRESS_END) container.addEventListener(type, onPointerend);
  container.addEventListener('keydown', onKeydown);
  container.addEventListener('focusin', onFocusin);
  draw();
  startTimer();

  return {
    /** Stops the clock, reports a stuck round and empties the container. */
    unmount() {
      stopTimer();
      finish();
      if (press) clearTimeout(press.timer);
      container.removeEventListener('click', onClick);
      container.removeEventListener('contextmenu', onContextmenu);
      container.removeEventListener('pointerdown', onPointerdown);
      for (const type of PRESS_END) container.removeEventListener(type, onPointerend);
      container.removeEventListener('keydown', onKeydown);
      container.removeEventListener('focusin', onFocusin);
      container.innerHTML = '';
    },
    state: () => state,
    retry,
    finish,
  };
}
