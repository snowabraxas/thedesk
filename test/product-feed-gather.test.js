// The gather script (agents/product-feed/gather.js) with a fake fetch, in a temp DESK_HOME each time.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { REPO_ROOT, SAMPLE_FEED_PATH, editionsDir, feedPath, productFeedDir } from '../server/config.js';
import { MAX_CANDIDATES, USER_AGENT, candidatesPath, fetchText, gather, seenPath, sourcesStatusPath } from '../agents/product-feed/gather.js';
import { SourcesError } from '../agents/product-feed/sources-yaml.js';
import { cutAtLastItem, parseFeed } from '../agents/product-feed/feed-parser.js';

const NOW = new Date('2026-11-28T06:00:00-05:00');
const now = () => NOW;
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600 * 1000).toUTCString();
const SAMPLE = JSON.parse(fs.readFileSync(SAMPLE_FEED_PATH, 'utf8'));

const tmpDirs = [];
after(() => tmpDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function deskHome(sourcesYaml) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-gather-'));
  tmpDirs.push(home);
  const dir = productFeedDir(home);
  fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
  if (sourcesYaml !== undefined) fs.writeFileSync(path.join(dir, 'sources.yaml'), sourcesYaml);
  const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    home,
    dir,
    candidates: () => json(candidatesPath(home)),
    seen: () => json(seenPath(home)),
    status: () => json(sourcesStatusPath(home)),
    writeFeed(value) {
      fs.writeFileSync(feedPath(home), JSON.stringify(value));
    },
    writeEdition(name, value) {
      const editions = editionsDir(home, 'product-feed');
      fs.mkdirSync(editions, { recursive: true });
      fs.writeFileSync(path.join(editions, name), typeof value === 'string' ? value : JSON.stringify(value));
    },
  };
}

const sources = (...list) => `sources:\n${list.map((s) => `  - { name: "${s.name}", url: "${s.url}", type: ${s.type || 'feed'} }`).join('\n')}\n`;

const rss = (items) =>
  `<rss><channel><title>T</title>${items
    .map((i) => `<item><title>${i.title || 'Item'}</title><link>${i.url}</link>${i.date ? `<pubDate>${i.date}</pubDate>` : ''}${i.desc ? `<description>${i.desc}</description>` : ''}${i.audio ? '<enclosure type="audio/mpeg" url="https://x.example/a.mp3"/><itunes:duration>1800</itunes:duration>' : ''}</item>`)
    .join('')}</channel></rss>`;

/** A fetch that answers from a table of url -> body | { body, status, headers } | function(url, opts). */
function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    const r = routes[url];
    if (r === undefined) return new Response('not here', { status: 404 });
    if (typeof r === 'function') return r(url, opts);
    if (typeof r === 'string') return new Response(r);
    return new Response(r.body, { status: r.status ?? 200, headers: r.headers });
  };
  return { fetchImpl, calls };
}

const edition = (date, urlsList) => ({ ...structuredClone(SAMPLE), edition: date, articles: urlsList.map((url, i) => ({ ...SAMPLE.articles[0], id: `a${i + 1}`, url })) });

