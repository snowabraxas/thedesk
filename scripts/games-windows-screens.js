#!/usr/bin/env node
// node scripts/games-windows-screens.js <baseUrl> [outDir] [--only=<name,name>]
//
// Screenshots the three game windows (G-4) through the preview harness
// (docs/design/games/windows-preview.html) at 1440 wide over the Games world, one per state Snow
// approves, plus two phone sanity shots at 390 wide:
//   games-win-<name>-1440.png   mini4-playing, mini6-wrong-check, nono5-two-hints, nono10-race,
//                               iq-matrix-pick, iq8-sequence-eliminated, tower-grid2, solved-clean,
//                               stuck-timeout, revealed
//   games-win-<name>-390.png    mini4, nono10
// Each shot is reached the way Snow would: typing into cells, clicking Hint or Check, picking an
// option. The clock is frozen N seconds into the round (the harness's clock=at), so the timer and
// Wila's race bar read the same every run.
//
// Needs a static server on the worktree's root (never 4321 or 3000), for example
//   python3 -m http.server 4483 --bind 127.0.0.1 --directory <worktree>
//   node scripts/games-windows-screens.js http://127.0.0.1:4483 docs/screens
// Uses the installed Google Chrome (playwright-core, channel 'chrome'); no browser download.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')));
const positional = args.filter((a) => !a.startsWith('--'));
const BASE = (positional[0] || 'http://127.0.0.1:4483').replace(/\/$/, '');
const OUT = path.resolve(positional[1] || 'docs/screens');
const ONLY = flags.only ? new Set(flags.only.split(',')) : null;
const HARNESS = `${BASE}/docs/design/games/windows-preview.html`;

const DESKTOP = { width: 1440, height: 900, isMobile: false, hasTouch: false };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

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

async function open(page, day, { mode = 'solo', at = 90 } = {}) {
  const q = new URLSearchParams({ day, mode, clock: 'at', at: String(at), bare: '1' });
  await page.goto(`${HARNESS}?${q}`);
  await page.locator('.gw').waitFor();
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(100);
}

const state = (page) => page.evaluate(() => window.gameWindow.state());
const text = (page, sel) => page.locator(sel).first().textContent();

// Types the mini grid's solution with the keyboard; `only` limits it to the first N empty cells,
// `wrongAt` puts a wrong number in that cell.
async function typeGrid(page, { only = Infinity, wrongAt = null } = {}) {
  const s = await state(page);
  const p = s.day.puzzles[s.index];
  const sol = p.solution.grid.flat();
  const ps = s.puzzles[s.index];
  let n = 0;
  for (let i = 0; i < sol.length && n < only; i++) {
    if (ps.given[i]) continue;
    const v = wrongAt === i ? (sol[i] % p.board.size) + 1 : sol[i];
    await page.focus(`[data-cell="${i}"]`);
    await page.keyboard.press(String(v));
    n++;
  }
}

// Fills the nonogram's first `rows` rows from the solution with the mouse, and marks `marks` empty
// squares of the next row with the keyboard (x).
async function fillNono(page, rows, marks = 0) {
  const s = await state(page);
  const p = s.day.puzzles[s.index];
  const cols = p.board.cols;
  const lines = p.solution.cells;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (lines[r][c] === '#') await page.click(`[data-cell="${r * cols + c}"]`);
    }
  }
  let m = 0;
  for (let c = 0; c < cols && m < marks; c++) {
    if (lines[rows][c] !== '#') {
      await page.focus(`[data-cell="${rows * cols + c}"]`);
      await page.keyboard.press('x');
      m++;
    }
  }
}

