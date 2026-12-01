// N9: the News collector (agents/news/collect.js) with a fake fetch, in a temp DESK_HOME each time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { USER_AGENT } from '../agents/product-feed/gather.js';
import { applyFilters, archivePath, cleanLink, collect, inWindow, newsSeenPath, newsSourcesStatusPath } from '../agents/news/collect.js';
import { NewsSourcesError } from '../agents/news/sources.js';
import { FIXTURE_SOURCES, LINKS, NOW, TODAY, fakeFetch, fixtureFeeds, msAgo, now, removeTempHomes, rss, tempHome } from './helpers/news-code.js';

after(removeTempHomes);

const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const lines = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

/** A source list in a temp file. */
function sourcesFile(home, sources) {
  const file = path.join(home, 'sources.json');
  fs.writeFileSync(file, JSON.stringify({ sources }));
  return file;
}
const source = (over = {}) => ({
  name: 'Wire', label: 'Wire', bucket: 'daily', outlet: 'wire.example', url: 'https://wire.example/feed/',
  kind: 'feed', tier: 'B', role: 'story', free: 'free', window: '36h', status: 'keep', ...over,
});

describe('cleanLink', () => {
  test('drops utm_* and the BBC\'s tracking parameters and the fragment; keeps other parameters', () => {
    assert.equal(cleanLink('https://a.example/p?utm_source=rss&utm_medium=feed#comments'), 'https://a.example/p');
    assert.equal(cleanLink('https://a.example/p?id=7&UTM_Campaign=x&b=2'), 'https://a.example/p?id=7&b=2');
    assert.equal(cleanLink('https://www.bbc.example/news/articles/c1?at_medium=RSS&at_campaign=rss'), 'https://www.bbc.example/news/articles/c1');
    assert.equal(cleanLink('https://a.example/#/route'), 'https://a.example/');
    assert.equal(cleanLink('https://a.example./p'), 'https://a.example/p');
  });

  test('keeps https links only', () => {
    for (const bad of ['http://a.example/p', 'https://u:p@a.example/p', 'javascript:alert(1)', 'https://127.0.0.1/p', '', null]) assert.equal(cleanLink(bad), null, String(bad));
  });
});

describe('applyFilters and inWindow', () => {
  const items = [
    { title: 'Meta unveils new Llama models', url: 'https://a.example/news/llama' },
    { title: 'Instagram adds teen accounts', url: 'https://a.example/news/teens' },
    { title: 'Meta AI glasses get a display', url: 'https://a.example/deals/glasses' },
  ];
  test('exclude_category drops an item with a matching category, case-insensitive; items without categories stay', () => {
    const filters = { excludeUrl: [], includeTitle: null, excludeCategory: /^sponsor/i, also: [], truncateKb: null };
    const kept = applyFilters([
      { title: 'A', url: 'https://a.example/1', categories: ['AI', 'Sponsor-Post'] },
      { title: 'B', url: 'https://a.example/2', categories: ['sponsored-podcast'] },
      { title: 'C', url: 'https://a.example/3', categories: ['AI', 'Not sponsored'] },
      { title: 'D', url: 'https://a.example/4' },
    ], filters);
    assert.deepEqual(kept.map((i) => i.title), ['C', 'D']);
  });

  test('exclude_url pieces drop items; include_title keeps only matching titles, case-insensitive', () => {
    const filters = { excludeUrl: ['/deals/'], includeTitle: /\b(AI|Llama|glasses)\b/i, also: [], truncateKb: null };
    assert.deepEqual(applyFilters(items, filters).map((i) => i.url), ['https://a.example/news/llama']);
    assert.equal(applyFilters(items, { excludeUrl: [], includeTitle: null, also: [], truncateKb: null }).length, 3);
  });

  test('inside the window, up to an hour ahead; undated never', () => {
    const at = (h) => ({ time: msAgo(h) });
    assert.equal(inWindow(at(35.9), 36, NOW.getTime()), true);
    assert.equal(inWindow(at(36.1), 36, NOW.getTime()), false);
    assert.equal(inWindow(at(-0.9), 36, NOW.getTime()), true);
    assert.equal(inWindow(at(-1.1), 36, NOW.getTime()), false);
    assert.equal(inWindow({ time: null }, 36, NOW.getTime()), false);
    assert.equal(inWindow(at(190), 192, NOW.getTime()), true);
  });
});

