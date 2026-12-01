#!/usr/bin/env node
// node scripts/games-board-screens.js <baseUrl> [outDir] [--only=<waiting,done,weekend-half>]
//
// Screenshots the room with the chessboard (Games, G-7) in each state it can show, at 1440x900 and
// 390x844 (the phone viewport emulates a touch screen, so every tag shows at once and the desk list
// sits under Wila), in morning, golden and night light. Nothing is written to the Desk: the browser
// answers GET /api/games/today and GET /api/games/progress itself (page.route, the way
// games-world-screens.js stages its week), and every save is answered in the page.
//
//   waiting       a Wednesday (25 Nov 2026) with no round recorded      "Games · today’s game is waiting"
//   done          the same day with a clean round 1 recorded            "Games · solved today"
//   weekend-half  a Saturday (28 Nov) with a long game too (the repo's long sample), the day's game
//                 solved and the long one not                           "Games · 1 of 2 done"
//
//   games-board-<state>-<phase>-1440.png                 the room
//   games-board-<state>-<phase>-390.png                  the room on the phone, the whole page (the desk
//                                                        list's Games row says the state there)
//   games-board-<state>-<phase>-1440-closeup.png         the chessboard close up, at twice the pixels
//   games-board-<state>-morning-1440-closeup-focus.png   the same with keyboard focus, so its tag shows
//
// --only=waiting,done shoots just those states.
//
// Example (a test Desk, never 4321 or 3000):
//   mkdir -p .tmp-g7/home && DESK_HOME=.tmp-g7/home node scripts/games-bank.js
//   PORT=4508 DESK_HOME=.tmp-g7/home node server/index.js
//   node scripts/games-board-screens.js http://127.0.0.1:4508 docs/screens
//
// Deterministic: a frozen clock (10:00 Toronto on the staged day, later for golden and night so Wila's
// greeting fits the light; the Preview chip picks the plate either way), reduced motion, en-CA and
// Toronto. Each shot is checked first: the chessboard's classes, its name (the tag) and the desk-list
// row must say the staged state. Uses the installed Google Chrome (playwright-core, channel 'chrome');
// no browser download. Exits 1 on a console error, a page error, a failed same-origin request or a
// board that doesn't show its state.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { summarize } from '../server/games-progress.js';
import { SAMPLE_GAMES_DIR } from '../server/games-today.js';

const USAGE = 'Usage: node scripts/games-board-screens.js <baseUrl> [outDir] [--only=<waiting,done,weekend-half>]';

// The three states, each a staged day: the lines recorded (round 1 of each slot named, clean), what the
// board must show (its classes), and what its name and its row must say.
const STATES = {
  waiting: { date: '2026-11-25', weekday: 'wed', long: false, lines: [], want: { waiting: true, done: false }, tag: 'Games · today’s game is waiting', row: 'Today’s game is waiting' },
  done: { date: '2026-11-25', weekday: 'wed', long: false, lines: ['day'], want: { waiting: false, done: true }, tag: 'Games · solved today', row: 'Solved today' },
  'weekend-half': { date: '2026-11-28', weekday: 'sat', long: true, lines: ['day'], want: { waiting: true, done: false }, tag: 'Games · 1 of 2 done', row: '1 of 2 done' },
};

// ---------- arguments ----------
const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help')) {
  console.log(USAGE);
  process.exit(0);
}
const flags = argv.filter((a) => a.startsWith('--'));
const positional = argv.filter((a) => !a.startsWith('--'));
const unknown = flags.filter((f) => !f.startsWith('--only='));
if (positional.length < 1 || positional.length > 2 || unknown.length) {
  console.error(USAGE);
  if (unknown.length) console.error(`Unknown option: ${unknown.join(' ')}`);
  process.exit(2);
}
let base;
try {
  base = new URL(positional[0]);
  if (!/^https?:$/.test(base.protocol)) throw new Error('not http(s)');
} catch {
  console.error(`games-board-screens: "${positional[0]}" is not an http(s) URL.\n${USAGE}`);
  process.exit(2);
}
const BASE = base.href.replace(/\/$/, '');
const OUT = path.resolve(positional[1] || 'docs/screens');
const onlyFlag = flags.find((f) => f.startsWith('--only='));
const only = onlyFlag ? onlyFlag.slice('--only='.length).split(',').filter(Boolean) : Object.keys(STATES);
if (!only.length || only.some((s) => !Object.hasOwn(STATES, s))) {
  console.error(`games-board-screens: --only takes ${Object.keys(STATES).join(', ')} (comma separated), got "${onlyFlag}".`);
  process.exit(2);
}

