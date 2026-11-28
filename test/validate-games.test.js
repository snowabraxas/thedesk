// The `npm run validate-games` command, run as a separate process the way the Games agent runs it,
// always against temp folders (never ~/agent-house).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { REPO_ROOT } from '../server/config.js';
import { makeDay } from '../server/games-engine.js';
import { validateDay } from '../server/games-schema.js';
import { NPM_CLI, runNpm as runNpmScript } from './helpers/npm.js';

const SCRIPT = path.join(REPO_ROOT, 'scripts', 'validate-games.js');
const SAMPLES_DIR = path.join(REPO_ROOT, 'data', 'samples', 'games');
const SAMPLE = path.join(SAMPLES_DIR, fs.readdirSync(SAMPLES_DIR).filter((n) => /^mini-grid-d3-\d+\.json$/.test(n))[0]);
const LONG_SAMPLE = path.join(SAMPLES_DIR, fs.readdirSync(SAMPLES_DIR).filter((n) => /-long-/.test(n))[0]);

const clone = (v) => JSON.parse(JSON.stringify(v));
const day = (over = {}) => ({ ...clone(makeDay({ format: 'mini-grid', difficulty: 3, date: '2026-12-02', seed: 1 })), ...over });
const line = (over = {}) => ({ date: '2026-12-02', slot: 'day', round: 1, kind: 'logic', format: 'mini-grid', difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 213, puzzles: 1, solved: 1, at: '2026-12-02T13:05:00.000Z', ...over });
const progress = (history = { '2026-12-02/day/1': line() }) => ({ desk: 'games', history });

function run(args, env = {}) {
  const cleanEnv = { ...process.env, ...env };
  delete cleanEnv.npm_lifecycle_event;
  delete cleanEnv.INIT_CWD;
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8' });
}

/** `npm run validate-games -- <args>`, typed in `cwd`, the way the agent runs it. */
const runNpm = (args, options) => runNpmScript('validate-games', args, options);

