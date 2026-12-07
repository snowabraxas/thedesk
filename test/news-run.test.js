// N9: the News desk's morning, end to end (agents/news/run.js): a fake fetch serves the fixture feeds
// (test/helpers/news-code.js) into a temp house; the edition is checked against the contract and
// served by The Desk's own /api/news.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { archivePath, newsSeenPath, newsSourcesStatusPath } from '../agents/news/collect.js';
import { briefLine, formatDuration, parseArgs, recentLinks, run, writeEdition } from '../agents/news/run.js';
import { REPO_ROOT, editionsDir, newsDir, newsPath } from '../server/config.js';
import { createServer } from '../server/index.js';
import { checkNewsFile } from '../server/news-schema.js';
import { FIXTURE_SOURCES, LINKS, NOW, TODAY, articlePage, fakeFetch, fixtureFeeds, now, removeTempHomes, rss, tempHome } from './helpers/news-code.js';

after(removeTempHomes);

const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const archiveLines = (home) => fs.readFileSync(archivePath(home, TODAY), 'utf8').trim().split('\n');

/** Runs the morning into a house: returns the exit code and what it printed. */
async function morning(home, { args = ['--no-link-check'], routes = fixtureFeeds(), sourcesPath = FIXTURE_SOURCES, isPidAlive, clock = now } = {}) {
  const out = [];
  const err = [];
  const { fetchImpl, calls } = fakeFetch(routes);
  const code = await run({ args: ['--desk-home', home, ...args], now: clock, fetchImpl, sourcesPath, stdout: (t) => out.push(t), stderr: (t) => err.push(t), ...(isPidAlive ? { isPidAlive } : {}) });
  return { code, out: out.join(''), err: err.join(''), calls };
}

/** An edition from yesterday that showed Nvidia's Kyber Galaxy story (so it is a repeat today). */
function writeYesterday(home) {
  const dir = editionsDir(home, 'news');
  fs.mkdirSync(dir, { recursive: true });
  const old = {
    desk: 'news', edition: '2026-11-30', note: 'Yesterday.',
    stories: [{ id: 'nold000001', rank: 1, headline: 'Nvidia Kyber Galaxy rack explained', date: '2026-11-30', region: 'us', kind: 'launch', sources: [{ name: 'Ars Technica', url: LINKS.kyberPaper }, { name: 'Somewhere', url: 'https://somewhere.example/kyber' }] }],
    more: [],
  };
  fs.writeFileSync(path.join(dir, '2026-11-30.json'), JSON.stringify(old));
  // An edition from 9 days ago no longer counts.
  fs.writeFileSync(path.join(dir, '2026-11-22.json'), JSON.stringify({ ...old, edition: '2026-11-22', stories: [{ ...old.stories[0], sources: [{ name: 'TechCrunch', url: LINKS.texasWire }, { name: 'X', url: 'https://x.example/y' }] }] }));
}

function get(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath, headers: { host: `localhost:${port}` } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: JSON.parse(text) }));
    }).on('error', reject);
  });
}

