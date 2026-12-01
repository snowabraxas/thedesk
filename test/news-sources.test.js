// N9: the News source list (agents/news/sources.json) and its checker (agents/news/sources.js).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { BUCKETS, DEFAULT_SOURCES_PATH, FREE_VALUES, KINDS, NewsSourcesError, ROLES, STATUSES, TIERS, loadNewsSources, parseNewsSources, windowHours } from '../agents/news/sources.js';
import { removeTempHomes, tempHome } from './helpers/news-code.js';

after(removeTempHomes);

const entry = (over = {}) => ({
  name: 'Wire', label: 'Wire', bucket: 'daily', outlet: 'wire.example', url: 'https://wire.example/feed/',
  kind: 'feed', tier: 'B', role: 'story', free: 'free', window: '36h', status: 'keep', ...over,
});
const list = (...entries) => ({ sources: entries });
const refused = (value, pattern) => assert.throws(() => parseNewsSources(value), (err) => err instanceof NewsSourcesError && pattern.test(err.message), JSON.stringify(value).slice(0, 200));

describe('the real source list', () => {
  test('passes: 90 entries, 77 of them feeds the collector reads', () => {
    const { sources } = loadNewsSources(DEFAULT_SOURCES_PATH);
    assert.equal(sources.length, 90);
    assert.equal(sources.filter((s) => s.kind === 'feed' && s.status !== 'disabled').length, 77);
    const technode = sources.find((s) => s.name === 'TechNode');
    assert.equal(technode.filters.truncateKb, 600);
    assert.equal(technode.regionHint, 'china');
    const meta = sources.find((s) => s.label === 'Meta');
    assert.ok(meta.filters.includeTitle.test('Meta unveils new Llama models'));
    assert.ok(meta.filters.includeTitle.test('meta ai comes to whatsapp'), 'case-insensitive');
    assert.equal(meta.filters.includeTitle.test('Instagram adds teen accounts in Brazil'), false);
  });
});

describe('one owner is one outlet, and rewrites only count', () => {
  const { sources } = loadNewsSources(DEFAULT_SOURCES_PATH);
  const outletOf = (name) => sources.find((s) => s.name === name)?.outlet ?? assert.fail(`no source ${name}`);
  test('the known one-owner groups share one outlet each', () => {
    for (const [outlet, names] of [
      ['Google', ['Google DeepMind blog', 'Google Research blog']],
      ['techcrunch.com', ['TechCrunch AI', 'TechCrunch (all)', 'TechCrunch Venture', 'StrictlyVC']],
      ['cnbc.com', ['CNBC Technology', 'CNBC Earnings section feed']],
      ['36Kr', ['36Kr English', 'KrASIA']],
      ['Anthropic', ['Anthropic news page', 'Anthropic research page', 'Anthropic news (community mirror, fallback only)']],
      ['DeepSeek', ['DeepSeek news page', 'DeepSeek on Hugging Face (model releases)']],
      ['arstechnica.com', ['Ars Technica AI', 'Ars Technica (all)']],
    ]) {
      for (const name of names) assert.equal(outletOf(name), outlet, name);
    }
    assert.equal(outletOf('BBC Technology'), 'bbc.co.uk', 'not "co.uk", which any British site would share');
    for (const s of sources) assert.notEqual(s.outlet, 'co.uk', s.name);
  });

  test('Pandaily only counts (it rewrites the Chinese press TechNode reports); nothing else is count-only', () => {
    assert.deepEqual(sources.filter((s) => s.countOnly).map((s) => s.name), ['Pandaily']);
  });

  test('sponsored and paid paths are filtered where the review found them', () => {
    const filters = (name) => sources.find((s) => s.name === name).filters;
    assert.deepEqual(filters('CNBC Technology').excludeUrl, ['/investingclub/', '/pro/']);
    assert.deepEqual(filters('CNBC Earnings section feed').excludeUrl, ['/investingclub/']);
    assert.ok(filters('The New Stack').excludeCategory.test('Sponsor-Post'));
    assert.ok(filters('The New Stack').excludeCategory.test('sponsored-podcast'));
    assert.equal(filters('The New Stack').excludeCategory.test('AI Engineering'), false);
    assert.ok(filters('BetaKit').excludeCategory.test('Sponsored'));
    assert.ok(filters('MIT Technology Review').excludeCategory.test('Sponsored'));
  });
});

