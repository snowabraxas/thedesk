// The game window's markup, as pure functions of round-lib.js's view: no DOM, so the tests can feed
// it hostile day files. Every value that came from a day file (titles, rules, hints, tips, the rule
// of an IQ puzzle, option numbers) goes through esc(). Attributes only ever hold our own values:
// cell and option positions, mode and action names from fixed lists, class names from fixed lists,
// and numbers we computed. The only inline styles are the grid's size (--n) and Wila's bar width.
import { esc } from '../../lib.js';
import { COLORS, FILLS, MODES, MODE_LABEL, SHAPES, roundView } from './round-lib.js';

const num = (n) => (Number.isFinite(n) ? String(n) : '0');
const pct = (f) => `${Math.round(Math.min(1, Math.max(0, Number.isFinite(f) ? f : 0)) * 100)}%`;
const clockIcon = '<svg class="gw-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6"/></svg>';

/** The ribbon over the top edge: decorative, the kicker says the same in words. */
export const ribbonHtml = (text) => `<div class="gw-ribbon" aria-hidden="true">${esc(text)}</div>`;

/** The timer pill: role="timer" with its label; rosy (class low) at 60 s and under. */
export function timerHtml(view) {
  return `<div role="timer" class="gw-timer${view.low ? ' low' : ''}" aria-label="Time left ${esc(view.clock)}">${clockIcon}<span class="gw-clock">${esc(view.clock)}</span></div>`;
}

/** Solo, With Wila, Race Wila as pressed chips. */
export function modesHtml(mode) {
  return `<div role="group" aria-label="How to play" class="gw-modes">${MODES.map((m) => `<button type="button" class="gw-chip" data-mode="${m}" aria-pressed="${mode === m ? 'true' : 'false'}">${MODE_LABEL[m]}</button>`).join('')}</div>`;
}

// cursor: the cell or option that keeps a tab stop (roving tabindex), from the DOM layer.
const tab = (i, cursor) => (i === cursor ? '0' : '-1');

/** A mini grid: role="grid" of rows of button cells, each labelled "Row 1 column 2, 3, given". */
export function gridHtml(board, cursor = 0, status = 'playing') {
  const n = board.size;
  const locked = status !== 'playing'; // stuck as well as done or revealed: input is ignored, so the cells read as disabled
  const rows = [];
  for (let r = 0; r < n; r++) {
    const cells = board.cells.slice(r * n, r * n + n).map((c) => {
      const cls = ['gw-cell', c.given ? 'given' : c.wrong ? 'wrong' : c.value ? 'entered' : 'empty', c.boxRight ? 'gw-boxr' : '', c.boxBottom ? 'gw-boxb' : ''].filter(Boolean).join(' ');
      const label = `Row ${c.row + 1} column ${c.col + 1}, ${c.value ? num(c.value) : 'empty'}${c.given ? ', given' : c.wrong ? ', doesn’t fit' : ''}`;
      return `<button type="button" role="gridcell" class="${cls}" data-cell="${num(c.i)}" aria-label="${esc(label)}" tabindex="${tab(c.i, cursor)}"${c.given || locked ? ' aria-disabled="true"' : ''}>${c.value ? num(c.value) : ''}</button>`;
    });
    rows.push(`<div role="row">${cells.join('')}</div>`);
  }
  return `<div role="grid" class="gw-grid gw-grid-${num(n)}" aria-label="${num(n)} by ${num(n)} grid" style="--n:${num(n)}">${rows.join('')}</div>`;
}

const clueText = (clue) => clue.map(num).join(', ');