const DESKTOP = { width: 1440, height: 900, isMobile: false, hasTouch: false };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const PHASES = ['morning', 'golden', 'night'];
const PHASE_NAME = { morning: 'Daylight', golden: 'Golden hour', night: 'Night' };
// Hours after 10:00 for each light (16:00 golden, 20:30 night), so Wila's greeting fits the plate.
const PHASE_HOURS = { morning: 0, golden: 6, night: 10.5 };
const STEP_TIMEOUT = 15_000;
const BOARD = '#hotspots .hs.board';
const ROW = '#deskList .dl[data-id="games"]';

const contextOptions = (vp, scale = 1) => ({
  viewport: { width: vp.width, height: vp.height },
  deviceScaleFactor: scale,
  isMobile: vp.isMobile,
  hasTouch: vp.hasTouch,
  reducedMotion: 'reduce',
  locale: 'en-CA',
  timezoneId: 'America/Toronto',
  colorScheme: 'dark',
});

// In every page: writes sent with keepalive (the stores' flush on leaving) or as beacons never leave it.
const NO_EXIT_WRITES = () => {
  const real = window.fetch.bind(window);
  window.fetch = (url, opts) => (opts && opts.keepalive && opts.method && opts.method !== 'GET' ? Promise.resolve(new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })) : real(url, opts));
  if (navigator.sendBeacon) navigator.sendBeacon = () => true;
};

const problems = [];
const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
  console.log(`  ok  ${msg}`);
};
const sameOrigin = (url) => {
  try {
    return new URL(url).origin === base.origin;
  } catch {
    return false;
  }
};

