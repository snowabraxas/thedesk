// app/desks/games/window-html.js: the game window's markup from round-lib's view, fed hostile day files.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { makeDay } from '../server/games-engine.js';
import { check, giveUp, pickOption, reveal, roundView, setCell, setMode, startRound, useHint } from '../app/desks/games/round-lib.js';
import { actionsHtml, gridHtml, hintListHtml, iqHtml, modesHtml, nonogramHtml, optionsHtml, pieceHtml, timerHtml, wilaHtml, windowHtml } from '../app/desks/games/window-html.js';

const T0 = Date.parse('2026-12-02T13:00:00-05:00');
const s = (n) => n * 1000;
const MINI4 = makeDay({ format: 'mini-grid', difficulty: 3, date: '2026-12-02', seed: 7 });
const MINI6 = makeDay({ format: 'mini-grid', difficulty: 7, date: '2026-12-02', seed: 11 });
const NONO = makeDay({ format: 'nonogram', difficulty: 2, date: '2026-12-02', seed: 5 });
const NONO10 = makeDay({ format: 'nonogram', difficulty: 10, date: '2026-12-02', seed: 9 });
const MATRIX = makeDay({ format: 'iq-patterns', difficulty: 5, date: '2026-12-02', seed: 3 });
const SEQUENCE = makeDay({ format: 'iq-patterns', difficulty: 8, date: '2026-12-02', seed: 1 }); // a number sequence
const TOWER = makeDay({ format: 'mini-grid', difficulty: 5, date: '2026-12-04', long: true, seed: 42 });

const EVIL = `<img src=x onerror=alert(1)>"'&<script>alert(2)</script>`;
const ESCAPED = '&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;&lt;script&gt;alert(2)&lt;/script&gt;';
const count = (html, re) => (html.match(re) || []).length;
const view = (st, now = T0, extra = {}) => ({ ...roundView(st, now), ...extra });
const html = (st, now = T0, extra = {}) => windowHtml(st, view(st, now, extra));
const hostileDay = () => {
  const day = structuredClone(MINI4);
  day.title = EVIL;
  day.kind = EVIL;
  day.note = EVIL;
  day.puzzles[0].rules = EVIL;
  day.puzzles[0].hints[0].text = EVIL;
  day.wila.teammate_tips = [EVIL, EVIL];
  return day;
};

describe('window-html: escaping', () => {
  test('a hostile title, kind, rules, hint and tip come out as text, in content and in attributes', () => {
    const st = startRound(hostileDay(), { mode: 'team', now: T0 });
    useHint(st);
    const out = html(st);
    assert.ok(!out.includes('<img'), 'no image tag');
    assert.ok(!out.includes('<script'), 'no script tag');
    assert.ok(!/onerror=alert/.test(out.replace(/&lt;img src=x onerror=alert\(1\)&gt;/g, '')), 'no live handler');
    assert.ok(out.includes(`aria-label="Game of the day: ${ESCAPED}"`), 'the section label');
    assert.ok(out.includes(`<h2 class="gw-title">${ESCAPED}</h2>`), 'the title');
    assert.ok(out.includes(`<p class="gw-rules">${ESCAPED}</p>`), 'the rules');
    assert.ok(out.includes(`<p role="status" class="gw-msg">${ESCAPED}</p>`), 'the hint as the message');
    assert.ok(out.includes(`<strong>Wila ·</strong> ${ESCAPED}</p>`), 'the tip');
    assert.equal(count(out, /<section /g), 1);
  });

  test('an IQ rule and option values are escaped in the message, the option labels and the sequence row', () => {
    const day = structuredClone(SEQUENCE);
    day.puzzles[0].solution.rule = EVIL;
    day.puzzles[0].board.options[0] = EVIL;
    day.puzzles[0].board.items[0] = EVIL;
    const st = startRound(day, { now: T0 });
    pickOption(st, day.puzzles[0].solution.answer);
    check(st, T0 + s(5));
    const out = html(st, T0 + s(5));
    assert.ok(out.includes(ESCAPED), 'the rule in the message is escaped');
    assert.ok(!out.includes('<img'));
    assert.ok(out.includes('<span class="gw-num">?</span>'), 'a non-number option is a ?');
    assert.ok(out.includes('aria-label="Option A: ?"'), 'its label too');
    assert.ok(out.includes('<span class="gw-seqitem" data-seq="0">?</span>') || out.includes('class="gw-seqitem missing'), 'a non-number item never reaches the markup');
  });

  test('piece attributes outside the fixed lists fall back to known classes (never into the markup)', () => {
    const p = pieceHtml({ shape: 'blob" onmouseover="x', count: 99, color: EVIL, fill: 'x' });
    assert.equal(p, '<span class="gw-piece gw-square gw-teal gw-solid gw-md" aria-hidden="true"></span>');
    assert.equal(pieceHtml({ shape: 'triangle', count: 3, color: 'rosy', fill: 'outline' }, 'sm'), '<span class="gw-piece gw-triangle gw-rosy gw-outline gw-sm" aria-hidden="true"></span>'.repeat(3));
    assert.equal(pieceHtml(null), '');
  });
});

