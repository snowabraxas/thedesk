// The Games agent's runner (agents/games/run.js) with a fake openclaw (exec) for Claude's part, in
// a temp DESK_HOME and a temp OpenClaw workspace each time. The engine makes the puzzles for real.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { REPO_ROOT } from '../server/config.js';
import { FORMAT_KIND, defaultSeed } from '../server/games-engine.js';
import { checkDayFile } from '../server/games-schema.js';
import { SAMPLE_GAMES_DIR } from '../server/games-today.js';
import { FRIDAY_FILE, fillTask, formatDuration, parseArgs, run, settingsFrom, shellQuote } from '../agents/games/run.js';
import { pickFormat } from '../agents/games/plan.js';

const NOW = new Date('2026-12-07T05:00:00-05:00'); // a Monday
const TODAY = '2026-12-07';
const SAT = new Date('2026-12-12T05:00:00-05:00');
const SATURDAY = '2026-12-12';

const tmpDirs = [];
after(() => tmpDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** A temp house with the repo's sample bank as its bank (so no top-up is needed), a temp workspace and a fake openclaw you script. */
function setup({ workspace = true, bank = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-run-'));
  tmpDirs.push(home);
  const dir = path.join(home, 'desks', 'games');
  fs.mkdirSync(dir, { recursive: true });
  if (bank) fs.cpSync(SAMPLE_GAMES_DIR, path.join(dir, 'bank'), { recursive: true });
  const ws = path.join(home, 'workspace');
  if (workspace) {
    fs.mkdirSync(ws);
    fs.copyFileSync(path.join(REPO_ROOT, 'agents', 'games', 'AGENTS.md'), path.join(ws, 'AGENTS.md'));
  }
  const calls = [];
  const out = [];
  const err = [];
  const h = {
    home,
    dir,
    ws,
    calls,
    out,
    err,
    today: path.join(dir, 'today.json'),
    todayLong: path.join(dir, 'today-long.json'),
    brief: path.join(dir, 'brief.txt'),
    work: path.join(dir, 'work'),
    copy: (date, long = false) => path.join(dir, 'days', `${date}${long ? '-long' : ''}.json`),
    // What the fake openclaw does: (h, call) -> { status, stdout, stderr, error?, signal? }.
    onClaude: () => ({ status: 1, stdout: '', stderr: 'no script' }),
    readLog: (name) => fs.readFileSync(path.join(home, 'logs', name), 'utf8'),
    stdout: () => out.join(''),
    stderr: () => err.join(''),
    writeProgress: (next) => fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({ desk: 'games', history: {}, summary: { next } })),
    // Claude's rewrite of a file: new wila lines, the keys in another order, plus any other change.
    rewrite: (file, wila = {}, patch = {}) => {
      const { wila: old, ...rest } = readJson(file);
      const fresh = { wila: { race_pace_s: 300, teammate_tips: ['Start with the fullest row.'], nudge: 'Claude says: a game is up, about 8 minutes.', ...wila } };
      for (const key of Object.keys(rest).reverse()) fresh[key] = rest[key];
      fs.writeFileSync(file, JSON.stringify({ ...fresh, ...patch }));
    },
    // extra.env adds to the standard environment; any other key replaces run()'s option of that name.
    run: (args = [], { env = {}, ...extra } = {}) =>
      run({
        deskHome: home,
        repoRoot: REPO_ROOT,
        now: () => NOW,
        args,
        home,
        env: { OPENCLAW_WORKSPACE: ws, OPENCLAW_BIN: '/fake/openclaw', GAMES_MODEL: 'anthropic/test-main', ...env },
        exec: (file, argv, opts) => {
          const call = { file, argv, opts };
          calls.push(call);
          return h.onClaude(h, call);
        },
        stdout: (t) => out.push(t),
        stderr: (t) => err.push(t),
        ...extra,
      }),
  };
  return h;
}

const good = (h) => {
  h.rewrite(h.today);
  return { status: 0, stdout: '{"ok":true}', stderr: '' };
};

describe('run', () => {
  test('a weekday, code only: today.json and its copy, the bank counted, brief.txt from the engine, the logs, the summary line, no lock left', async () => {
    const h = setup();
    const code = await h.run(['--code-only']);
    assert.equal(code, 0, h.stderr());
    assert.equal(h.calls.length, 0);
    const check = await checkDayFile(h.today);
    assert.equal(check.ok, true, check.errors?.join('\n'));
    const day = check.day;
    assert.equal(day.date, TODAY);
    assert.equal(day.weekday, 'mon');
    assert.equal(day.long, false);
    assert.equal(day.difficulty, 5);
    const format = pickFormat({ date: TODAY, slot: 'today' });
    assert.equal(day.puzzles[0].format, format);
    assert.equal(day.seed, defaultSeed(TODAY, format, 5), 'the same seed games:make would use, so the day is reproducible');
    assert.equal(fs.readFileSync(h.copy(TODAY), 'utf8'), fs.readFileSync(h.today, 'utf8'));
    assert.equal(fs.existsSync(h.todayLong), false);
    assert.equal(fs.readFileSync(h.brief, 'utf8'), `${day.wila.nudge}\n`);
    assert.match(day.wila.nudge, /^Today's game is ready: \w+, about \d+ minutes\.$/);
    assert.equal(fs.existsSync(path.join(h.work, 'run.lock')), false);
    assert.equal(fs.existsSync(path.join(h.work, 'task-main.md')), false);
    assert.equal(fs.readdirSync(path.join(h.dir, 'bank')).length, 11, 'the sample bank was enough');

    const kind = day.kind;
    const minutes = Math.round(day.time_limit_s / 60);
    assert.equal(h.stdout(), `games: finished ok in 0m 0s (mon ${TODAY}: ${kind} d5 ${format}, ${minutes} min; engine's lines: code only)\n`);
    assert.deepEqual(h.readLog('agent-runs.log').trim().split('\n'), [
      `2026-12-07T05:00:00-05:00 games: started (code only)`,
      `2026-12-07T05:00:00-05:00 games: finished ok in 0m 0s (mon ${TODAY}: ${kind} d5 ${format}, ${minutes} min; engine's lines: code only)`,
    ]);
    const detail = h.readLog('games.log');
    assert.match(detail, /^2026-12-07T05:00:00-05:00 games: started \(code only\)\n/);
    assert.match(detail, /games: making mon 2026-12-07: one small game \(today\.json\); desk folder \S+; model anthropic\/test-main; openclaw \/fake\/openclaw\n/);
    assert.match(detail, /games: no next difficulty in progress\.json yet: 5 for a small game, 5 for a long one\n/);
    assert.match(detail, new RegExp(`games: today\\.json: wrote ${kind} d5 ${format}, ${minutes} min, seed ${day.seed}\\n`));
    assert.match(detail, /games: bank: 9 small and 2 long valid spares, enough\n/);
    assert.match(detail, /games: brief\.txt: Today's game is ready: /);
    assert.doesNotMatch(detail, /brief: /, 'the workspace brief is not touched when Claude is not asked');
    assert.doesNotMatch(detail, /warning/);
  });

  test('a weekend: a small game and a long one on different formats, two copies, one brief sentence for both', async () => {
    const h = setup();
    assert.equal(await h.run(['--code-only'], { now: () => SAT }), 0, h.stderr());
    const small = (await checkDayFile(h.today)).day;
    const long = (await checkDayFile(h.todayLong)).day;
    assert.ok(small && long);
    assert.equal(small.date, SATURDAY);
    assert.equal(small.long, false);
    assert.equal(long.date, SATURDAY);
    assert.equal(long.long, true);
    assert.equal(long.puzzles.length, 3);
    assert.notEqual(small.puzzles[0].format, long.puzzles[0].format, 'the long game avoids the small game\'s format');
    assert.equal(fs.readFileSync(h.copy(SATURDAY), 'utf8'), fs.readFileSync(h.today, 'utf8'));
    assert.equal(fs.readFileSync(h.copy(SATURDAY, true), 'utf8'), fs.readFileSync(h.todayLong, 'utf8'));
    assert.equal(fs.readFileSync(h.brief, 'utf8'), `Two games today: a small ${small.kind} one, about ${Math.round(small.time_limit_s / 60)} minutes, and a long ${long.kind} run, about 25.\n`);
    assert.match(h.stdout(), /^games: finished ok in 0m 0s \(sat 2026-12-12: \w+ d5 [\w-]+, \d+ min \+ long \w+ d5 [\w-]+ \(3 puzzles\), 25 min; engine's lines: code only\)\n$/);
    assert.match(h.readLog('games.log'), /making sat 2026-12-12: a small game \(today\.json\) and a long one \(today-long\.json\)/);
  });

  test('the difficulty comes from summary.next and the format avoids yesterday\'s kind; the long game uses long_difficulty', async () => {
    const h = setup();
    const first = pickFormat({ date: TODAY, slot: 'today' });
    h.writeProgress({ difficulty: 3, long_difficulty: 4, avoid_kind: FORMAT_KIND[first] });
    assert.equal(await h.run(['--code-only']), 0, h.stderr());
    const day = readJson(h.today);
    assert.equal(day.difficulty, 3);
    assert.notEqual(day.puzzles[0].format, first);
    assert.equal(day.puzzles[0].format, pickFormat({ date: TODAY, slot: 'today', avoidKind: FORMAT_KIND[first] }));
    assert.match(h.readLog('games.log'), new RegExp(`progress\\.json says: difficulty 3, long 4, avoid ${FORMAT_KIND[first]}\\n`));

    const h2 = setup();
    h2.writeProgress({ difficulty: 3, long_difficulty: 4, avoid_kind: 'logic' });
    assert.equal(await h2.run(['--code-only'], { now: () => SAT }), 0, h2.stderr());
    assert.equal(readJson(h2.today).difficulty, 3);
    assert.equal(readJson(h2.todayLong).difficulty, 4);
  });

  test('Friday: the long game goes in today.json; Thursday night prepares it in work/ and Friday promotes it', async () => {
    const THU = new Date('2026-12-10T21:00:00-05:00');
    const FRI = new Date('2026-12-11T05:00:00-05:00');
    const h = setup();
    // Thursday's own game first.
    assert.equal(await h.run(['--code-only'], { now: () => THU }), 0, h.stderr());
    const thursday = fs.readFileSync(h.today);
    // Thursday 21:00: the prep.
    assert.equal(await h.run(['--prepare-friday'], { now: () => THU }), 0, h.stderr());
    assert.equal(h.calls.length, 0, 'the prep never asks Claude');
    const prepared = path.join(h.work, FRIDAY_FILE);
    const prep = await checkDayFile(prepared);
    assert.equal(prep.ok, true, prep.errors?.join('\n'));
    assert.equal(prep.day.date, '2026-12-11');
    assert.equal(prep.day.weekday, 'fri');
    assert.equal(prep.day.long, true);
    assert.equal(prep.day.puzzles.length, 3);
    assert.ok(fs.readFileSync(h.today).equals(thursday), 'today.json is untouched');
    assert.equal(fs.existsSync(h.copy('2026-12-11')), false);
    assert.match(h.stdout(), /games: finished ok in 0m 0s \(Friday 2026-12-11 prepared: long \w+ d5 [\w-]+ \(3 puzzles\), 25 min, in work\/friday-long\.json\)\n$/);
    assert.match(h.readLog('agent-runs.log'), /games: started \(Friday prep\)\n/);
    assert.match(h.readLog('games.log'), /games: preparing fri 2026-12-11: Friday 2026-12-11's long game into work\/friday-long\.json;/);
    const prepLog = h.readLog('games.log').slice(h.readLog('games.log').indexOf('started (Friday prep)'));
    assert.doesNotMatch(prepLog, /bank:|brief\.txt|claude/, 'the prep stops after the file');
    // Friday 5:00: promoted, not remade.
    h.out.length = 0;
    assert.equal(await h.run(['--code-only'], { now: () => FRI }), 0, h.stderr());
    assert.equal(fs.readFileSync(h.today, 'utf8'), fs.readFileSync(prepared, 'utf8'));
    assert.equal(fs.readFileSync(h.copy('2026-12-11'), 'utf8'), fs.readFileSync(h.today, 'utf8'));
    assert.match(h.readLog('games.log'), /games: today\.json: promoted Thursday's work\/friday-long\.json \(long \w+ d5 [\w-]+ \(3 puzzles\), 25 min\)\n/);
    assert.match(h.stdout(), /^games: finished ok in 0m 0s \(fri 2026-12-11: long \w+ d5 [\w-]+ \(3 puzzles\), 25 min; engine's lines: code only\)\n$/);
    assert.equal(fs.readFileSync(h.brief, 'utf8'), `${readJson(h.today).wila.nudge}\n`);
    assert.match(readJson(h.today).wila.nudge, /^Friday's Tower is ready: three /);
  });

  test('Friday without a usable prepared file (missing, another day, not long, invalid) makes the long game now and says why', async () => {
    const FRI = new Date('2026-12-11T05:00:00-05:00');
    const h = setup();
    assert.equal(await h.run(['--code-only'], { now: () => FRI }), 0, h.stderr());
    const day = readJson(h.today);
    assert.equal(day.long, true);
    assert.equal(day.date, '2026-12-11');
    assert.match(h.readLog('games.log'), /games: no work\/friday-long\.json from Thursday night; making Friday's game now\n/);

    const prepared = path.join(h.work, FRIDAY_FILE);
    const stale = { ...day, date: '2026-12-04' };
    fs.rmSync(h.today);
    fs.writeFileSync(prepared, JSON.stringify(stale));
    assert.equal(await h.run(['--code-only'], { now: () => FRI }), 0, h.stderr());
    assert.match(h.readLog('games.log'), /games: work\/friday-long\.json is for 2026-12-04, not today's; making Friday's game now\n/);
    assert.equal(readJson(h.today).date, '2026-12-11');

    fs.rmSync(h.today);
    fs.writeFileSync(prepared, '{"desk": "games",');
    assert.equal(await h.run(['--code-only'], { now: () => FRI }), 0, h.stderr());
    assert.match(h.readLog('games.log'), /games: work\/friday-long\.json isn't a valid game \(not valid JSON \(.*\)\); making Friday's game now\n/);
    assert.equal(readJson(h.today).long, true);
  });

  test('a valid file for today is kept on a rerun; a late or broken one is replaced', async () => {
    const h = setup();
    assert.equal(await h.run(['--code-only']), 0, h.stderr());
    const first = fs.readFileSync(h.today);
    h.rewrite(h.today, { nudge: 'Kept from the earlier run.' });
    const edited = fs.readFileSync(h.today);
    assert.equal(await h.run(['--code-only']), 0, h.stderr());
    assert.ok(fs.readFileSync(h.today).equals(edited), 'a valid today file is left as it is');
    assert.ok(fs.readFileSync(h.copy(TODAY)).equals(edited), 'the copy follows the final file');
    assert.equal(fs.readFileSync(h.brief, 'utf8'), 'Kept from the earlier run.\n');
    assert.match(h.readLog('games.log'), /games: today\.json: already today's game \(\w+ d5 [\w-]+, \d+ min\), kept\n/);

    fs.writeFileSync(h.today, JSON.stringify({ ...readJson(h.today), date: '2026-12-06', weekday: 'sun' }));
    assert.equal(await h.run(['--code-only']), 0, h.stderr());
    assert.ok(fs.readFileSync(h.today).equals(first), 'the same day is made again (same seed)');
    assert.match(h.readLog('games.log'), /games: today\.json: holds 2026-12-06's game, so a new one is made\n/);

    fs.writeFileSync(h.today, '{"desk": "games",');
    assert.equal(await h.run(['--code-only']), 0, h.stderr());
    assert.ok(fs.readFileSync(h.today).equals(first));
    assert.match(h.readLog('games.log'), /games: today\.json: not a valid game \(not valid JSON \(.*\)\), so a new one is made\n/);
  });

  test('the bank: an empty one is filled to 9 small and 2 long; 6 small is topped up; 7 and 2 is enough; an invalid file is logged and left alone', async () => {
    const h = setup({ bank: false });
    const bank = path.join(h.dir, 'bank');
    assert.equal(await h.run(['--code-only']), 0, h.stderr());
    assert.equal(fs.readdirSync(bank).length, 11);
    const detail = h.readLog('games.log');
    assert.match(detail, /games: bank: made: mini-grid-d3-\d+\.json\n/);
    assert.match(detail, /games: bank: made: nonogram-d5-long-\d+\.json\n/);
    assert.match(detail, /games: bank: 9 small and 2 long valid spares \(11 made\)\n/);
    for (const name of fs.readdirSync(bank)) assert.equal((await checkDayFile(path.join(bank, name))).ok, true, name);

    // Down to 6 small: filled back up (the same names come back, since the seeds come from the names).
    const smalls = fs.readdirSync(bank).filter((n) => !n.includes('-long-'));
    for (const name of smalls.slice(0, 3)) fs.rmSync(path.join(bank, name));
    fs.writeFileSync(path.join(bank, 'junk.json'), '{"desk": "news"}');
    assert.equal(await h.run(['--code-only']), 0, h.stderr());
    assert.match(h.readLog('games.log'), /games: bank: junk\.json isn't a valid game \(left alone, not counted\): this looks like a News file/);
    assert.match(h.readLog('games.log'), /games: bank: 9 small and 2 long valid spares \(3 made\)\n/);
    assert.equal(fs.readdirSync(bank).length, 12);
    assert.equal(fs.readFileSync(path.join(bank, 'junk.json'), 'utf8'), '{"desk": "news"}');

    // Exactly 7 small and 2 long: enough, nothing made.
    for (const name of fs.readdirSync(bank).filter((n) => !n.includes('-long-') && n !== 'junk.json').slice(0, 2)) fs.rmSync(path.join(bank, name));
    const before = fs.readdirSync(bank).sort();
    assert.equal(await h.run(['--code-only']), 0, h.stderr());
    assert.match(h.readLog('games.log'), /games: bank: 7 small and 2 long valid spares, enough\n/);
    assert.deepEqual(fs.readdirSync(bank).sort(), before);

    // One long gone: topped up, and the small ones back to games:bank's 9 while it is at it.
    fs.rmSync(path.join(bank, fs.readdirSync(bank).find((n) => n.includes('-long-'))));
    assert.equal(await h.run(['--code-only']), 0, h.stderr());
    assert.match(h.readLog('games.log'), /games: bank: 9 small and 2 long valid spares \(3 made\)\n/);
    assert.equal(fs.readdirSync(bank).length, 12);
  });

  test('a good Claude run: the command, the task message, the lines accepted, the copy and brief.txt from them, the summary', async () => {
    const h = setup();
    h.onClaude = good;
    const code = await h.run();
    assert.equal(code, 0, h.stderr());
    assert.equal(h.calls.length, 1);
    const [call] = h.calls;
    assert.equal(call.file, '/fake/openclaw');
    assert.deepEqual(call.argv, [
      'agent', '--agent', 'games', '--model', 'anthropic/test-main',
      '--message-file', path.join(h.work, 'task-main.md'),
      '--session-key', `agent:games:day-${TODAY}`, '--timeout', '600', '--json',
    ]);
    assert.equal(call.opts.cwd, REPO_ROOT);
    assert.equal(call.opts.timeoutMs, 660 * 1000);
    const day = readJson(h.today);
    assert.deepEqual(day.wila, { race_pace_s: 300, teammate_tips: ['Start with the fullest row.'], nudge: 'Claude says: a game is up, about 8 minutes.' });
    assert.equal((await checkDayFile(h.today)).ok, true);
    assert.equal(fs.readFileSync(h.copy(TODAY), 'utf8'), fs.readFileSync(h.today, 'utf8'), 'the copy carries Claude\'s lines');
    assert.equal(fs.readFileSync(h.brief, 'utf8'), 'Claude says: a game is up, about 8 minutes.\n');
    assert.match(h.stdout(), /^games: finished ok in 0m 0s \(mon 2026-12-07: \w+ d5 [\w-]+, \d+ min; Claude's lines\)\n$/);
    assert.equal(fs.readFileSync(path.join(h.work, 'last-main.json'), 'utf8'), '{"ok":true}');
    assert.equal(fs.existsSync(path.join(h.work, 'run.lock')), false);

    const detail = h.readLog('games.log');
    assert.match(detail, /games: brief: \S+AGENTS\.md matches the repo's\n/);
    assert.match(detail, /games: wrote \S+task-main\.md for 2026-12-07\n/);
    assert.match(detail, /games: running claude: \/fake\/openclaw agent --agent games --model anthropic\/test-main --message-file \S+task-main\.md --session-key agent:games:day-2026-12-07 --timeout 600 --json\n/);
    assert.match(detail, /games: claude: exit 0 after 0m 0s\n/);
    assert.match(detail, /games: claude stdout \| \{"ok":true\}\n/);
    assert.match(detail, /games: claude: today\.json: Wila's lines are Claude's \(1 tips, pace 300 s\)\n/);
    assert.doesNotMatch(detail, /warning|restored/);

    const task = fs.readFileSync(path.join(h.work, 'task-main.md'), 'utf8');
    assert.doesNotMatch(task, /\{\{/);
    assert.match(task, /^Today is 2026-12-07 \(Toronto\)\. The puzzles are made and checked; you write Wila's lines\./);
    assert.ok(task.includes(`- ${h.today} (the small game: ${day.kind} d5 ${day.puzzles[0].format}, ${Math.round(day.time_limit_s / 60)} min)`), task);
    assert.ok(task.includes(`${h.dir}/progress.json`));
    assert.ok(task.includes(`In ${REPO_ROOT}, run: node scripts/validate-games.js <file> for each file above (call node directly: npm run is not allowed for you).`));
    assert.ok(!task.includes('npm run validate-games'), 'npm run cannot be allowlisted in OpenClaw');
    assert.ok(!task.includes('today-long.json'), 'a weekday names one file');
  });

  test('on a weekend Claude gets both files; a good one stands and a broken one goes back to the engine\'s lines', async () => {
    const h = setup();
    h.onClaude = (hh) => {
      hh.rewrite(hh.today, { nudge: 'Small one first.' });
      hh.rewrite(hh.todayLong, { nudge: 'Long one.' }, { difficulty: 1 });
      return { status: 0, stdout: '', stderr: '' };
    };
    assert.equal(await h.run([], { now: () => SAT }), 0, h.stderr());
    assert.equal(readJson(h.today).wila.nudge, 'Small one first.');
    assert.match(readJson(h.todayLong).wila.nudge, /^The long game is ready: three /);
    assert.equal(readJson(h.todayLong).difficulty, 5);
    const task = fs.readFileSync(path.join(h.work, 'task-main.md'), 'utf8');
    assert.ok(task.includes(`- ${h.today} (the small game:`));
    assert.ok(task.includes(`- ${h.todayLong} (the long game: long `));
    const detail = h.readLog('games.log');
    assert.match(detail, /games: claude: today\.json: Wila's lines are Claude's/);
    assert.match(detail, /games: claude: today-long\.json: something other than wila changed; restored the engine's lines\n/);
    assert.match(h.stdout(), /; Claude's lines for 1 of 2, engine's lines: today-long\.json: something other than wila changed\)\n$/);
    assert.equal(fs.readFileSync(h.brief, 'utf8'), `Two games today: a small ${readJson(h.today).kind} one, about ${Math.round(readJson(h.today).time_limit_s / 60)} minutes, and a long ${readJson(h.todayLong).kind} run, about 25.\n`);
  });

  test('Claude\'s file is refused when it is not valid JSON, fails the contract, changes a puzzle, or has a blank line: the snapshot comes back', async () => {
    const cases = [
      ['not valid JSON', (hh) => fs.writeFileSync(hh.today, '{"desk": "games",'), /today\.json: not valid JSON/],
      ['too many tips', (hh) => hh.rewrite(hh.today, { teammate_tips: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }), /today\.json: wila\.teammate_tips: can have at most 6 tips/],
      ['a pace over the time limit', (hh) => hh.rewrite(hh.today, { race_pace_s: 3600 }), /today\.json: wila\.race_pace_s/],
      ['a changed puzzle', (hh) => {
        const day = readJson(hh.today);
        day.puzzles[0].hints = day.puzzles[0].hints.slice(0, 1);
        fs.writeFileSync(hh.today, JSON.stringify(day));
        hh.rewrite(hh.today);
      }, /today\.json: something other than wila changed/],
      ['a blank nudge', (hh) => hh.rewrite(hh.today, { nudge: ' ' }), /today\.json: wila\.nudge is blank or has hidden characters/],
      ['a tip with hidden characters', (hh) => hh.rewrite(hh.today, { teammate_tips: ['fine', 'bad\u001b[2J'] }), /today\.json: wila\.teammate_tips\[1\] is blank or has hidden characters/],
      ['a spare mark added', (hh) => hh.rewrite(hh.today, {}, { spare: true }), /today\.json: something other than wila changed/],
    ];
    for (const [name, write, expected] of cases) {
      const h = setup();
      h.onClaude = (hh) => {
        write(hh);
        return { status: 0, stdout: '', stderr: '' };
      };
      assert.equal(await h.run(), 0, `${name}: ${h.stderr()}`);
      const day = readJson(h.today);
      assert.match(day.wila.nudge, /^Today's game is ready: /, name);
      assert.equal((await checkDayFile(h.today)).ok, true, name);
      assert.equal(fs.readFileSync(h.copy(TODAY), 'utf8'), fs.readFileSync(h.today, 'utf8'), name);
      assert.equal(fs.readFileSync(h.brief, 'utf8'), `${day.wila.nudge}\n`, name);
      const detail = h.readLog('games.log');
      assert.match(detail, expected, name);
      assert.match(detail, /; restored the engine's lines\n/, name);
      assert.match(h.stdout(), /; engine's lines: today\.json: /, name);
    }
  });

  test('Claude exits 0 without writing, exits non-zero, times out or can\'t start: the engine\'s lines stand and the run is still ok', async () => {
    const h = setup();
    h.onClaude = () => ({ status: 0, stdout: '', stderr: '' });
    assert.equal(await h.run(), 0);
    assert.match(h.readLog('games.log'), /games: claude: today\.json unchanged; the engine's lines stand\n/);
    assert.match(h.stdout(), /; engine's lines: claude: exit 0, wrote nothing\)\n$/);

    const h2 = setup();
    h2.onClaude = () => ({ status: 1, stdout: '', stderr: 'rate limited\nsecond line' });
    assert.equal(await h2.run(), 0);
    assert.match(h2.readLog('games.log'), /games: claude: exit 1 after 0m 0s\n.*games: claude stderr \| rate limited\n.*games: claude stderr \| second line\n/);
    assert.match(h2.stdout(), /; engine's lines: claude: exit 1\)\n$/);
    assert.match(h2.readLog('agent-runs.log'), /finished ok in 0m 0s \(mon 2026-12-07: .*; engine's lines: claude: exit 1\)/);

    const h3 = setup();
    h3.onClaude = () => ({ status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }), signal: 'SIGTERM' });
    assert.equal(await h3.run([], { env: { GAMES_TIMEOUT: '30' } }), 0);
    assert.equal(h3.calls[0].opts.timeoutMs, 90 * 1000);
    assert.match(h3.readLog('games.log'), /games: claude: timed out after 90 s after 0m 0s\n/);
    assert.match(h3.stdout(), /; engine's lines: claude: timed out after 90 s\)\n$/);

    const h4 = setup();
    h4.onClaude = () => ({ status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync ENOENT'), { code: 'ENOENT' }) });
    assert.equal(await h4.run(), 0);
    assert.match(h4.stdout(), /; engine's lines: claude: could not start \(ENOENT\)\)\n$/);
    assert.equal((await checkDayFile(h4.today)).ok, true);
  });

  test('a non-zero exit or a timeout after a good rewrite still counts, with a warning: a valid rewrite is a valid rewrite', async () => {
    const h = setup();
    h.onClaude = (hh) => {
      good(hh);
      return { status: 137, stdout: '', stderr: 'killed' };
    };
    assert.equal(await h.run(), 0);
    assert.equal(readJson(h.today).wila.nudge, 'Claude says: a game is up, about 8 minutes.');
    assert.match(h.readLog('games.log'), /games: warning: claude exit 137, but today\.json is a valid rewrite of wila, which stands\n/);
    assert.match(h.stdout(), /; Claude's lines\)\n$/);
    assert.equal(fs.readFileSync(h.brief, 'utf8'), 'Claude says: a game is up, about 8 minutes.\n');

    const h2 = setup();
    h2.onClaude = (hh) => {
      good(hh);
      return { status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }), signal: 'SIGTERM' };
    };
    assert.equal(await h2.run(), 0);
    assert.equal(readJson(h2.today).wila.nudge, 'Claude says: a game is up, about 8 minutes.');
    assert.equal(fs.readFileSync(h2.copy(TODAY), 'utf8'), fs.readFileSync(h2.today, 'utf8'));
    assert.match(h2.readLog('games.log'), /games: warning: claude timed out after 660 s, but today\.json is a valid rewrite of wila, which stands\n/);
    assert.match(h2.stdout(), /; Claude's lines\)\n$/);
  });

  test('with no round on record, yesterday\'s kind comes from days/<yesterday>.json and is avoided; a missing or broken file avoids nothing', async () => {
    const WED = new Date('2026-12-09T05:00:00-05:00');
    const THU = new Date('2026-12-10T05:00:00-05:00');
    const h = setup();
    assert.equal(await h.run(['--code-only'], { now: () => WED }), 0, h.stderr());
    const wednesday = readJson(h.today);
    assert.match(h.readLog('games.log'), /games: no round on record and no valid days\/2026-12-08\.json: no kind to avoid\n/);
    assert.equal(wednesday.puzzles[0].format, pickFormat({ date: '2026-12-09', slot: 'today' }));

    assert.equal(await h.run(['--code-only'], { now: () => THU }), 0, h.stderr());
    const thursday = readJson(h.today);
    assert.notEqual(thursday.kind, wednesday.kind, 'no repeat of yesterday\'s kind');
    assert.equal(thursday.puzzles[0].format, pickFormat({ date: '2026-12-10', slot: 'today', avoidKind: wednesday.kind }));
    assert.match(h.readLog('games.log'), new RegExp(`games: no round on record to avoid: yesterday's game in days/2026-12-09\\.json was ${wednesday.kind}, so that kind is avoided\\n`));

    // progress.json with a round on record wins over the file.
    h.writeProgress({ difficulty: 5, long_difficulty: 6, avoid_kind: FORMAT_KIND[pickFormat({ date: '2026-12-10', slot: 'today', avoidKind: wednesday.kind })] });
    fs.rmSync(h.today);
    assert.equal(await h.run(['--code-only'], { now: () => THU }), 0, h.stderr());
    assert.doesNotMatch(h.readLog('games.log').split('started (code only)').at(-1), /no round on record/);

    // A broken yesterday file: nothing avoided.
    fs.rmSync(path.join(h.dir, 'progress.json'));
    fs.rmSync(h.today);
    fs.writeFileSync(h.copy('2026-12-09'), '{"desk": "games",');
    assert.equal(await h.run(['--code-only'], { now: () => THU }), 0, h.stderr());
    assert.match(h.readLog('games.log').split('started (code only)').at(-1), /no round on record and no valid days\/2026-12-09\.json: no kind to avoid\n/);
    assert.equal(readJson(h.today).puzzles[0].format, pickFormat({ date: '2026-12-10', slot: 'today' }));
  });

  test('the lock: a live recent run means exit 3 and nothing made; a stale, dead or unreadable one is removed', async () => {
    const h = setup();
    const lock = path.join(h.work, 'run.lock');
    fs.mkdirSync(h.work, { recursive: true });
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: '2026-12-07T04:30:00-05:00' }));
    assert.equal(await h.run(['--code-only']), 3);
    assert.equal(fs.existsSync(h.today), false);
    assert.equal(h.stdout(), `games: a run is already going (pid ${process.pid}, since 2026-12-07T04:30:00-05:00)\n`);
    assert.match(h.readLog('agent-runs.log'), new RegExp(`games: a run is already going \\(pid ${process.pid}`));
    assert.equal(fs.existsSync(lock), true);

    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: '2026-12-07T01:30:00-05:00' })); // over 3 hours old
    assert.equal(await h.run(['--code-only']), 0);
    assert.match(h.readLog('games.log'), /removing a stale lock \(pid \d+, since 2026-12-07T01:30:00-05:00\)/);
    assert.equal(fs.existsSync(lock), false);

    fs.writeFileSync(lock, JSON.stringify({ pid: 4242, startedAt: '2026-12-07T04:50:00-05:00' }));
    assert.equal(await h.run(['--code-only'], { isPidAlive: () => false }), 0);
    assert.equal(fs.existsSync(lock), false);

    fs.writeFileSync(lock, 'garbage');
    assert.equal(await h.run(['--code-only']), 0);
    assert.match(h.readLog('games.log'), /removing an unreadable lock/);
    assert.equal(fs.existsSync(lock), false);
  });

  test('the lock holds while Claude runs and goes when the run throws', async () => {
    const h = setup();
    const lock = path.join(h.work, 'run.lock');
    h.onClaude = (hh) => {
      assert.deepEqual(JSON.parse(fs.readFileSync(lock, 'utf8')), { pid: process.pid, startedAt: '2026-12-07T05:00:00-05:00' });
      return good(hh);
    };
    assert.equal(await h.run(), 0);
    assert.equal(fs.existsSync(lock), false);

    const h2 = setup();
    h2.onClaude = () => {
      throw new Error('boom');
    };
    await assert.rejects(h2.run(), /boom/);
    assert.equal(fs.existsSync(path.join(h2.work, 'run.lock')), false);
  });

  test('--dry-run: prints the plan, the openclaw command and what would be written; makes nothing, takes no lock, leaves the workspace brief, still logs', async () => {
    const h = setup({ bank: false });
    fs.writeFileSync(path.join(h.ws, 'AGENTS.md'), 'an older brief');
    assert.equal(await h.run(['--dry-run']), 0, h.stderr());
    assert.equal(h.calls.length, 0);
    assert.equal(fs.existsSync(h.today), false);
    assert.equal(fs.existsSync(h.brief), false);
    assert.equal(fs.existsSync(path.join(h.dir, 'bank')), false, 'the bank is not filled');
    assert.equal(fs.existsSync(path.join(h.dir, 'days')), false);
    assert.equal(fs.existsSync(path.join(h.work, 'run.lock')), false);
    assert.equal(fs.existsSync(path.join(h.work, 'task-main.md')), false);
    assert.equal(fs.readFileSync(path.join(h.ws, 'AGENTS.md'), 'utf8'), 'an older brief');
    assert.deepEqual(fs.readdirSync(h.work), [], 'the work/ folder exists (for the logs\' sake) but holds nothing');
    const detail = h.readLog('games.log');
    assert.match(detail, /games: started \(dry run\)\n/);
    assert.match(detail, /games: making mon 2026-12-07: one small game \(today\.json\)/);
    assert.match(detail, /games: brief: would update \S+AGENTS\.md from the repo's\n/);
    assert.match(detail, /games: today\.json: would write \w+ d5 [\w-]+, \d+ min, seed \d+\n/);
    assert.match(detail, /games: bank: 0 small and 0 long valid spares; would fill to 9 small and 2 long\n/);
    assert.match(detail, /games: would write \S+task-main\.md for 2026-12-07 naming today\.json\n/);
    assert.match(detail, /games: would run claude: \/fake\/openclaw agent --agent games --model anthropic\/test-main --message-file \S+task-main\.md --session-key agent:games:day-2026-12-07 --timeout 600 --json\n/);
    assert.match(detail, /games: would write brief\.txt: Today's game is ready: \w+, about \d+ minutes\.\n/);
    assert.equal(h.stdout(), 'games: dry run finished in 0m 0s (nothing was made or run)\n');
    assert.match(h.readLog('agent-runs.log'), /started \(dry run\)\n.*dry run finished/);

    // A dry run of the Friday prep and of a weekend day, with no workspace, still shows everything.
    const h2 = setup({ workspace: false });
    assert.equal(await h2.run(['--dry-run', '--prepare-friday']), 0, h2.stderr());
    assert.equal(fs.existsSync(path.join(h2.work, FRIDAY_FILE)), false);
    assert.match(h2.readLog('games.log'), /games: started \(dry run, Friday prep\)\n.*games: preparing fri 2026-12-11: [\s\S]*games: work\/friday-long\.json: would write long \w+ d5 [\w-]+ \(3 puzzles\), 25 min, seed \d+\n/);
    assert.equal(h2.stdout(), 'games: dry run finished in 0m 0s (nothing was made or run)\n');
    assert.equal(await h2.run(['--dry-run'], { now: () => SAT }), 0, h2.stderr());
    const d2 = h2.readLog('games.log');
    assert.match(d2, /games: no OpenClaw workspace at \S+: run openclaw agents add first \(see docs\/notes\/games-agent-setup\.md\); the engine's lines will stand\n/);
    assert.match(d2, /games: today-long\.json: would write long /);
    assert.match(d2, /games: would run claude: /);
    assert.match(d2, /games: would write brief\.txt: Two games today: /);
    assert.equal(fs.existsSync(h2.todayLong), false);
  });

  test('no OpenClaw workspace: the day still goes out with the engine\'s lines, and the summary says what to set up', async () => {
    const h = setup({ workspace: false });
    assert.equal(await h.run(), 0, h.stderr());
    assert.equal(h.calls.length, 0);
    assert.equal((await checkDayFile(h.today)).ok, true);
    assert.equal(fs.existsSync(h.brief), true);
    assert.equal(h.stdout(), `games: finished ok in 0m 0s (mon 2026-12-07: ${readJson(h.today).kind} d5 ${readJson(h.today).puzzles[0].format}, ${Math.round(readJson(h.today).time_limit_s / 60)} min; engine's lines: no OpenClaw workspace at ${h.ws}: run openclaw agents add first (see docs/notes/games-agent-setup.md))\n`);
  });

  test('the workspace brief follows the repo\'s', async () => {
    const h = setup();
    fs.writeFileSync(path.join(h.ws, 'AGENTS.md'), 'an older brief');
    h.onClaude = good;
    assert.equal(await h.run(), 0);
    assert.equal(fs.readFileSync(path.join(h.ws, 'AGENTS.md'), 'utf8'), fs.readFileSync(path.join(REPO_ROOT, 'agents', 'games', 'AGENTS.md'), 'utf8'));
    assert.match(h.readLog('games.log'), /games: brief: updated \S+AGENTS\.md from the repo's\n/);
  });

  test('--date picks the day; --code-only never asks Claude even with a workspace', async () => {
    const h = setup();
    h.onClaude = good;
    assert.equal(await h.run(['--code-only', '--date', '2026-12-09']), 0, h.stderr());
    assert.equal(h.calls.length, 0);
    const day = readJson(h.today);
    assert.equal(day.date, '2026-12-09');
    assert.equal(day.weekday, 'wed');
    assert.ok(fs.existsSync(h.copy('2026-12-09')));
    assert.match(h.readLog('agent-runs.log'), /started \(code only\)/);
    assert.equal(await h.run(['--prepare-friday', '--date=2026-12-12']), 0, h.stderr());
    assert.equal(readJson(path.join(h.work, FRIDAY_FILE)).date, '2026-12-18', 'from a Saturday, the Friday after');
  });

  test('options: --help, an unknown option, a bad --date, a bad timeout; the task template fill', async () => {
    const h = setup();
    assert.equal(await h.run(['--help']), 0);
    assert.match(h.stdout(), /^Usage: npm run games:run -- \[--dry-run\] \[--code-only\] \[--date YYYY-MM-DD\] \[--prepare-friday\]\n/);
    assert.match(h.stdout(), /--prepare-friday +make the next Friday's long game into work\/friday-long\.json and stop/);
    assert.equal(await h.run(['--fast']), 2);
    assert.match(h.stderr(), /games: Unknown option: --fast\nUsage: npm run games:run/);
    assert.equal(await h.run(['--date', '2026-02-30']), 2);
    assert.match(h.stderr(), /--date needs a day like 2026-12-07 \(got "2026-02-30"\)/);
    assert.equal(await h.run([], { env: { GAMES_TIMEOUT: 'soon' } }), 2);
    assert.match(h.stderr(), /games: GAMES_TIMEOUT must be a whole number of seconds \(got "soon"\)\n/);
    assert.equal(await h.run([], { env: { GAMES_TIMEOUT: '0' } }), 2);
    assert.equal(h.calls.length, 0);
    assert.equal(fs.existsSync(h.today), false);
    assert.deepEqual(parseArgs(['--date=2026-12-01', '--dry-run', '--code-only', '--prepare-friday']), { dryRun: true, codeOnly: true, prepareFriday: true, date: '2026-12-01' });
    assert.deepEqual(parseArgs(['--date']), { error: '--date needs a day like 2026-12-07 (got undefined)' });
    const sneaky = parseArgs([`--x${String.fromCodePoint(0x1b)}[2J`]);
    assert.equal(sneaky.error, 'Unknown option: --x\\u001b[2J');

    const template = fs.readFileSync(path.join(REPO_ROOT, 'agents', 'games', 'task.md'), 'utf8');
    const filled = fillTask(template, { date: '2026-12-12', deskDir: '/d', liveDir: '/live', files: ['- /d/today.json (a)', '- /d/today-long.json (b)'] });
    assert.doesNotMatch(filled, /\{\{/);
    assert.match(filled, /^Today is 2026-12-12 \(Toronto\)\./);
    assert.ok(filled.includes('- /d/today.json (a)\n- /d/today-long.json (b)\n'));
    assert.ok(filled.includes('/d/progress.json'));
    assert.ok(filled.includes('In /live, run: node scripts/validate-games.js <file>'));
  });

  test('settings come from the environment with the documented defaults', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-run-home-'));
    tmpDirs.push(home);
    assert.deepEqual(settingsFrom({}, home), {
      model: 'anthropic/claude-sonnet-5-5',
      timeout: 600,
      bin: 'openclaw',
      workspace: path.join(home, '.openclaw', 'workspace-games'),
    });
    fs.mkdirSync(path.join(home, '.openclaw', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.openclaw', 'bin', 'openclaw'), '');
    assert.equal(settingsFrom({}, home).bin, path.join(home, '.openclaw', 'bin', 'openclaw'));
    assert.deepEqual(settingsFrom({ GAMES_MODEL: 'anthropic/x', GAMES_TIMEOUT: '900', OPENCLAW_BIN: '~/bin/oc', OPENCLAW_WORKSPACE: '~/ws' }, home), { model: 'anthropic/x', timeout: 900, bin: path.join(home, 'bin', 'oc'), workspace: path.join(home, 'ws') });
    assert.throws(() => settingsFrom({ GAMES_TIMEOUT: '-1' }, home), /GAMES_TIMEOUT must be a whole number of seconds/);
  });

  test('formatDuration and shellQuote', () => {
    assert.equal(formatDuration(372_400), '6m 12s');
    assert.equal(formatDuration(0), '0m 0s');
    assert.equal(shellQuote('agent:games:day-2026-12-07'), 'agent:games:day-2026-12-07');
    assert.equal(shellQuote('/Users/snow/My Desk/task.md'), "'/Users/snow/My Desk/task.md'");
  });

  test('as a process: --help exits 0, and a code-only run on a scratch home leaves files validate-games accepts', () => {
    const script = path.join(REPO_ROOT, 'agents', 'games', 'run.js');
    const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /^Usage: npm run games:run/);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-run-proc-'));
    tmpDirs.push(home);
    fs.cpSync(SAMPLE_GAMES_DIR, path.join(home, 'desks', 'games', 'bank'), { recursive: true });
    const r = spawnSync(process.execPath, [script, '--code-only', '--date', '2026-12-13'], { encoding: 'utf8', env: { ...process.env, DESK_HOME: home } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^games: finished ok in 0m \ds \(sun 2026-12-13: .* \+ long .*; engine's lines: code only\)\n$/);
    const v = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'validate-games.js')], { encoding: 'utf8', env: { ...process.env, DESK_HOME: home } });
    assert.equal(v.status, 0, v.stderr);
    assert.match(v.stdout, /^valid: .*today\.json\nvalid: .*today-long\.json\n$/);
  });
});