describe('collect', () => {
  test('the fixture morning: filters, cleans and windows the items, one per link, the shown source winning a shared link', async () => {
    const home = tempHome();
    const { fetchImpl, calls } = fakeFetch(fixtureFeeds());
    const logs = [];
    const r = await collect({ deskHome: home, sourcesPath: FIXTURE_SOURCES, now, fetchImpl, log: (l) => logs.push(l) });
    const urls = r.items.map((i) => i.url);
    assert.equal(r.tried, 9, 'the page and the disabled source are not fetched');
    assert.equal(r.answered, 9);
    assert.ok(urls.includes(LINKS.gpt6Wire), 'the utm parameters and the fragment are gone');
    assert.equal(urls.filter((u) => u === LINKS.gpt6Wire).length, 1, 'one item per link across the two wire feeds');
    assert.ok(!urls.some((u) => u.includes('customer-stories')), 'exclude_url');
    assert.ok(!urls.some((u) => u.includes('safety-report')), 'older than the 36 h window');
    assert.ok(!urls.some((u) => u.startsWith('http:')), 'https only');
    assert.ok(urls.includes(LINKS.kyberPaper) && urls.includes(LINKS.olmoPaper), 'the "also" page is read');
    assert.ok(urls.includes(LINKS.olmoLetter), 'an 8 d window keeps a 40 h old post');
    const wire = r.items.find((i) => i.url === LINKS.gpt6Wire);
    assert.deepEqual(Object.keys(wire).sort(), ['bucket', 'countOnly', 'date', 'excerpt', 'free', 'label', 'outlet', 'regionHint', 'role', 'source', 'sponsored', 'tier', 'time', 'title', 'url']);
    assert.equal(wire.countOnly, false);
    assert.equal(r.items.find((i) => i.url === LINKS.moonshotRewrite).countOnly, true, 'the rewrites source is count_only in the fixture list');
    assert.equal(wire.label, 'TechCrunch');
    assert.equal(wire.date, TODAY);
    // Every fetch uses the honest User-Agent and hand-followed redirects; the page and the disabled source are never asked for.
    assert.ok(calls.every((c) => c.opts.headers['User-Agent'] === USER_AGENT && c.opts.redirect === 'manual'));
    assert.ok(!calls.some((c) => c.url.includes('lab-page.example') || c.url.includes('blocked.example')));
    assert.ok(logs.includes('Lab page: skipped (kind page not yet supported)'));
    assert.ok(logs.includes('Blocked paper: skipped (disabled)'));
    assert.match(r.summary, /^news collect: \d+ items kept from 9 of 9 sources, \d+ new in the archive$/);
  });

  test('a truncated feed (truncate_kb) is read up to its last complete item and marked so', async () => {
    const home = tempHome();
    const r = await collect({ deskHome: home, sourcesPath: FIXTURE_SOURCES, now, fetchImpl: fakeFetch(fixtureFeeds()).fetchImpl });
    const china = r.statuses.find((s) => s.name === 'China wire');
    assert.equal(china.truncated, true);
    assert.ok(china.items > 5 && china.items < 61, `read part of the 61 items (${china.items})`);
    assert.ok(r.items.some((i) => i.url === LINKS.moonshotWire), 'the newest item, at the top, is kept');
    assert.equal(json(newsSourcesStatusPath(home)).sources['China wire'].truncated, true);
  });

  test('the archive holds each link\'s first sighting only; seen.json remembers the day; a second run adds nothing', async () => {
    const home = tempHome();
    const { fetchImpl } = fakeFetch(fixtureFeeds());
    const first = await collect({ deskHome: home, sourcesPath: FIXTURE_SOURCES, now, fetchImpl });
    const archived = lines(archivePath(home, TODAY));
    assert.equal(archived.length, first.items.length);
    assert.equal(first.archived, first.items.length);
    assert.equal(new Set(archived.map((l) => l.url)).size, archived.length);
    const line = archived.find((l) => l.url === LINKS.moonshotWire);
    assert.deepEqual(Object.keys(line), ['seenAt', 'label', 'name', 'outlet', 'bucket', 'tier', 'role', 'free', 'title', 'url', 'date', 'time', 'excerpt']);
    assert.equal(line.seenAt, '2026-12-01T06:00:00-05:00');
    assert.equal(line.label, 'TechNode');
    assert.equal(line.name, 'China wire');
    assert.equal(line.time, new Date(msAgo(6)).toISOString());
    assert.ok([...line.excerpt].length <= 300 && line.excerpt.endsWith('…'), 'excerpt cut to 300 plain-text characters');
    assert.doesNotMatch(line.excerpt, /<p>/);
    assert.equal(json(newsSeenPath(home))[LINKS.moonshotWire], TODAY);

    const second = await collect({ deskHome: home, sourcesPath: FIXTURE_SOURCES, now, fetchImpl });
    assert.equal(second.archived, 0);
    assert.equal(lines(archivePath(home, TODAY)).length, archived.length, 'no second sighting');
    assert.equal(second.items.length, first.items.length, 'the editor still gets every item in its window');
  });

  test('seen.json: entries older than 60 days are pruned (archived again when seen again); a damaged file starts fresh', async () => {
    const home = tempHome();
    const file = sourcesFile(home, [source()]);
    const feed = rss([{ title: 'One', url: 'https://wire.example/p/one', hours: 2 }, { title: 'Two', url: 'https://wire.example/p/two', hours: 3 }]);
    fs.mkdirSync(path.dirname(newsSeenPath(home)), { recursive: true });
    fs.writeFileSync(newsSeenPath(home), JSON.stringify({ 'https://wire.example/p/one': '2026-09-01', 'https://wire.example/p/two': '2026-11-20', 'http://bad.example/': '2026-11-30', 'https://wire.example/p/odd': 'yesterday' }));
    const r = await collect({ deskHome: home, sourcesPath: file, now, fetchImpl: fakeFetch({ 'https://wire.example/feed/': feed }).fetchImpl });
    assert.equal(r.archived, 1);
    assert.deepEqual(lines(archivePath(home, TODAY)).map((l) => l.url), ['https://wire.example/p/one']);
    assert.deepEqual(json(newsSeenPath(home)), { 'https://wire.example/p/two': '2026-11-20', 'https://wire.example/p/one': TODAY });

    fs.writeFileSync(newsSeenPath(home), '[broken');
    const logs = [];
    const again = await collect({ deskHome: home, sourcesPath: file, now, fetchImpl: fakeFetch({ 'https://wire.example/feed/': feed }).fetchImpl, log: (l) => logs.push(l) });
    assert.ok(logs.some((l) => /^work\/seen\.json is damaged/.test(l)), logs.join('\n'));
    assert.equal(again.archived, 2);
  });

  test('sources-status.json: ok or error and counts per source, merged over the last run; skipped sources say why', async () => {
    const home = tempHome();
    const file = sourcesFile(home, [
      source(),
      source({ name: 'Down', url: 'https://down.example/feed' }),
      source({ name: 'Two pages', url: 'https://two.example/feed', filters: { also: ['https://two.example/feed?paged=2'] } }),
      source({ name: 'A page', kind: 'page', url: 'https://page.example/' }),
    ]);
    fs.mkdirSync(path.dirname(newsSourcesStatusPath(home)), { recursive: true });
    fs.writeFileSync(newsSourcesStatusPath(home), JSON.stringify({ updatedAt: 'x', sources: { Down: { lastOk: '2026-11-30T06:00:00-05:00' }, Gone: { lastOk: 'x' } } }));
    const { fetchImpl } = fakeFetch({
      'https://wire.example/feed/': rss([{ title: 'One', url: 'https://wire.example/p/one', hours: 2 }, { title: 'Old', url: 'https://wire.example/p/old', hours: 50 }]),
      'https://down.example/feed': { body: 'no', status: 503 },
      'https://two.example/feed': { body: 'no', status: 500 },
      'https://two.example/feed?paged=2': rss([{ title: 'Second page', url: 'https://two.example/p/2', hours: 1 }]),
    });
    const logs = [];
    const r = await collect({ deskHome: home, sourcesPath: file, now, fetchImpl, log: (l) => logs.push(l) });
    const status = json(newsSourcesStatusPath(home));
    assert.equal(status.updatedAt, '2026-12-01T06:00:00-05:00');
    assert.deepEqual(Object.keys(status.sources), ['Wire', 'Down', 'Two pages', 'A page']);
    assert.deepEqual(status.sources.Wire, { url: 'https://wire.example/feed/', kind: 'feed', lastOk: '2026-12-01T06:00:00-05:00', lastError: null, lastErrorAt: null, items: 2, kept: 1, new: 1 });
    assert.deepEqual(status.sources.Down, { url: 'https://down.example/feed', kind: 'feed', lastOk: '2026-11-30T06:00:00-05:00', lastError: '503', lastErrorAt: '2026-12-01T06:00:00-05:00', items: 0, kept: 0, new: 0 });
    assert.equal(status.sources['Two pages'].lastOk, '2026-12-01T06:00:00-05:00', 'one of its pages answered');
    assert.equal(status.sources['Two pages'].kept, 1);
    assert.equal(status.sources['A page'].skipped, 'kind page not yet supported');
    assert.equal(r.answered, 2);
    assert.equal(r.tried, 3);
    assert.match(r.summary, /; failed: Down \(503\)$/);
    assert.ok(logs.includes('Two pages: 500'));
  });

  test('a redirect to plain http fails that source only, and a bad source list is a NewsSourcesError', async () => {
    const home = tempHome();
    const file = sourcesFile(home, [source(), source({ name: 'Arxiv', url: 'https://arxiv.example/rss/cs.AI', role: 'signal', tier: 'D' })]);
    const { fetchImpl } = fakeFetch({
      'https://wire.example/feed/': rss([{ title: 'One', url: 'https://wire.example/p/one', hours: 2 }]),
      'https://arxiv.example/rss/cs.AI': { body: '', status: 302, headers: { location: 'http://export.arxiv.example/rss/cs.AI' } },
    });
    const r = await collect({ deskHome: home, sourcesPath: file, now, fetchImpl });
    assert.equal(r.answered, 1);
    assert.match(r.summary, /failed: Arxiv \(redirect to a non-https address\)/);

    const bad = sourcesFile(home, [source({ tier: 'Q' })]);
    await assert.rejects(collect({ deskHome: home, sourcesPath: bad, now, fetchImpl }), (err) => err instanceof NewsSourcesError && /tier must be one of/.test(err.message));
  });

  test('politeness: a few sites at a time, and never two requests to one site at once', async () => {
    const home = tempHome();
    const sites = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const file = sourcesFile(home, [
      ...sites.map((x) => source({ name: `Site ${x}`, url: `https://${x}.example/feed`, outlet: `${x}.example` })),
      ...[1, 2, 3, 4].map((n) => source({ name: `Arxiv ${n}`, url: `https://arxiv.example/rss/${n}`, outlet: 'arXiv', role: 'signal', tier: 'D', filters: n === 1 ? { also: ['https://arxiv.example/rss/1?page=2'] } : undefined })),
    ]);
    const inFlight = new Map();
    let total = 0;
    let most = 0;
    let mostOnArxiv = 0;
    const fetchImpl = async (url) => {
      const host = new URL(url).hostname;
      inFlight.set(host, (inFlight.get(host) || 0) + 1);
      total++;
      most = Math.max(most, total);
      if (host === 'arxiv.example') mostOnArxiv = Math.max(mostOnArxiv, inFlight.get(host));
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight.set(host, inFlight.get(host) - 1);
      total--;
      return new Response(rss([{ title: `Item from ${url}`, url: `${url.replace(/\?.*/, '')}/p`, hours: 1 }]));
    };
    const r = await collect({ deskHome: home, sourcesPath: file, now, fetchImpl });
    assert.equal(r.answered, 12);
    assert.equal(mostOnArxiv, 1, 'one request at a time to one site');
    assert.ok(most <= 5, `at most 5 sites at once (saw ${most})`);
    assert.ok(most >= 2, 'but more than one site at once');
  });

  test('categories come from the feed: a sponsored category is dropped by exclude_category, CNBC\'s sponsored flag is carried', async () => {
    const home = tempHome();
    const file = sourcesFile(home, [source({ filters: { exclude_category: '^sponsor' } })]);
    const feed = `<rss xmlns:metadata="m"><channel>
      <item><title>Ad post</title><link>https://wire.example/p/ad</link><pubDate>${new Date(msAgo(1)).toUTCString()}</pubDate><category>Sponsored</category></item>
      <item><title>Real post</title><link>https://wire.example/p/real</link><pubDate>${new Date(msAgo(1)).toUTCString()}</pubDate><category>AI</category></item>
      <item><title>Paid placement</title><link>https://wire.example/p/flag</link><pubDate>${new Date(msAgo(1)).toUTCString()}</pubDate><metadata:sponsored>true</metadata:sponsored></item>
    </channel></rss>`;
    const r = await collect({ deskHome: home, sourcesPath: file, now, fetchImpl: fakeFetch({ 'https://wire.example/feed/': feed }).fetchImpl });
    assert.deepEqual(r.items.map((i) => [i.title, i.sponsored]), [['Real post', false], ['Paid placement', true]]);
  });

  test('control characters in a feed never reach the items or the archive', async () => {
    const home = tempHome();
    const file = sourcesFile(home, [source()]);
    const feed = rss([{ title: 'Ti\u0007tle with \u202ea twist', url: 'https://wire.example/p/one', hours: 2, desc: 'Desc\u200b here' }]);
    const r = await collect({ deskHome: home, sourcesPath: file, now, fetchImpl: fakeFetch({ 'https://wire.example/feed/': feed }).fetchImpl });
    assert.equal(r.items[0].title, 'Title with a twist');
    assert.doesNotMatch(fs.readFileSync(archivePath(home, TODAY), 'utf8'), /[\u0007\u202e\u200b]/);
  });
});