describe('npm run validate-games', () => {
  let dir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-validate-'));
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const write = (name, value) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    return file;
  };

  test('prints "valid" and exits 0 for a good day file, small or long', () => {
    for (const file of [SAMPLE, LONG_SAMPLE]) {
      const r = run([file]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, 'valid\n');
      assert.equal(r.stderr, '');
    }
  });

  test('prints "valid" and exits 0 for a good progress.json', () => {
    const r = run([write('progress.json', progress())]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'valid\n');
  });

  test('accepts a path relative to where it is run', () => {
    const r = run([path.relative(REPO_ROOT, SAMPLE)]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'valid\n');
  });

  test('lists each problem with its place and exits 1 for a broken day', () => {
    const broken = day({ weekday: 'thu', title: ' ' });
    broken.puzzles[0].board.givens = broken.puzzles[0].board.givens.map((row) => row.map(() => 0));
    broken.puzzles[0].hints = [broken.puzzles[0].hints[0]];
    broken.wila.race_pace_s = 481;
    broken.extra = { url: 'http://example.org/x' };
    const file = write('broken-day.json', broken);

    const r = run([file]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(
      r.stderr,
      `invalid: ${file}\n` +
        '  - title: must not be empty or only spaces (got " ")\n' +
        '  - weekday: must be "wed", the weekday of 2026-12-02 (got "thu")\n' +
        '  - puzzles[0].board: has more than one solution (needs exactly 1)\n' +
        '  - wila.race_pace_s: must be at most time_limit_s, 480 (got 481)\n' +
        '  - extra.url: must start with https:// (got "http://example.org/x")\n',
    );
  });

  test('says a broken progress.json was checked as progress, and exits 1', () => {
    const file = write(path.join('house', 'progress.json'), progress({ '2026-12-02/day/1': line({ result: 'won', solved: 2 }) }));
    const r = run([file]);
    assert.equal(r.status, 1);
    assert.equal(
      r.stderr,
      `invalid: ${file} (checked as progress)\n` +
        '  - history["2026-12-02/day/1"].result: must be one of "clean", "assisted", "revealed", "timed-out", "gave-up" (got "won")\n' +
        '  - history["2026-12-02/day/1"].solved: must be at most puzzles, 1 (got 2)\n',
    );
  });

  test('the name decides: a day file called progress.json is checked as progress, and told so', () => {
    const file = write(path.join('mixed', 'progress.json'), day());
    const r = run([file]);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.startsWith(`invalid: ${file} (checked as progress)\n  - this looks like a day of games, not progress.json\n`), r.stderr);
    const other = run([write(path.join('mixed', 'rounds.json'), progress())]);
    assert.equal(other.status, 1);
    assert.ok(other.stderr.includes('\n  - games: missing required field "date"\n'), other.stderr);
  });

  test('a far too long list fails fast with one plain line', () => {
    const file = write('runaway.json', day({ puzzles: Array.from({ length: 100_000 }, () => ({})) }));
    const started = performance.now();
    const r = run([file]);
    assert.ok(performance.now() - started < 3000, 'a separate process, so allow for start-up');
    assert.equal(r.status, 1);
    assert.equal(r.stderr, `invalid: ${file}\n  - puzzles: far too long (100000 puzzles); at most 3 allowed (1, or 3 for a long game), so nothing else was checked\n`);
  });

  test('shows 20 problems, then "…and N more"', () => {
    const many = clone(makeDay({ format: 'mini-grid', difficulty: 3, date: '2026-12-04', long: true, seed: 1 }));
    for (const p of many.puzzles) p.hints = Array.from({ length: 12 }, () => ({ text: '', reveals: p.hints[0].reveals }));
    const total = validateDay(many).errors.length;
    assert.ok(total > 20 && total < 100, `${total} problems: enough to cut, too few to cap`);
    const r = run([write('many.json', many)]);
    assert.equal(r.status, 1);
    const lines = r.stderr.trim().split('\n');
    assert.equal(lines.length, 22); // header + 20 problems + "and N more"
    assert.equal(lines.at(-1), `  …and ${total - 20} more`);
  });

  test('when the validator stops at 100 problems, it says "at least"', () => {
    const r = run([write(path.join('hundred', 'progress.json'), progress(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, {}]))))]);
    assert.equal(r.status, 1);
    const lines = r.stderr.trim().split('\n');
    assert.equal(lines.length, 22);
    assert.equal(lines.at(-1), '  …and at least 80 more');
  });

  test('several files: names each one, and exits 1 if any fails', () => {
    const good = write(path.join('good', 'progress.json'), progress());
    const all = run([SAMPLE, LONG_SAMPLE]);
    assert.equal(all.status, 0, all.stderr);
    assert.equal(all.stdout, `valid: ${SAMPLE}\nvalid: ${LONG_SAMPLE}\n`);

    const bad = write('four.json', day({ long: true }));
    const mixed = run([SAMPLE, bad, good]);
    assert.equal(mixed.status, 1);
    assert.equal(mixed.stdout, `valid: ${SAMPLE}\nvalid: ${good}\n`);
    assert.equal(mixed.stderr, `invalid: ${bad}\n  - puzzles: must have 3 puzzles when long is true (has 1)\n`);
  });

  test('exits 1 with a clear message when the file is missing', () => {
    const file = path.join(dir, 'missing.json');
    const r = run([file]);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, `invalid: ${file}\n  - file not found\n`);
  });

  test('exits 1 for broken JSON', () => {
    const r = run([write('broken.json', '{"desk": "games",')]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not valid JSON/);
  });

  test('with no file, checks $DESK_HOME/desks/games/today.json, plus today-long.json and progress.json when they exist', () => {
    const deskHome = path.join(dir, 'agent-house');
    const gamesDir = path.join(deskHome, 'desks', 'games');
    const today = path.join(gamesDir, 'today.json');
    const todayLong = path.join(gamesDir, 'today-long.json');
    const progressFile = path.join(gamesDir, 'progress.json');
    fs.mkdirSync(gamesDir, { recursive: true });

    const none = run([], { DESK_HOME: deskHome });
    assert.equal(none.status, 1);
    assert.equal(none.stderr, `invalid: ${today}\n  - file not found\n`, 'no today-long.json or progress.json is fine: only today.json is checked');

    fs.copyFileSync(SAMPLE, today);
    const todayOnly = run([], { DESK_HOME: deskHome });
    assert.equal(todayOnly.status, 0, todayOnly.stderr);
    assert.equal(todayOnly.stdout, 'valid\n');

    fs.copyFileSync(LONG_SAMPLE, todayLong);
    fs.writeFileSync(progressFile, JSON.stringify(progress()));
    const all = run([], { DESK_HOME: deskHome });
    assert.equal(all.status, 0, all.stderr);
    assert.equal(all.stdout, `valid: ${today}\nvalid: ${todayLong}\nvalid: ${progressFile}\n`);

    fs.writeFileSync(progressFile, JSON.stringify({ desk: 'games' }));
    const badProgress = run([], { DESK_HOME: deskHome });
    assert.equal(badProgress.status, 1);
    assert.equal(badProgress.stdout, `valid: ${today}\nvalid: ${todayLong}\n`);
    assert.equal(badProgress.stderr, `invalid: ${progressFile} (checked as progress)\n  - progress: missing required field "history"\n`);

    const tilde = run([], { DESK_HOME: '~/nowhere-the-desk-tests', HOME: dir });
    assert.equal(tilde.status, 1);
    assert.equal(tilde.stderr, `invalid: ${path.join(dir, 'nowhere-the-desk-tests', 'desks', 'games', 'today.json')}\n  - file not found\n`, 'a ~ in DESK_HOME is expanded');
  });

  test('--help prints the usage and exits 0', () => {
    for (const flag of ['--help', '-h']) {
      const r = run([flag]);
      assert.equal(r.status, 0);
      assert.match(r.stdout, /^Usage: npm run validate-games /);
      assert.match(r.stdout, /progress\.json/);
      assert.match(r.stdout, /today-long\.json/);
    }
  });

  test('an unknown option prints the usage and exits 1', () => {
    const r = run(['--fix', SAMPLE]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^Usage: npm run validate-games /);
    assert.match(r.stderr, /Unknown option: --fix$/m);

    const sneaky = run([`--x${String.fromCodePoint(0x1b)}[2J${String.fromCodePoint(0x202e)}`]);
    assert.equal(sneaky.status, 1);
    assert.ok(sneaky.stderr.includes('Unknown option: --x\\u001b[2J\\u202e'), sneaky.stderr);
  });

  test('prints file names through plain(): a bidi or control character in a path is escaped', () => {
    const rlo = String.fromCodePoint(0x202e);
    const good = write(`good${rlo}nosj.json`, day());
    const bad = write(`bad${String.fromCodePoint(0x1b)}[31m.json`, { desk: 'games', puzzles: [] });
    const r = run([good, bad]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, `valid: ${good.replace(rlo, '\\u202e')}\n`);
    assert.ok(r.stderr.startsWith(`invalid: ${bad.replace(String.fromCodePoint(0x1b), '\\u001b')}\n`), r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /[^\P{Cc}\n]|\p{Cf}/u, 'nothing raw besides newlines');
  });

  test('quotes untrusted text safely: nothing from the file reaches the terminal raw, and no password', () => {
    const bad = day({ weekday: '\u001b[31mred\u009b2J\u202e\u200b', kind: 'chess\u0007' });
    bad.puzzles[0].hints[0].url = 'https://user:secret@example.com/';
    bad.extra = { url: 'http://example.com/\u001b]0;pwned\u0007' };
    const r = run([write('escapes.json', bad)]);
    assert.equal(r.status, 1);
    assert.equal(r.stderr.trim().split('\n').length, 5, 'all four values are reported');
    assert.doesNotMatch(r.stderr, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/, 'no controls, bidi or zero-width characters');
    assert.ok(r.stderr.includes('red\\u009b2J\\u202e\\u200b'), r.stderr);
    assert.ok(r.stderr.includes('\\u001b]0;pwned\\u0007'), r.stderr);
    assert.ok(!r.stderr.includes('secret'), 'no password');
  });

  test('through npm: the agent\'s command works, from the repo and from a subfolder', { skip: !NPM_CLI && 'npm not found' }, () => {
    const deskHome = path.join(dir, 'npm-house');
    const today = path.join(deskHome, 'desks', 'games', 'today.json');
    fs.mkdirSync(path.dirname(today), { recursive: true });
    fs.copyFileSync(SAMPLE, today);

    const explicit = runNpm([today]);
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.match(explicit.stdout, /^valid$/m);

    const implicit = runNpm([], { env: { DESK_HOME: deskHome } });
    assert.equal(implicit.status, 0, implicit.stderr);
    assert.match(implicit.stdout, /^valid$/m);

    fs.writeFileSync(today, JSON.stringify(day({ difficulty: 11 })));
    const bad = runNpm([], { env: { DESK_HOME: deskHome } });
    assert.equal(bad.status, 1);
    assert.ok(bad.stderr.includes(`invalid: ${today}\n  - difficulty: must be <= 10`), bad.stderr);

    const fromSubfolder = runNpm([path.join('..', path.relative(REPO_ROOT, SAMPLE))], { cwd: path.join(REPO_ROOT, 'test') });
    assert.equal(fromSubfolder.status, 0, fromSubfolder.stderr);
    assert.match(fromSubfolder.stdout, /^valid$/m);
  });
});