describe('window-html: the frame', () => {
  test('ribbon, kicker, title, the timer with its label, the mode group and the footer', () => {
    const st = startRound(MINI4, { now: T0 });
    const out = html(st, T0 + s(5));
    assert.ok(out.includes('<div class="gw-ribbon" aria-hidden="true">Today’s game</div>'));
    assert.ok(out.includes('<p class="gw-kicker">Today · Logic</p>'));
    assert.ok(out.includes('<h2 class="gw-title">Mini grid</h2>'));
    assert.ok(out.includes('<div role="timer" class="gw-timer" aria-label="Time left 07:55">'));
    assert.ok(out.includes('<span class="gw-clock">07:55</span>'));
    assert.ok(out.includes('<div role="group" aria-label="How to play" class="gw-modes">'));
    assert.ok(out.includes('<button type="button" class="gw-chip" data-mode="solo" aria-pressed="true">Solo</button>'));
    assert.ok(out.includes('<button type="button" class="gw-chip" data-mode="team" aria-pressed="false">With Wila</button>'));
    assert.ok(out.includes('<button type="button" class="gw-chip" data-mode="race" aria-pressed="false">Race Wila</button>'));
    assert.ok(out.includes('<p class="gw-foot">Round 1 · checked: exactly one solution</p>'));
    assert.ok(out.includes('<p role="status" class="gw-msg"></p>'), 'the status line is always there');
    assert.ok(out.includes('style="--n:4"'), 'the grid size on the section');
    assert.equal(count(out, /style="/g), 2, 'inline styles: only --n on the section and the grid');
  });

  test('the timer turns low at 60 s; a long game has its kicker, title and ribbon', () => {
    const st = startRound(MINI4, { now: T0 });
    assert.ok(timerHtml(view(st, T0 + s(420))).startsWith('<div role="timer" class="gw-timer low" aria-label="Time left 01:00">'));
    const tower = html(startRound(TOWER, { now: T0 }));
    assert.ok(tower.includes('>Friday long game</div>'));
    assert.ok(tower.includes('<p class="gw-kicker">Friday · The long game</p>'));
    assert.ok(tower.includes('<h2 class="gw-title">The Tower: grid 1 of 3</h2>'));
  });

  test('modesHtml presses the current mode', () => {
    assert.equal(count(modesHtml('race'), /aria-pressed="true"/g), 1);
    assert.ok(modesHtml('race').includes('data-mode="race" aria-pressed="true"'));
  });

  test('windowHtml without a view computes one for now', () => {
    const out = windowHtml(startRound(MINI4, { now: Date.now() }));
    assert.ok(out.includes('aria-label="Time left 08:00"') || out.includes('aria-label="Time left 07:59"'));
  });
});

describe('window-html: the mini grid', () => {
  test('a 4x4: role grid, rows and button cells with labels, givens disabled, one tab stop', () => {
    const st = startRound(MINI4, { now: T0 });
    const b = roundView(st, T0).board;
    const cursor = b.cells.find((c) => !c.given).i;
    const out = gridHtml(b, cursor);
    assert.ok(out.startsWith('<div role="grid" class="gw-grid gw-grid-4" aria-label="4 by 4 grid" style="--n:4">'));
    assert.equal(count(out, /<div role="row">/g), 4);
    assert.equal(count(out, /role="gridcell"/g), 16);
    assert.equal(count(out, /tabindex="0"/g), 1);
    assert.ok(out.includes(`data-cell="${cursor}" aria-label="Row ${Math.floor(cursor / 4) + 1} column ${(cursor % 4) + 1}, empty" tabindex="0">`));
    const given = b.cells.find((c) => c.given);
    assert.ok(out.includes(`class="gw-cell given${given.boxRight ? ' gw-boxr' : ''}${given.boxBottom ? ' gw-boxb' : ''}" data-cell="${given.i}" aria-label="Row ${given.row + 1} column ${given.col + 1}, ${given.value}, given" tabindex="-1" aria-disabled="true">${given.value}</button>`));
    assert.equal(count(out, /gw-boxr/g), 4);
    assert.equal(count(out, /gw-boxb/g), 4);
  });

  test('a 6x6 has 6 box edges on the right (after column 3) and 12 below (after rows 2 and 4)', () => {
    const out = gridHtml(roundView(startRound(MINI6, { now: T0 }), T0).board);
    assert.ok(out.includes('class="gw-grid gw-grid-6" aria-label="6 by 6 grid" style="--n:6"'));
    assert.equal(count(out, /gw-boxr/g), 6);
    assert.equal(count(out, /gw-boxb/g), 12);
    assert.equal(count(out, /role="gridcell"/g), 36);
  });

  test('entered, wrong and revealed cells', () => {
    const st = startRound(MINI4, { now: T0 });
    const i = st.puzzles[0].given.indexOf(false);
    const sol = MINI4.puzzles[0].solution.grid.flat();
    setCell(st, i, (sol[i] % 4) + 1);
    let out = gridHtml(roundView(st, T0).board, i);
    assert.ok(out.includes(`class="gw-cell entered${roundView(st, T0).board.cells[i].boxRight ? ' gw-boxr' : ''}${roundView(st, T0).board.cells[i].boxBottom ? ' gw-boxb' : ''}" data-cell="${i}"`));
    sol.forEach((v, k) => !st.puzzles[0].given[k] && k !== i && setCell(st, k, v));
    check(st, T0 + s(1));
    out = gridHtml(roundView(st, T0 + s(1)).board, i);
    assert.ok(out.includes('class="gw-cell wrong'));
    assert.ok(out.includes(', doesn’t fit"'));
    giveUp(st, T0 + s(2));
    reveal(st, T0 + s(3));
    out = gridHtml(roundView(st, T0 + s(3)).board, i, 'revealed');
    assert.equal(count(out, /aria-disabled="true"/g), 16, 'every cell is disabled once revealed');
    assert.ok(!out.includes('wrong'));
  });
});

describe('window-html: the nonogram', () => {
  test('column and row clue headers, cell labels for blank, filled and marked, one tab stop', () => {
    const st = startRound(NONO, { now: T0 });
    setCell(st, 0, 1);
    setCell(st, 1, 2);
    const b = roundView(st, T0).board;
    const out = nonogramHtml(b, 1);
    assert.ok(out.startsWith('<div role="grid" class="gw-nono" aria-label="5 by 5 nonogram" style="--n:5;--rows:5">'));
    assert.equal(count(out, /role="columnheader"/g), 5);
    assert.equal(count(out, /role="rowheader"/g), 5);
    assert.equal(count(out, /role="gridcell"/g), 25);
    assert.equal(count(out, /<div role="row">/g), 6);
    assert.ok(out.includes(`aria-label="Column 1: ${NONO.puzzles[0].board.col_clues[0].join(', ')}"`));
    assert.ok(out.includes(`aria-label="Row 1: ${NONO.puzzles[0].board.row_clues[0].join(', ')}"`));
    assert.ok(out.includes('class="gw-cell gw-ncell filled" data-cell="0" aria-label="Row 1 column 1, filled" tabindex="-1">'));
    assert.ok(out.includes('class="gw-cell gw-ncell marked" data-cell="1" aria-label="Row 1 column 2, marked empty" tabindex="0"><span aria-hidden="true">×</span></button>'));
    assert.ok(out.includes('class="gw-cell gw-ncell blank" data-cell="2" aria-label="Row 1 column 3, blank" tabindex="-1"></button>'));
    assert.equal(count(out, /tabindex="0"/g), 1);
  });

  test('matched lines get class ok and say so; wrongly filled cells say so; the solved picture shows in moss', () => {
    const st = startRound(NONO, { now: T0 });
    const sol = NONO.puzzles[0].solution.cells.join('');
    const blank = sol.indexOf('.');
    for (let i = 0; i < sol.length; i++) if (sol[i] === '#') setCell(st, i, 1);
    setCell(st, blank, 1);
    check(st, T0 + s(1));
    let out = nonogramHtml(roundView(st, T0 + s(1)).board);
    assert.ok(out.includes(`class="gw-cell gw-ncell wrong" data-cell="${blank}" aria-label="Row ${Math.floor(blank / 5) + 1} column ${(blank % 5) + 1}, shouldn’t be filled"`));
    setCell(st, blank, 0);
    check(st, T0 + s(2));
    out = nonogramHtml(roundView(st, T0 + s(2)).board, 0, 'done');
    assert.equal(count(out, /gw-colclue ok"/g), 5);
    assert.equal(count(out, /gw-rowclue ok"/g), 5);
    assert.equal(count(out, /, matched"/g), 10);
    assert.equal(count(out, /filled shown/g), sol.split('#').length - 1);
  });

  test('a 10x10 puts --n:10 on the section so the window can widen', () => {
    const out = html(startRound(NONO10, { now: T0 }));
    assert.ok(out.includes('<section class="gw frost" aria-label="Game of the day: Nonogram" style="--n:10">'));
    assert.equal(count(out, /role="gridcell"/g), 100);
  });
});

describe('window-html: a stuck round', () => {
  test('while stuck (time’s up or gave up) every square and option reads disabled, as in a finished round', () => {
    const grid = startRound(MINI4, { now: T0 });
    giveUp(grid, T0 + s(1));
    assert.equal(count(gridHtml(roundView(grid, T0 + s(1)).board, 0, 'stuck'), /aria-disabled="true"/g), 16);
    assert.equal(count(html(grid, T0 + s(1)), /aria-disabled="true"/g), 16, 'windowHtml passes the status itself');
    const playing = startRound(MINI4, { now: T0 });
    assert.equal(count(html(playing), /aria-disabled="true"/g), MINI4.puzzles[0].board.givens.flat().filter(Boolean).length, 'while playing only the givens');
    const nono = startRound(NONO, { now: T0 });
    giveUp(nono, T0 + s(1));
    assert.equal(count(nonogramHtml(roundView(nono, T0 + s(1)).board, 0, 'stuck'), /aria-disabled="true"/g), 25);
    assert.equal(count(html(nono, T0 + s(1)), /aria-disabled="true"/g), 25);
    assert.equal(count(html(startRound(NONO, { now: T0 })), /aria-disabled="true"/g), 0);
    const iq = startRound(MATRIX, { now: T0 });
    giveUp(iq, T0 + s(1));
    assert.equal(count(optionsHtml(roundView(iq, T0 + s(1)).board, 0, 'stuck'), /aria-disabled="true"/g), 6);
    assert.equal(count(html(iq, T0 + s(1)), /aria-disabled="true"/g), 6);
    assert.equal(count(html(startRound(MATRIX, { now: T0 })), /aria-disabled="true"/g), 0);
  });
});

describe('window-html: IQ patterns', () => {
  test('the matrix is an image with the pieces in words; the options are radios A to F with aria-checked', () => {
    const st = startRound(MATRIX, { now: T0 });
    pickOption(st, 2);
    const b = roundView(st, T0).board;
    const img = iqHtml(b);
    assert.ok(img.startsWith('<div role="img" class="gw-matrix" aria-label="3 by 3 pattern grid with the bottom-right piece missing. row 1: '));
    assert.ok(img.includes('missing piece"'));
    assert.equal(count(img, /<div class="gw-mcell/g), 9);
    assert.ok(img.includes('<div class="gw-mcell missing"><span class="gw-q" aria-hidden="true">?</span></div>'));
    const opts = optionsHtml(b, 2);
    assert.ok(opts.startsWith('<div role="radiogroup" aria-label="Answer options" class="gw-options">'));
    assert.equal(count(opts, /role="radio"/g), 6);
    assert.equal(count(opts, /aria-checked="true"/g), 1);
    assert.ok(opts.includes('class="gw-opt on" data-opt="2" aria-checked="true"'));
    for (const [i, l] of [...'ABCDEF'].entries()) assert.ok(opts.includes(`aria-label="Option ${l}: ${b.options[i].text}"`), `option ${l}`);
    assert.ok(opts.includes('<span class="gw-letter" aria-hidden="true">A</span>'));
    assert.equal(count(opts, /tabindex="0"/g), 1);
    assert.equal(count(opts, /class="gw-piece /g), b.options.reduce((n, o) => n + o.piece.count, 0));
  });

  test('a greyed-out option is aria-disabled and says ruled out; the answer shows in the missing cell once revealed', () => {
    const st = startRound(MATRIX, { now: T0 });
    const a = MATRIX.puzzles[0].solution.answer;
    const wrong = a === 0 ? 1 : 0;
    pickOption(st, wrong);
    check(st, T0 + s(1));
    let out = optionsHtml(roundView(st, T0 + s(1)).board, 3);
    assert.ok(out.includes(`class="gw-opt out" data-opt="${wrong}" aria-checked="false" aria-label="Option ${'ABCDEF'[wrong]}: ${roundView(st, T0).board.options[wrong].text}, ruled out" tabindex="-1" aria-disabled="true">`));
    giveUp(st, T0 + s(2));
    reveal(st, T0 + s(3));
    const b = roundView(st, T0 + s(3)).board;
    out = optionsHtml(b, 0, 'revealed');
    assert.ok(out.includes(`class="gw-opt on answer" data-opt="${a}" aria-checked="true"`));
    assert.ok(out.includes(', the answer"'));
    assert.equal(count(out, /aria-disabled="true"/g), 6);
    const img = iqHtml(b);
    assert.ok(img.includes('<div class="gw-mcell missing answer"><span class="gw-piece '));
    assert.ok(!img.includes('missing piece"'));
  });

  test('the sequence board: a number row ending in ?, number options, the answer in place once done', () => {
    const st = startRound(SEQUENCE, { now: T0 });
    const items = SEQUENCE.puzzles[0].board.items;
    let out = iqHtml(roundView(st, T0).board);
    assert.ok(out.startsWith(`<div role="img" class="gw-seq" aria-label="Sequence: ${items.slice(0, -1).join(', ')}, a missing number">`));
    assert.ok(out.includes(`<span class="gw-seqitem" data-seq="0">${items[0]}</span>`));
    assert.ok(out.includes(`<span class="gw-seqitem missing" data-seq="${items.length - 1}">?</span>`));
    assert.equal(count(out, /gw-seqgap/g), items.length - 1);
    const opts = optionsHtml(roundView(st, T0).board);
    assert.ok(opts.includes(`<span class="gw-num">${SEQUENCE.puzzles[0].board.options[0]}</span>`));
    assert.ok(opts.includes(`aria-label="Option A: ${SEQUENCE.puzzles[0].board.options[0]}"`));
    const a = SEQUENCE.puzzles[0].solution.answer;
    pickOption(st, a);
    check(st, T0 + s(1));
    out = iqHtml(roundView(st, T0 + s(1)).board);
    assert.ok(out.includes(`<span class="gw-seqitem missing answer" data-seq="${items.length - 1}">${SEQUENCE.puzzles[0].board.options[a]}</span>`));
  });

  test('earlier hints stay listed under an IQ board; the latest sits in the status line until the message moves on', () => {
    const st = startRound(MATRIX, { now: T0 });
    assert.equal(hintListHtml([]), '');
    assert.ok(!html(st).includes('gw-hints'));
    useHint(st);
    assert.ok(!html(st).includes('gw-hints'), 'one hint: only the status line shows it');
    useHint(st);
    let out = html(st);
    assert.ok(out.includes('<ul class="gw-hints" aria-label="Hints so far">'));
    assert.equal(count(out, /<li>/g), 1, 'the first hint in the list, the second in the status line');
    const first = MATRIX.puzzles[0].hints[0].text.replace(/'/g, '&#39;');
    const second = MATRIX.puzzles[0].hints[1].text.replace(/'/g, '&#39;');
    assert.ok(out.includes(`<li>${first}</li>`));
    assert.ok(out.includes(`<p role="status" class="gw-msg">${second}</p>`));
    assert.equal(count(out, new RegExp(second.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')), 1, 'the latest hint appears once');
    pickOption(st, 0);
    out = html(st);
    assert.equal(count(out, /<li>/g), 2, 'a pick clears the message, so both hints are in the list');
    assert.ok(out.includes(`<li>${second}</li>`));
  });
});

describe('window-html: Wila, the message and the action rows', () => {
  test('Solo: no Wila box; With Wila: the tip and Another tip when there is more than one; Race: the bar', () => {
    const st = startRound(MINI4, { now: T0 });
    assert.equal(wilaHtml(view(st)), '');
    setMode(st, 'team');
    const team = wilaHtml(view(st));
    assert.ok(team.startsWith(`<div class="gw-wila gw-team"><p><strong>Wila ·</strong> ${MINI4.wila.teammate_tips[0]}</p>`));
    assert.ok(team.includes('<button type="button" class="gw-tipbtn" data-act="tip">Another tip</button>'));
    const one = startRound({ ...MINI4, wila: { ...MINI4.wila, teammate_tips: ['Just one.'] } }, { mode: 'team', now: T0 });
    assert.ok(!wilaHtml(view(one)).includes('data-act="tip"'));
    setMode(st, 'race');
    const pace = MINI4.wila.race_pace_s;
    const race = wilaHtml(view(st, T0 + (pace * 1000) / 2));
    const empties = MINI4.puzzles[0].board.givens.flat().filter((v) => !v).length;
    assert.ok(race.startsWith('<div class="gw-wila gw-race"><div class="gw-racehead"><span><strong>Wila</strong> is racing you</span>'));
    assert.ok(race.includes(`<span class="gw-racecount">${Math.floor(empties / 2)} of ${empties} squares</span>`));
    assert.ok(race.includes('<div class="gw-barfill" style="width:50%"></div>'));
    const iq = startRound(MATRIX, { mode: 'race', now: T0 });
    const iqRace = wilaHtml(view(iq, T0 + s(1)));
    assert.ok(iqRace.includes('Wila is still thinking…'));
    assert.ok(!iqRace.includes('gw-bar'), 'no bar for an IQ race');
  });

  test('playing: Hint with its count, Give up, Check; stuck: See the answer, Try again; ended: the reward and Play another round', () => {
    const st = startRound(MINI4, { now: T0 });
    useHint(st);
    useHint(st);
    assert.equal(actionsHtml(view(st)), '<div class="gw-actions"><button type="button" class="act" data-act="hint">Hint · 2 used</button><button type="button" class="act" data-act="giveup">Give up</button><button type="button" class="act primary" data-act="check">Check</button></div>');
    giveUp(st, T0 + s(5));
    assert.equal(actionsHtml(view(st, T0 + s(5))), '<div class="gw-actions"><button type="button" class="act" data-act="reveal">See the answer</button><button type="button" class="act primary" data-act="retry">Try again</button></div>');
    reveal(st, T0 + s(6));
    assert.equal(actionsHtml(view(st, T0 + s(6))), '<div class="gw-actions gw-done"><span class="gw-reward">Showed up · +5 XP</span><button type="button" class="act primary" data-act="retry">Play another round</button></div>');
    const clean = startRound(MINI4, { now: T0 });
    MINI4.puzzles[0].solution.grid.flat().forEach((v, i) => !clean.puzzles[0].given[i] && setCell(clean, i, v));
    check(clean, T0 + s(10));
    const out = html(clean, T0 + s(10));
    assert.ok(out.includes('<span class="gw-reward">Clean solve · +40 XP toward your rank</span>'));
    assert.ok(out.includes('<p role="status" class="gw-msg">Solved with 7:50 left on the clock.</p>'));
    assert.equal(count(out, /data-act="/g), 1, 'only Play another round');
  });

  test('the message is escaped and the status line is a live region', () => {
    const st = startRound(MINI4, { now: T0 });
    st.msg = EVIL;
    assert.ok(html(st).includes(`<p role="status" class="gw-msg">${ESCAPED}</p>`));
  });

  test('an unknown puzzle format shows a friendly line instead of a board', () => {
    const day = structuredClone(MINI4);
    day.puzzles[0].format = 'crossword';
    const out = html(startRound(day, { now: T0 }));
    assert.ok(out.includes('<p class="gw-nopuzzle">This game’s puzzle is in a shape The Desk doesn’t know yet.</p>'));
    assert.ok(!out.includes('role="grid"'));
    assert.ok(!out.includes('style="--n'));
  });
});
