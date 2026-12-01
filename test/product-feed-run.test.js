// The morning runner (agents/product-feed/run.js) with a fake openclaw (exec) for Claude's run and
// a fake fetch that plays both the feed and Ollama (the backup), in a temp DESK_HOME and a temp
// OpenClaw workspace each time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { REPO_ROOT, SAMPLE_FEED_PATH, editionsDir, feedPath, productFeedDir } from '../server/config.js';
import { BACKUP_NOTE, FAVOURED_THEMES, formatDuration, parseArgs, run, settingsFrom, shellQuote } from '../agents/product-feed/run.js';

const NOW = new Date('2026-11-28T06:00:00-05:00');
const TODAY = '2026-11-28';
const OLLAMA = 'http://127.0.0.1:11434';
const SAMPLE = JSON.parse(fs.readFileSync(SAMPLE_FEED_PATH, 'utf8'));
const edition = (date, extra = {}) => ({ ...structuredClone(SAMPLE), edition: date, note: `The ${date} edition`, ...extra });
const RSS = `<rss><channel><title>T</title><item><title>Fresh</title><link>https://a.example/p/fresh-post</link><pubDate>${new Date(NOW.getTime() - 3600 * 1000).toUTCString()}</pubDate><description>Hi</description></item></channel></rss>`;

/** What the fake Ollama answers by default: a good summary with the first theme the schema allows. */
const chatReply = (body) => ({
  summary: 'A short summary of what the excerpt says, in two plain sentences. Nothing is added to it.',
  why: 'It bears on building a small AI product alone.',
  themes: [body.format.properties.themes.items.enum[0]],
});
const ollamaDown = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });

