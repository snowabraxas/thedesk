#!/usr/bin/env node
// node scripts/games-world-screens.js <baseUrl> [outDir] [--only=<name,name>]
//
// Screenshots the Games world page (G-5) at 1440x900 in the three lights, for Snow's OK, plus one
// phone sanity shot. Two kinds of shot:
//
//   Staged week (the map's states): the browser answers GET /api/games/today with the Desk's own
//   game moved to a Wednesday, and GET /api/games/progress with two clean solves from that week's
//   Monday and Tuesday (the summary is the server's own summarize() over those lines), so the map
//   shows solved stops, today's glowing and the rest waiting. Nothing is written to the Desk.
//     games-map-<morning|golden|night>-1440.png     the map on entering
//     games-play-<morning|golden|night>-1440.png    the mini grid open beside the progress panel
//     games-play-nono10-1440.png                    a 10x10 nonogram (--nono10=<day file>) beside the panel
//     games-map-focus-1440.png                      keyboard focus on today's stop
//     games-map-390.png                             the phone, full page (phone play is parked)
//
//   Live (the Desk as it is, today a Saturday or Sunday): the weekend switch, then today's mini grid
//   solved with the keyboard, the map with today ticked and "Play again", and round 2 opened. These
//   write a real round to the Desk's progress.json (run them on a test Desk, never on 4321).
//     games-weekend-switch-1440.png                 the small / long switch over the window
//     games-map-solved-1440.png                     today solved: the tick and "Play again"
//
// Example (a test Desk, never 4321 or 3000):
//   mkdir -p .tmp-g5/home && DESK_HOME=.tmp-g5/home node scripts/games-bank.js
//   DESK_HOME=.tmp-g5/home node scripts/games-make.js --format mini-grid --difficulty 3
//   DESK_HOME=.tmp-g5/home node scripts/games-make.js --format nonogram --difficulty 10 --out .tmp-g5/nono10.json
//   PORT=4507 DESK_HOME=.tmp-g5/home node server/index.js
//   node scripts/games-world-screens.js http://127.0.0.1:4507 docs/screens --nono10=.tmp-g5/nono10.json
// Uses the installed Google Chrome (playwright-core, channel 'chrome'); no browser download.
// Exits 1 on a console error, a page error, a failed request or a step that doesn't reach its state.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { summarize } from '../server/games-progress.js';

const args = process.argv.slice(2);
const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')));
const positional = args.filter((a) => !a.startsWith('--'));
const BASE = (positional[0] || 'http://127.0.0.1:4507').replace(/\/$/, '');
const OUT = path.resolve(positional[1] || 'docs/screens');
const ONLY = flags.only ? new Set(flags.only.split(',')) : null;
const NONO10 = flags.nono10 ? path.resolve(flags.nono10) : null;

const DESKTOP = { width: 1440, height: 900, isMobile: false, hasTouch: false };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const PHASES = ['morning', 'golden', 'night'];
const PHASE_NAME = { morning: 'Daylight', golden: 'Golden hour', night: 'Night' };
// The staged week: a Wednesday, with Monday and Tuesday solved (the design's sample: stop 3 of 7).
const STAGED = { date: '2026-11-25', weekday: 'wed', clock: '2026-11-25T10:00:00-05:00' };
const PHASE_HOURS = { morning: 0, golden: 6, night: 10.5 };
const STEP_TIMEOUT = 15_000;

const contextOptions = (vp) => ({
  viewport: { width: vp.width, height: vp.height },
  deviceScaleFactor: 1,
  isMobile: vp.isMobile,
  hasTouch: vp.hasTouch,
  reducedMotion: 'reduce',
  locale: 'en-CA',
  timezoneId: 'America/Toronto',
  colorScheme: 'dark',
});

const problems = [];
const want = (name) => !ONLY || ONLY.has(name);
const expect = (cond, msg) => { if (!cond) throw new Error(msg); console.log(`  ok  ${msg}`); };