describe('the morning, end to end', () => {
  test('writes a valid edition with its copy and Wila\'s line; ids are stable on a second run; repeats are dropped; the archive holds first sightings only; /api/news serves it live', async () => {
    const home = tempHome();
    writeYesterday(home);
    const first = await morning(home);
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /^news: finished ok in 0m 0s: 4 stories \(3 top\) from 9 of 9 sources; editions\/2026-12-01\.json, brief\.txt, news\.json written\n$/);

    // The edition passes the contract, and its copy is byte for byte the same.
    const check = await checkNewsFile(newsPath(home), { today: TODAY });
    assert.deepEqual(check.errors, []);
    const edition = check.news;
    const copy = path.join(editionsDir(home, 'news'), `${TODAY}.json`);
    assert.ok(fs.readFileSync(copy).equals(fs.readFileSync(newsPath(home))));
    assert.equal(edition.desk, 'news');
    assert.equal(edition.edition, TODAY);
    assert.equal(edition.note, 'Picked by code from 9 of 9 sources today: headlines and links only for now. Summaries and analysis come once the News agent is set up.');

    // The stories: GPT-6 first (the lab, the wire, the paper), then Moonshot (China), Texas and Olmo 4. Kyber is yesterday's.
    const all = [...edition.stories, ...edition.more];
    assert.deepEqual(all.map((s) => [s.rank, s.headline, s.region, s.kind]), [
      [1, 'Introducing GPT-6', 'us', 'launch'],
      [2, 'Moonshot AI raises $1.2 billion as Kimi K3.1 tops charts', 'china', 'deal'],
      [3, 'Texas lifts its data center construction freeze', 'us', 'event'],
      [4, 'Ai2 releases Olmo 4 open model family', 'global', 'launch'],
    ]);
    assert.deepEqual(all[1].sources, [{ name: 'TechNode', url: LINKS.moonshotWire }, { name: 'TechCrunch', url: LINKS.moonshotTc }], 'the count-only rewrite is never shown');
    assert.deepEqual(edition.stories[0].sources, [
      { name: 'OpenAI', url: LINKS.gpt6Lab },
      { name: 'TechCrunch', url: LINKS.gpt6Wire },
      { name: 'Ars Technica', url: LINKS.gpt6Paper },
    ], 'the metered magazine and the aggregator are never shown');
    assert.ok(!all.some((s) => /Kyber/.test(s.headline)), 'a repeat of yesterday is dropped');
    for (const s of all) {
      assert.match(s.id, /^n[0-9a-f]{10}$/);
      assert.equal('summary' in s || 'why' in s || 'skeptic' in s, false);
    }
    assert.equal(fs.readFileSync(path.join(newsDir(home), 'brief.txt'), 'utf8'), 'Today\'s news leads with: "Introducing GPT-6"\n');

    // The archive and the status file.
    const archived = archiveLines(home);
    assert.equal(new Set(archived.map((l) => JSON.parse(l).url)).size, archived.length);
    const status = json(newsSourcesStatusPath(home));
    assert.equal(Object.keys(status.sources).length, 11);
    assert.equal(status.sources['Lab page'].skipped, 'kind page not yet supported');
    assert.ok(fs.existsSync(newsSeenPath(home)));

    // The logs, in Product Feed's format.
    const runs = fs.readFileSync(path.join(home, 'logs', 'agent-runs.log'), 'utf8').trim().split('\n');
    assert.deepEqual(runs.map((l) => l.replace(/ in 0m 0s/, '')), [
      '2026-12-01T06:00:00-05:00 news: started (no link check)',
      '2026-12-01T06:00:00-05:00 news: finished ok: 4 stories (3 top) from 9 of 9 sources; editions/2026-12-01.json, brief.txt, news.json written',
    ]);
    const detail = fs.readFileSync(path.join(home, 'logs', 'news.log'), 'utf8');
    assert.match(detail, /news: news collect: \d+ items kept from 9 of 9 sources/);
    assert.match(detail, /news: #1 \d+\.\d{3} us\/launch Introducing GPT-6 \[OpenAI, TechCrunch, Ars Technica\]/);
    const work = json(path.join(newsDir(home), 'work', 'last-edit.json'));
    assert.equal(work.picked.length, 4);
    assert.ok(work.groups.some((g) => g.rank === null && g.items.some((i) => i.url === LINKS.kyberPaper)), 'the repeat is in the work record, unranked');
    for (const p of work.picked) assert.equal(work.groups.find((g) => g.lead === p.lead)?.rank, p.rank, `${p.headline} is ranked in the groups`);
    assert.ok(work.groups.find((g) => g.rank === 2).items.some((i) => i.label === 'Pandaily' && i.countOnly === true), 'the count-only item is marked');

    // A second run the same morning: the same edition, the same ids, and nothing new in the archive.
    const bytes = fs.readFileSync(newsPath(home));
    const second = await morning(home);
    assert.equal(second.code, 0, second.err);
    assert.ok(fs.readFileSync(newsPath(home)).equals(bytes), 'the same edition, byte for byte');
    assert.deepEqual(archiveLines(home), archived, 'first sightings only');
    assert.match(fs.readFileSync(path.join(home, 'logs', 'news.log'), 'utf8'), /, 0 new in the archive/);

    // The Desk serves it as live.
    const server = createServer({ deskHome: home, log: { error() {}, info() {} }, now: () => NOW.getTime() });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const res = await get(server.address().port, '/api/news');
      assert.equal(res.status, 200);
      assert.equal(res.headers['x-desk-news-source'], 'live');
      assert.deepEqual(res.json, edition);
    } finally {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
  });

  test('with the link check: a failing link is dropped and the stories re-picked; only checked links show', async () => {
    const home = tempHome();
    const routes = fixtureFeeds();
    const pages = [LINKS.gpt6Lab, LINKS.gpt6Wire, LINKS.texasWire, LINKS.kyberWire, LINKS.kyberPaper, LINKS.moonshotWire, LINKS.moonshotTc, LINKS.moonshotRewrite, LINKS.olmoPaper];
    for (const url of pages) routes[url] = articlePage();
    routes[LINKS.gpt6Paper] = { body: '', status: 301, headers: { location: 'http://paper.example/plain' } }; // an http hop
    routes[LINKS.texasPaper] = { body: 'Forbidden', status: 403 };
    routes[LINKS.olmoLetter] = articlePage({ chars: 3000, notFree: true }); // a paid post after all
    const r = await morning(home, { args: [], routes });
    assert.equal(r.code, 0, r.err);
    const edition = json(newsPath(home));
    const all = [...edition.stories, ...edition.more];
    // GPT-6 lost the paper (an http hop), so Moonshot (two outlets plus the count-only rewrite) leads it.
    assert.deepEqual(all.map((s) => s.headline), ['Moonshot AI raises $1.2 billion as Kimi K3.1 tops charts', 'Introducing GPT-6', 'Nvidia unveils Kyber Galaxy rack for AI factories']);
    assert.deepEqual(all[1].sources.map((s) => s.url), [LINKS.gpt6Lab, LINKS.gpt6Wire]);
    assert.match(edition.note, /^Picked by code/);
    assert.match(r.err, /link check: dropped Ars Technica https:\/\/paper\.example\/ai\/2026\/12\/openai-gpt-6-arrives\/ \(redirect to a non-https address\)/);
    assert.match(r.err, /link check: dropped Ars Technica https:\/\/paper\.example\/ai\/2026\/11\/texas-ends-freeze\/ \(403\)/);
    assert.match(r.err, /link check: dropped Interconnects https:\/\/letter\.example\/p\/olmo-4 \(the page says it is not free/);
    assert.match(r.err, /link check: opened \d+ links, 3 failed/);
    assert.ok(!r.calls.some((c) => c.url.startsWith('http:')), 'the http hop is never fetched');
    assert.ok(!r.calls.some((c) => c.url === LINKS.moonshotRewrite), 'a count-only link is never shown, so never opened');
  });

  test('the work record ranks a picked story even when the link that started its group failed (its lead moved on)', async () => {
    const home = tempHome();
    const routes = fixtureFeeds();
    for (const url of Object.values(LINKS)) routes[url] = articlePage({ chars: 3000 });
    routes[LINKS.gpt6Lab] = { body: 'Gone', status: 410 };
    const r = await morning(home, { args: [], routes });
    assert.equal(r.code, 0, r.err);
    const edition = json(newsPath(home));
    const story = edition.stories.find((x) => /GPT-6/.test(x.headline));
    assert.equal(story.headline, 'OpenAI launches GPT-6, its most capable model yet', 'the earliest standing item leads');
    const work = json(path.join(newsDir(home), 'work', 'last-edit.json'));
    const gpt6 = work.groups.find((g) => g.items.some((i) => i.url === LINKS.gpt6Lab));
    assert.equal(gpt6.rank, story.rank, 'not null');
    assert.equal(gpt6.lead, LINKS.gpt6Wire);
    assert.equal(gpt6.items[0].url, LINKS.gpt6Lab, 'the group still starts with the lab\'s post');
  });

  test('a quiet day (nothing qualified): exit 0 with the reason in the last line, and the old edition stays untouched', async () => {
    const home = tempHome();
    const routes = fixtureFeeds();
    for (const key of Object.keys(routes)) if (!key.startsWith('https://wire.example')) delete routes[key];
    fs.mkdirSync(newsDir(home), { recursive: true });
    fs.writeFileSync(newsPath(home), '{"old": true}');
    const r = await morning(home, { routes });
    assert.equal(r.code, 0, 'a quiet day is not an error in the scheduler\'s history');
    assert.match(r.out, /^news: finished ok in 0m 0s: a quiet day, nothing qualified \(no story had two independent free sources\), so the last edition stays \(\d+ items from 2 of 9 sources\)\n$/);
    assert.equal(fs.readFileSync(newsPath(home), 'utf8'), '{"old": true}');
    assert.equal(fs.existsSync(path.join(editionsDir(home, 'news'), `${TODAY}.json`)), false);
    assert.equal(fs.existsSync(path.join(newsDir(home), 'brief.txt')), false);
  });

  test('fewer than 3 stories: written, with a note that says so plainly', async () => {
    const home = tempHome();
    const routes = fixtureFeeds();
    delete routes['https://china-rewrites.example/feed/'];
    delete routes['https://china-wire.example/feed/'];
    delete routes['https://letter.example/feed'];
    routes['https://paper.example/ai/feed/'] = rss([]);
    const r = await morning(home, { routes });
    assert.equal(r.code, 0, r.err);
    const edition = json(newsPath(home));
    assert.deepEqual(edition.stories.map((s) => s.headline), ['Introducing GPT-6', 'Nvidia unveils Kyber Galaxy rack for AI factories']);
    assert.match(edition.note, /^Only 2 stories had two independent free sources today\. Picked by code from 6 of 9 sources/);
  });

  test('failures: no source answered, or a bad source list, exit 1 and write nothing', async () => {
    const home = tempHome();
    const none = await morning(home, { routes: {} });
    assert.equal(none.code, 1);
    assert.match(none.out, /^news: failed in 0m 0s: no source answered \(9 tried\)\n$/);
    assert.equal(fs.existsSync(newsPath(home)), false);

    const bad = path.join(home, 'bad-sources.json');
    fs.writeFileSync(bad, JSON.stringify({ sources: [{ name: 'X', url: 'http://x.example/feed' }] }));
    const r = await morning(home, { sourcesPath: bad });
    assert.equal(r.code, 1);
    assert.match(r.out, /^news: failed in 0m 0s: .*bad-sources\.json: \d+ problems: sources\[0\] "X": label must be text you can see/);
  });

  test('the lock: a live run makes a second exit 3; a stale lock is removed', async () => {
    const home = tempHome();
    const lock = path.join(newsDir(home), 'work', 'run.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, JSON.stringify({ pid: 4242, startedAt: '2026-12-01T05:50:00-05:00' }));
    const busy = await morning(home, { isPidAlive: () => true });
    assert.equal(busy.code, 3);
    assert.match(busy.out, /a run is already going \(pid 4242, since 2026-12-01T05:50:00-05:00\)/);
    assert.ok(fs.existsSync(lock), 'someone else\'s lock is left alone');
    const stale = await morning(home, { isPidAlive: () => false });
    assert.equal(stale.code, 0, stale.err);
    assert.match(stale.err, /removing a stale lock \(pid 4242/);
    assert.equal(fs.existsSync(lock), false, 'its own lock is gone when it ends');
  });

  test('the lock is created exclusively: it never writes through something already at the lock\'s path', async () => {
    const home = tempHome();
    const lock = path.join(newsDir(home), 'work', 'run.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    const elsewhere = path.join(home, 'elsewhere.txt');
    fs.symlinkSync(elsewhere, lock); // a dangling link: existsSync says no lock, an ordinary write would follow it
    const r = await morning(home);
    assert.equal(r.code, 0, r.err);
    assert.equal(fs.existsSync(elsewhere), false, 'nothing written where the link points');
    assert.match(r.err, /removing an unreadable lock/);
  });

  test('an unreadable lock: a fresh one may be another run writing it (exit 3); an old one is removed', async () => {
    const home = tempHome();
    const lock = path.join(newsDir(home), 'work', 'run.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, '');
    const fresh = await morning(home, { isPidAlive: () => false });
    assert.equal(fresh.code, 3);
    assert.match(fresh.out, /a run is already going/);
    assert.ok(fs.existsSync(lock));
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    const later = await morning(home, { isPidAlive: () => false });
    assert.equal(later.code, 0, later.err);
    assert.match(later.err, /removing an unreadable lock/);
  });

  test('--dry-run prints the edition and its sources and writes nothing to the house', async () => {
    const home = tempHome();
    writeYesterday(home);
    const before = fs.readdirSync(home, { recursive: true }).sort();
    const r = await morning(home, { args: ['--dry-run', '--no-link-check'] });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(fs.readdirSync(home, { recursive: true }).sort(), before, 'nothing written');
    assert.match(r.out, /"headline": "Introducing GPT-6"/);
    assert.match(r.out, /#1 Introducing GPT-6 \(us, launch\)\n {4}OpenAI: https:\/\/lab\.example\/index\/introducing-gpt-6\n/);
    assert.ok(!/Kyber/.test(r.out), 'it still reads the house\'s editions for repeats');
    assert.match(r.out, /news: dry run finished in 0m 0s: 4 stories, valid; nothing written\n$/);
    const temp = /this run writes to (\S+)\)/.exec(r.err)?.[1];
    assert.ok(temp && !fs.existsSync(temp), 'its temp folder is removed');
  });
});

describe('the pieces of the run', () => {
  test('parseArgs', () => {
    assert.deepEqual(parseArgs([]), { deskHome: null, dryRun: false, linkCheck: true });
    assert.deepEqual(parseArgs(['--desk-home', '/h', '--dry-run', '--no-link-check']), { deskHome: '/h', dryRun: true, linkCheck: false });
    assert.deepEqual(parseArgs(['--desk-home=/h']), { deskHome: '/h', dryRun: false, linkCheck: true });
    assert.deepEqual(parseArgs(['--help']), { help: true });
    assert.match(parseArgs(['--desk-home']).error, /--desk-home needs a folder/);
    assert.match(parseArgs(['--fast']).error, /Unknown option: --fast/);
  });

  test('--help prints the usage; an unknown option exits 1', async () => {
    const out = [];
    assert.equal(await run({ args: ['--help'], stdout: (t) => out.push(t) }), 0);
    assert.match(out.join(''), /^Usage: npm run news:run -- \[--desk-home <dir>\] \[--dry-run\] \[--no-link-check\]/);
    assert.match(out.join(''), /Exit codes: 0 ok \(written, or a quiet day: nothing qualified, the last edition stays\), 1 failed,\s+3 a run is already going\./);
    const err = [];
    assert.equal(await run({ args: ['--fast'], stderr: (t) => err.push(t) }), 1);
    assert.match(err.join(''), /^news: Unknown option: --fast\n/);
  });

  test('recentLinks: the 7 days before today, not today\'s own copy, damaged files skipped', async () => {
    const home = tempHome();
    const dir = editionsDir(home, 'news');
    fs.mkdirSync(dir, { recursive: true });
    const ed = (date, url) => JSON.stringify({ desk: 'news', edition: date, stories: [{ sources: [{ name: 'A', url }] }] });
    fs.writeFileSync(path.join(dir, '2026-12-01.json'), ed('2026-12-01', 'https://a.example/today'));
    fs.writeFileSync(path.join(dir, '2026-11-30.json'), ed('2026-11-30', 'https://a.example/yesterday?utm_source=x'));
    fs.writeFileSync(path.join(dir, '2026-11-24.json'), ed('2026-11-24', 'https://a.example/a-week-ago'));
    fs.writeFileSync(path.join(dir, '2026-11-23.json'), ed('2026-11-23', 'https://a.example/too-old'));
    fs.writeFileSync(path.join(dir, '2026-11-29.json'), '{ broken');
    fs.writeFileSync(path.join(dir, 'notes.json'), ed('2026-11-30', 'https://a.example/odd-name'));
    assert.deepEqual([...(await recentLinks(home, TODAY))].sort(), ['https://a.example/a-week-ago', 'https://a.example/yesterday']);
    assert.equal((await recentLinks(tempHome(), TODAY)).size, 0, 'no editions yet');
  });

  test('writeEdition refuses an edition that fails the contract and writes nothing', async () => {
    const home = tempHome();
    const r = await writeEdition(home, { desk: 'news', edition: TODAY, stories: [] }, { today: TODAY });
    assert.equal(r.ok, false);
    assert.match(r.reason, /^the edition doesn't pass the contract: note: must say why there are fewer than 3 stories/);
    assert.equal(fs.existsSync(newsPath(home)), false);
  });

  const GOOD = {
    desk: 'news', edition: TODAY, note: 'Only 1 story.',
    stories: [{ id: 'nabcdef0123', rank: 1, headline: 'A headline', date: TODAY, region: 'us', kind: 'event', sources: [{ name: 'A', url: 'https://a.example/1' }, { name: 'B', url: 'https://b.example/1' }] }],
    more: [],
  };

  test('writeEdition writes the editions/ copy, then brief.txt, then news.json (the file The Desk shows) last', async () => {
    const home = tempHome();
    const order = [];
    const r = await writeEdition(home, GOOD, { today: TODAY, write: async (file, data) => { order.push(path.relative(newsDir(home), file)); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); } });
    assert.deepEqual(r, { ok: true, written: [`editions/${TODAY}.json`, 'brief.txt', 'news.json'] });
    assert.deepEqual(order, [path.join('editions', `${TODAY}.json`), 'brief.txt', 'news.json']);
  });

  test('a failed write names exactly the files already written', async () => {
    const failOn = (name) => async (file, data) => {
      if (path.basename(file) === name) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
    };
    const home = tempHome();
    const last = await writeEdition(home, GOOD, { today: TODAY, write: failOn('news.json') });
    assert.deepEqual(last, { ok: false, written: [`editions/${TODAY}.json`, 'brief.txt'], reason: `writing news.json failed (ENOSPC); written: editions/${TODAY}.json, brief.txt` });
    assert.equal(fs.existsSync(newsPath(home)), false, 'The Desk keeps showing the last edition');
    const first = await writeEdition(tempHome(), GOOD, { today: TODAY, write: failOn(`${TODAY}.json`) });
    assert.equal(first.reason, `writing editions/${TODAY}.json failed (ENOSPC); nothing was written`);
  });

  test('briefLine and formatDuration', () => {
    assert.equal(briefLine({ stories: [{ headline: 'Introducing GPT-6' }] }), 'Today\'s news leads with: "Introducing GPT-6"');
    assert.equal(briefLine({ stories: [{ headline: 'Is GPT-6 here?' }] }), 'Today\'s news leads with: "Is GPT-6 here?"');
    assert.equal(formatDuration(72_400), '1m 12s');
  });
});

describe('the docs say who writes what', () => {
  const read = (...parts) => fs.readFileSync(path.join(REPO_ROOT, ...parts), 'utf8');
  test('the News agent\'s brief opens by saying code writes news.json, editions/ and brief.txt, and the agent must not', () => {
    const first = read('agents', 'news', 'AGENTS.md').split('\n')[0];
    assert.match(first, /code writes the edition/);
    assert.match(first, /npm run news:run/);
    assert.match(first, /news\.json.*editions\/YYYY-MM-DD\.json.*brief\.txt/);
    assert.match(first, /Never write or edit those three files/);
    assert.match(first, /analysis\.json/);
  });

  test('the setup note has the 5:30 job, created with Snow\'s OK, its id, how it was made, and every exit code', () => {
    const note = read('docs', 'notes', 'news-setup.md');
    const heading = note.split('\n').find((line) => /^#+ .*5:30 job/.test(line)) ?? assert.fail('no heading for the 5:30 job');
    assert.match(heading, /\bcreated\b/i);
    assert.match(heading, /Snow['’]s OK/);
    assert.doesNotMatch(heading, /not created|proposed/i);
    assert.ok(note.includes('3c37c03c-34b9-47e5-88ca-7c290153c33b'), 'the job id');
    assert.ok(note.includes(`--cron '30 5 * * *' --tz America/Toronto --exact`));
    assert.ok(note.includes(`--command-argv '["/opt/homebrew/bin/node","/Users/snow/the-desk-live/agents/news/run.js"]'`));
    assert.ok(note.includes('--command-cwd /Users/snow/the-desk-live'));
    assert.ok(note.includes('--timeout-seconds 900 --no-deliver'));
    for (const code of ['| 0 | Written', '| 0 | A quiet day', '| 1 | Failed', '| 3 | Another run']) assert.ok(note.includes(code), code);
    for (const limit of ['Grouping misses paraphrases', 'tuned on one day', 'No category filters for Stratechery', 'DNS-to-LAN gap', 'old lock pattern']) assert.ok(note.includes(limit), limit);
  });
});
