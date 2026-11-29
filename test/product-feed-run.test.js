// The morning runner (agents/product-feed/run.js) with a fake openclaw (exec) and a fake fetch,
// in a temp DESK_HOME and a temp OpenClaw workspace each time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { REPO_ROOT, SAMPLE_FEED_PATH, editionsDir, feedPath, productFeedDir } from '../server/config.js';
import { BACKUP_NOTE, formatDuration, parseArgs, run, settingsFrom, shellQuote } from '../agents/product-feed/run.js';

const NOW = new Date('2026-11-28T06:00:00-05:00');
const TODAY = '2026-11-28';
const SAMPLE = JSON.parse(fs.readFileSync(SAMPLE_FEED_PATH, 'utf8'));
const edition = (date, extra = {}) => ({ ...structuredClone(SAMPLE), edition: date, note: `The ${date} edition`, ...extra });
const RSS = `<rss><channel><title>T</title><item><title>Fresh</title><link>https://a.example/p/fresh-post</link><pubDate>${new Date(NOW.getTime() - 3600 * 1000).toUTCString()}</pubDate><description>Hi</description></item></channel></rss>`;

const tmpDirs = [];
after(() => tmpDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/** A temp house with a one-feed reading list, a temp workspace, and a fake openclaw you script per model. */
function setup({ sourcesYaml = 'sources:\n  - { name: "Feed A", url: "https://a.example/feed", type: feed }\n', workspace = true, feedBody = RSS } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-run-'));
  tmpDirs.push(home);
  const dir = productFeedDir(home);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sources.yaml'), sourcesYaml);
  const ws = path.join(home, 'workspace');
  if (workspace) {
    fs.mkdirSync(ws);
    fs.copyFileSync(path.join(REPO_ROOT, 'agents', 'product-feed', 'AGENTS.md'), path.join(ws, 'AGENTS.md'));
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
    feed: feedPath(home),
    copy: path.join(editionsDir(home, 'product-feed'), `${TODAY}.json`),
    // What the fake openclaw does for each model: a function (h) -> { status, stdout, stderr } or a plain result.
    onModel: {},
    writeFeed: (value, withCopy = true) => {
      fs.writeFileSync(h.feed, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
      if (withCopy) {
        fs.mkdirSync(path.dirname(h.copy), { recursive: true });
        fs.copyFileSync(h.feed, h.copy);
      }
    },
    writeBrief: () => fs.writeFileSync(path.join(dir, 'brief.txt'), 'A line for Wila.\n'),
    readLog: (name) => fs.readFileSync(path.join(home, 'logs', name), 'utf8'),
    stdout: () => out.join(''),
    stderr: () => err.join(''),
    run: (args = [], extra = {}) =>
      run({
        deskHome: home,
        repoRoot: REPO_ROOT,
        now: () => NOW,
        args,
        home,
        env: { OPENCLAW_WORKSPACE: ws, OPENCLAW_BIN: '/fake/openclaw', PRODUCT_FEED_MODEL: 'anthropic/test-main', PRODUCT_FEED_BACKUP_MODEL: 'ollama/test-backup', ...(extra.env || {}) },
        fetchImpl: async (url) => (url === 'https://a.example/feed' ? new Response(feedBody) : new Response('no', { status: 404 })),
        exec: (file, argv, opts) => {
          calls.push({ file, argv, opts });
          const model = argv[argv.indexOf('--model') + 1];
          const script = h.onModel[model];
          const result = typeof script === 'function' ? script(h) : script;
          return result || { status: 1, stdout: '', stderr: `no script for ${model}` };
        },
        stdout: (t) => out.push(t),
        stderr: (t) => err.push(t),
        ...extra,
      }),
  };
  return h;
}

const good = (h, extra = {}) => {
  h.writeFeed(edition(TODAY, extra));
  h.writeBrief();
  return { status: 0, stdout: '{"ok":true}', stderr: '' };
};

describe('run', () => {
  test('a good Claude run: the command, the checks, the logs, the summary line, the lock', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = good;
    const code = await h.run();
    assert.equal(code, 0, h.stderr());
    assert.equal(h.calls.length, 1);
    const [call] = h.calls;
    assert.equal(call.file, '/fake/openclaw');
    assert.deepEqual(call.argv, [
      'agent', '--agent', 'product-feed', '--model', 'anthropic/test-main',
      '--message-file', path.join(h.dir, 'work', 'task-main.md'),
      '--session-key', `agent:product-feed:edition-${TODAY}-main`, '--timeout', '1500', '--json',
    ]);
    assert.equal(call.opts.cwd, REPO_ROOT);
    assert.equal(call.opts.timeoutMs, 1560 * 1000);
    assert.equal(h.stdout(), `product-feed: finished ok in 0m 0s (claude, ${SAMPLE.articles.length} articles)\n`);

    const runs = h.readLog('agent-runs.log').trim().split('\n');
    assert.deepEqual(runs, [
      '2026-11-28T06:00:00-05:00 product-feed: started',
      `2026-11-28T06:00:00-05:00 product-feed: finished ok in 0m 0s (claude, ${SAMPLE.articles.length} articles)`,
    ]);
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /^2026-11-28T06:00:00-05:00 product-feed: started\n/);
    assert.match(detail, /product-feed: product-feed gather: 1 new from 1 of 1 sources\n/);
    assert.match(detail, /product-feed: feed\.json before the run: absent\n/);
    assert.match(detail, /product-feed: running claude: \/fake\/openclaw agent --agent product-feed --model anthropic\/test-main --message-file \S+task-main\.md --session-key agent:product-feed:edition-2026-11-28-main --timeout 1500 --json\n/);
    assert.match(detail, /product-feed: claude: exit 0 after 0m 0s\n/);
    assert.match(detail, /product-feed: claude stdout \| \{"ok":true\}\n/);
    assert.match(detail, new RegExp(`product-feed: claude: feed\\.json is a valid ${TODAY} edition with ${SAMPLE.articles.length} articles\\n`));
    assert.doesNotMatch(detail, /warning/);
    assert.equal(fs.readFileSync(path.join(h.dir, 'work', 'last-main.json'), 'utf8'), '{"ok":true}');
    assert.equal(fs.existsSync(path.join(h.dir, 'work', 'run.lock')), false);

    const task = fs.readFileSync(path.join(h.dir, 'work', 'task-main.md'), 'utf8');
    assert.doesNotMatch(task, /\{\{/);
    assert.match(task, new RegExp(`^Today is ${TODAY} \\(Toronto\\)\\. You are the main writer\\.`));
    assert.ok(task.includes(`${h.dir}/work/candidates.json`));
    assert.ok(task.includes(`In ${REPO_ROOT}, run: npm run validate-feed -- ${h.dir}/feed.json`));
    const backupTask = fs.readFileSync(path.join(h.dir, 'work', 'task-backup.md'), 'utf8');
    assert.match(backupTask, /You are the backup model/);
    assert.doesNotMatch(backupTask, /\{\{/);
  });

  test('Claude fails, the backup is good: its note gets the backup sentence when it forgot it', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = { status: 1, stdout: '', stderr: 'rate limited\nsecond line' };
    h.onModel['ollama/test-backup'] = (hh) => good(hh, { note: 'Top picks: one and two.' });
    const code = await h.run();
    assert.equal(code, 0, h.stderr());
    assert.equal(h.calls.length, 2);
    assert.equal(h.calls[1].argv[h.calls[1].argv.indexOf('--model') + 1], 'ollama/test-backup');
    assert.equal(h.calls[1].argv[h.calls[1].argv.indexOf('--message-file') + 1], path.join(h.dir, 'work', 'task-backup.md'));
    assert.equal(h.calls[1].argv[h.calls[1].argv.indexOf('--session-key') + 1], `agent:product-feed:edition-${TODAY}-backup`);
    assert.equal(h.calls[1].argv[h.calls[1].argv.indexOf('--timeout') + 1], '1200');
    assert.equal(h.calls[1].opts.timeoutMs, 1260 * 1000);
    const feed = JSON.parse(fs.readFileSync(h.feed, 'utf8'));
    assert.equal(feed.note, `${BACKUP_NOTE}. Top picks: one and two.`);
    assert.equal(fs.readFileSync(h.copy, 'utf8'), fs.readFileSync(h.feed, 'utf8'));
    assert.equal(h.stdout(), `product-feed: finished ok in 0m 0s (backup, ${SAMPLE.articles.length} articles)\n`);
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /product-feed: claude: exit 1 after 0m 0s\n.*product-feed: claude stderr \| rate limited\n.*product-feed: claude stderr \| second line\n/);
    assert.match(detail, /product-feed: warning: the backup model's note didn't say so; added "Written by the backup model today\."\n/);
    assert.equal(fs.existsSync(path.join(h.dir, 'work', 'last-backup.json')), true);
    assert.match(h.readLog('agent-runs.log'), /finished ok in 0m 0s \(backup, /);
  });

  test('a backup note that already says so is left alone; a note too long is cut to 300', async () => {
    const h = setup();
    h.onModel['ollama/test-backup'] = (hh) => good(hh, { note: `${BACKUP_NOTE}. Top picks: a.` });
    assert.equal(await h.run(['--backup-only']), 0);
    assert.equal(JSON.parse(fs.readFileSync(h.feed, 'utf8')).note, `${BACKUP_NOTE}. Top picks: a.`);
    assert.doesNotMatch(h.readLog('product-feed.log'), /didn't say so/);

    const h2 = setup();
    h2.onModel['ollama/test-backup'] = (hh) => good(hh, { note: 'x'.repeat(290) });
    assert.equal(await h2.run(['--backup-only']), 0);
    const note = JSON.parse(fs.readFileSync(h2.feed, 'utf8')).note;
    assert.ok(note.startsWith(BACKUP_NOTE));
    assert.ok([...note].length <= 300);
  });

  test('both fail: feed.json goes back to the snapshot and a bad editions copy is removed', async () => {
    const h = setup();
    h.writeFeed(edition('2026-11-27'));
    const before = fs.readFileSync(h.feed);
    h.onModel['anthropic/test-main'] = (hh) => {
      hh.writeFeed('{"desk": "product-feed",', false);
      return { status: 0, stdout: '', stderr: '' };
    };
    h.onModel['ollama/test-backup'] = (hh) => {
      fs.mkdirSync(path.dirname(hh.copy), { recursive: true });
      fs.writeFileSync(hh.copy, 'not an edition');
      return { status: 2, stdout: '', stderr: 'model not found' };
    };
    const code = await h.run();
    assert.equal(code, 1);
    assert.ok(fs.readFileSync(h.feed).equals(before));
    assert.equal(fs.existsSync(h.copy), false);
    assert.match(h.stdout(), /^product-feed: failed in 0m 0s: claude: feed\.json: not valid JSON \(.*\); backup: exit 2; feed\.json: not valid JSON \(.*\)\n$/);
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /product-feed: restored feed\.json from before the run\n/);
    assert.match(detail, /product-feed: removed editions\/2026-11-28\.json: not a valid edition for today\n/);
    assert.match(h.readLog('agent-runs.log'), /product-feed: failed in 0m 0s: claude: feed\.json: not valid JSON/);
  });

  test('both fail with no feed.json before: the file the run left is removed; a wrong-day edition counts as failed', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = (hh) => {
      hh.writeFeed(edition('2026-11-27'));
      return { status: 0, stdout: '', stderr: '' };
    };
    h.onModel['ollama/test-backup'] = { status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
    assert.equal(await h.run(), 1);
    assert.equal(fs.existsSync(h.feed), false);
    assert.equal(fs.existsSync(h.copy), false);
    assert.equal(h.stdout(), 'product-feed: failed in 0m 0s: claude: feed.json is the "2026-11-27" edition, not today\'s (2026-11-28); backup: timed out after 1260 s; feed.json is the "2026-11-27" edition, not today\'s (2026-11-28)\n');
    assert.match(h.readLog('product-feed.log'), /removed the feed\.json the run left; there was none before/);
  });

  test('a main run that exits non-zero after writing a valid edition for today still counts: the backup is not called', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = (hh) => {
      good(hh);
      return { status: 137, stdout: '', stderr: 'killed' };
    };
    h.onModel['ollama/test-backup'] = { status: null, stdout: '', stderr: '', error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) };
    assert.equal(await h.run(), 0);
    assert.equal(h.calls.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(h.feed, 'utf8')).edition, TODAY);
    assert.match(h.stdout(), /^product-feed: finished ok in 0m 0s \(claude, \d+ articles\)\n$/);
    assert.match(h.readLog('product-feed.log'), /warning: claude exit 137, but it left a valid 2026-11-28 edition, which stands/);
  });

  test('a non-zero exit that wrote nothing is a failure, even when an earlier run today left a valid edition', async () => {
    const h = setup();
    h.writeFeed(edition(TODAY));
    const before = fs.readFileSync(h.feed);
    h.onModel['anthropic/test-main'] = { status: 1, stdout: '', stderr: 'no credits' };
    h.onModel['ollama/test-backup'] = { status: null, stdout: '', stderr: '', error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) };
    assert.equal(await h.run(), 1);
    assert.equal(h.calls.length, 2);
    assert.ok(fs.readFileSync(h.feed).equals(before));
    assert.equal(h.stdout(), 'product-feed: failed in 0m 0s: claude: exit 1; backup: could not start (ENOENT)\n');
  });

  test('nothing new: the agent is not called and the last edition stays', async () => {
    const h = setup({ feedBody: '<rss><channel><title>T</title></channel></rss>' });
    h.writeFeed(edition('2026-11-27'));
    assert.equal(await h.run(), 0);
    assert.equal(h.calls.length, 0);
    assert.equal(h.stdout(), 'product-feed: finished ok in 0m 0s (nothing new)\n');
    assert.match(h.readLog('product-feed.log'), /product-feed: nothing new today; The Desk keeps the last edition\n/);
    assert.equal(JSON.parse(fs.readFileSync(h.feed, 'utf8')).edition, '2026-11-27');
  });

  test('no source answered: exit 1 without calling the agent', async () => {
    const h = setup({ sourcesYaml: 'sources:\n  - { name: "Gone", url: "https://gone.example/feed", type: feed }\n' });
    assert.equal(await h.run(), 1);
    assert.equal(h.calls.length, 0);
    assert.equal(h.stdout(), 'product-feed: failed in 0m 0s: no source answered (1 tried)\n');
  });

  test('the agent forgot the editions copy: it is made from feed.json; a missing brief.txt is only a warning', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = (hh) => {
      hh.writeFeed(edition(TODAY), false);
      return { status: 0, stdout: '', stderr: '' };
    };
    assert.equal(await h.run(), 0);
    assert.equal(fs.readFileSync(h.copy, 'utf8'), fs.readFileSync(h.feed, 'utf8'));
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /product-feed: the agent forgot editions\/2026-11-28\.json; made the copy from feed\.json\n/);
    assert.match(detail, /product-feed: warning: brief\.txt is missing, so Wila gets no line today\n/);
  });

  test('the lock: a live recent run means exit 3 and no agent call; a dead one is removed', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = good;
    const lock = path.join(h.dir, 'work', 'run.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: '2026-11-28T05:30:00-05:00' }));
    assert.equal(await h.run(), 3);
    assert.equal(h.calls.length, 0);
    assert.match(h.stderr(), new RegExp(`product-feed: a run is already going \\(pid ${process.pid}, since 2026-11-28T05:30:00-05:00\\)\n`));
    // The same line reaches stdout (OpenClaw's run summary) and the shared timing log, like every other ending.
    assert.equal(h.stdout(), `product-feed: a run is already going (pid ${process.pid}, since 2026-11-28T05:30:00-05:00)\n`);
    assert.match(h.readLog('agent-runs.log'), new RegExp(`product-feed: a run is already going \\(pid ${process.pid}`));
    assert.equal(fs.existsSync(lock), true);

    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: '2026-11-28T02:30:00-05:00' })); // over 3 hours old
    assert.equal(await h.run(), 0);
    assert.match(h.readLog('product-feed.log'), /removing a stale lock \(pid \d+, since 2026-11-28T02:30:00-05:00\)/);
    assert.equal(fs.existsSync(lock), false);

    fs.writeFileSync(lock, JSON.stringify({ pid: 4242, startedAt: '2026-11-28T05:50:00-05:00' }));
    assert.equal(await h.run([], { isPidAlive: () => false }), 0);
    assert.equal(fs.existsSync(lock), false);

    fs.writeFileSync(lock, 'garbage');
    assert.equal(await h.run(), 0);
    assert.match(h.readLog('product-feed.log'), /removing an unreadable lock/);
  });

  test('the lock holds while the agent runs and goes when the run throws', async () => {
    const h = setup();
    const lock = path.join(h.dir, 'work', 'run.lock');
    h.onModel['anthropic/test-main'] = (hh) => {
      const held = JSON.parse(fs.readFileSync(lock, 'utf8'));
      assert.deepEqual(held, { pid: process.pid, startedAt: '2026-11-28T06:00:00-05:00' });
      return good(hh);
    };
    assert.equal(await h.run(), 0);
    assert.equal(fs.existsSync(lock), false);

    const h2 = setup();
    h2.onModel['anthropic/test-main'] = () => {
      throw new Error('boom');
    };
    await assert.rejects(h2.run(), /boom/);
    assert.equal(fs.existsSync(path.join(h2.dir, 'work', 'run.lock')), false);
  });

  test('--dry-run: gathers, prints both openclaw commands, runs nothing, takes no lock, keeps the brief as it is', async () => {
    const h = setup();
    fs.writeFileSync(path.join(h.ws, 'AGENTS.md'), 'an older brief');
    assert.equal(await h.run(['--dry-run']), 0);
    assert.equal(h.calls.length, 0);
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /product-feed: started \(dry run\)\n/);
    assert.match(detail, /product-feed: brief: would update \S+AGENTS\.md from the repo's\n/);
    assert.equal(fs.readFileSync(path.join(h.ws, 'AGENTS.md'), 'utf8'), 'an older brief');
    assert.match(detail, /product-feed: product-feed gather: 1 new from 1 of 1 sources\n/);
    assert.match(detail, /product-feed: would run claude: \/fake\/openclaw agent --agent product-feed --model anthropic\/test-main --message-file \S+task-main\.md --session-key agent:product-feed:edition-2026-11-28-main --timeout 1500 --json\n/);
    assert.match(detail, /product-feed: would run backup: \/fake\/openclaw agent --agent product-feed --model ollama\/test-backup --message-file \S+task-backup\.md --session-key agent:product-feed:edition-2026-11-28-backup --timeout 1200 --json\n/);
    assert.doesNotMatch(detail, /feed\.json before the run/);
    assert.equal(fs.existsSync(path.join(h.dir, 'work', 'run.lock')), false);
    assert.equal(h.stdout(), 'product-feed: dry run finished in 0m 0s (nothing was run)\n');
    assert.match(h.readLog('agent-runs.log'), /started \(dry run\)\n.*dry run finished/);
  });

  test('--dry-run with no workspace and nothing new still shows the commands', async () => {
    const h = setup({ workspace: false, feedBody: '<rss><channel><title>T</title></channel></rss>' });
    assert.equal(await h.run(['--dry-run']), 0);
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /product-feed: no OpenClaw workspace at \S+: run openclaw agents add first \(see docs\/notes\/agent-setup\.md\)\n/);
    assert.match(detail, /nothing new today/);
    assert.match(detail, /would run claude/);
  });

  test('--backup-only runs just the backup model; --date picks the edition day', async () => {
    const h = setup();
    h.onModel['ollama/test-backup'] = (hh) => {
      hh.writeFeed({ ...edition('2026-12-01'), note: `${BACKUP_NOTE}.` });
      hh.writeBrief();
      return { status: 0, stdout: '', stderr: '' };
    };
    assert.equal(await h.run(['--backup-only', '--date', '2026-12-01']), 0);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].argv[h.calls[0].argv.indexOf('--session-key') + 1], 'agent:product-feed:edition-2026-12-01-backup');
    assert.match(fs.readFileSync(path.join(h.dir, 'work', 'task-backup.md'), 'utf8'), /^Today is 2026-12-01 \(Toronto\)\. You are the backup model/);
    assert.equal(fs.existsSync(path.join(editionsDir(h.home, 'product-feed'), '2026-12-01.json')), true);
    assert.match(h.readLog('agent-runs.log'), /started \(backup only\)/);
  });

  test('the workspace brief follows the repo\'s; no workspace means exit 2 with what to do', async () => {
    const h = setup();
    fs.writeFileSync(path.join(h.ws, 'AGENTS.md'), 'an older brief');
    h.onModel['anthropic/test-main'] = good;
    assert.equal(await h.run(), 0);
    assert.equal(fs.readFileSync(path.join(h.ws, 'AGENTS.md'), 'utf8'), fs.readFileSync(path.join(REPO_ROOT, 'agents', 'product-feed', 'AGENTS.md'), 'utf8'));
    assert.match(h.readLog('product-feed.log'), /product-feed: brief: updated \S+AGENTS\.md from the repo's\n/);
    assert.equal(await h.run(), 0);
    assert.match(h.readLog('product-feed.log'), /product-feed: brief: \S+AGENTS\.md matches the repo's\n/);

    const h2 = setup({ workspace: false });
    assert.equal(await h2.run(), 2);
    assert.equal(h2.calls.length, 0);
    assert.equal(h2.stdout(), `product-feed: stopped in 0m 0s: no OpenClaw workspace at ${h2.ws}: run openclaw agents add first (see docs/notes/agent-setup.md)\n`);
  });

  test('a broken reading list stops the run with the line that is wrong (exit 2)', async () => {
    const h = setup({ sourcesYaml: 'sources:\n  - { name: "A", url: "https://a.example/feed", type: rss }\n' });
    assert.equal(await h.run(), 2);
    assert.equal(h.stdout(), 'product-feed: stopped in 0m 0s: sources.yaml line 2: type must be feed or site (got "rss")\n');
  });

  test('options: --help, an unknown option, a bad --date, bad timeout settings', async () => {
    const h = setup();
    assert.equal(await h.run(['--help']), 0);
    assert.match(h.stdout(), /^Usage: npm run feed:run -- \[--dry-run\] \[--backup-only\] \[--date YYYY-MM-DD\]\n$/);
    assert.equal(await h.run(['--fast']), 2);
    assert.match(h.stderr(), /product-feed: Unknown option: --fast\n/);
    assert.equal(await h.run(['--date', '2026-02-30']), 2);
    assert.match(h.stderr(), /--date needs a day like 2026-11-28 \(got "2026-02-30"\)/);
    assert.equal(await h.run([], { env: { OPENCLAW_WORKSPACE: h.ws, PRODUCT_FEED_TIMEOUT: 'soon' } }), 2);
    assert.match(h.stderr(), /PRODUCT_FEED_TIMEOUT must be a whole number of seconds \(got "soon"\)/);
    assert.deepEqual(parseArgs(['--date=2026-12-01', '--dry-run']), { dryRun: true, backupOnly: false, date: '2026-12-01' });
  });

  test('settings come from the environment with the documented defaults', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-run-home-'));
    tmpDirs.push(home);
    assert.deepEqual(settingsFrom({}, home), {
      model: 'anthropic/claude-sonnet-5-5',
      backupModel: 'ollama/qwen2.5-coder-64k:latest',
      timeout: 1500,
      backupTimeout: 1200,
      bin: 'openclaw',
      workspace: path.join(home, '.openclaw', 'workspace-product-feed'),
    });
    fs.mkdirSync(path.join(home, '.openclaw', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.openclaw', 'bin', 'openclaw'), '');
    assert.equal(settingsFrom({}, home).bin, path.join(home, '.openclaw', 'bin', 'openclaw'));
    const custom = settingsFrom({ PRODUCT_FEED_MODEL: 'anthropic/x', PRODUCT_FEED_BACKUP_MODEL: 'ollama/y', PRODUCT_FEED_TIMEOUT: '600', PRODUCT_FEED_BACKUP_TIMEOUT: '300', OPENCLAW_BIN: '~/bin/oc', OPENCLAW_WORKSPACE: '~/ws' }, home);
    assert.deepEqual(custom, { model: 'anthropic/x', backupModel: 'ollama/y', timeout: 600, backupTimeout: 300, bin: path.join(home, 'bin', 'oc'), workspace: path.join(home, 'ws') });
  });

  test('formatDuration and shellQuote', () => {
    assert.equal(formatDuration(372_400), '6m 12s');
    assert.equal(formatDuration(0), '0m 0s');
    assert.equal(formatDuration(59_600), '1m 0s');
    assert.equal(shellQuote('agent:product-feed:edition-2026-11-28-main'), 'agent:product-feed:edition-2026-11-28-main');
    assert.equal(shellQuote('/Users/snow/My Desk/task.md'), "'/Users/snow/My Desk/task.md'");
    assert.equal(shellQuote("it's"), "'it'\\''s'");
  });

  test('logs rotate at 5 MB like the-desk.log', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = good;
    const logsDir = path.join(h.home, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(path.join(logsDir, 'agent-runs.log'), 'x'.repeat(5 * 1024 * 1024 + 1));
    assert.equal(await h.run(), 0);
    assert.equal(fs.statSync(path.join(logsDir, 'agent-runs.log.1')).size, 5 * 1024 * 1024 + 1);
    assert.match(h.readLog('agent-runs.log'), /^2026-11-28T06:00:00-05:00 product-feed: started\n/);
  });
});
