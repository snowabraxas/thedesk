// The `npm run games:make` and `npm run games:bank` commands, run as separate processes the way
// the Games agent runs them, always against a temp DESK_HOME (never ~/agent-house).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { REPO_ROOT } from '../server/config.js';
import { checkDay, defaultSeed } from '../server/games-engine.js';
import { torontoDate } from '../server/news.js';
import { NPM_CLI, runNpm } from './helpers/npm.js';

const MAKE = path.join(REPO_ROOT, 'scripts', 'games-make.js');
const BANK = path.join(REPO_ROOT, 'scripts', 'games-bank.js');

function run(script, args, env = {}, cwd = REPO_ROOT) {
  const cleanEnv = { ...process.env, ...env };
  delete cleanEnv.npm_lifecycle_event;
  delete cleanEnv.INIT_CWD;
  return spawnSync(process.execPath, [script, ...args], { cwd, env: cleanEnv, encoding: 'utf8' });
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

describe('npm run games:make', () => {
  let dir;
  let deskHome;
  let gamesDir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-cli-'));
    deskHome = path.join(dir, 'agent-house');
    gamesDir = path.join(deskHome, 'desks', 'games');
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const make = (args, env = {}) => run(MAKE, args, { DESK_HOME: deskHome, ...env });

  test('--out writes a checked day file and prints its path and one line about it', () => {
    const out = path.join(dir, 'out', 'wed.json');
    const r = make(['--format', 'nonogram', '--difficulty', '5', '--date', '2026-12-02', '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    const lines = r.stdout.trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(lines[0], out);
    assert.match(lines[1], /^Nonogram: nonogram 8×8, difficulty 5, 1 puzzle, 684 s, wed 2026-12-02, seed \d+, engine \d+\.\d+\.\d+$/);
    const day = readJson(out);
    assert.deepEqual(checkDay(day), { ok: true, errors: [] });
    assert.equal(day.date, '2026-12-02');
    assert.equal(day.weekday, 'wed');
    assert.equal(day.difficulty, 5);
    assert.equal(day.long, false);
    assert.equal(day.puzzles[0].format, 'nonogram');
    assert.equal(day.seed, defaultSeed('2026-12-02', 'nonogram', 5));
    assert.ok(!fs.existsSync(gamesDir), 'nothing under DESK_HOME with --out');
  });

  test('without --out: today.json and a copy in days/, both the same', () => {
    const r = make(['--format', 'mini-grid', '--difficulty', '3', '--date', '2026-12-02']);
    assert.equal(r.status, 0, r.stderr);
    const today = path.join(gamesDir, 'today.json');
    const copy = path.join(gamesDir, 'days', '2026-12-02.json');
    assert.equal(r.stdout.split('\n')[0], today);
    assert.match(r.stdout, /, copy in days\/2026-12-02\.json\n$/);
    assert.equal(fs.readFileSync(today, 'utf8'), fs.readFileSync(copy, 'utf8'));
    const day = readJson(today);
    assert.deepEqual(checkDay(day), { ok: true, errors: [] });
    assert.equal(day.puzzles[0].board.size, 4);
    assert.ok(!fs.existsSync(path.join(gamesDir, 'today-long.json')));
  });

  test('--long on a weekend date writes today-long.json and days/<date>-long.json; on a Friday, today.json', () => {
    const sat = make(['--format', 'iq-patterns', '--difficulty', '6', '--date', '2026-12-05', '--long']);
    assert.equal(sat.status, 0, sat.stderr);
    const todayLong = path.join(gamesDir, 'today-long.json');
    assert.equal(sat.stdout.split('\n')[0], todayLong);
    assert.match(sat.stdout, /Tower run: three IQ puzzles: iq-patterns matrix, difficulty 6, 3 puzzles, 1500 s, sat 2026-12-05, seed \d+, engine [\d.]+, copy in days\/2026-12-05-long\.json\n$/);
    const day = readJson(todayLong);
    assert.deepEqual(checkDay(day), { ok: true, errors: [] });
    assert.equal(day.long, true);
    assert.equal(day.puzzles.length, 3);
    assert.ok(fs.existsSync(path.join(gamesDir, 'days', '2026-12-05-long.json')));
    assert.equal(readJson(path.join(gamesDir, 'today.json')).date, '2026-12-02', 'today.json was left alone');

    const fri = make(['--format', 'nonogram', '--difficulty', '4', '--date', '2026-12-04', '--long']);
    assert.equal(fri.status, 0, fri.stderr);
    assert.equal(fri.stdout.split('\n')[0], path.join(gamesDir, 'today.json'));
    const friday = readJson(path.join(gamesDir, 'today.json'));
    assert.equal(friday.long, true);
    assert.equal(friday.weekday, 'fri');
    assert.equal(friday.puzzles.length, 3);
    assert.ok(fs.existsSync(path.join(gamesDir, 'days', '2026-12-04.json')));
  });

  test('--seed makes the same file again; the default seed comes from date, format and difficulty', () => {
    const a = path.join(dir, 'seed-a.json');
    const b = path.join(dir, 'seed-b.json');
    const c = path.join(dir, 'seed-c.json');
    assert.equal(make(['--format', 'nonogram', '--difficulty', '7', '--date', '2026-12-03', '--seed', '42', '--out', a]).status, 0);
    assert.equal(make(['--format', 'nonogram', '--difficulty', '7', '--date', '2026-12-03', '--seed', '42', '--out', b]).status, 0);
    assert.equal(make(['--format', 'nonogram', '--difficulty', '7', '--date', '2026-12-03', '--seed', '43', '--out', c]).status, 0);
    assert.equal(fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8'));
    assert.notEqual(fs.readFileSync(a, 'utf8'), fs.readFileSync(c, 'utf8'));
    assert.equal(readJson(a).seed, 42);
  });

  test('--date defaults to today in Toronto', () => {
    const out = path.join(dir, 'today-default.json');
    const r = make(['--format', 'mini-grid', '--difficulty', '2', '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readJson(out).date, torontoDate(Date.now()));
  });

  test('--difficulty defaults to summary.next.difficulty in progress.json (long_difficulty with --long), else 5', () => {
    const progress = path.join(gamesDir, 'progress.json');
    const out = path.join(dir, 'difficulty.json');
    const difficultyOf = (args) => {
      const r = make(['--format', 'mini-grid', '--date', '2026-12-07', '--out', out, ...args]);
      assert.equal(r.status, 0, r.stderr);
      return readJson(out).difficulty;
    };
    fs.mkdirSync(gamesDir, { recursive: true });
    fs.rmSync(progress, { force: true });
    assert.equal(difficultyOf([]), 5, 'no progress.json');
    fs.writeFileSync(progress, JSON.stringify({ desk: 'games', history: {}, summary: { next: { difficulty: 7, long_difficulty: 8 } } }));
    assert.equal(difficultyOf([]), 7);
    assert.equal(difficultyOf(['--long']), 8);
    assert.equal(difficultyOf(['--difficulty', '2']), 2, 'an explicit --difficulty wins');
    fs.writeFileSync(progress, JSON.stringify({ desk: 'games', summary: { next: { difficulty: '7', long_difficulty: 11 } } }));
    assert.equal(difficultyOf([]), 5, 'a difficulty that is not a whole number from 1 to 10 is ignored');
    assert.equal(difficultyOf(['--long']), 5);
    fs.writeFileSync(progress, '{"desk": "games",');
    assert.equal(difficultyOf([]), 5, 'broken JSON is ignored');
    fs.writeFileSync(progress, '"just text"');
    assert.equal(difficultyOf([]), 5);
    fs.rmSync(progress, { force: true });
  });

  test('bad arguments print the usage and exit 1, with nothing written', () => {
    const out = path.join(dir, 'never.json');
    const cases = [
      [['--difficulty', '5', '--out', out], /--format is required$/m],
      [['--format', 'chess', '--out', out], /--format must be one of mini-grid, nonogram, iq-patterns \(got "chess"\)$/m],
      [['--format', 'nonogram', '--difficulty', '11', '--out', out], /--difficulty must be a whole number from 1 to 10 \(got "11"\)$/m],
      [['--format', 'nonogram', '--difficulty', 'five', '--out', out], /--difficulty must be a whole number from 1 to 10 \(got "five"\)$/m],
      [['--format', 'nonogram', '--date', '2026-02-30', '--out', out], /--date must be a calendar day like 2026-12-02 \(got "2026-02-30"\)$/m],
      [['--format', 'nonogram', '--seed', 'abc', '--out', out], /--seed must be a whole number from 0 to 4294967295 \(got "abc"\)$/m],
      // createRandom keeps 32 bits: a bigger seed would make seed 0's puzzle under another name.
      [['--format', 'nonogram', '--seed', '4294967296', '--out', out], /--seed must be a whole number from 0 to 4294967295 \(got "4294967296"\)$/m],
      [['--format', 'nonogram', '--fix', '--out', out], /Unknown option: --fix$/m],
      [['--format', 'nonogram', 'extra', '--out', out], /Unknown option: extra$/m],
      [['--format'], /--format needs a value$/m],
    ];
    for (const [args, expected] of cases) {
      const r = make(args);
      assert.equal(r.status, 1, args.join(' '));
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /^Usage: npm run games:make -- --format/);
      assert.match(r.stderr, expected);
    }
    assert.ok(!fs.existsSync(out));
    const sneaky = make([`--x${String.fromCodePoint(0x1b)}[2J${String.fromCodePoint(0x202e)}`]);
    assert.equal(sneaky.status, 1);
    assert.ok(sneaky.stderr.includes('Unknown option: --x\\u001b[2J\\u202e'), sneaky.stderr);
  });

  test('--help prints the usage and exits 0', () => {
    const r = make(['--help']);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^Usage: npm run games:make -- --format/);
    assert.match(r.stdout, /today-long\.json/);
    assert.equal(make(['-h']).status, 0);
  });

  test('through npm: a relative --out is taken from where the command was typed', { skip: !NPM_CLI && 'npm not found' }, () => {
    // npm needs the repo's package.json above it, so the folder is a gitignored .tmp-* one inside the repo.
    const cwd = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp-games-cli-'));
    try {
      const r = runNpm('games:make', ['--format', 'iq-patterns', '--difficulty', '3', '--date', '2026-12-02', '--out', 'rel.json'], { cwd, env: { DESK_HOME: deskHome } });
      assert.equal(r.status, 0, r.stderr);
      const file = path.join(cwd, 'rel.json');
      assert.ok(fs.existsSync(file), r.stdout);
      assert.ok(r.stdout.includes(`\n${file}\n`), r.stdout);
      assert.deepEqual(checkDay(readJson(file)), { ok: true, errors: [] });
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('npm run games:bank', () => {
  let dir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-bank-'));
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const bank = (args, env = {}) => run(BANK, args, { DESK_HOME: path.join(dir, 'agent-house'), ...env });
  const NAME = /^(mini-grid|nonogram|iq-patterns)-d(\d+)(-long)?-(\d+)\.json$/;

  test('fills --out to --count small puzzles plus 2 long games, each a checked day file; a rerun adds nothing', () => {
    const out = path.join(dir, 'bank');
    const r = bank(['--count', '3', '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    const made = r.stdout.trim().split('\n');
    assert.equal(made.length, 6);
    assert.deepEqual(made.slice(0, 5).map((l) => l.split(' ')[0]), ['made:', 'made:', 'made:', 'made:', 'made:']);
    assert.equal(made[5], `bank: 3 small and 2 long valid files in ${out}`);
    const files = fs.readdirSync(out).sort();
    assert.equal(files.length, 5);
    let small = 0;
    let long = 0;
    for (const name of files) {
      const m = NAME.exec(name);
      assert.ok(m, name);
      const day = readJson(path.join(out, name));
      assert.deepEqual(checkDay(day), { ok: true, errors: [] }, name);
      assert.equal(day.puzzles[0].format, m[1]);
      assert.equal(String(day.difficulty), m[2]);
      assert.equal(String(day.seed), m[4]);
      assert.equal(day.long, Boolean(m[3]));
      assert.equal(day.date, torontoDate(Date.now()));
      if (day.long) long++;
      else small++;
    }
    assert.equal(small, 3);
    assert.equal(long, 2);
    assert.deepEqual(files.filter((n) => n.includes('-long-')).map((n) => NAME.exec(n).slice(1, 3)), [['mini-grid', '6'], ['nonogram', '5']]);
    assert.deepEqual(files.filter((n) => !n.includes('-long-')).map((n) => NAME.exec(n)[2]), ['3', '3', '3'], 'the first round is difficulty 3 for each format');

    const again = bank(['--count', '3', '--out', out]);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout, `bank: 3 small and 2 long valid files in ${out}\n`);
    assert.deepEqual(fs.readdirSync(out).sort(), files);

    const more = bank(['--count', '4', '--out', out]);
    assert.equal(more.status, 0, more.stderr);
    const lines = more.stdout.trim().split('\n');
    assert.deepEqual(lines.slice(0, 3).map((l) => l.split(' ')[0]), ['kept:', 'kept:', 'kept:'], 'the files already there are listed as kept');
    assert.match(lines[3], /^made: mini-grid-d5-\d+\.json$/);
    assert.equal(lines[4], `bank: 4 small and 2 long valid files in ${out}`);
    assert.equal(fs.readdirSync(out).length, 6);
  });

  test('the default is 9 small (3 per format at 3, 5 and 7) plus 2 long, in $DESK_HOME/desks/games/bank', () => {
    const r = bank([]);
    assert.equal(r.status, 0, r.stderr);
    const out = path.join(dir, 'agent-house', 'desks', 'games', 'bank');
    const files = fs.readdirSync(out).sort();
    assert.equal(files.length, 11);
    const smalls = files.filter((n) => !n.includes('-long-')).map((n) => NAME.exec(n).slice(1, 3).join(' d')).sort();
    assert.deepEqual(smalls, ['iq-patterns d3', 'iq-patterns d5', 'iq-patterns d7', 'mini-grid d3', 'mini-grid d5', 'mini-grid d7', 'nonogram d3', 'nonogram d5', 'nonogram d7']);
    assert.match(r.stdout, /\nbank: 9 small and 2 long valid files in /);
  });

  test('an invalid file in the bank is reported and not counted, and left alone', () => {
    const out = path.join(dir, 'with-junk');
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'junk.json'), '{"desk": "news"}');
    fs.writeFileSync(path.join(out, 'broken.json'), '{');
    const r = bank(['--count', '1', '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, `invalid: broken.json (left alone, not counted): ${path.join(out, 'broken.json')}: not valid JSON (Expected property name or '}' in JSON at position 1 (line 1 column 2))\ninvalid: junk.json (left alone, not counted): this looks like a News file: run npm run validate-news\n`);
    assert.match(r.stdout, /^made: mini-grid-d3-\d+\.json\nmade: nonogram-d5-long-\d+\.json\nmade: mini-grid-d6-long-\d+\.json\nbank: 1 small and 2 long valid files in /);
    assert.equal(fs.readdirSync(out).length, 5);
    assert.equal(fs.readFileSync(path.join(out, 'junk.json'), 'utf8'), '{"desk": "news"}');
  });

  test('bad arguments and --help', () => {
    for (const args of [['--count', '0'], ['--count', 'many'], ['--count', '201'], ['--fix'], ['--count']]) {
      const r = bank(args);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, /^Usage: npm run games:bank/);
    }
    assert.match(bank(['--fix']).stderr, /Unknown option: --fix$/m);
    const help = bank(['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /^Usage: npm run games:bank \[-- --count 9\] \[--out dir\]/);
  });

  test('through npm: the agent\'s command works', { skip: !NPM_CLI && 'npm not found' }, () => {
    const out = path.join(dir, 'npm-bank');
    const r = runNpm('games:bank', ['--count', '1', '--out', out]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readdirSync(out).length, 3);
    assert.match(r.stdout, /bank: 1 small and 2 long valid files in /);
  });
});