const tmpDirs = [];
after(() => tmpDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/** A temp house with a one-feed reading list, a temp workspace, a fake openclaw you script per model, and a fake Ollama. */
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
  const chats = [];
  const out = [];
  const err = [];
  const h = {
    home,
    dir,
    ws,
    calls, // the fake openclaw's calls
    chats, // the fake Ollama's calls: { url, body }
    out,
    err,
    feed: feedPath(home),
    copy: path.join(editionsDir(home, 'product-feed'), `${TODAY}.json`),
    // What the fake openclaw does for each model: a function (h) -> { status, stdout, stderr } or a plain result.
    onModel: {},
    // What the fake Ollama answers: (body, n) -> an object (the model's JSON), a string (its text as is) or an Error (thrown).
    onChat: chatReply,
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
    // extra.env adds to the standard environment; any other key replaces run()'s option of that name.
    run: (args = [], { env = {}, ...extra } = {}) =>
      run({
        deskHome: home,
        repoRoot: REPO_ROOT,
        now: () => NOW,
        args,
        home,
        env: { OPENCLAW_WORKSPACE: ws, OPENCLAW_BIN: '/fake/openclaw', PRODUCT_FEED_MODEL: 'anthropic/test-main', PRODUCT_FEED_BACKUP_MODEL: 'ollama/test-backup', ...env },
        fetchImpl: async (url, opts) => {
          if (url === 'https://a.example/feed') return new Response(feedBody);
          if (url.endsWith('/api/chat')) {
            const body = JSON.parse(opts.body);
            chats.push({ url, body });
            const reply = h.onChat(body, chats.length);
            if (reply instanceof Error) throw reply;
            return new Response(JSON.stringify({ message: { role: 'assistant', content: typeof reply === 'string' ? reply : JSON.stringify(reply) } }));
          }
          return new Response('no', { status: 404 });
        },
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
  test('a good Claude run: the command, the checks, the logs, the summary line, the lock; Ollama is never asked', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = good;
    const code = await h.run();
    assert.equal(code, 0, h.stderr());
    assert.equal(h.calls.length, 1);
    assert.equal(h.chats.length, 0);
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
    assert.match(detail, /product-feed: edition 2026-11-28; desk folder \S+; models anthropic\/test-main then ollama\/test-backup \(Ollama at http:\/\/127\.0\.0\.1:11434\); openclaw \/fake\/openclaw\n/);
    assert.match(detail, /product-feed: product-feed gather: 1 new from 1 of 1 sources\n/);
    assert.match(detail, /product-feed: feed\.json before the run: absent\n/);
    assert.match(detail, /product-feed: wrote \S+task-main\.md for 2026-11-28\n/);
    assert.match(detail, /product-feed: running claude: \/fake\/openclaw agent --agent product-feed --model anthropic\/test-main --message-file \S+task-main\.md --session-key agent:product-feed:edition-2026-11-28-main --timeout 1500 --json\n/);
    assert.match(detail, /product-feed: claude: exit 0 after 0m 0s\n/);
    assert.match(detail, /product-feed: claude stdout \| \{"ok":true\}\n/);
    assert.match(detail, new RegExp(`product-feed: claude: feed\\.json is a valid ${TODAY} edition with ${SAMPLE.articles.length} articles\\n`));
    assert.doesNotMatch(detail, /warning/);
    assert.doesNotMatch(detail, /backup:/);
    assert.equal(fs.readFileSync(path.join(h.dir, 'work', 'last-main.json'), 'utf8'), '{"ok":true}');
    assert.equal(fs.existsSync(path.join(h.dir, 'work', 'run.lock')), false);

    const task = fs.readFileSync(path.join(h.dir, 'work', 'task-main.md'), 'utf8');
    assert.doesNotMatch(task, /\{\{/);
    assert.match(task, new RegExp(`^Today is ${TODAY} \\(Toronto\\)\\. You are the main writer\\.`));
    assert.ok(task.includes(`${h.dir}/work/candidates.json`));
    assert.ok(task.includes(`In ${REPO_ROOT}, run: node scripts/validate-feed.js ${h.dir}/feed.json`));
    assert.equal(fs.existsSync(path.join(h.dir, 'work', 'task-backup.md')), false);
  });

  test('Claude fails, the backup is good: the edition is written here from the excerpts with Ollama, marked as the backup model\'s', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = { status: 1, stdout: '', stderr: 'rate limited\nsecond line' };
    const code = await h.run();
    assert.equal(code, 0, h.stderr());
    assert.equal(h.calls.length, 1, 'openclaw is only run for Claude');
    assert.equal(h.chats.length, 1);
    assert.equal(h.chats[0].url, `${OLLAMA}/api/chat`);
    assert.equal(h.chats[0].body.model, 'test-backup');
    assert.equal(h.chats[0].body.stream, false);
    assert.match(h.chats[0].body.messages[1].content, /^Source: Feed A\nTitle: Fresh\nDate: 2026-11-28\nKind: post\nExcerpt:\nHi$/);
    const feed = JSON.parse(fs.readFileSync(h.feed, 'utf8'));
    assert.equal(feed.edition, TODAY);
    assert.equal(feed.note, `${BACKUP_NOTE}. Top pick: Fresh.`);
    assert.deepEqual(feed.articles.map((a) => [a.id, a.title, a.url, a.source]), [['a1', 'Fresh', 'https://a.example/p/fresh-post', 'Feed A']]);
    assert.deepEqual(feed.articles[0].themes, ['evals']);
    assert.deepEqual(feed.themes, [{ id: 'evals', name: 'Evals' }]);
    assert.equal(fs.readFileSync(h.copy, 'utf8'), fs.readFileSync(h.feed, 'utf8'));
    assert.equal(fs.readFileSync(path.join(h.dir, 'brief.txt'), 'utf8'), 'Written by the backup model: 1 new piece today; start with Fresh.\n');
    assert.equal(h.stdout(), 'product-feed: finished ok in 0m 0s (backup, 1 article)\n');
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /product-feed: claude: exit 1 after 0m 0s\n.*product-feed: claude stderr \| rate limited\n.*product-feed: claude stderr \| second line\n/);
    assert.match(detail, /product-feed: backup: writing the edition here with ollama\/test-backup at http:\/\/127\.0\.0\.1:11434 from 1 candidates with excerpts\n/);
    assert.match(detail, /product-feed: backup: 1\/1 "Fresh" ok\n/);
    assert.match(detail, /product-feed: backup: wrote a valid 2026-11-28 edition with 1 articles \(0 left out, 0 skipped\)\n/);
    assert.doesNotMatch(detail, /warning/);
    assert.equal(fs.existsSync(path.join(h.dir, 'work', 'last-backup.json')), false);
    assert.match(h.readLog('agent-runs.log'), /finished ok in 0m 0s \(backup, /);
  });

  test('the backup checks the model\'s answers: a bad one is retried, then the candidate is skipped; with nothing usable the run fails', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = { status: 1, stdout: '', stderr: 'no credits' };
    h.onChat = () => 'not even JSON';
    assert.equal(await h.run(), 1);
    assert.equal(h.chats.length, 2);
    assert.equal(fs.existsSync(h.feed), false);
    assert.equal(h.stdout(), 'product-feed: failed in 0m 0s: claude: exit 1; backup: no summary could be written (1 tried, every answer failed the checks)\n');
    assert.match(h.readLog('product-feed.log'), /product-feed: backup: 1\/1 "Fresh" skipped \(the answer was not JSON; retried once\)\n/);
  });

  test('both fail: feed.json goes back to the snapshot and a bad editions copy is removed', async () => {
    const h = setup();
    h.writeFeed(edition('2026-11-27'));
    const before = fs.readFileSync(h.feed);
    h.onModel['anthropic/test-main'] = (hh) => {
      hh.writeFeed('{"desk": "product-feed",', false);
      fs.mkdirSync(path.dirname(hh.copy), { recursive: true });
      fs.writeFileSync(hh.copy, 'not an edition');
      return { status: 0, stdout: '', stderr: '' };
    };
    h.onChat = ollamaDown;
    const code = await h.run();
    assert.equal(code, 1);
    assert.equal(h.chats.length, 1);
    assert.ok(fs.readFileSync(h.feed).equals(before));
    assert.equal(fs.existsSync(h.copy), false);
    assert.match(h.stdout(), /^product-feed: failed in 0m 0s: claude: feed\.json: not valid JSON \(.*\); backup: Ollama did not answer at http:\/\/127\.0\.0\.1:11434: ECONNREFUSED\n$/);
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /product-feed: backup: Ollama did not answer at http:\/\/127\.0\.0\.1:11434: ECONNREFUSED\n/);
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
    h.onChat = ollamaDown;
    assert.equal(await h.run(), 1);
    assert.equal(fs.existsSync(h.feed), false);
    assert.equal(fs.existsSync(h.copy), false);
    assert.equal(h.stdout(), 'product-feed: failed in 0m 0s: claude: feed.json is the "2026-11-27" edition, not today\'s (2026-11-28); backup: Ollama did not answer at http://127.0.0.1:11434: ECONNREFUSED\n');
    assert.match(h.readLog('product-feed.log'), /removed the feed\.json the run left; there was none before/);
  });

  test('a main run that exits non-zero after writing a valid edition for today still counts: the backup is not run', async () => {
    const h = setup();
    h.onModel['anthropic/test-main'] = (hh) => {
      good(hh);
      return { status: 137, stdout: '', stderr: 'killed' };
    };
    h.onChat = ollamaDown;
    assert.equal(await h.run(), 0);
    assert.equal(h.calls.length, 1);
    assert.equal(h.chats.length, 0);
    assert.equal(JSON.parse(fs.readFileSync(h.feed, 'utf8')).edition, TODAY);
    assert.match(h.stdout(), /^product-feed: finished ok in 0m 0s \(claude, \d+ articles\)\n$/);
    assert.match(h.readLog('product-feed.log'), /warning: claude exit 137, but it left a valid 2026-11-28 edition, which stands/);
  });

  test('a non-zero exit that wrote nothing is a failure, even when an earlier run today left a valid edition', async () => {
    const h = setup();
    h.writeFeed(edition(TODAY));
    const before = fs.readFileSync(h.feed);
    h.onModel['anthropic/test-main'] = { status: 1, stdout: '', stderr: 'no credits' };
    h.onChat = ollamaDown;
    assert.equal(await h.run(), 1);
    assert.equal(h.calls.length, 1);
    assert.equal(h.chats.length, 1);
    assert.ok(fs.readFileSync(h.feed).equals(before));
    assert.equal(h.stdout(), 'product-feed: failed in 0m 0s: claude: exit 1; backup: Ollama did not answer at http://127.0.0.1:11434: ECONNREFUSED\n');
  });

  test('nothing new: neither Claude nor Ollama is asked and the last edition stays', async () => {
    const h = setup({ feedBody: '<rss><channel><title>T</title></channel></rss>' });
    h.writeFeed(edition('2026-11-27'));
    assert.equal(await h.run(), 0);
    assert.equal(h.calls.length, 0);
    assert.equal(h.chats.length, 0);
    assert.equal(h.stdout(), 'product-feed: finished ok in 0m 0s (nothing new)\n');
    assert.match(h.readLog('product-feed.log'), /product-feed: nothing new today; The Desk keeps the last edition\n/);
    assert.equal(JSON.parse(fs.readFileSync(h.feed, 'utf8')).edition, '2026-11-27');
  });

  test('no source answered: exit 1 without asking anyone', async () => {
    const h = setup({ sourcesYaml: 'sources:\n  - { name: "Gone", url: "https://gone.example/feed", type: feed }\n' });
    assert.equal(await h.run(), 1);
    assert.equal(h.calls.length, 0);
    assert.equal(h.chats.length, 0);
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

  test('--dry-run: gathers, prints the openclaw command and what the backup would do, runs neither, takes no lock, keeps the brief as it is', async () => {
    const h = setup();
    fs.writeFileSync(path.join(h.ws, 'AGENTS.md'), 'an older brief');
    assert.equal(await h.run(['--dry-run']), 0);
    assert.equal(h.calls.length, 0);
    assert.equal(h.chats.length, 0);
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /product-feed: started \(dry run\)\n/);
    assert.match(detail, /product-feed: brief: would update \S+AGENTS\.md from the repo's\n/);
    assert.equal(fs.readFileSync(path.join(h.ws, 'AGENTS.md'), 'utf8'), 'an older brief');
    assert.match(detail, /product-feed: product-feed gather: 1 new from 1 of 1 sources\n/);
    assert.match(detail, /product-feed: would run claude: \/fake\/openclaw agent --agent product-feed --model anthropic\/test-main --message-file \S+task-main\.md --session-key agent:product-feed:edition-2026-11-28-main --timeout 1500 --json\n/);
    assert.match(detail, /product-feed: would write the backup edition with ollama\/test-backup at http:\/\/127\.0\.0\.1:11434 from 1 candidates with excerpts\n/);
    assert.doesNotMatch(detail, /feed\.json before the run/);
    assert.equal(fs.existsSync(path.join(h.dir, 'work', 'run.lock')), false);
    assert.equal(fs.existsSync(h.feed), false);
    assert.equal(h.stdout(), 'product-feed: dry run finished in 0m 0s (nothing was run)\n');
    assert.match(h.readLog('agent-runs.log'), /started \(dry run\)\n.*dry run finished/);
  });

  test('--dry-run with no workspace and nothing new still shows what would run', async () => {
    const h = setup({ workspace: false, feedBody: '<rss><channel><title>T</title></channel></rss>' });
    assert.equal(await h.run(['--dry-run']), 0);
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /product-feed: no OpenClaw workspace at \S+: run openclaw agents add first \(see docs\/notes\/agent-setup\.md\)\n/);
    assert.match(detail, /nothing new today/);
    assert.match(detail, /would run claude/);
    assert.match(detail, /would write the backup edition with ollama\/test-backup at http:\/\/127\.0\.0\.1:11434 from 0 candidates with excerpts\n/);
  });

  test('--backup-only skips Claude and writes here with Ollama; --date picks the edition day; OLLAMA_URL and the timeout reach the call', async () => {
    const h = setup();
    let signal;
    h.onChat = (body) => {
      signal = h.chats.at(-1);
      return chatReply(body);
    };
    assert.equal(await h.run(['--backup-only', '--date', '2026-12-01'], { env: { OLLAMA_URL: 'http://ollama.local:11434/', PRODUCT_FEED_BACKUP_TIMEOUT: '7' } }), 0);
    assert.equal(h.calls.length, 0);
    assert.equal(h.chats.length, 1);
    assert.ok(signal);
    assert.equal(h.chats[0].url, 'http://ollama.local:11434/api/chat');
    assert.equal(fs.existsSync(path.join(h.dir, 'work', 'task-main.md')), false);
    const copy = path.join(editionsDir(h.home, 'product-feed'), '2026-12-01.json');
    assert.equal(fs.existsSync(copy), true);
    const feed = JSON.parse(fs.readFileSync(h.feed, 'utf8'));
    assert.equal(feed.edition, '2026-12-01');
    assert.equal(feed.note, `${BACKUP_NOTE}. Top pick: Fresh.`);
    assert.equal(fs.readFileSync(copy, 'utf8'), fs.readFileSync(h.feed, 'utf8'));
    assert.equal(h.stdout(), 'product-feed: finished ok in 0m 0s (backup, 1 article)\n');
    const detail = h.readLog('product-feed.log');
    assert.match(detail, /product-feed: backup: writing the edition here with ollama\/test-backup at http:\/\/ollama\.local:11434 from 1 candidates with excerpts\n/);
    assert.match(detail, /product-feed: backup: wrote a valid 2026-12-01 edition with 1 articles \(0 left out, 0 skipped\)\n/);
    assert.doesNotMatch(detail, /running claude/);
    assert.match(h.readLog('agent-runs.log'), /started \(backup only\)/);
  });

  test('the backup writer\'s favoured themes are Snow\'s, and the theme ids follow the newest edition on disk', async () => {
    const h = setup();
    assert.deepEqual(FAVOURED_THEMES, ['Evals', 'Agents', 'The AI PM role', 'How teams operate', 'AI adoption', 'Growth']);
    const editions = editionsDir(h.home, 'product-feed');
    fs.mkdirSync(editions, { recursive: true });
    fs.writeFileSync(path.join(editions, '2026-11-27.json'), JSON.stringify(edition('2026-11-27')));
    assert.equal(await h.run(['--backup-only']), 0);
    const ids = h.chats[0].body.format.properties.themes.items.enum;
    assert.deepEqual(ids.slice(0, 6), SAMPLE.themes.map((t) => t.id));
    assert.ok(!ids.includes('the-ai-pm-role') && !ids.includes('ai-adoption'), ids.join(','));
    assert.match(h.readLog('product-feed.log'), /product-feed: backup: themes start from editions\/2026-11-27\.json \(6 there\)\n/);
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

  test('options: --help, an unknown option, a bad --date, bad timeout, model and URL settings', async () => {
    const h = setup();
    assert.equal(await h.run(['--help']), 0);
    assert.match(h.stdout(), /^Usage: npm run feed:run -- \[--dry-run\] \[--backup-only\] \[--date YYYY-MM-DD\]\n/);
    assert.match(h.stdout(), /--backup-only +skip Claude: write the edition here with the local Ollama model\n/);
    assert.match(h.stdout(), /Written by the\n\s+backup model today/);
    assert.equal(await h.run(['--fast']), 2);
    assert.match(h.stderr(), /product-feed: Unknown option: --fast\nUsage: npm run feed:run -- \[--dry-run\] \[--backup-only\] \[--date YYYY-MM-DD\]\n/);
    assert.equal(await h.run(['--date', '2026-02-30']), 2);
    assert.match(h.stderr(), /--date needs a day like 2026-11-28 \(got "2026-02-30"\)/);
    assert.equal(await h.run([], { env: { OPENCLAW_WORKSPACE: h.ws, PRODUCT_FEED_TIMEOUT: 'soon' } }), 2);
    assert.match(h.stderr(), /PRODUCT_FEED_TIMEOUT must be a whole number of seconds \(got "soon"\)/);
    assert.equal(await h.run([], { env: { PRODUCT_FEED_BACKUP_TIMEOUT: '0' } }), 2);
    assert.match(h.stderr(), /PRODUCT_FEED_BACKUP_TIMEOUT must be a whole number of seconds \(got "0"\)/);
    assert.equal(await h.run([], { env: { PRODUCT_FEED_BACKUP_MODEL: 'gpt-4' } }), 2);
    assert.match(h.stderr(), /product-feed: PRODUCT_FEED_BACKUP_MODEL must name an Ollama model as ollama\/<name>, like ollama\/qwen2\.5-coder-64k:latest \(got "gpt-4"\): the backup writes through Ollama's own API, not OpenClaw\n/);
    assert.equal(await h.run([], { env: { PRODUCT_FEED_BACKUP_MODEL: 'ollama/' } }), 2);
    assert.equal(await h.run([], { env: { OLLAMA_URL: 'localhost:11434' } }), 2);
    assert.match(h.stderr(), /product-feed: OLLAMA_URL must be an address like http:\/\/127\.0\.0\.1:11434 \(got "localhost:11434"\)\n/);
    assert.equal(h.calls.length, 0);
    assert.equal(h.chats.length, 0);
    assert.deepEqual(parseArgs(['--date=2026-12-01', '--dry-run']), { dryRun: true, backupOnly: false, date: '2026-12-01' });
  });

  test('settings come from the environment with the documented defaults', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-run-home-'));
    tmpDirs.push(home);
    assert.deepEqual(settingsFrom({}, home), {
      model: 'anthropic/claude-sonnet-5-5',
      backupModel: 'ollama/qwen2.5-coder-64k:latest',
      timeout: 1500,
      backupTimeout: 120,
      ollamaUrl: 'http://127.0.0.1:11434',
      bin: 'openclaw',
      workspace: path.join(home, '.openclaw', 'workspace-product-feed'),
    });
    fs.mkdirSync(path.join(home, '.openclaw', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.openclaw', 'bin', 'openclaw'), '');
    assert.equal(settingsFrom({}, home).bin, path.join(home, '.openclaw', 'bin', 'openclaw'));
    const custom = settingsFrom({ PRODUCT_FEED_MODEL: 'anthropic/x', PRODUCT_FEED_BACKUP_MODEL: 'ollama/y', PRODUCT_FEED_TIMEOUT: '600', PRODUCT_FEED_BACKUP_TIMEOUT: '300', OLLAMA_URL: 'http://ollama.local:11434/', OPENCLAW_BIN: '~/bin/oc', OPENCLAW_WORKSPACE: '~/ws' }, home);
    assert.deepEqual(custom, { model: 'anthropic/x', backupModel: 'ollama/y', timeout: 600, backupTimeout: 300, ollamaUrl: 'http://ollama.local:11434', bin: path.join(home, 'bin', 'oc'), workspace: path.join(home, 'ws') });
    assert.throws(() => settingsFrom({ PRODUCT_FEED_BACKUP_MODEL: 'anthropic/claude' }, home), /PRODUCT_FEED_BACKUP_MODEL must name an Ollama model/);
    assert.throws(() => settingsFrom({ OLLAMA_URL: 'ftp://x' }, home), /OLLAMA_URL must be an address like/);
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