/** A nonogram: the column clues as a header row, then each row's clue and its cells. Matched lines get class ok. */
export function nonogramHtml(board, cursor = 0, status = 'playing') {
  const { rows, cols } = board;
  const locked = status !== 'playing'; // stuck as well as done or revealed: input is ignored, so the cells read as disabled
  const head = board.colClues.map((c, i) => `<span role="columnheader" class="gw-clue gw-colclue${c.ok ? ' ok' : ''}" aria-label="Column ${i + 1}: ${esc(clueText(c.clue))}${c.ok ? ', matched' : ''}">${c.clue.map((v) => `<b>${num(v)}</b>`).join('')}</span>`);
  const body = [];
  for (let r = 0; r < rows; r++) {
    const rc = board.rowClues[r];
    const cells = board.cells.slice(r * cols, r * cols + cols).map((c) => {
      const look = c.wrong ? 'wrong' : c.value === 1 ? (board.shown ? 'filled shown' : 'filled') : c.value === 2 ? 'marked' : 'blank';
      const label = `Row ${c.row + 1} column ${c.col + 1}, ${c.wrong ? 'shouldn’t be filled' : c.value === 1 ? 'filled' : c.value === 2 ? 'marked empty' : 'blank'}`;
      return `<button type="button" role="gridcell" class="gw-cell gw-ncell ${look}" data-cell="${num(c.i)}" aria-label="${esc(label)}" tabindex="${tab(c.i, cursor)}"${locked ? ' aria-disabled="true"' : ''}>${c.value === 2 ? '<span aria-hidden="true">×</span>' : ''}</button>`;
    });
    body.push(`<div role="row"><span role="rowheader" class="gw-clue gw-rowclue${rc.ok ? ' ok' : ''}" aria-label="Row ${r + 1}: ${esc(clueText(rc.clue))}${rc.ok ? ', matched' : ''}">${rc.clue.map((v) => `<b>${num(v)}</b>`).join('')}</span>${cells.join('')}</div>`);
  }
  return `<div role="grid" class="gw-nono" aria-label="${num(rows)} by ${num(cols)} nonogram" style="--n:${num(cols)};--rows:${num(rows)}"><div role="row"><span class="gw-corner" aria-hidden="true"></span>${head.join('')}</div>${body.join('')}</div>`;
}

/** One piece of an IQ matrix as `count` spans: shape, colour and fill as classes from fixed lists. */
export function pieceHtml(p, size = 'md') {
  if (!p || typeof p !== 'object') return '';
  const shape = SHAPES.includes(p.shape) ? p.shape : 'square';
  const color = COLORS.includes(p.color) ? p.color : 'teal';
  const fill = FILLS.includes(p.fill) ? p.fill : 'solid';
  const count = Number.isInteger(p.count) && p.count >= 1 && p.count <= 3 ? p.count : 1;
  return `<span class="gw-piece gw-${shape} gw-${color} gw-${fill} gw-${size === 'sm' ? 'sm' : 'md'}" aria-hidden="true"></span>`.repeat(count);
}

/** The A to F options as a radiogroup; a greyed-out option is aria-disabled, the picked one aria-checked. */
export function optionsHtml(board, cursor = 0, status = 'playing') {
  const locked = status !== 'playing'; // stuck as well as done or revealed: input is ignored, so the cells read as disabled
  const items = board.options.map((o) => {
    const cls = ['gw-opt', o.on ? 'on' : '', o.out ? 'out' : '', o.answer ? 'answer' : ''].filter(Boolean).join(' ');
    const inner = board.type === 'sequence' ? `<span class="gw-num">${esc(o.text)}</span>` : pieceHtml(o.piece, 'sm');
    const label = `Option ${o.letter}: ${o.text}${o.out ? ', ruled out' : ''}${o.answer ? ', the answer' : ''}`;
    return `<button type="button" role="radio" class="${cls}" data-opt="${num(o.i)}" aria-checked="${o.on ? 'true' : 'false'}" aria-label="${esc(label)}" tabindex="${tab(o.i, cursor)}"${o.out || locked ? ' aria-disabled="true"' : ''}><span class="gw-letter" aria-hidden="true">${esc(o.letter)}</span>${inner}</button>`;
  });
  return `<div role="radiogroup" aria-label="Answer options" class="gw-options">${items.join('')}</div>`;
}

/** The IQ board: a 3 by 3 pattern grid (role="img") or a number row with "?" at the end. */
export function iqHtml(board) {
  if (board.type === 'sequence') {
    const items = board.items.map((v, i) => (v === null ? `<span class="gw-seqitem missing${board.answerText ? ' answer' : ''}" data-seq="${num(i)}">${board.answerText ? esc(board.answerText) : '?'}</span>` : `<span class="gw-seqitem" data-seq="${num(i)}">${esc(String(v))}</span>`));
    const words = board.items.map((v) => (v === null ? (board.answerText || 'a missing number') : String(v))).join(', ');
    return `<div role="img" class="gw-seq" aria-label="Sequence: ${esc(words)}">${items.join('<span class="gw-seqgap" aria-hidden="true"></span>')}</div>`;
  }
  const cells = board.cells.map((c) => {
    if (c.missing) {
      return `<div class="gw-mcell missing${board.answerPiece ? ' answer' : ''}">${board.answerPiece ? pieceHtml(board.answerPiece) : '<span class="gw-q" aria-hidden="true">?</span>'}</div>`;
    }
    return `<div class="gw-mcell">${pieceHtml(c.piece)}</div>`;
  });
  const rows = [0, 1, 2].map((r) => `row ${r + 1}: ${board.cells.slice(r * 3, r * 3 + 3).map((c) => c.text).join(', ')}`).join('; ');
  return `<div role="img" class="gw-matrix" aria-label="${esc(`3 by 3 pattern grid with the bottom-right piece missing. ${rows}`)}">${cells.join('')}</div>`;
}

