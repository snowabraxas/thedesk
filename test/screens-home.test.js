// scripts/screens-home.js: a test Desk for screenshots, and each of the News desk's friendly states
// (N7) seeded on purpose. Each seeded Desk is loaded the way the server loads it, then judged by the
// page's own editionState, so "the tester shows each state on purpose" rests on the real code.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { REPO_ROOT, breakingPath, lastGoodPath, newsPath } from '../server/config.js';
import { createNewsLoader, torontoDate } from '../server/news.js';
import { checkBreakingFile, validateNews } from '../server/news-schema.js';
import { editionState } from '../app/news-lib.js';

const SCRIPT = path.join(REPO_ROOT, 'scripts', 'screens-home.js');
const tmpDirs = [];
after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

function freshDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-screens-home-'));
  tmpDirs.push(dir);
  return path.join(dir, 'home');
}
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, npm_lifecycle_event: '' } });
const quiet = { error() {}, info() {} };

// Friday 27 November 2026 at 10:00 in Toronto: what screens.js shoots by default.
const DAY = '2026-11-27';
const TEN = new Date('2026-11-27T10:00:00-05:00');

async function served(home) {
  const { news, source } = await createNewsLoader(home, { log: quiet, now: () => TEN.valueOf() }).load();
  return { news, source };
}

describe('scripts/screens-home.js', () => {
  test('each --state seeds the friendly state it names, with an edition that passes the contract', async () => {
    const expected = {
      sample: { state: 'sample', label: 'Today’s top 3', source: 'sample' },
      fresh: { state: 'fresh', label: 'Today’s top 3', source: 'live' },
      late: { state: 'late', label: 'Yesterday’s top 3', source: 'live' },
      stale: { state: 'stale', label: 'Tuesday’s top 3', source: 'live' },
      'stale-week': { state: 'stale', label: 'The 19 November edition', source: 'live' },
      'thin-2': { state: 'fresh', label: 'Today’s top 2', source: 'live' },
      'thin-0': { state: 'fresh', label: 'Today’s edition', source: 'live' },
      unreachable: { state: 'fresh', label: 'Today’s top 3', source: 'live' },
    };
    for (const [name, want] of Object.entries(expected)) {
      const home = freshDir();
      const r = run(home, `--state=${name}`, `--day=${DAY}`);
      assert.equal(r.status, 0, `${name}: ${r.stderr}`);
      const { news, source } = await served(home);
      assert.equal(source, want.source, name);
      if (source === 'live') assert.deepEqual(validateNews(JSON.parse(fs.readFileSync(newsPath(home), 'utf8'))), { ok: true, errors: [] }, name);
      const es = editionState({ news, now: TEN });
      assert.equal(es.state, want.state, name);
      assert.equal(es.label, want.label, name);
      // unreachable is made by screens.js (--news=drops): the server itself answers.
      assert.equal(editionState({ news, fetchFailed: true, now: TEN }).state, 'unreachable', name);
      assert.match(r.stdout, new RegExp(`--news-only --now=${DAY}T10:00:00-05:00${name === 'unreachable' ? ' --news=drops' : '$'}`, 'm'), name);
    }
  });

  test('late before 6:00 is the early state; thin editions carry the note and a shelf', async () => {
    const home = freshDir();
    assert.equal(run(home, '--state=late', `--day=${DAY}`).status, 0);
    const late = await served(home);
    assert.equal(editionState({ ...late, now: new Date('2026-11-27T05:00:00-05:00') }).state, 'early');

    const thin2 = freshDir();
    assert.equal(run(thin2, '--state=thin-2', `--day=${DAY}`).status, 0);
    const two = (await served(thin2)).news;
    assert.equal(two.stories.length, 2);
    assert.equal(two.more.length, 3);
    assert.match(two.note, /\S/);

    const thin0 = freshDir();
    assert.equal(run(thin0, '--state=thin-0', `--day=${DAY}`).status, 0);
    const none = (await served(thin0)).news;
    assert.equal(none.stories.length, 0);
    assert.equal(none.more.length, 4);
    assert.match(none.note, /\S/);
  });

  test("the breaking story is on the day, at 08:30 Toronto; --no-breaking leaves it out (and removes an earlier one)", async () => {
    const home = freshDir();
    assert.equal(run(home, `--day=${DAY}`).status, 0, 'no flags: the sample and a breaking story, as before');
    const b = await checkBreakingFile(breakingPath(home));
    assert.equal(b.ok, true);
    assert.equal(b.breaking.at, '2026-11-27T08:30:00-05:00');
    assert.equal(fs.existsSync(newsPath(home)), false);
    assert.equal(run(home, '--state=late', `--day=${DAY}`, '--no-breaking').status, 0, 'the same folder again');
    assert.equal(fs.existsSync(breakingPath(home)), false);
  });

  test("switching state on the same folder leaves nothing behind that would shadow it", async () => {
    const home = freshDir();
    assert.equal(run(home, '--state=fresh', `--day=${DAY}`).status, 0);
    assert.equal((await served(home)).source, 'live'); // the loader keeps a last-good copy on disk
    assert.equal(fs.existsSync(lastGoodPath(home, 'news')), true);
    assert.equal(run(home, '--state=sample', `--day=${DAY}`).status, 0);
    assert.equal(fs.existsSync(lastGoodPath(home, 'news')), false);
    assert.equal((await served(home)).source, 'sample');
  });

  test('summer time: the breaking story and the shot time use EDT', () => {
    const home = freshDir();
    const r = run(home, '--state=late', '--day=2026-07-01');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /--now=2026-07-01T10:00:00-04:00/);
    assert.match(fs.readFileSync(breakingPath(home), 'utf8'), /"at": "2026-07-01T08:30:00-04:00"/);
  });

  test('refuses a --day more than a day after today in Toronto (the server would refuse its edition), writing nothing', () => {
    const home = freshDir();
    const r = run(home, '--state=late', '--day=2099-01-01');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--day=2099-01-01 is more than a day after today in Toronto \(\d{4}-\d{2}-\d{2}\); the server would refuse an edition dated then/);
    assert.equal(fs.existsSync(home), false);
    const today = torontoDate(Date.now());
    const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const ok = run(freshDir(), `--day=${tomorrow}`);
    assert.equal(ok.status, 0, 'a day ahead is fine');
    assert.match(ok.stdout, new RegExp(`the banner shows only on ${tomorrow} in Toronto, not today \\(${today}\\)`));
    assert.match(run(freshDir(), `--day=${today}`).stdout, new RegExp(`the banner shows only on ${today} in Toronto, today\\)`));
  });

  test('refuses a bad state, a bad day, an unknown option, and a folder it did not make', () => {
    for (const args of [['--state=nope'], ['--day=2026-02-30'], ['--day=tomorrow'], ['--loud']]) {
      const r = run(freshDir(), ...args);
      assert.equal(r.status, 2, args.join(' '));
    }
    const theirs = freshDir();
    fs.mkdirSync(theirs, { recursive: true });
    fs.writeFileSync(path.join(theirs, 'keep.txt'), 'not ours');
    assert.equal(run(theirs, '--state=late').status, 2);
    assert.equal(fs.readFileSync(path.join(theirs, 'keep.txt'), 'utf8'), 'not ours');
  });
});