describe('parseNewsSources', () => {
  test('a good entry comes back checked, with its window in hours and its filters ready to use', () => {
    const { sources } = parseNewsSources(list(entry({ window: '8d', region_hint: 'eu', note: 'hi', filters: { exclude_url: ['/deals/'], include_title: '\\bchips?\\b', also: ['https://wire.example/feed/?paged=2'], truncate_kb: 512 } })));
    assert.equal(sources.length, 1);
    const s = sources[0];
    assert.equal(s.windowHours, 192);
    assert.equal(s.regionHint, 'eu');
    assert.deepEqual(s.filters.excludeUrl, ['/deals/']);
    assert.ok(s.filters.includeTitle instanceof RegExp);
    assert.equal(s.filters.includeTitle.flags, 'i');
    assert.deepEqual(s.filters.also, ['https://wire.example/feed/?paged=2']);
    assert.equal(s.filters.truncateKb, 512);
    assert.deepEqual(parseNewsSources(list(entry())).sources[0].filters, { excludeUrl: [], includeTitle: null, excludeCategory: null, also: [], truncateKb: null });
    assert.equal(parseNewsSources(list(entry())).sources[0].countOnly, false);
    assert.equal(parseNewsSources(list(entry({ count_only: true }))).sources[0].countOnly, true);
    const sponsored = parseNewsSources(list(entry({ filters: { exclude_category: '^sponsor' } }))).sources[0].filters.excludeCategory;
    assert.ok(sponsored.test('SPONSORED') && !sponsored.test('Not sponsored'));
  });

  test('windows like 36h or 8d, up to a year', () => {
    assert.equal(windowHours('36h'), 36);
    assert.equal(windowHours('8d'), 192);
    assert.equal(windowHours('365d'), 8760);
    for (const bad of ['0h', '36', '8 d', '1w', '366d', '-2h', 'h', '', 36, null]) assert.equal(windowHours(bad), null, String(bad));
  });

  test('every known value is accepted', () => {
    for (const [field, values] of [['bucket', BUCKETS], ['kind', KINDS], ['tier', TIERS], ['role', ROLES], ['free', FREE_VALUES], ['status', STATUSES]]) {
      for (const value of values) assert.doesNotThrow(() => parseNewsSources(list(entry({ [field]: value }))), `${field} ${value}`);
    }
  });

  test('refuses unknown buckets, roles, tiers, free values, kinds, statuses and regions, naming the entry', () => {
    refused(list(entry({ bucket: 'sports' })), /sources\[0\] "Wire": bucket must be one of ai_ar, hardware/);
    refused(list(entry({ role: 'lead' })), /role must be one of story, corroborate, signal, deals, baseline \(got "lead"\)/);
    refused(list(entry({ tier: 'E' })), /tier must be one of A, B, C, D/);
    refused(list(entry({ free: 'cheap' })), /free must be one of free, mostly-free, metered, paywalled, unknown/);
    refused(list(entry({ kind: 'scrape' })), /kind must be one of feed, page, api/);
    refused(list(entry({ status: 'maybe' })), /status must be one of keep, fix, watch, proposed, disabled/);
    refused(list(entry({ region_hint: 'asia' })), /region_hint must be one of us, china, eu, global, other/);
  });

  test('refuses links that are not whole https:// links, and bad windows', () => {
    for (const url of ['http://wire.example/feed', 'https://user:pw@wire.example/feed', 'ftp://wire.example', 'https://localhost/feed', 'wire.example/feed', '']) {
      refused(list(entry({ url })), /url must be a whole https:\/\/ link/);
    }
    refused(list(entry({ window: '36 hours' })), /window must be a number of hours or days like 36h or 8d/);
    refused(list(entry({ window: undefined })), /window must be/);
  });

  test('refuses blank or hidden-character names, labels and outlets, and duplicate names', () => {
    refused(list(entry({ label: '  ' })), /label must be text you can see/);
    refused(list(entry({ name: 'Wi\u202ere' })), /name must not contain control or invisible characters/);
    refused(list(entry({ outlet: 'o'.repeat(81) })), /outlet must be at most 80 characters \(it has 81\)/);
    refused(list(entry(), entry({ url: 'https://other.example/feed' })), /sources\[1\] "Wire": the name is already used by sources\[0\]/);
  });

  test('refuses bad filters: unknown keys, a pattern that is not a regular expression, http "also" pages, odd truncation', () => {
    refused(list(entry({ filters: { exclude_title: ['x'] } })), /filters has an unknown key "exclude_title"/);
    refused(list(entry({ filters: { include_title: '(unclosed' } })), /filters\.include_title is not a regular expression that works/);
    refused(list(entry({ filters: { also: ['http://wire.example/feed/?paged=2'] } })), /filters\.also\[0\] must be a whole https:\/\/ link/);
    refused(list(entry({ filters: { exclude_url: [] } })), /filters\.exclude_url must be a list of 1 to 30/);
    refused(list(entry({ filters: { exclude_url: [''] } })), /filters\.exclude_url\[0\] must be a piece of a link/);
    refused(list(entry({ filters: { truncate_kb: 8 } })), /filters\.truncate_kb must be a whole number of KB from 16 to 4096/);
    refused(list(entry({ filters: { truncate_kb: 600.5 } })), /truncate_kb/);
    refused(list(entry({ filters: 'none' })), /filters must be an object/);
    refused(list(entry({ filters: { exclude_category: '[sponsor' } })), /filters\.exclude_category is not a regular expression that works/);
    refused(list(entry({ filters: { exclude_category: '' } })), /filters\.exclude_category must be a regular expression/);
    refused(list(entry({ count_only: 'yes' })), /count_only must be true or false \(got "yes"\)/);
  });

  test('refuses unknown keys in an entry (a typo would silently change nothing), and a list that is not one', () => {
    refused(list(entry({ regionhint: 'us' })), /has an unknown key "regionhint"/);
    refused(list(entry({ title: 'x' })), /unknown key "title"/);
    refused({}, /must be an object with a "sources" list/);
    refused([], /must be an object with a "sources" list/);
    refused(list(), /the sources list is empty/);
    refused(list('wire'), /sources\[0\]: must be an object/);
  });

  test('lists every problem, at most 20, with a count', () => {
    const many = Array.from({ length: 25 }, (_, i) => entry({ name: `S${i}`, tier: 'Z' }));
    assert.throws(() => parseNewsSources(list(...many)), (err) => /^sources\.json: 25 problems: /.test(err.message) && /; and 5 more$/.test(err.message));
  });

  test('a file that is missing or not JSON is refused clearly', () => {
    const dir = tempHome();
    const missing = path.join(dir, 'nope.json');
    assert.throws(() => loadNewsSources(missing), (err) => err instanceof NewsSourcesError && /can't be read \(ENOENT\)/.test(err.message));
    const broken = path.join(dir, 'broken.json');
    fs.writeFileSync(broken, '{ "sources": [ ');
    assert.throws(() => loadNewsSources(broken), (err) => err instanceof NewsSourcesError && /not valid JSON/.test(err.message));
  });
});