/** Wila's box: the teammate tip (With Wila) or her race bar (Race Wila); nothing in Solo. */
export function wilaHtml(view) {
  if (view.tip) {
    return `<div class="gw-wila gw-team"><p><strong>Wila ·</strong> ${esc(view.tip)}</p>${view.moreTips ? '<button type="button" class="gw-tipbtn" data-act="tip">Another tip</button>' : ''}</div>`;
  }
  if (view.race) {
    const r = view.race;
    return `<div class="gw-wila gw-race"><div class="gw-racehead"><span><strong>Wila</strong> is racing you</span><span class="gw-racecount">${esc(r.text)}</span></div>${r.bar ? `<div class="gw-bar" aria-hidden="true"><div class="gw-barfill" style="width:${pct(r.fraction)}"></div></div>` : ''}</div>`;
  }
  return '';
}

/** IQ only: the rule hints used so far, so they stay on screen after the message moves on. */
export function hintListHtml(texts) {
  if (!texts || !texts.length) return '';
  return `<ul class="gw-hints" aria-label="Hints so far">${texts.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`;
}

/** The action row for the round's state: Hint, Give up, Check; See the answer, Try again; the reward and Play another round. */
export function actionsHtml(view) {
  if (view.actions === 'playing') {
    return `<div class="gw-actions"><button type="button" class="act" data-act="hint">Hint · ${num(view.hintsUsed)} used</button><button type="button" class="act" data-act="giveup">Give up</button><button type="button" class="act primary" data-act="check">Check</button></div>`;
  }
  if (view.actions === 'stuck') {
    return '<div class="gw-actions"><button type="button" class="act" data-act="reveal">See the answer</button><button type="button" class="act primary" data-act="retry">Try again</button></div>';
  }
  return `<div class="gw-actions gw-done">${view.reward ? `<span class="gw-reward">${esc(view.reward)}</span>` : ''}<button type="button" class="act primary" data-act="retry">Play another round</button></div>`;
}

/** The board for the view's format, with the options under an IQ board. */
export function boardHtml(view) {
  const b = view.board;
  const cursor = Number.isInteger(view.cursor) ? view.cursor : 0;
  if (b.format === 'mini-grid') return `<div class="gw-board">${gridHtml(b, cursor, view.status)}</div>`;
  if (b.format === 'nonogram') return `<div class="gw-board">${nonogramHtml(b, cursor, view.status)}</div>`;
  if (b.format === 'iq-patterns') return `<div class="gw-board">${iqHtml(b)}</div>${optionsHtml(b, cursor, view.status)}${hintListHtml(b.hintTexts)}`;
  return '<div class="gw-board"><p class="gw-nopuzzle">This game’s puzzle is in a shape The Desk doesn’t know yet.</p></div>';
}

/**
 * The whole window. `view` is roundView(state, now), plus `cursor` (the cell or option that keeps
 * the tab stop) from the DOM layer; without one it is computed for the current moment.
 */
export function windowHtml(state, view = roundView(state, Date.now())) {
  // The window widens for a big nonogram: --n (columns) on the section drives its max-width.
  const n = Number.isInteger(view.board.size) ? view.board.size : Number.isInteger(view.board.cols) ? view.board.cols : 0;
  return `<section class="gw frost" aria-label="Game of the day: ${esc(view.title)}"${n ? ` style="--n:${num(n)}"` : ''}>
    ${ribbonHtml(view.ribbon)}
    <div class="gw-head"><div class="gw-titles"><p class="gw-kicker">${esc(view.kicker)}</p><h2 class="gw-title">${esc(view.title)}</h2></div>${timerHtml(view)}</div>
    ${modesHtml(view.mode)}
    ${view.rules ? `<p class="gw-rules">${esc(view.rules)}</p>` : ''}
    ${boardHtml(view)}
    ${wilaHtml(view)}
    <p role="status" class="gw-msg">${esc(view.msg)}</p>
    ${actionsHtml(view)}
    <p class="gw-foot">${esc(view.foot)}</p>
  </section>`;
}