describe('gather', () => {
  test('keeps items inside the window, undated ones once, drops refused links, marks everything seen', async () => {
    const h = deskHome(sources({ name: 'Feed A', url: 'https://a.example/feed' }));
    const { fetchImpl } = fakeFetch({
      'https://a.example/feed': rss([
        { title: 'Fresh', url: 'https://a.example/p/fresh', date: hoursAgo(10), desc: 'Hi' },
        { title: 'Stale', url: 'https://a.example/p/stale', date: hoursAgo(80) },
        { title: 'Undated', url: 'https://a.example/p/undated' },
        { title: 'Plain http', url: 'http://a.example/p/http', date: hoursAgo(1) },
        { title: 'With user', url: 'https://u:p@a.example/p/user', date: hoursAgo(1) },
        { title: 'Tracked', url: 'https://a.example/p/fresh?utm_source=x', date: hoursAgo(2) },
        { title: 'Episode', url: 'https://a.example/p/ep', date: hoursAgo(3), audio: true },
      ]),
    });
    const logs = [];
    const first = await gather({ deskHome: h.home, now, fetchImpl, log: (l) => logs.push(l) });
    assert.deepEqual(first.candidates.map((c) => [c.id, c.url]), [
      ['c01', 'https://a.example/p/ep'],
      ['c02', 'https://a.example/p/fresh'],
      ['c03', 'https://a.example/p/undated'],
    ]);
    assert.deepEqual(first.candidates[1], { id: 'c02', source: 'Feed A', title: 'Fresh', url: 'https://a.example/p/fresh', date: '2026-11-27', author: '', excerpt: 'Hi', kind: 'post' });
    assert.equal(first.candidates[0].minutes, 30);
    assert.equal('minutes' in first.candidates[1], false);
    assert.equal(first.summary, 'product-feed gather: 3 new from 1 of 1 sources');
    assert.deepEqual(first.sources, [{ name: 'Feed A', url: 'https://a.example/feed', type: 'feed', ok: true, items: 7, new: 4 }]);

    const file = h.candidates();
    assert.equal(file.desk, 'product-feed');
    assert.equal(file.date, '2026-11-28');
    assert.equal(file.gatheredAt, '2026-11-28T06:00:00-05:00');
    assert.equal(file.windowHours, 72);
    assert.deepEqual(file.candidates, first.candidates);
    assert.deepEqual(Object.keys(h.seen()).sort(), ['https://a.example/p/ep', 'https://a.example/p/fresh', 'https://a.example/p/stale', 'https://a.example/p/undated']);
    assert.equal(h.seen()['https://a.example/p/fresh'], '2026-11-28T06:00:00-05:00');

    // The next morning: the undated item was seen, the dated ones are still inside the window.
    const second = await gather({ deskHome: h.home, now, fetchImpl });
    assert.deepEqual(second.candidates.map((c) => c.url), ['https://a.example/p/ep', 'https://a.example/p/fresh']);
  });

  test('what feed.json and the last 14 days of editions carried is not sent again', async () => {
    const h = deskHome(sources({ name: 'Feed A', url: 'https://a.example/feed' }));
    h.writeFeed(edition('2026-11-27', ['https://a.example/p/in-feed']));
    h.writeEdition('2026-11-20.json', edition('2026-11-20', ['https://a.example/p/recent-edition?utm_campaign=x']));
    h.writeEdition('2026-11-13.json', edition('2026-11-13', ['https://a.example/p/old-edition']));
    h.writeEdition('2026-11-25.json', '{ broken');
    h.writeEdition('latest.json', edition('2026-11-27', ['https://a.example/p/odd-name']));
    const { fetchImpl } = fakeFetch({
      'https://a.example/feed': rss(['in-feed', 'recent-edition', 'old-edition', 'odd-name', 'new'].map((slug) => ({ url: `https://a.example/p/${slug}`, date: hoursAgo(5) }))),
    });
    const { candidates } = await gather({ deskHome: h.home, now, fetchImpl });
    assert.deepEqual(candidates.map((c) => c.url), ['https://a.example/p/old-edition', 'https://a.example/p/odd-name', 'https://a.example/p/new']);
  });

  test('a site: the first run seeds seen.json and yields nothing; a new link next time is a candidate', async () => {
    const h = deskHome(sources({ name: 'Site B', url: 'https://b.example/blog', type: 'site' }));
    const routes = { 'https://b.example/blog': '<a href="/blog/the-first-long-article">First</a><a href="/blog/the-second-long-article">Second</a>' };
    const { fetchImpl } = fakeFetch(routes);
    const logs = [];
    const first = await gather({ deskHome: h.home, now, fetchImpl, log: (l) => logs.push(l) });
    assert.deepEqual(first.candidates, []);
    assert.deepEqual(first.sources[0], { name: 'Site B', url: 'https://b.example/blog', type: 'site', ok: true, items: 2, new: 0, firstRun: true });
    assert.ok(logs.some((l) => /Site B: first look at the page; remembered 2 links/.test(l)));
    assert.equal(first.summary, 'product-feed gather: 0 new from 1 of 1 sources');

    routes['https://b.example/blog'] += '<a href="/blog/a-brand-new-article">Brand new</a>';
    const second = await gather({ deskHome: h.home, now, fetchImpl });
    assert.deepEqual(second.candidates, [{ id: 'c01', source: 'Site B', title: 'Brand new', url: 'https://b.example/blog/a-brand-new-article', date: '', author: '', excerpt: '', kind: 'post' }]);
    assert.equal(second.sources[0].new, 1);
    assert.equal('firstRun' in second.sources[0], false);
  });

  test('a site that advertises a feed is read through the feed, and feedUrl is recorded', async () => {
    const h = deskHome(sources({ name: 'Site C', url: 'https://c.example', type: 'site' }));
    const { fetchImpl, calls } = fakeFetch({
      'https://c.example': '<link rel="alternate" type="application/rss+xml" href="/feed/"><a href="/the-page-link-article">Page</a>',
      'https://c.example/feed/': rss([{ title: 'From the feed', url: 'https://c.example/from-the-feed', date: hoursAgo(1) }]),
    });
    const { candidates, sources: statuses } = await gather({ deskHome: h.home, now, fetchImpl });
    assert.deepEqual(candidates.map((c) => c.url), ['https://c.example/from-the-feed']);
    assert.deepEqual(statuses[0], { name: 'Site C', url: 'https://c.example', type: 'site', ok: true, items: 1, new: 1, feedUrl: 'https://c.example/feed/' });
    assert.deepEqual(calls.map((c) => c.url), ['https://c.example', 'https://c.example/feed/']);
    assert.equal(calls[0].opts.headers['User-Agent'], USER_AGENT);
    assert.equal(calls[0].opts.redirect, 'manual', 'redirects are followed by hand, so every hop is checked');
  });

  test('a failed source (a status, a timeout, a refused body) never stops the others, and the summary names it', async () => {
    const h = deskHome(sources({ name: 'Age of Product', url: 'https://age.example', type: 'site' }, { name: 'Slow', url: 'https://slow.example/feed' }, { name: 'Huge', url: 'https://huge.example/feed' }, { name: 'Fine', url: 'https://fine.example/feed' }));
    const { fetchImpl } = fakeFetch({
      'https://age.example': { body: 'forbidden', status: 403 },
      'https://slow.example/feed': (url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
      'https://huge.example/feed': { body: 'x', headers: { 'content-length': String(5 * 1024 * 1024) } },
      'https://fine.example/feed': rss([{ url: 'https://fine.example/p/one-fine-post', date: hoursAgo(1) }]),
    });
    const logs = [];
    const { candidates, sources: statuses, summary } = await gather({ deskHome: h.home, now, fetchImpl, timeoutMs: 30, log: (l) => logs.push(l) });
    assert.deepEqual(candidates.map((c) => c.url), ['https://fine.example/p/one-fine-post']);
    assert.equal(summary, 'product-feed gather: 1 new from 1 of 4 sources; failed: Age of Product (403), Slow (timed out after 0 s), Huge (too big (over 4 MB))');
    assert.deepEqual(statuses.map((s) => [s.ok, s.error]), [[false, '403'], [false, 'timed out after 0 s'], [false, 'too big (over 4 MB)'], [true, undefined]]);
    assert.ok(logs.includes('Age of Product: 403'));
  });

  test('at most 60 candidates: dated newest first, then undated in reading-list order; one per page across sources', async () => {
    const h = deskHome(sources({ name: 'First', url: 'https://a.example/feed' }, { name: 'Second', url: 'https://b.example/feed' }));
    const dated = Array.from({ length: 40 }, (_, i) => ({ title: `A${i}`, url: `https://a.example/p/dated-${i}`, date: hoursAgo(i + 1) }));
    const { fetchImpl } = fakeFetch({
      'https://a.example/feed': rss([...dated, { title: 'A undated', url: 'https://a.example/p/undated-a' }, { title: 'Shared', url: 'https://shared.example/p/same-page' }]),
      'https://b.example/feed': rss([
        { title: 'B newest', url: 'https://b.example/p/newest', date: hoursAgo(0.5) },
        { title: 'B undated', url: 'https://b.example/p/undated-b' },
        { title: 'Shared again', url: 'https://shared.example/p/same-page#x' },
        ...Array.from({ length: 30 }, (_, i) => ({ title: `B${i}`, url: `https://b.example/p/dated-${i}`, date: hoursAgo(50 + i / 10) })),
      ]),
    });
    const { candidates } = await gather({ deskHome: h.home, now, fetchImpl });
    assert.equal(candidates.length, MAX_CANDIDATES);
    assert.equal(candidates[0].title, 'B newest');
    assert.equal(candidates[1].title, 'A0');
    assert.deepEqual(candidates.map((c) => c.id).slice(0, 3), ['c01', 'c02', 'c03']);
    assert.equal(candidates.at(-1).id, 'c60');
    const dates = candidates.filter((c) => c.date).map((c) => c.date);
    assert.deepEqual(dates, [...dates].sort().reverse());
    // 71 dated items beat the undated ones to the 60 places; the undated and the shared page are seen once each.
    assert.equal(candidates.filter((c) => !c.date).length, 0);
    assert.equal(candidates.filter((c) => c.url.startsWith('https://shared.example')).length, 0);
    assert.equal(Object.keys(h.seen()).filter((k) => k.startsWith('https://shared.example')).length, 1);
  });

  test('undated candidates come after the dated ones, in reading-list order', async () => {
    const h = deskHome(sources({ name: 'First', url: 'https://a.example/feed' }, { name: 'Second', url: 'https://b.example/feed' }));
    const { fetchImpl } = fakeFetch({
      'https://a.example/feed': rss([{ title: 'A undated', url: 'https://a.example/p/undated-a' }, { title: 'A dated', url: 'https://a.example/p/dated-a', date: hoursAgo(20) }]),
      'https://b.example/feed': rss([{ title: 'B undated', url: 'https://b.example/p/undated-b' }, { title: 'B dated', url: 'https://b.example/p/dated-b', date: hoursAgo(2) }]),
    });
    const { candidates } = await gather({ deskHome: h.home, now, fetchImpl });
    assert.deepEqual(candidates.map((c) => c.title), ['B dated', 'A dated', 'A undated', 'B undated']);
  });

  test('seen.json: entries older than 60 days are pruned; a damaged file is logged and starts fresh', async () => {
    const h = deskHome(sources({ name: 'Feed A', url: 'https://a.example/feed' }));
    const old = new Date(NOW.getTime() - 70 * 24 * 3600 * 1000).toISOString();
    const recent = new Date(NOW.getTime() - 10 * 24 * 3600 * 1000).toISOString();
    fs.writeFileSync(seenPath(h.home), JSON.stringify({ 'https://a.example/p/old': old, 'https://a.example/p/recent': recent, 'https://a.example/p/bad-date': 'never', 42: 'x' }));
    const { fetchImpl } = fakeFetch({ 'https://a.example/feed': rss([{ url: 'https://a.example/p/old' }, { url: 'https://a.example/p/recent' }]) });
    const { candidates } = await gather({ deskHome: h.home, now, fetchImpl });
    assert.deepEqual(candidates.map((c) => c.url), ['https://a.example/p/old']); // pruned, so it reads as new again
    assert.deepEqual(h.seen(), { 'https://a.example/p/recent': recent, 'https://a.example/p/old': '2026-11-28T06:00:00-05:00' });

    fs.writeFileSync(seenPath(h.home), '[not an object');
    const logs = [];
    const again = await gather({ deskHome: h.home, now, fetchImpl, log: (l) => logs.push(l) });
    assert.ok(logs.some((l) => /^work\/seen\.json is damaged \(not valid JSON/.test(l)), logs.join('\n'));
    assert.equal(again.candidates.length, 2);
  });

  test('sources-status.json is merged over the previous one by name: history kept, sources no longer listed dropped', async () => {
    const h = deskHome(sources({ name: 'Fine', url: 'https://fine.example/feed' }, { name: 'Down', url: 'https://down.example/feed' }));
    fs.writeFileSync(sourcesStatusPath(h.home), JSON.stringify({
      updatedAt: '2026-11-27T06:00:00-05:00',
      sources: {
        Fine: { url: 'https://fine.example/feed', type: 'feed', lastOk: '2026-11-27T06:00:00-05:00', lastError: '503', lastErrorAt: '2026-11-26T06:00:00-05:00', feedUrl: null, items: 3, new: 1 },
        Down: { url: 'https://down.example/feed', type: 'feed', lastOk: '2026-11-27T06:00:00-05:00', lastError: null, lastErrorAt: null, feedUrl: null, items: 2, new: 0 },
        Gone: { url: 'https://gone.example/feed', type: 'feed', lastOk: '2026-11-20T06:00:00-05:00' },
      },
    }));
    const { fetchImpl } = fakeFetch({ 'https://fine.example/feed': rss([{ url: 'https://fine.example/p/one-post', date: hoursAgo(1) }]), 'https://down.example/feed': { body: 'x', status: 500 } });
    await gather({ deskHome: h.home, now, fetchImpl });
    assert.deepEqual(h.status(), {
      updatedAt: '2026-11-28T06:00:00-05:00',
      sources: {
        Fine: { url: 'https://fine.example/feed', type: 'feed', lastOk: '2026-11-28T06:00:00-05:00', lastError: '503', lastErrorAt: '2026-11-26T06:00:00-05:00', feedUrl: null, items: 1, new: 1 },
        Down: { url: 'https://down.example/feed', type: 'feed', lastOk: '2026-11-27T06:00:00-05:00', lastError: '500', lastErrorAt: '2026-11-28T06:00:00-05:00', feedUrl: null, items: 0, new: 0 },
      },
    });
  });

  test('with no sources.yaml yet, the repo\'s default list is copied in and logged', async () => {
    const h = deskHome();
    const { fetchImpl, calls } = fakeFetch({});
    const logs = [];
    const { sources: statuses, summary } = await gather({ deskHome: h.home, now, fetchImpl, log: (l) => logs.push(l) });
    assert.equal(fs.readFileSync(path.join(h.dir, 'sources.yaml'), 'utf8'), fs.readFileSync(path.join(REPO_ROOT, 'agents', 'product-feed', 'sources.yaml'), 'utf8'));
    assert.match(logs[0], /^no sources\.yaml yet: copied the default reading list to /);
    assert.equal(statuses.length, 21);
    assert.equal(calls.length, 21);
    assert.match(summary, /^product-feed gather: 0 new from 0 of 21 sources; failed: /);
  });

  test('a broken sources.yaml throws a SourcesError naming the line; the command exits 2 with it', async () => {
    const h = deskHome('sources:\n  - { name: A, url: http://a.example/feed, type: feed }\n');
    await assert.rejects(gather({ deskHome: h.home, now, fetchImpl: fakeFetch({}).fetchImpl }), (err) => err instanceof SourcesError && /line 2: url must start with https/.test(err.message));
    const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'agents', 'product-feed', 'gather.js')], { env: { ...process.env, DESK_HOME: h.home }, encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.equal(r.stderr, 'product-feed: sources.yaml line 2: url must start with https:// (got "http://a.example/feed")\n');
  });

  test('control characters in a source name or an item never reach candidates.json or the summary', async () => {
    const h = deskHome(sources({ name: 'Odd\u202e name', url: 'https://a.example/feed' }));
    const { fetchImpl } = fakeFetch({ 'https://a.example/feed': rss([{ title: 'Ti\u0007tle', url: 'https://a.example/p/one-post', date: hoursAgo(1), desc: 'Desc\u200b' }]) });
    const { candidates, summary } = await gather({ deskHome: h.home, now, fetchImpl });
    assert.equal(candidates[0].source, 'Odd name');
    assert.equal(candidates[0].title, 'Title');
    assert.equal(candidates[0].excerpt, 'Desc');
    assert.doesNotMatch(summary, /[\p{Cc}\p{Cf}]/u);
  });
});

describe('fetchText', () => {
  test('refuses anything but https://, non-2xx statuses, and bodies over the cap', async () => {
    await assert.rejects(fetchText('http://a.example/feed', { fetchImpl: fakeFetch({}).fetchImpl }), /not an https:\/\/ link/);
    await assert.rejects(fetchText('https://a.example/feed', { fetchImpl: fakeFetch({ 'https://a.example/feed': { body: 'no', status: 404 } }).fetchImpl }), /^Error: 404$/);
    await assert.rejects(fetchText('https://a.example/feed', { fetchImpl: fakeFetch({ 'https://a.example/feed': 'x'.repeat(100) }).fetchImpl, maxBytes: 50 }), /too big \(over 0 MB\)/);
    const r = await fetchText('https://a.example/feed', { fetchImpl: fakeFetch({ 'https://a.example/feed': 'ok' }).fetchImpl });
    assert.deepEqual(r, { text: 'ok', url: 'https://a.example/feed' });
  });

  test('a network error is named by its code, and a redirect\'s final address comes back', async () => {
    const failing = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }) });
    };
    await assert.rejects(fetchText('https://a.example/feed', { fetchImpl: failing }), /^Error: ENOTFOUND$/);
    const { fetchImpl, calls } = fakeFetch({
      'https://a.example/feed': { body: '', status: 301, headers: { location: 'https://b.example/feed' } },
      'https://b.example/feed': { body: '', status: 308, headers: { location: '/feed/' } },
      'https://b.example/feed/': 'the feed',
    });
    assert.deepEqual(await fetchText('https://a.example/feed', { fetchImpl }), { text: 'the feed', url: 'https://b.example/feed/' });
    assert.deepEqual(calls.map((c) => [c.url, c.opts.redirect]), [['https://a.example/feed', 'manual'], ['https://b.example/feed', 'manual'], ['https://b.example/feed/', 'manual']]);
  });

  test('refuses a redirect hop to plain http (arXiv\'s old feed address does this), and stops before fetching it', async () => {
    const { fetchImpl, calls } = fakeFetch({
      'https://arxiv.example/rss/cs.AI': { body: '', status: 302, headers: { location: 'http://export.arxiv.example/rss/cs.AI' } },
      'http://export.arxiv.example/rss/cs.AI': { body: '', status: 301, headers: { location: 'https://rss.arxiv.example/rss/cs.AI' } },
      'https://rss.arxiv.example/rss/cs.AI': 'papers',
    });
    await assert.rejects(fetchText('https://arxiv.example/rss/cs.AI', { fetchImpl }), /^Error: redirect to a non-https address$/);
    assert.deepEqual(calls.map((c) => c.url), ['https://arxiv.example/rss/cs.AI'], 'the http address is never asked for');
    for (const location of ['javascript:alert(1)', 'https://user:pw@b.example/feed', 'https://127.0.0.1/feed', 'ftp://b.example/feed']) {
      const f = fakeFetch({ 'https://a.example/feed': { body: '', status: 307, headers: { location } } });
      await assert.rejects(fetchText('https://a.example/feed', { fetchImpl: f.fetchImpl }), /redirect to a non-https address/, location);
    }
  });

  test('at most 5 redirects; a redirect with no Location is just its status', async () => {
    const loop = fakeFetch(Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`https://a.example/${i}`, { body: '', status: 302, headers: { location: `/${i + 1}` } }])));
    await assert.rejects(fetchText('https://a.example/0', { fetchImpl: loop.fetchImpl }), /^Error: too many redirects$/);
    assert.equal(loop.calls.length, 6, 'the first request and 5 hops');
    const five = fakeFetch({ ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`https://a.example/${i}`, { body: '', status: 301, headers: { location: `/${i + 1}` } }])), 'https://a.example/5': 'arrived' });
    assert.deepEqual(await fetchText('https://a.example/0', { fetchImpl: five.fetchImpl }), { text: 'arrived', url: 'https://a.example/5' });
    const bare = fakeFetch({ 'https://a.example/feed': { body: '', status: 302 } });
    await assert.rejects(fetchText('https://a.example/feed', { fetchImpl: bare.fetchImpl }), /^Error: 302$/);
  });

  test('truncateAt stops reading there and says so, instead of "too big"; a body that fits comes back whole', async () => {
    const body = `<rss><channel>${Array.from({ length: 50 }, (_, i) => `<item><title>Item ${i}</title><link>https://a.example/p/${i}</link></item>`).join('')}</channel></rss>`;
    const routes = { 'https://a.example/feed': { body, headers: { 'content-length': String(Buffer.byteLength(body)) } } };
    await assert.rejects(fetchText('https://a.example/feed', { fetchImpl: fakeFetch(routes).fetchImpl, maxBytes: 1000 }), /too big/);
    const cut = await fetchText('https://a.example/feed', { fetchImpl: fakeFetch(routes).fetchImpl, maxBytes: 1000, truncateAt: 1000 });
    assert.equal(cut.truncated, true);
    assert.equal(Buffer.byteLength(cut.text), 1000);
    assert.equal(cut.text, body.slice(0, 1000));
    const whole = await fetchText('https://a.example/feed', { fetchImpl: fakeFetch(routes).fetchImpl, truncateAt: Buffer.byteLength(body) });
    assert.deepEqual(whole, { text: body, url: 'https://a.example/feed' });
    // Parsed up to the last complete item.
    const { items } = parseFeed(cutAtLastItem(cut.text));
    const complete = (cut.text.match(/<\/item>/g) || []).length;
    assert.ok(complete > 5);
    assert.equal(items.length, complete);
    assert.equal(items.at(-1).url, `https://a.example/p/${complete - 1}`);
  });
});

describe('cutAtLastItem', () => {
  test('keeps whole items only and closes the feed; nothing complete is empty', () => {
    assert.equal(cutAtLastItem('<rss><channel><title>T</title><item><title>A</title></item><item><title>B</ti'), '<rss><channel><title>T</title><item><title>A</title></item></channel></rss>');
    assert.equal(cutAtLastItem('<feed><entry><title>A</title></entry ><entry><ti'), '<feed><entry><title>A</title></entry ></feed>');
    assert.equal(cutAtLastItem('<rdf:RDF><channel></channel><item><title>A</title></item><it'), '<rdf:RDF><channel></channel><item><title>A</title></item></rdf:RDF>');
    assert.equal(cutAtLastItem('<rss><channel><item><title>half'), '');
    assert.equal(cutAtLastItem(''), '');
    const whole = '<rss><channel><item><title>A</title><link>https://a.example/a</link></item></channel></rss>';
    assert.deepEqual(parseFeed(cutAtLastItem(whole)).items, parseFeed(whole).items);
  });
});