async function shoot(page, name, width) {
  const file = path.join(OUT, `games-win-${name}-${width}.png`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
  await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
  console.log(`  ${path.relative(process.cwd(), file)}`);
}

const expect = (cond, what) => {
  if (!cond) problems.push(what);
  else console.log(`  ok: ${what}`);
};

const SHOTS = {
  // 1. A 4 by 4 mini grid mid-game: three numbers typed, the keyboard on the next square.
  async 'mini4-playing'(page) {
    await open(page, '.tmp-g4/mini4.json', { at: 95 });
    await typeGrid(page, { only: 3 });
    await page.keyboard.press('ArrowRight');
    expect((await page.evaluate(() => document.activeElement.matches('[data-cell]:focus-visible'))), 'the keyboard ring is on a cell');
  },
  // 2. A 6 by 6 with one wrong number, after Check.
  async 'mini6-wrong-check'(page) {
    await open(page, '.tmp-g4/mini6.json', { at: 140 });
    const s = await state(page);
    const firstEmpty = s.puzzles[0].given.findIndex((g) => !g);
    await typeGrid(page, { wrongAt: firstEmpty });
    await page.click('[data-act="check"]');
    expect((await text(page, '.gw-msg')) === '1 square doesn’t fit yet.', 'one wrong square is marked');
    await page.mouse.move(0, 0);
  },
  // 2b. Option B for Snow: the same board with the squares she typed on a faint sky tint (the desk's
  //     accent), so given and entered numbers tell apart at a glance. Not in games.css until she picks.
  async 'mini6-option-b-sky-entries'(page) {
    await open(page, '.tmp-g4/mini6.json', { at: 140 });
    await page.addStyleTag({ content: '.gw-cell.entered{background:#E6F2F5}.gw-cell:not(.given):not([aria-disabled=true]):hover{background:#E6F2F5}' });
    const s = await state(page);
    const firstEmpty = s.puzzles[0].given.findIndex((g) => !g);
    await typeGrid(page, { wrongAt: firstEmpty });
    await page.click('[data-act="check"]');
    await page.mouse.move(0, 0);
  },
  // 3. A 5 by 5 nonogram with Wila as teammate, two hints in.
  async 'nono5-two-hints'(page) {
    await open(page, '.tmp-g4/nono5.json', { mode: 'team', at: 75 });
    await page.click('[data-act="hint"]');
    await page.click('[data-act="hint"]');
    expect((await text(page, '[data-act="hint"]')) === 'Hint · 2 used', 'two hints used');
    await page.mouse.move(0, 0);
  },
  // 4. A 10 by 10 nonogram, racing Wila: two rows filled, two squares marked empty, her bar at 3 rows.
  async 'nono10-race'(page) {
    await open(page, '.tmp-g4/nono10.json', { mode: 'race', at: 200 });
    await fillNono(page, 2, 2);
    expect((await text(page, '.gw-racecount')) === '3 of 10 rows', 'Wila is 3 rows in');
    expect((await page.locator('.gw-rowclue.ok').count()) === 2, 'two rows matched');
    await page.mouse.move(0, 0);
  },
  // 5. The IQ matrix with an option picked (the sky ring).
  async 'iq-matrix-pick'(page) {
    await open(page, '.tmp-g4/iq-matrix.json', { at: 45 });
    const s = await state(page);
    await page.click(`[data-opt="${s.day.puzzles[0].solution.answer}"]`);
    expect((await page.locator('.gw-opt.on').count()) === 1, 'one option picked');
    await page.mouse.move(0, 0);
  },
  // 6. The number sequence after two hints: two options ruled out.
  async 'iq8-sequence-eliminated'(page) {
    await open(page, '.tmp-g4/iq8.json', { at: 90 });
    await page.click('[data-act="hint"]');
    await page.click('[data-act="hint"]');
    expect((await page.locator('.gw-opt.out').count()) === 2, 'two options greyed out');
    await page.mouse.move(0, 0);
  },
  // 7. Friday's Tower: grid 1 cleared, on grid 2 of 3.
  async 'tower-grid2'(page) {
    await open(page, '.tmp-g4/long.json', { at: 300 });
    await typeGrid(page);
    await page.click('[data-act="check"]');
    expect((await text(page, '.gw-title')) === 'The Tower: grid 2 of 3', 'on grid 2 of 3');
    await page.mouse.move(0, 0);
  },
  // 8. A clean solve with the reward line.
  async 'solved-clean'(page) {
    await open(page, '.tmp-g4/mini4.json', { at: 150 });
    await typeGrid(page);
    await page.click('[data-act="check"]');
    expect((await text(page, '.gw-reward')) === 'Clean solve · +40 XP toward your rank', 'the clean reward');
    await page.mouse.move(0, 0);
  },
  // 9. Time ran out: the rosy timer at 00:00 and the stuck row.
  async 'stuck-timeout'(page) {
    await open(page, '.tmp-g4/mini4.json', { at: 481 });
    await typeGrid(page, { only: 2 });
    await page.locator('.gw-timer.low').waitFor({ timeout: 5000 });
    await page.locator('[data-act="reveal"]').waitFor();
    expect((await text(page, '.gw-clock')) === '00:00', 'the clock reads 00:00');
    await page.mouse.move(0, 0);
  },
  // 10. The answer shown: the nonogram's picture in moss after Give up and See the answer.
  async revealed(page) {
    await open(page, '.tmp-g4/nono5.json', { at: 100 });
    await page.click('[data-act="giveup"]');
    await page.click('[data-act="reveal"]');
    expect((await page.locator('.gw-ncell.filled.shown').count()) > 0, 'the picture is shown');
    await page.mouse.move(0, 0);
  },
};

const PHONE_SHOTS = {
  async mini4(page) {
    await open(page, '.tmp-g4/mini4.json', { at: 95 });
    await typeGrid(page, { only: 3 });
  },
  async nono10(page) {
    await open(page, '.tmp-g4/nono10.json', { mode: 'race', at: 200 });
    await fillNono(page, 2, 2);
  },
};

async function run(browser, vp, shots, width) {
  const context = await browser.newContext(contextOptions(vp));
  context.setDefaultTimeout(15_000);
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) problems.push(`console: ${m.text()}`); });
  for (const [name, fn] of Object.entries(shots)) {
    if (ONLY && !ONLY.has(name)) continue;
    console.log(`${name} (${width})`);
    await fn(page);
    await shoot(page, name, width);
  }
  await context.close();
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  await run(browser, DESKTOP, SHOTS, 1440);
  await run(browser, PHONE, PHONE_SHOTS, 390);
} finally {
  await browser.close();
}
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll shots taken.');