// Everything that should fail the run: console errors, uncaught errors, failed or 4xx/5xx same-origin requests.
function watch(page) {
  page.on('console', (m) => {
    if (m.type() === 'error' && !/favicon/.test(m.text())) problems.push(`console error: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('requestfailed', (r) => {
    const f = r.failure();
    if (!(f && /ERR_ABORTED/.test(f.errorText)) && sameOrigin(r.url())) problems.push(`request failed: ${r.url()} (${f ? f.errorText : 'unknown'})`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && sameOrigin(r.url()) && !/favicon/.test(r.url())) problems.push(`HTTP ${r.status()} ${r.url()}`);
  });
}

const clockOf = (st, phase) => new Date(`${st.date}T10:00:00-05:00`).getTime() + PHASE_HOURS[phase] * 3600e3;

// The staged day's lines (round 1 of each named slot, clean) and the server's own summary of them.
function stagedProgress(st) {
  const history = {};
  for (const slot of st.lines) {
    const puzzles = slot === 'long' ? 3 : 1;
    history[`${st.date}/${slot}/1`] = { date: st.date, slot, round: 1, kind: 'logic', format: 'mini-grid', difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 214, puzzles, solved: puzzles, at: `${st.date}T14:05:00.000Z` };
  }
  return { desk: 'games', history, summary: summarize(history, { today: st.date, now: () => clockOf(st, 'morning') }) };
}

// The repo's checked long game (data/samples/games), for the weekend's long slot.
async function longSample() {
  for (const name of (await readdir(SAMPLE_GAMES_DIR)).sort()) {
    if (!name.endsWith('.json')) continue;
    const day = JSON.parse(await readFile(path.join(SAMPLE_GAMES_DIR, name), 'utf8'));
    if (day && day.long === true) return { name, day };
  }
  throw new Error(`no long game among the samples in ${SAMPLE_GAMES_DIR}`);
}

// Answers the Games routes in the browser with the staged day (today's game is the Desk's own, moved to
// that day; the weekend's long slot is the sample), and every save with ok. Nothing reaches the Desk's files.
async function stage(page, st, long) {
  const progress = stagedProgress(st);
  const json = (body) => ({ status: 200, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });
  await page.route((url) => url.origin === base.origin && url.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (req.method() !== 'GET') return route.fulfill(json({ ok: true, summary: progress.summary }));
    if (pathname === '/api/games/progress') return route.fulfill(json(progress));
    if (pathname === '/api/games/today') {
      const real = await route.fetch();
      const answer = await real.json();
      if (!answer || !answer.today) return route.fulfill(json({ date: st.date, weekday: st.weekday, today: null, long: null, sources: { today: 'none', long: null } }));
      const staged = {
        ...answer,
        date: st.date,
        weekday: st.weekday,
        today: { ...answer.today, date: st.date, weekday: st.weekday },
        long: st.long ? { ...long.day, date: st.date, weekday: st.weekday, spare: true, sample: true } : null,
        sources: { today: answer.sources?.today ?? 'live', long: st.long ? `sample:${long.name}` : null },
      };
      return route.fulfill(json(staged));
    }
    return route.continue();
  });
}

// Clicks the Preview chip until the wanted light is on, then waits for that plate's fade to finish.
async function showPhase(page, phase) {
  const shown = () => page.evaluate((name) => document.querySelector('#phaseName')?.textContent.trim() === name, PHASE_NAME[phase]);
  for (let i = 0; i < 5 && !(await shown()); i++) await page.click('#phaseBtn');
  expect(await shown(), `the Preview chip shows ${PHASE_NAME[phase]}`);
  await page.waitForFunction((p) => [...document.querySelectorAll('#room .plate')].every((img) => parseFloat(getComputedStyle(img).opacity) === (img.dataset.phase === p ? 1 : 0)), phase, { timeout: STEP_TIMEOUT });
}

// Fonts loaded, images decoded, two frames painted.
async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(150);
}

const boardState = (page) => page.evaluate((sel) => {
  const b = document.querySelector(sel);
  if (!b) return null;
  const mark = b.querySelector('.gmark');
  return {
    waiting: b.classList.contains('game-waiting'),
    done: b.classList.contains('game-done'),
    label: b.getAttribute('aria-label'),
    full: b.querySelector('.tag .tfull').textContent,
    short: b.querySelector('.tag .tshort').textContent,
    // The designer's look: the board's light (its .glow) while waiting; the sky disc with the check once done.
    light: Number(getComputedStyle(b.querySelector('.glow')).opacity) > 0.3,
    mark: Number(getComputedStyle(mark).opacity) > 0.5,
    markColor: getComputedStyle(mark).backgroundColor,
    markSize: Math.round(mark.getBoundingClientRect().width),
  };
}, BOARD);
const rowState = (page) => page.evaluate((sel) => {
  const r = document.querySelector(sel);
  if (!r) return null;
  return { shown: getComputedStyle(r).display !== 'none', text: r.querySelector('.dlstate').textContent.replace(/ /g, ' '), label: r.getAttribute('aria-label'), bold: r.classList.contains('new') };
}, ROW);

// The classes, with the look settled: lit (the light at .65 at rest under reduced motion) while waiting, the
// mark at full once done, the light off then.
async function waitBoard(page, st) {
  try {
    await page.waitForFunction(([sel, want]) => {
      const b = document.querySelector(sel);
      if (!b || b.classList.contains('game-waiting') !== want.waiting || b.classList.contains('game-done') !== want.done) return false;
      const mark = Number(getComputedStyle(b.querySelector('.gmark')).opacity);
      const light = Number(getComputedStyle(b.querySelector('.glow')).opacity);
      return mark === (want.done ? 1 : 0) && (want.waiting ? light > 0.3 : light === 0);
    }, [BOARD, st.want], { timeout: STEP_TIMEOUT });
  } catch {
    throw new Error(`the chessboard never showed ${JSON.stringify(st.want)} (it shows ${JSON.stringify(await boardState(page))})`);
  }
}

// The board's classes, its look (lit while waiting; the sky mark, 24px on a laptop and 14px on a phone, once
// done), its name (the tag, in full and short) and its desk-list row must all say the staged state.
async function checkBoard(page, st, phone) {
  const b = await boardState(page);
  expect(b && b.label === st.tag && b.full === st.tag, `the chessboard's name is "${b && b.label}"`);
  expect(b.short === 'Games', `its short tag (the phone's) is "${b.short}"`);
  expect(b.light === st.want.waiting, `its light is ${b.light ? 'on' : 'off'}`);
  expect(b.mark === st.want.done, `its mark is ${b.mark ? 'shown' : 'hidden'}`);
  if (st.want.done) expect(b.markColor === 'rgb(159, 208, 218)' && b.markSize === (phone ? 14 : 24), `the mark is the sky disc, ${b.markSize}px (${b.markColor})`);
  const r = await rowState(page);
  expect(r && r.text === st.row && r.label === `Games · ${st.row}`, `the desk-list row says "${r && r.text}" (named "${r && r.label}")`);
  expect(r.bold === st.want.waiting, `the row is ${r.bold ? 'bold' : 'not bold'}`);
  if (phone) expect(r.shown, 'the desk list shows on the phone');
}

// The labels must stay readable (N6's checks, as scripts/screens.js runs them for the TV, here reading the
// board's mark). allTags (a touch screen, where every tag shows): no tag's text may be covered by another tag,
// a badge, a mark, Wila's orb, the HUD or Wila's card (sampled every 2px with elementFromPoint; the transparent
// hotspot buttons don't count, they hide nothing). Text pushed off the screen's edge is only a warning (N6's
// label clipping). Always: while the board's mark and its tag both show, they keep at least 6px apart.
// allTags: the mark's ring (2px) touches no tag, badge, Wila's orb, the HUD or Wila's card.
async function checkTagLayout(page, step, { allTags }) {
  const style = await page.addStyleTag({ content: '#hotspots .hs{pointer-events:none!important}#hotspots .hs .tag,#hotspots .hs .badge,#hotspots .hs .bmark,#hotspots .hs .gmark{pointer-events:auto!important}' });
  let r;
  try {
    r = await page.evaluate(({ sel, allTags }) => {
      const OVER = '.tag, .badge, .bmark, .gmark, .wila, .hud, .dialogue';
      const nameOf = (el) => el.closest('.hs')?.dataset.id || (el.closest('.wila') ? 'Wila' : el.closest('.hud') ? 'the HUD' : el.closest('.dialogue') ? 'Wila’s card' : el.tagName.toLowerCase());
      const hidden = (el) => getComputedStyle(el).display === 'none';
      const covered = [];
      const clipped = [];
      if (allTags) for (const tag of document.querySelectorAll('#hotspots .hs .tag')) {
        if (hidden(tag)) continue; // Language's tag is in the desk list only, on a phone
        const range = document.createRange();
        range.selectNodeContents(tag);
        const b = range.getBoundingClientRect();
        const by = new Set();
        let off = 0;
        for (let y = b.top + 2; y < b.bottom - 1; y += 2) for (let x = b.left + 1; x < b.right - 1; x += 2) {
          if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) { off++; continue; }
          const el = document.elementFromPoint(x, y);
          if (el && el !== tag && !tag.contains(el) && el.closest(OVER)) by.add(nameOf(el));
        }
        const id = tag.parentElement.dataset.id;
        if (by.size) covered.push(`${id} under ${[...by].join(', ')}`);
        if (off) clipped.push(id);
      }
      const board = document.querySelector(sel);
      const tag = board.querySelector('.tag');
      const mark = board.querySelector('.gmark');
      const shows = (el) => Number(getComputedStyle(el).opacity) > 0.5;
      const apart = (a, b) => Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom);
      let gap = null;
      const touching = [];
      if (shows(mark)) {
        const m = mark.getBoundingClientRect();
        if (shows(tag)) gap = apart(m, tag.getBoundingClientRect());
        const ring = { left: m.left - 2, right: m.right + 2, top: m.top - 2, bottom: m.bottom + 2 };
        if (allTags) for (const el of document.querySelectorAll('#hotspots .hs .tag, #hotspots .hs .badge, .wila, .hud, .dialogue')) {
          if (hidden(el) || (el === tag && !shows(tag))) continue;
          if (apart(ring, el.getBoundingClientRect()) < 1) touching.push(nameOf(el));
        }
      }
      return { covered, clipped, gap, touching };
    }, { sel: BOARD, allTags });
  } finally {
    await style.evaluate((el) => el.remove());
  }
  if (r.covered.length) throw new Error(`${step}: a tag's text is covered: ${r.covered.join('; ')}.`);
  if (r.gap !== null && r.gap < 6) throw new Error(`${step}: the board's mark and its tag are only ${r.gap.toFixed(1)}px apart (6px needed).`);
  if (r.touching.length) throw new Error(`${step}: the board mark's ring touches ${r.touching.join(', ')}.`);
  if (r.clipped.length) console.warn(`  (warning) ${step}: tag text runs off the screen: ${r.clipped.join(', ')} (N6).`);
  console.log(`  ok  ${step}: the tags are readable${r.gap !== null ? `, the mark ${r.gap.toFixed(1)}px from the tag` : ''}`);
}

// Opens the room on the staged day in one light and waits for the chessboard to show the state. `vp` is the
// context's viewport (DESKTOP or PHONE): on the phone every tag shows, so every tag's text is hit-tested.
async function openRoom(context, vp, st, phase, long) {
  await context.clock.setFixedTime(new Date(clockOf(st, phase)));
  const page = await context.newPage();
  watch(page);
  await stage(page, st, long);
  await page.goto(`${BASE}/`, { waitUntil: 'load', timeout: STEP_TIMEOUT });
  await page.waitForSelector('#room:not([hidden])', { timeout: STEP_TIMEOUT });
  // Everything has loaded once the room draws Snow's streak.
  await page.waitForFunction(() => (document.querySelector('#streakChip')?.textContent || '').trim() !== '', null, { timeout: STEP_TIMEOUT });
  await showPhase(page, phase);
  // In the stacked room (a phone) the Preview chip sits under the painting and pressing it scrolls the page:
  // back to the top before hit-testing and shooting. The mouse is parked too, so no control shows its hover look.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(0, 0);
  // A 1px nudge forces a fresh raster of the plate at its final size, so shots repeat exactly.
  await page.setViewportSize({ width: vp.width + 1, height: vp.height });
  await page.setViewportSize({ width: vp.width, height: vp.height });
  await waitBoard(page, st);
  await checkBoard(page, st, vp.isMobile);
  await checkTagLayout(page, `${st.date} ${phase} @${vp.width}`, { allTags: vp.hasTouch });
  await settle(page);
  return page;
}

// Shoots until two shots in a row match (Chrome sharpens a big plate a moment after painting it).
// fullPage: the viewport is made as tall as the page and shot plain, as scripts/screens.js's shoot does: fixed
// layers then sit where they do on screen, and Playwright's own full-page capture isn't used, since on a
// mobile context it drops (hover:none) for the capture and every phone tag vanishes from the picture.
// clip: just this box (CSS px), at the device's pixels (twice them on a 2x context).
async function shoot(page, name, { fullPage = false, clip = null } = {}) {
  await page.mouse.move(0, 0);
  const opts = { animations: 'disabled', scale: clip ? 'device' : 'css', ...(clip ? { clip } : {}) };
  const vp = page.viewportSize();
  let shot;
  let stable = false;
  try {
    if (fullPage) {
      await page.evaluate(() => window.scrollTo(0, 0));
      const height = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
      if (height > vp.height) {
        await page.setViewportSize({ width: vp.width, height });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      }
    }
    await settle(page);
    shot = await page.screenshot(opts);
    for (let i = 0; i < 10 && !stable; i++) {
      await page.waitForTimeout(150);
      const next = await page.screenshot(opts);
      stable = next.equals(shot);
      shot = next;
    }
  } finally {
    if (fullPage) await page.setViewportSize(vp);
  }
  if (!stable) console.warn(`  (warning) ${name}: the page kept changing; saved the last shot.`);
  const file = path.join(OUT, name);
  await writeFile(file, shot);
  const rel = path.relative(process.cwd(), file);
  console.log(`  ${rel && !rel.startsWith('..') ? rel : file}`);
}

async function run() {
  await mkdir(OUT, { recursive: true });
  const long = await longSample();
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome' });
  } catch (e) {
    throw new Error(`could not start Google Chrome: ${e.message.split('\n')[0]}`);
  }
  let written = 0;
  try {
    for (const name of only) {
      const st = STATES[name];
      for (const phase of PHASES) {
        console.log(`\n${name}, ${phase}`);
        // 1440, on a 2x screen: the room at one pixel per CSS pixel, the close-ups at two.
        const desk = await browser.newContext(contextOptions(DESKTOP, 2));
        await desk.addInitScript(NO_EXIT_WRITES);
        desk.setDefaultTimeout(STEP_TIMEOUT);
        let page = await openRoom(desk, DESKTOP, st, phase, long);
        await shoot(page, `games-board-${name}-${phase}-1440.png`);
        written++;
        const r = await page.locator(BOARD).boundingBox();
        const clip = { x: Math.max(0, r.x - 120), y: Math.max(0, r.y - 100), width: r.width + 240, height: r.height + 170 };
        await shoot(page, `games-board-${name}-${phase}-1440-closeup.png`, { clip });
        written++;
        if (phase === 'morning') {
          // Keyboard focus shows the tag (the same words a screen reader hears).
          await page.keyboard.press('Shift');
          await page.locator(BOARD).focus();
          expect(await page.locator(BOARD).evaluate((el) => el.matches(':focus-visible')), 'the chessboard took keyboard focus with a visible ring');
          await page.waitForFunction((sel) => Number(getComputedStyle(document.querySelector(`${sel} .tag`)).opacity) === 1, BOARD, { timeout: STEP_TIMEOUT });
          // With the tag shown, the mark (once done) must keep its 6px from it.
          await checkTagLayout(page, `${st.date} morning @1440 focus`, { allTags: false });
          await shoot(page, `games-board-${name}-morning-1440-closeup-focus.png`, { clip });
          written++;
          await page.evaluate(() => document.activeElement?.blur());
        }
        await desk.close();

        // 390, a touch screen: the whole page, so the desk list under Wila shows the Games row.
        const phone = await browser.newContext(contextOptions(PHONE));
        await phone.addInitScript(NO_EXIT_WRITES);
        phone.setDefaultTimeout(STEP_TIMEOUT);
        page = await openRoom(phone, PHONE, st, phase, long);
        await shoot(page, `games-board-${name}-${phase}-390.png`, { fullPage: true });
        written++;
        await phone.close();
      }
    }
  } finally {
    await browser.close();
  }
  if (problems.length) {
    console.error(`\nPROBLEMS:\n  ${[...new Set(problems)].join('\n  ')}`);
    process.exit(1);
  }
  console.log(`\nDone: ${written} screenshots in ${OUT}`);
}

run().catch((e) => {
  console.error(`games-board-screens failed: ${e.message}`);
  if (problems.length) console.error(`PROBLEMS:\n  ${[...new Set(problems)].join('\n  ')}`);
  process.exit(1);
});