function watch(page) {
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) problems.push(`console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('requestfailed', (r) => { const f = r.failure(); if (!(f && /ERR_ABORTED/.test(f.errorText))) problems.push(`request failed: ${r.url()}`); });
  page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(BASE) && !/favicon/.test(r.url())) problems.push(`HTTP ${r.status()} ${r.url()}`); });
}

// The staged week's lines and the server's own summary of them.
function stagedProgress() {
  const line = (date, kind, format, over = {}) => ({
    date, slot: 'day', round: 1, kind, format, difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 214, puzzles: 1, solved: 1, at: `${date}T14:05:00.000Z`, ...over,
  });
  const history = {
    '2026-11-23/day/1': line('2026-11-23', 'spatial', 'nonogram', { time_s: 301 }),
    '2026-11-24/day/1': line('2026-11-24', 'numbers', 'iq-patterns', { time_s: 148 }),
  };
  return { desk: 'games', history, summary: summarize(history, { today: STAGED.date, now: () => new Date(STAGED.clock).getTime() }) };
}

// Answers the two Games routes in the browser with the staged week; nothing reaches the Desk's files.
async function stageWeek(page, { dayFile = null } = {}) {
  const progress = stagedProgress();
  await page.route((url) => url.pathname === '/api/games/progress', (route) => {
    if (route.request().method() === 'PUT') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, summary: progress.summary }) });
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(progress) });
  });
  await page.route((url) => url.pathname === '/api/games/today', async (route) => {
    const real = await route.fetch();
    const answer = await real.json();
    const today = dayFile ? JSON.parse(await readFile(dayFile, 'utf8')) : answer.today;
    const staged = { ...answer, date: STAGED.date, weekday: STAGED.weekday, today: { ...today, date: STAGED.date, weekday: STAGED.weekday }, long: null, sources: { ...answer.sources, long: null } };
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(staged) });
  });
}

async function showPhase(page, phase) {
  for (let i = 0; i < 5; i++) {
    const on = await page.evaluate((name) => document.querySelector('#phaseName')?.textContent.trim() === name, PHASE_NAME[phase]);
    if (on) break;
    await page.click('#phaseBtn');
  }
  expect(await page.evaluate((name) => document.querySelector('#phaseName')?.textContent.trim() === name, PHASE_NAME[phase]), `the Preview chip shows ${PHASE_NAME[phase]}`);
}

// Opens the room, picks the light with the Preview chip, follows the hash to Games and waits for the map.
async function openGames(context, { phase, staged = false, dayFile = null, clock = null } = {}) {
  if (clock) await context.clock.setFixedTime(new Date(new Date(clock).getTime() + PHASE_HOURS[phase] * 3600e3));
  const page = await context.newPage();
  watch(page);
  if (staged) await stageWeek(page, { dayFile });
  await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: STEP_TIMEOUT });
  await page.waitForSelector('#room:not([hidden])');
  await showPhase(page, phase);
  await page.evaluate(() => { location.hash = 'games'; });
  await page.waitForFunction(() => document.querySelectorAll('#gamesStops .gstop').length === 7 && !/Finding/.test(document.querySelector('#gamesDay').textContent), null, { timeout: STEP_TIMEOUT });
  await page.waitForFunction((p) => [...document.querySelectorAll('#games .plate')].every((img) => parseFloat(getComputedStyle(img).opacity) === (img.dataset.phase === p ? 1 : 0)), phase, { timeout: STEP_TIMEOUT });
  await settle(page);
  return page;
}

async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(150);
}

// Shoots until two shots in a row match (Chrome sharpens a big plate a moment after painting it).
async function shoot(page, name, { fullPage = false } = {}) {
  await settle(page);
  let shot = await page.screenshot({ fullPage, animations: 'disabled', scale: 'css' });
  let stable = false;
  for (let i = 0; i < 10 && !stable; i++) {
    await page.waitForTimeout(150);
    const next = await page.screenshot({ fullPage, animations: 'disabled', scale: 'css' });
    stable = next.equals(shot);
    shot = next;
  }
  if (!stable) console.warn(`  (warning) ${name}: the page kept changing; saved the last shot.`);
  const file = path.join(OUT, name);
  await writeFile(file, shot);
  console.log(`  ${path.relative(process.cwd(), file)}`);
}

const stopStates = (page) => page.$$eval('#gamesStops .gstop', (els) => els.map((e) => `${e.dataset.stop}:${e.className.replace('gstop ', '')}`));
const text = (page, sel) => page.locator(sel).first().textContent();

async function openPlay(page) {
  await page.click('#gamesWeekBody [data-games-play]');
  await page.waitForSelector('#gamesWindow .gw', { timeout: STEP_TIMEOUT });
  await page.waitForSelector('#gamesAside .gcard', { timeout: STEP_TIMEOUT });
  await settle(page);
}

// Types the mini grid's solution with the keyboard and presses Check.
async function solveMiniGrid(page) {
  const api = await (await fetch(`${BASE}/api/games/today`)).json();
  const puzzle = api.today.puzzles[0];
  expect(puzzle.format === 'mini-grid', `today's game is a mini grid (${api.date}, ${api.weekday})`);
  const { givens, size } = puzzle.board;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (givens[r][c]) continue;
      await page.focus(`#gamesWindow [data-cell="${r * size + c}"]`);
      await page.keyboard.press(String(puzzle.solution.grid[r][c]));
    }
  }
  await page.click('#gamesWindow [data-act="check"]');
  await page.waitForSelector('#gamesWindow .gw-done', { timeout: STEP_TIMEOUT });
  await page.waitForFunction(() => /XP/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: STEP_TIMEOUT });
  return api;
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  // ---- the staged week at 1440: the map and the play view in the three lights ----
  for (const phase of PHASES) {
    if (!want(`map-${phase}`) && !want(`play-${phase}`)) continue;
    console.log(`\nstaged week, ${phase}`);
    const context = await browser.newContext(contextOptions(DESKTOP));
    const page = await openGames(context, { phase, staged: true, clock: STAGED.clock });
    const states = await stopStates(page);
    expect(states.join(' ') === 'mon:solved tue:solved wed:today thu:ahead fri:ahead big sat:ahead sun:ahead big', `the stops read ${states.join(' ')}`);
    expect(/Wednesday 25 November · Stop 3 of 7/.test(await text(page, '#gamesDay')), `the day line: ${await text(page, '#gamesDay')}`);
    expect(/Two stops behind you/.test(await text(page, '#games .gmapline')), 'the card says two stops are behind you');
    if (want(`map-${phase}`)) await shoot(page, `games-map-${phase}-1440.png`);
    if (want(`play-${phase}`)) {
      await openPlay(page);
      expect((await page.locator('#gamesSwitch .gswitch').count()) === 0, 'no weekend switch on a Wednesday');
      expect(/80 of 100 XP/.test(await text(page, '#gamesAside')), 'the panel shows 80 of 100 XP (two clean solves)');
      await shoot(page, `games-play-${phase}-1440.png`);
    }
    await context.close();
  }

  // ---- keyboard focus on today's stop ----
  if (want('map-focus')) {
    console.log('\nstaged week, keyboard focus');
    const context = await browser.newContext(contextOptions(DESKTOP));
    const page = await openGames(context, { phase: 'morning', staged: true, clock: STAGED.clock });
    await page.focus('#gamesStops .gstop[data-stop="tue"]');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.dataset.stop === 'wed' && document.activeElement.matches(':focus-visible')), 'Tab lands on today’s stop with a visible ring');
    await shoot(page, 'games-map-focus-1440.png');
    await context.close();
  }

  // ---- a 10x10 nonogram beside the panel ----
  if (want('play-nono10')) {
    if (!NONO10) console.log('\n(skipped games-play-nono10: pass --nono10=<day file>)');
    else {
      console.log('\nstaged week, 10x10 nonogram');
      const context = await browser.newContext(contextOptions(DESKTOP));
      const page = await openGames(context, { phase: 'morning', staged: true, dayFile: NONO10, clock: STAGED.clock });
      await openPlay(page);
      const geo = await page.evaluate(() => {
        const w = document.querySelector('#gamesWindow .gw').getBoundingClientRect();
        const a = document.querySelector('#gamesAside').getBoundingClientRect();
        return { window: Math.round(w.width), gap: Math.round(a.left - w.right), asideTop: Math.round(a.top), windowTop: Math.round(w.top) };
      });
      expect(geo.window >= 600 && geo.gap >= 22 && Math.abs(geo.asideTop - geo.windowTop) < 40, `the ${geo.window}px window sits beside the panel (${geo.gap}px between)`);
      await shoot(page, 'games-play-nono10-1440.png');
      await context.close();
    }
  }

  // ---- the phone: a sanity check only ----
  if (want('map-390')) {
    console.log('\nstaged week, phone');
    const context = await browser.newContext(contextOptions(PHONE));
    const page = await openGames(context, { phase: 'morning', staged: true, clock: STAGED.clock });
    await shoot(page, 'games-map-390.png', { fullPage: true });
    await context.close();
  }

  // ---- live: the weekend switch, a solve, the map with today ticked, round 2 ----
  if (want('weekend-switch') || want('map-solved')) {
    console.log('\nlive Desk, the walkthrough');
    const api = await (await fetch(`${BASE}/api/games/today`)).json();
    if (!api.long) console.log(`  (today is ${api.weekday}: no weekend switch; the solved map is still shot)`);
    const context = await browser.newContext(contextOptions(DESKTOP));
    const page = await openGames(context, { phase: 'morning' });
    await openPlay(page);
    if (api.long) {
      expect((await page.locator('#gamesSwitch .gswitch button').count()) === 2, 'the weekend switch shows its two games');
      if (want('weekend-switch')) await shoot(page, 'games-weekend-switch-1440.png');
    }
    await solveMiniGrid(page);
    console.log(`  reward: ${await text(page, '.gw-reward')}`);
    await page.click('#gamesToggle');
    await page.waitForSelector('#gamesStops .gstop.today-solved', { timeout: STEP_TIMEOUT });
    expect((await text(page, '#gamesStops .gstop.today-solved .gdot')) === '✓', 'today’s stop shows the tick');
    expect((await text(page, '#gamesWeekBody [data-games-play]')) === 'Play again', 'the big button says Play again');
    expect(await page.evaluate(() => document.activeElement?.dataset.stop === document.querySelector('[aria-current="step"]')?.dataset.stop), 'focus came back to today’s stop');
    // the toast is gone by the time the map is shot
    await page.waitForFunction(() => !document.querySelector('#toast')?.classList.contains('on'), null, { timeout: STEP_TIMEOUT }).catch(() => {});
    if (want('map-solved')) await shoot(page, 'games-map-solved-1440.png');
    await openPlay(page);
    expect(/Round 2/.test(await text(page, '.gw-foot')), 'Play again opens round 2 (practice)');
    await context.close();
  }
} finally {
  await browser.close();
}
if (problems.length) {
  console.error(`\nPROBLEMS:\n  ${[...new Set(problems)].join('\n  ')}`);
  process.exit(1);
}
console.log('\ndone');
