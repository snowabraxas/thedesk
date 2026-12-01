// scripts/audit.js and scripts/screens.js after N6 and N7 met: static checks (the scripts drive a real
// browser, so they are run by hand on a test Desk; these pin what each side brought).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { REPO_ROOT } from '../server/config.js';

const read = (f) => fs.readFileSync(path.join(REPO_ROOT, 'scripts', f), 'utf8');
const audit = read('audit.js');
const screens = read('screens.js');

describe('scripts/audit.js: the News desk\'s friendly states (N7) in the states pass', () => {
  test('each state is forced through GET /api/news and checked by the page\'s own word before it is measured', () => {
    const states = [...audit.matchAll(/\{ name: '([^']+)', want: '(\w+)'|\{ name: "([^"]+)", want: '(\w+)'/g)].map((m) => [m[1] || m[3], m[2] || m[4]]);
    assert.deepEqual(states, [
      ['fresh', 'fresh'], ['early (5:00)', 'early'], ['late', 'late'], ['stale (Tuesday)', 'stale'], ['stale (a week)', 'stale'], ['sample', 'sample'],
      ['thin (2 stories)', 'fresh'], ['thin (no stories)', 'fresh'], ["can't reach (edition kept)", 'unreachable'], ["can't reach (no edition)", 'unreachable'],
    ]);
    assert.match(audit, /setup: ctx => forceNews\(ctx, n7\)/);
    assert.match(audit, /document\.querySelector\('#news'\)\?\.dataset\.state === w && !document\.querySelector\('#newsStatus\.nhold'\)/);
    // drops: the first answer gets through, then 503s; down: every GET refused.
    assert.match(audit, /if \(how === 'down'\) return route\.abort\('connectionrefused'\);/);
    assert.match(audit, /if \(how === 'drops' && seen > 1\) return route\.fulfill\(\{ status: 503/);
    // The sample re-dated is an agent's edition: no "sample" key.
    assert.match(audit, /const asEdition = \(date, more = \(\) => \(\{\}\)\) => answer => \{ const \{ sample, \.\.\.e \} = answer; return \{ \.\.\.e, edition: date, \.\.\.more\(e\) \}; \};/);
    assert.match(audit, /at: new Date\(`\$\{N7_DAY\}T05:00:00-05:00`\), noBreaking: true/, 'early is 5:00, in every light, with no breaking story yet');
    assert.match(audit, /if \(noBreaking\) await ctx\.route\(url => url\.origin === base\.origin && url\.pathname === '\/api\/breaking'/);
  });

  test('the whole page column is measured, at 1440, 1100 and 390 in every light and sideways and on a tablet in the morning, hovered with --hover', () => {
    assert.match(audit, /root: '#news \.fmain'/);
    assert.match(audit, /st\.n7\s*\? sz\.w === 1440 \|\| sz\.w === 390 \|\| sz\.w === 1100 \|\| \(\(sz\.w === 844 \|\| sz\.w === 768\) && phase === PHASES\[0\]\)/);
    assert.match(audit, /\.filter\(sz => SIZES\.some\(x => x\.w === sz\.w && x\.h === sz\.h\)\)/, 'only the sizes --sizes names');
    assert.match(audit, /if \(st\.n7 && HOVER && !isTouch\(sz\)\) await hoverControls\(page, where\);/);
    assert.match(audit, /if \(HOVER && !isTouch\(sz\)\) await hoverControls\(page, where\);/, 'the page pass hovers through the same function');
    assert.match(audit, /\.\.\.\(st\.n7 \? \{ each: runs\.map\(r => \(\{ text: r\.text, where: r\.where, ratio: \+r\.worst\.toFixed\(2\) \}\)\) \} : \{\}\)/, 'every run kept in --json, to read a state\'s own words apart');
  });

  test("the room's desk list with the longest News rows (stale or no edition, with a breaking story), where the list shows", () => {
    assert.match(audit, /row: 'No new edition · breaking story', edition: asEdition\(daysBefore\(3\)\)/);
    assert.match(audit, /row: 'Not ready yet · breaking story', fail: 'down'/);
    assert.match(audit, /n7room: true, name: `N7 desk list, \$\{n7\.name\}`, root: '#deskList'/);
    assert.match(audit, /st\.n7room\s*\? sz\.w === 390 \|\| \(\(sz\.w === 844 \|\| sz\.w === 768\) && phase === PHASES\[0\]\)/);
  });

  test('every News page waits for the status panel to show (it is held a moment as the page opens)', () => {
    assert.match(audit, /'#newsStories \.nstory, #newsStories \.empty-state, #newsStatus \.nstate'/);
    assert.match(audit, /if \(view === 'news'\) await page\.waitForFunction\(\(\) => !document\.querySelector\('#newsStatus\.nhold'\)\);/);
  });

  test("the test Desk's breaking story is moved to the frozen day, so the banner and the TV's mark still show", () => {
    assert.match(audit, /url\.pathname === '\/api\/breaking'/);
    assert.match(audit, /body\.breaking\.at = onDay\(body\.breaking\.at, ctx\.auditNow\)/);
    const src = audit.match(/const torontoDay = (d => [^\n]+);\nconst onDay = (\(at, d\) => [^\n]+);/);
    assert.ok(src, 'torontoDay and onDay');
    const torontoDay = new Function(`return ${src[1]}`)();
    const onDay = new Function('torontoDay', `return ${src[2]}`)(torontoDay);
    assert.equal(onDay('2026-11-30T08:30:00-05:00', new Date('2026-11-27T10:00:00-05:00')), '2026-11-27T08:30:00-05:00');
    assert.equal(onDay('2026-11-30T08:30:00-05:00', new Date('2026-11-27T23:30:00-05:00')), '2026-11-27T08:30:00-05:00', 'Toronto day, not UTC');
    assert.equal(onDay('not a time', new Date('2026-11-27T10:00:00-05:00')), 'not a time');
  });

  test("N6's write protection stays: writes answered here, keepalive writes in the page, pages leave through about:blank", () => {
    assert.match(audit, /route\.request\(\)\.method\(\) === 'GET' \? route\.fallback\(\) : route\.fulfill\(\{ status: 200/);
    assert.match(audit, /await ctx\.addInitScript\(NO_EXIT_WRITES\);/);
    assert.match(audit, /pg\.goto\('about:blank'\)/);
  });
});

describe('scripts/screens.js: N6 and N7 together', () => {
  test("N6's in-page answers for keepalive writes and beacons, on every context; the mouse parked before each shot", () => {
    assert.match(screens, /const NO_EXIT_WRITES = \(\) => \{/);
    assert.equal((screens.match(/addInitScript\(NO_EXIT_WRITES\)/g) || []).length, 2, 'the shots and the TV close-ups');
    assert.match(screens, /await page\.mouse\.move\(0, 0\);/);
  });

  test("the test Desk's breaking story is moved to --now's day (the page hides one from another day), on every context", () => {
    assert.equal((screens.match(/await breakingOnFrozenDay\((context|tvContext)\);/g) || []).length, 2);
    assert.match(screens, /if \(!frozenNow\) return;/, '--now=real: the real day, nothing moved');
    assert.match(screens, /body\.breaking\.at = `\$\{torontoDay\(frozenNow\)\}\$\{at\.slice\(10\)\}`/);
  });

  test("N7's state shots: --news-only (morning, or the lights named) and --news=down|drops", () => {
    assert.match(screens, /await failNews\(page\);/);
    assert.match(screens, /for \(const phase of newsOnly \? PHASES\.filter\(p => newsPhases\.includes\(p\)\) : PHASES\)/);
    const run = (...args) => spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'screens.js'), 'http://127.0.0.1:9', 'out', 'x', ...args], { encoding: 'utf8', env: { ...process.env, npm_lifecycle_event: '' } });
    const bad = run('--news-only=dusk');
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /--news-only= takes morning, golden, night \(comma separated\), got "--news-only=dusk"/);
    assert.equal(run('--news=sideways').status, 2);
    assert.match(run('--help').stdout, /\[--news-only\[=<morning,golden,night>\]\] \[--news=down\|drops\]/);
  });
});
