// app/news-lib.js (the News page's logic) and app/news-html.js (its markup). npm test runs with TZ=America/Toronto.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { REPO_ROOT } from '../server/config.js';
import { torontoDate as serverTorontoDate } from '../server/news.js';
import { DATE_TIME_PARTS as SERVER_DATE_TIME_PARTS, isCalendarDate as serverIsCalendarDate, isDateTime as serverIsDateTime } from '../server/schema-common.js';
import { checkState } from '../server/state-store.js';
import {
  CHECK_TIMES, DATE_TIME_PARTS, KIND_LABEL, MAX_MORE, READ_XP, REGION_LABEL, blankNewsState, breakingTime, breakingView, buildNewsView,
  dateLine, daysBetween, dismissBreaking, editionLine, editionState, greeting, isBreakingToday, isBreakingVisible, isCalendarDate, isDateTime, isStoryKey,
  keepEdition, kindLabel, looksLikeEdition, mergeNewsState, newsLine, newsSource, nextCheckAt, normalizeNewsState, pageState, readingMinutes, readStory, regionOf,
  seenRealEdition, singleFlight, sourcesOf, storyKey, text, toggleRead, torontoDate, tvSignals, tvSignalsWithoutState, editionAhead,
} from '../app/news-lib.js';
import {
  breakingHtml, deskNoteHtml, glanceHtml, noStoriesHtml, shelfItemHtml, sourceLinksHtml, statusHtml, storyCardHtml, topStoriesHtml,
} from '../app/news-html.js';

const readJson = (p) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, p), 'utf8'));
const SAMPLE = readJson('data/samples/news.sample.json');
/** The sample as GET /api/news serves it: marked by the server. */
const SAMPLE_SERVED = { ...SAMPLE, sample: true };
const BREAKING = readJson('data/samples/breaking.sample.json');
const clone = (v) => structuredClone(v);
const story = (over = {}) => ({
  id: 's1', rank: 1, headline: 'A headline', date: '2026-12-07', region: 'us', kind: 'launch',
  summary: 'A summary.', why: 'Why.', skeptic: 'But.', sources: [{ name: 'One', url: 'https://one.example.com/' }, { name: 'Two', url: 'https://two.example.com/' }],
  ...over,
});

// Markup in every text field, and links that must never become links.
const EVIL = `<img src=x onerror=alert(1)>"'&<script>alert(2)</script>`;
const hostileStory = (id, rank) => ({
  id, rank, headline: EVIL, date: EVIL, region: EVIL, kind: EVIL, summary: EVIL, why: EVIL, skeptic: EVIL,
  sources: [
    { name: EVIL, url: 'javascript:alert(1)' },
    { name: EVIL, url: 'https://user:pw@evil.example.com/' },
    { name: EVIL, url: 'https://example.com/" onmouseover="alert(1)' },
    { name: EVIL, url: 'https://good.example.com/a?b=1&c=2' },
  ],
});
const HOSTILE = {
  desk: 'news', edition: '2026-12-07', note: EVIL, sample: 'yes',
  stories: [hostileStory('s1', 1), hostileStory('s2', 2), hostileStory('s3', 3)],
  more: Array.from({ length: 7 }, (_, i) => hostileStory(`m${i + 1}`, i + 4)),
};

describe('labels', () => {
  test('regions and kinds have their labels', () => {
    assert.deepEqual(REGION_LABEL, { us: 'United States', china: 'China', eu: 'European Union', global: 'Global', other: 'Elsewhere' });
    assert.deepEqual(Object.values(KIND_LABEL), ['Launch', 'Policy', 'Research', 'Deal', 'Event']);
  });

  test('an unknown or missing region is "other" (Elsewhere), even a name on Object.prototype', () => {
    for (const r of ['mars', '', undefined, null, 42, 'constructor', '__proto__', 'toString', EVIL]) assert.equal(regionOf(r), 'other', String(r));
    assert.equal(regionOf('china'), 'china');
  });

  test('kinds are capitalised; an unknown kind is capitalised as given, a missing one is empty', () => {
    assert.equal(kindLabel('policy'), 'Policy');
    assert.equal(kindLabel('  briefing  '), 'Briefing');
    assert.equal(kindLabel(undefined), '');
    assert.equal(kindLabel({}), '');
    assert.equal(kindLabel('constructor'), 'Constructor');
    assert.equal(kindLabel('x'.repeat(80)).length, 30, 'cut short');
  });

  test('text() keeps strings and numbers on one line and drops anything else', () => {
    assert.equal(text('  a\n\tb  '), 'a b');
    assert.equal(text(3), '3');
    assert.equal(text(NaN), '');
    assert.equal(text({ toString: () => 'x' }), '');
    assert.equal(text(['a']), '');
    assert.equal(text(null), '');
  });
});

describe('dates and story keys (the same rules as the server)', () => {
  test('DATE_TIME_PARTS is identical to the server copy', () => {
    assert.equal(DATE_TIME_PARTS.source, SERVER_DATE_TIME_PARTS.source);
    assert.equal(DATE_TIME_PARTS.flags, SERVER_DATE_TIME_PARTS.flags);
  });

  test('calendar dates and date-times agree with the server', () => {
    const dates = ['2026-12-07', '2028-02-29', '2026-02-29', '2026-02-30', '2026-13-01', '2026-00-10', '2026-1-1', ' 2026-12-07', '', null, 20261207];
    for (const d of dates) assert.equal(isCalendarDate(d), serverIsCalendarDate(d), String(d));
    const times = ['2026-12-07T12:04:00-05:00', '2026-12-07T17:04Z', '2026-12-07T23:59:59.123456789+14:59', '2026-12-07T24:00:00Z', '2026-12-07T12:60Z',
      '2026-12-07T12:00:00+15:00', '2026-02-30T12:00Z', '2026-12-07 12:04:00Z', '2026-12-07T12:04:00', '', undefined, 0];
    for (const t of times) assert.equal(isDateTime(t), serverIsDateTime(t), String(t));
  });

  test('storyKey is "<edition>/<story id>"', () => {
    assert.equal(storyKey('2026-12-07', 's1'), '2026-12-07/s1');
    assert.equal(storyKey('2026-12-07', 'A_b-9'), '2026-12-07/A_b-9');
  });

  test('a sample story is "<edition>/sample-<id>", still a key the server accepts', () => {
    assert.equal(storyKey('2026-12-07', 's1', { sample: true }), '2026-12-07/sample-s1');
    assert.equal(storyKey('2026-12-07', 's1', { sample: false }), '2026-12-07/s1');
    assert.ok(isStoryKey(storyKey('2026-12-07', 'm7', { sample: true })));
    assert.equal(storyKey('2026-12-07', 'x'.repeat(33), { sample: true }), `2026-12-07/sample-${'x'.repeat(33)}`, '40 characters with the prefix');
    assert.equal(storyKey('2026-12-07', 'x'.repeat(34), { sample: true }), null, 'too long with the prefix: no key rather than a refused one');
    assert.equal(storyKey('2026-12-07', 'x'.repeat(34)), `2026-12-07/${'x'.repeat(34)}`);
  });

  test('storyKey refuses what the server would refuse, so a bad key never stops saving', () => {
    for (const [ed, id] of [['2026-02-30', 's1'], ['', 's1'], [undefined, 's1'], ['2026-12-07', ''], ['2026-12-07', 's 1'], ['2026-12-07', 's/1'],
      ['2026-12-07', EVIL], ['2026-12-07', 'x'.repeat(41)], ['2026-12-07', 7], ['2026-12-07', undefined]]) {
      assert.equal(storyKey(ed, id), null, `${ed} ${id}`);
    }
  });

  test('every key storyKey makes passes the server state check', () => {
    const key = storyKey('2026-12-07', 'm7');
    assert.ok(isStoryKey(key));
    assert.deepEqual(checkState({ read: { [key]: Date.now() } }, 'news'), { ok: true });
  });
});

describe('reading time', () => {
  test('about 200 words a minute over the headline, summary, why and skeptic, at least 1', () => {
    const words = (n) => Array(n).fill('word').join(' ');
    assert.equal(readingMinutes(story({ headline: '', summary: '', why: '', skeptic: '' })), 1);
    assert.equal(readingMinutes({ headline: words(100), summary: words(100) }), 1);
    assert.equal(readingMinutes({ headline: words(100), summary: words(101) }), 2);
    assert.equal(readingMinutes({ summary: words(600), why: words(1) }), 4);
    assert.equal(readingMinutes(null), 1);
    assert.equal(readingMinutes({ summary: 42 }), 1);
  });
});

describe('buildNewsView', () => {
  test('the sample edition: top 3 and 7 on the shelf, in rank order, numbered 1 to 3', () => {
    const v = buildNewsView({ ...SAMPLE, sample: true }, blankNewsState());
    assert.equal(v.edition, '2026-12-07');
    assert.equal(v.sample, true);
    assert.deepEqual(v.top.map((s) => s.id), ['s1', 's2', 's3']);
    assert.deepEqual(v.top.map((s) => s.position), [1, 2, 3]);
    assert.equal(v.more.length, 7);
    assert.deepEqual(v.more.map((s) => s.rank), [4, 5, 6, 7, 8, 9, 10]);
    assert.deepEqual([v.total, v.readCount], [3, 0]);
    assert.equal(v.top[0].regionLabel, 'China');
    assert.equal(v.top[0].kindLabel, 'Launch');
    assert.equal(v.top[0].key, '2026-12-07/sample-s1', 'sample stories have their own keys');
    assert.equal(v.minutes, v.top.reduce((a, s) => a + s.minutes, 0));
  });

  test("sample reads and real reads never mix: the sample's 7 December is not the agent's 7 December", () => {
    const real = { ...SAMPLE };
    delete real.sample;
    const sample = { ...SAMPLE, sample: true };
    const readSample = { read: { '2026-12-07/sample-s1': 1, '2026-12-07/sample-m1': 1 } };
    const readReal = { read: { '2026-12-07/s1': 1 } };
    assert.equal(buildNewsView(real, readSample).readCount, 0, 'reading the sample leaves the real stories unread');
    assert.equal(buildNewsView(real, readSample).more[0].read, false);
    assert.equal(buildNewsView(sample, readReal).readCount, 0, 'a real read does not show on the sample');
    assert.equal(buildNewsView(sample, readSample).readCount, 1);
    assert.equal(buildNewsView(real, readReal).top[0].key, '2026-12-07/s1', 'real editions keep "<edition>/<id>"');
    for (const s of [...buildNewsView(sample, {}).top, ...buildNewsView(sample, {}).more]) {
      assert.deepEqual(checkState({ read: { [s.key]: 1 }, awarded: { [s.key]: 1 } }, 'news'), { ok: true }, s.key);
    }
  });

  test('sorts by rank whatever order the stories come in; a story without a usable rank goes last', () => {
    const shuffled = { edition: '2026-12-07', stories: [story({ id: 'c', rank: 3 }), story({ id: 'x', rank: 'first' }), story({ id: 'a', rank: 1 })] };
    assert.deepEqual(buildNewsView(shuffled, {}).top.map((s) => [s.id, s.position]), [['a', 1], ['c', 2], ['x', 3]]);
  });

  test('only "sample": true marks a sample', () => {
    for (const sample of ['yes', 1, 'true', undefined]) assert.equal(buildNewsView({ ...SAMPLE, sample }, {}).sample, false, String(sample));
  });

  test('reads count by edition and id: yesterday\'s s1 is not today\'s s1', () => {
    const state = { read: { '2026-12-07/s2': 1, '2026-12-06/s1': 1, '2026-12-07/m3': 1 } };
    const v = buildNewsView(SAMPLE, state);
    assert.deepEqual(v.top.map((s) => s.read), [false, true, false]);
    assert.equal(v.readCount, 1);
    assert.equal(v.more.find((s) => s.id === 'm3').read, true);
    assert.equal(v.minutesLeft, v.top[0].minutes + v.top[2].minutes);
  });

  test('glance: stories, different sources, where it happened and what kind', () => {
    const v = buildNewsView(SAMPLE, {});
    const all = [...SAMPLE.stories, ...SAMPLE.more];
    assert.equal(v.glance.stories, 10);
    assert.equal(v.glance.sources, new Set(all.flatMap((s) => s.sources.map((x) => x.name.toLowerCase()))).size);
    const count = (field, value) => all.filter((s) => s[field] === value).length;
    assert.deepEqual(v.glance.regions.map((r) => [r.region, r.count]), ['us', 'china', 'eu', 'global', 'other'].map((r) => [r, count('region', r)]).filter(([, n]) => n));
    assert.equal(Math.max(...v.glance.regions.map((r) => r.share)), 1);
    const kinds = v.glance.kinds.map((k) => k.count);
    assert.deepEqual(kinds, [...kinds].sort((a, b) => b - a), 'most common kind first');
    assert.equal(kinds.reduce((a, b) => a + b, 0), 10);
  });

  test('the same source name in different stories counts once, ignoring case', () => {
    const e = { edition: '2026-12-07', stories: [story({ id: 'a' }), story({ id: 'b', rank: 2, sources: [{ name: 'one', url: 'https://x.example.com/' }, { name: 'Three', url: 'https://y.example.com/' }] })] };
    assert.equal(buildNewsView(e, {}).glance.sources, 3);
  });

  test('an empty edition, a missing one, or junk gives an empty view, never an error', () => {
    for (const news of [{ edition: '2026-12-07', stories: [] }, null, undefined, [], 'news', { stories: 'three', more: {} }]) {
      const v = buildNewsView(news, undefined);
      assert.deepEqual([v.top, v.more, v.total, v.readCount, v.minutes, v.glance.stories, v.glance.sources, v.glance.regions, v.glance.kinds], [[], [], 0, 0, 0, 0, 0, [], []]);
    }
  });

  test('odd stories and fields: nulls are skipped as blank stories, missing fields are empty, keys only when the id fits', () => {
    const v = buildNewsView({ edition: '2026-12-07', stories: [null, { id: 'bad id!', rank: 1 }, 'story'] }, {});
    assert.equal(v.top.length, 3);
    const s = v.top[0];
    assert.equal(s.key, null);
    assert.deepEqual([s.headline, s.summary, s.why, s.skeptic, s.kindLabel, s.regionLabel], ['', '', '', '', '', 'Elsewhere']);
    assert.deepEqual(s.sources, []);
    assert.equal(buildNewsView({ edition: 'today', stories: [story()] }, {}).top[0].key, null, 'no edition date, no key');
  });

  test('caps at 3 top stories and 7 on the shelf', () => {
    const e = { edition: '2026-12-07', stories: Array.from({ length: 5 }, (_, i) => story({ id: `s${i}`, rank: i + 1 })), more: Array.from({ length: 9 }, (_, i) => story({ id: `m${i}`, rank: i + 6 })) };
    const v = buildNewsView(e, {});
    assert.deepEqual(v.top.map((s) => s.id), ['s0', 's1', 's2']);
    assert.equal(v.more.length, MAX_MORE);
  });

  test('hostile text stays plain text (escaped later), and hostile links are dropped', () => {
    const v = buildNewsView(HOSTILE, {});
    const s = v.top[0];
    for (const f of ['headline', 'summary', 'why', 'skeptic']) assert.equal(s[f], EVIL.replace(/\s+/g, ' '));
    assert.equal(v.note, EVIL);
    assert.equal(s.regionLabel, 'Elsewhere');
    assert.equal(s.sources.length, 4);
    assert.deepEqual(s.sources.map((x) => x.url), [null, null, null, 'https://good.example.com/a?b=1&c=2']);
    assert.equal(v.more.length, 7);
    assert.equal(v.sample, false);
  });
});

describe('sources', () => {
  test('a missing name shows "Source N", never the link', () => {
    assert.deepEqual(sourcesOf([{ url: 'https://a.example.com/' }, { name: '   ', url: 'https://b.example.com/' }, { name: 'C', url: 'ftp://c' }]), [
      { name: 'Source 1', url: 'https://a.example.com/' },
      { name: 'Source 2', url: 'https://b.example.com/' },
      { name: 'C', url: null },
    ]);
  });

  test('junk in the list is skipped, and at most 8 are kept', () => {
    assert.deepEqual(sourcesOf('x'), []);
    assert.deepEqual(sourcesOf([null, 'a', 3]), []);
    assert.equal(sourcesOf(Array.from({ length: 12 }, (_, i) => ({ name: `S${i}`, url: 'https://a.example.com/' }))).length, 8);
  });
});

describe("Wila's line, the greeting and the edition date", () => {
  const v = (total, readCount, minutes, minutesLeft) => ({ total, readCount, minutes, minutesLeft });
  test('counts the stories and the minutes, then what is left, then says you are up to date', () => {
    assert.equal(newsLine(v(3, 0, 6, 6)), 'Three stories today, about 6 minutes.');
    assert.equal(newsLine(v(1, 0, 1, 1)), 'One story today, about 1 minute.');
    assert.equal(newsLine(v(3, 1, 6, 4)), 'Two left, about 4 minutes.');
    assert.equal(newsLine(v(3, 2, 6, 1)), 'One left, about 1 minute.');
    assert.equal(newsLine(v(3, 3, 6, 0)), "All three read. You're up to date.");
    assert.equal(newsLine(v(1, 1, 1, 0)), "Today's story is read. You're up to date.");
    assert.equal(newsLine(v(0, 0, 0, 0)), 'No top stories in this edition.');
    assert.equal(newsLine(undefined), 'No top stories in this edition.');
  });

  test('from the sample edition', () => {
    assert.match(newsLine(buildNewsView(SAMPLE, {})), /^Three stories today, about \d+ minutes?\.$/);
  });

  test('greets by the time of day in Toronto', () => {
    const at = (hhmm) => new Date(`2026-12-07T${hhmm}:00-05:00`);
    assert.equal(greeting(at('04:59')), 'Hello, Snow');
    assert.equal(greeting(at('05:00')), 'Good morning, Snow');
    assert.equal(greeting(at('11:59')), 'Good morning, Snow');
    assert.equal(greeting(at('12:00')), 'Good afternoon, Snow');
    assert.equal(greeting(at('17:00')), 'Good evening, Snow');
    assert.equal(greeting(at('23:59')), 'Good evening, Snow');
    assert.equal(greeting(at('00:00')), 'Hello, Snow');
  });

  test('writes the edition date out, with the year when it is not this year in Toronto', () => {
    const now = new Date('2026-11-30T10:00:00-05:00');
    assert.equal(editionLine('2026-12-07', now), 'Monday 7 December · Morning edition');
    assert.equal(editionLine('2027-01-01', now), 'Friday 1 January 2027 · Morning edition');
    assert.equal(editionLine('2027-01-01', new Date('2027-01-01T08:00:00-05:00')), 'Friday 1 January · Morning edition');
    assert.equal(editionLine('2019-01-01', now), 'Tuesday 1 January 2019 · Morning edition');
    // New Year's Eve at 21:00 in Toronto is already 2027 in UTC: Toronto's year decides.
    assert.equal(editionLine('2026-12-31', new Date('2026-12-31T21:00:00-05:00')), 'Thursday 31 December · Morning edition');
    assert.equal(editionLine('2026-02-30', now), 'Morning edition');
    assert.equal(editionLine(EVIL, now), 'Morning edition');
  });

  test("the date line: the edition's date, but today's in Toronto while the sample shows (its own date is made up)", () => {
    const now = new Date('2026-11-30T10:00:00-05:00');
    assert.equal(dateLine(buildNewsView({ ...SAMPLE, sample: true }, blankNewsState()), now), 'Monday 30 November · Morning edition');
    assert.equal(dateLine(buildNewsView(SAMPLE, blankNewsState()), now), 'Monday 7 December · Morning edition', 'a real edition keeps its date');
    assert.equal(dateLine(buildNewsView({ ...SAMPLE, sample: true }, blankNewsState()), new Date('2026-12-01T00:30:00-05:00')), 'Tuesday 1 December · Morning edition');
    assert.equal(dateLine(buildNewsView(null, blankNewsState()), now), 'Morning edition');
  });
});

describe('breaking', () => {
  test('shows when there is a story with a real "at" and a headline that Snow has not dismissed', () => {
    assert.equal(isBreakingVisible(BREAKING, blankNewsState()), true);
    assert.equal(isBreakingVisible(BREAKING, { dismissed: { [BREAKING.at]: 1 } }), false);
    assert.equal(isBreakingVisible(BREAKING, { dismissed: { '2026-12-06T12:04:00-05:00': 1 } }), true, 'an older dismissal does not hide a new story');
    assert.equal(isBreakingVisible(BREAKING, undefined), true);
  });

  test('nothing to show for no story, a missing or odd "at", or no headline', () => {
    for (const b of [null, undefined, 'breaking', [], { ...BREAKING, at: 'today' }, { ...BREAKING, at: undefined }, { ...BREAKING, at: 'constructor' }, { ...BREAKING, headline: '  ' }]) {
      assert.equal(isBreakingVisible(b, {}), false, JSON.stringify(b));
    }
  });

  test('the time is HH:MM on a Toronto clock, from any offset', () => {
    assert.equal(breakingTime('2026-12-07T12:04:00-05:00'), '12:04');
    assert.equal(breakingTime('2026-12-07T17:04:00Z'), '12:04');
    assert.equal(breakingTime('2026-12-08T01:30:00+09:00'), '11:30');
    assert.equal(breakingTime('2026-07-01T00:05:00-04:00'), '00:05');
    assert.equal(breakingTime('nope'), '');
  });

  test('the banner view links only to a safe first source', () => {
    assert.deepEqual(breakingView(BREAKING).source, { name: 'EU AI Office', url: 'https://digital-strategy.ec.europa.eu/en/policies/ai-office' });
    assert.equal(breakingView({ ...BREAKING, sources: [{ name: 'X', url: 'javascript:alert(1)' }] }).source.url, null);
    assert.equal(breakingView({ ...BREAKING, sources: [] }).source, null);
    assert.equal(breakingView(null).headline, '');
  });

  test('dismissing saves dismissed[at] = now, once, and only for a real "at"', () => {
    const N = blankNewsState();
    assert.equal(dismissBreaking(N, BREAKING.at, 1234), true);
    assert.deepEqual(N.dismissed, { [BREAKING.at]: 1234 });
    assert.equal(dismissBreaking(N, BREAKING.at, 9999), false);
    assert.equal(N.dismissed[BREAKING.at], 1234);
    assert.equal(dismissBreaking(N, 'today', 1), false);
    assert.deepEqual(checkState(N, 'news'), { ok: true });
  });
});

describe('News state', () => {
  test('blank: nothing read or dismissed, the shelf closed', () => {
    assert.deepEqual(blankNewsState(), { read: {}, dismissed: {}, shelfOpen: false, awarded: {} });
  });

  test('normalize keeps good entries, drops ones the server would refuse, and keeps unknown keys', () => {
    const N = normalizeNewsState({
      read: { '2026-12-07/s1': 1, s1: 2, '2026-02-30/s1': 3, '2026-12-07/s2': 'yesterday', '2026-12-07/s3': '2026-12-07T13:05:00.000Z' },
      dismissed: { '2026-12-07T12:04:00-05:00': 5, today: 6 },
      awarded: { '2026-12-07/s1': 1, nope: 1 },
      shelfOpen: 'yes',
      later: { x: 1 },
    });
    assert.deepEqual(N.read, { '2026-12-07/s1': 1, '2026-12-07/s3': '2026-12-07T13:05:00.000Z' });
    assert.deepEqual(N.dismissed, { '2026-12-07T12:04:00-05:00': 5 });
    assert.deepEqual(N.awarded, { '2026-12-07/s1': 1 });
    assert.equal(N.shelfOpen, false);
    assert.deepEqual(N.later, { x: 1 });
    assert.deepEqual(checkState(N, 'news'), { ok: true });
  });

  test('normalize copes with junk and never sets a prototype', () => {
    for (const raw of [null, [], 'x', 3]) assert.deepEqual(normalizeNewsState(raw), blankNewsState());
    assert.deepEqual(normalizeNewsState({ read: [], dismissed: 'x', shelfOpen: true }), { ...blankNewsState(), shelfOpen: true });
    const N = normalizeNewsState(JSON.parse('{"__proto__": {"polluted": true}}'));
    assert.equal(N.polluted, undefined);
    assert.equal(Object.getPrototypeOf(N), Object.prototype);
  });
});

describe('reading pays XP once per story, ever', () => {
  const KEY = '2026-12-07/s1';
  test('the first read pays and records the key; un-marking and re-marking does not pay again', () => {
    const N = blankNewsState();
    assert.deepEqual(toggleRead(N, KEY, { now: 1 }), { read: true, award: true });
    assert.deepEqual(N.read, { [KEY]: 1 });
    assert.deepEqual(N.awarded, { [KEY]: 1 });
    assert.deepEqual(toggleRead(N, KEY, { now: 2 }), { read: false, award: false });
    assert.deepEqual(N.read, {});
    assert.deepEqual(N.awarded, { [KEY]: 1 }, 'the award is remembered');
    assert.deepEqual(toggleRead(N, KEY, { now: 3 }), { read: true, award: false });
    assert.deepEqual(N.read, { [KEY]: 3 });
    assert.deepEqual(checkState(N, 'news'), { ok: true });
  });

  test('a key awarded before a reload (in the saved state) is not paid again', () => {
    const N = normalizeNewsState({ awarded: { [KEY]: 1 } });
    assert.deepEqual(toggleRead(N, KEY), { read: true, award: false });
  });

  test('the same id in another edition pays again (ids repeat every morning)', () => {
    const N = normalizeNewsState({ awarded: { '2026-12-06/s1': 1 } });
    assert.equal(toggleRead(N, KEY).award, true);
  });

  test('when nothing can be saved, a read is marked but not paid or recorded', () => {
    const N = blankNewsState();
    assert.deepEqual(toggleRead(N, KEY, { canAward: false }), { read: true, award: false });
    assert.deepEqual(N.awarded, {});
  });

  test('a key the server would refuse changes nothing', () => {
    const N = blankNewsState();
    assert.deepEqual(toggleRead(N, 's1'), { read: false, award: false });
    assert.deepEqual(toggleRead(N, null), { read: false, award: false });
    assert.deepEqual(N, blankNewsState());
  });

  test('pays 10 XP, the same as an article on the Product Feed', () => {
    assert.equal(READ_XP, 10);
  });
});

describe('mergeNewsState (before every save and every payment)', () => {
  test('awarded and dismissed become the union; read and shelfOpen stay this tab\'s', () => {
    const local = { read: { '2026-12-07/s2': 5 }, awarded: { '2026-12-07/s2': 5 }, dismissed: {}, shelfOpen: true, later: 1 };
    const server = { read: { '2026-12-07/s1': 1 }, awarded: { '2026-12-07/s1': 1, '2026-12-07/s2': 9 }, dismissed: { [BREAKING.at]: 2 }, shelfOpen: false };
    assert.equal(mergeNewsState(local, server), local, 'changed in place');
    assert.deepEqual(local, {
      read: { '2026-12-07/s2': 5 },
      awarded: { '2026-12-07/s2': 5, '2026-12-07/s1': 1 },
      dismissed: { [BREAKING.at]: 2 },
      shelfOpen: true,
      later: 1,
    });
  });

  test('copes with a missing or odd server copy', () => {
    for (const server of [null, undefined, {}, { awarded: [], dismissed: 'x' }]) {
      const local = blankNewsState();
      mergeNewsState(local, server);
      assert.deepEqual(local, blankNewsState(), JSON.stringify(server));
    }
    const odd = { read: {} };
    mergeNewsState(odd, { awarded: { '2026-12-07/s1': 1 } });
    assert.deepEqual(odd.awarded, { '2026-12-07/s1': 1 });
    assert.deepEqual(odd.dismissed, {});
  });

  test('after merging, a story another tab paid for does not pay again', () => {
    const stale = blankNewsState();
    mergeNewsState(stale, { awarded: { '2026-12-07/s1': 1 } });
    assert.deepEqual(toggleRead(stale, '2026-12-07/s1'), { read: true, award: false });
  });
});

describe('readStory (checks the server before paying)', () => {
  const KEY = '2026-12-07/s1';
  const peekOf = (state, calls = []) => async () => { calls.push('peek'); return { ok: true, state }; };

  test("pays when the server hasn't paid for it, and picks up the latest XP alongside", async () => {
    const N = blankNewsState();
    const calls = [];
    const r = await readStory(() => N, KEY, { peek: peekOf({ awarded: {} }, calls), also: async () => calls.push('xp') });
    assert.deepEqual(r, { read: true, award: true });
    assert.deepEqual(calls.sort(), ['peek', 'xp']);
  });

  test('does not pay when the server says another tab already did', async () => {
    const N = blankNewsState();
    assert.deepEqual(await readStory(() => N, KEY, { peek: peekOf({ awarded: { [KEY]: 1 } }) }), { read: true, award: false });
    assert.ok(N.awarded[KEY], 'and now this tab knows');
  });

  test("marks it read without paying (or recording) when the server's copy can't be read", async () => {
    const N = blankNewsState();
    assert.deepEqual(await readStory(() => N, KEY, { peek: async () => ({ ok: false }) }), { read: true, award: false });
    assert.deepEqual(N.awarded, {});
  });

  test('asks nothing when it would not pay: un-marking, already paid, the sample or a state that cannot be saved', async () => {
    const calls = [];
    const peek = peekOf({}, calls);
    const read = normalizeNewsState({ read: { [KEY]: 1 }, awarded: { [KEY]: 1 } });
    assert.deepEqual(await readStory(() => read, KEY, { peek }), { read: false, award: false });
    assert.deepEqual(await readStory(() => read, KEY, { peek }), { read: true, award: false });
    assert.deepEqual(await readStory(() => blankNewsState(), KEY, { canPay: false, peek }), { read: true, award: false });
    assert.deepEqual(calls, []);
  });

  test('a reload during the check that already has the story read keeps it read, never un-marks', async () => {
    let N = blankNewsState();
    const fresh = normalizeNewsState({ read: { [KEY]: 5 }, awarded: { [KEY]: 5 } });
    const r = await readStory(() => N, KEY, { peek: async () => { N = fresh; return { ok: true, state: fresh }; } });
    assert.deepEqual(r, { read: true, award: false });
    assert.deepEqual(fresh.read, { [KEY]: 5 });
  });

  test('uses the state the page holds after the check (a reload may have swapped it)', async () => {
    let N = blankNewsState();
    const fresh = normalizeNewsState({ awarded: { '2026-12-07/s9': 1 } });
    const r = await readStory(() => N, KEY, { peek: async () => { N = fresh; return { ok: true, state: {} }; } });
    assert.equal(r.award, true);
    assert.ok(fresh.read[KEY] && fresh.awarded[KEY], 'written into the state the page holds now');
  });
});

describe('tvSignals (the hook for the TV in the room, N5)', () => {
  test('unread top stories and an undismissed breaking story', () => {
    assert.deepEqual(tvSignals(SAMPLE, BREAKING, blankNewsState()), { unread: 3, total: 3, breaking: true, sample: false, loaded: true, stale: false, ahead: false, stateMissing: false });
    const N = { read: { '2026-12-07/sample-s1': 1, '2026-12-07/sample-m1': 1 }, dismissed: { [BREAKING.at]: 1 } };
    assert.deepEqual(tvSignals({ ...SAMPLE, sample: true }, BREAKING, N), { unread: 2, total: 3, breaking: false, sample: true, loaded: true, stale: false, ahead: false, stateMissing: false });
    assert.equal(tvSignals(SAMPLE, null, N).unread, 3, 'sample reads leave the real edition unread');
  });

  test('no edition and no breaking story', () => {
    assert.deepEqual(tvSignals(null, null, undefined), { unread: 0, total: 0, breaking: false, sample: false, loaded: false, stale: false, ahead: false, stateMissing: false });
  });

  test('ahead counts only with stale (an edition dated days ahead, which the page calls stale)', () => {
    assert.equal(tvSignals(SAMPLE, null, blankNewsState(), { stale: true, ahead: true }).ahead, true);
    assert.equal(tvSignals(SAMPLE, null, blankNewsState(), { stale: false, ahead: true }).ahead, false);
  });

  test('without Snow\'s News state: nothing counted as unread, but the edition and a known breaking story count', () => {
    assert.deepEqual(tvSignalsWithoutState(SAMPLE, BREAKING), { unread: 0, total: 0, breaking: true, sample: false, loaded: true, stale: false, ahead: false, stateMissing: true });
    assert.deepEqual(tvSignalsWithoutState(null, null), { unread: 0, total: 0, breaking: false, sample: false, loaded: false, stale: false, ahead: false, stateMissing: true });
  });

  test('editionAhead: a real edition dated more than a day ahead in Toronto (a day ahead is still today)', () => {
    const now = new Date('2026-11-30T10:00:00-05:00');
    assert.equal(editionAhead({ ...SAMPLE, edition: '2026-12-02' }, now), true);
    assert.equal(editionAhead({ ...SAMPLE, edition: '2026-12-01' }, now), false);
    assert.equal(editionAhead({ ...SAMPLE, edition: '2026-11-27' }, now), false);
    assert.equal(editionAhead({ ...SAMPLE, edition: '2026-12-09', sample: true }, now), false, 'the sample never');
    assert.equal(editionAhead(null, now), false);
    assert.equal(editionAhead({ ...SAMPLE, edition: 'soon' }, now), false);
  });

  test('stale: passed through from the page\'s state (N7), the counts unchanged; only a real true counts', () => {
    const s = tvSignals(SAMPLE, null, blankNewsState(), { stale: true });
    assert.equal(s.stale, true);
    assert.equal(s.unread, 3, 'still the unread count: the TV decides what to show');
    for (const v of [false, 'yes', 1, null, undefined]) assert.equal(tvSignals(SAMPLE, null, blankNewsState(), { stale: v }).stale, false, String(v));
  });

  test('an edition with no stories is loaded (the desk list says nothing, not "not ready yet")', () => {
    const s = tvSignals({ ...SAMPLE, stories: [], more: [], note: 'A quiet day.' }, null, blankNewsState());
    assert.equal(s.total, 0);
    assert.equal(s.loaded, true);
  });
});

// ---------------- the markup ----------------

const tagsIn = (html) => html.match(/<[^>]*>/g) || [];
const ATTRIBUTE_NAMES = new Set(['class', 'id', 'href', 'target', 'rel', 'type', 'data-read', 'data-item', 'data-news-go', 'aria-pressed', 'aria-describedby', 'aria-expanded',
  'aria-controls', 'aria-labelledby', 'aria-label', 'aria-hidden', 'focusable', 'viewBox', 'd', 'datetime', 'style', 'hidden']);

/** Every tag is one of ours: escaped agent text can't open a tag or add an attribute, and every link is safe. */
function assertSafeMarkup(html, safeLinks) {
  assert.doesNotMatch(html, /javascript:/i, 'a refused link never shows, not even as text');
  for (const tag of tagsIn(html)) {
    assert.match(tag, /^<\/?(article|div|span|h2|h3|p|ul|li|a|button|svg|path|time|b|strong)\b/, tag);
    assert.doesNotMatch(tag, /onerror|onmouseover|<script|<img|user:pw/i, tag);
    const rest = tag.replace(/^<\/?[\w]+/, '').replace(/\/?>$/, '');
    const attrs = [...rest.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)];
    assert.equal(rest.replace(/\s([\w-]+)(?:="([^"]*)")?/g, '').trim(), '', `nothing but attributes in ${tag}`);
    for (const [, name, value = ''] of attrs) {
      assert.ok(ATTRIBUTE_NAMES.has(name), `${name} in ${tag}`);
      if (name === 'href') assert.ok(safeLinks.includes(value), `href ${value}`);
      if (name === 'style') assert.match(value, /^width:\d{1,3}%$/);
    }
  }
  for (const a of html.match(/<a\b[^>]*>/g) || []) {
    assert.match(a, /target="_blank"/, a);
    assert.match(a, /rel="noopener noreferrer"/, a);
  }
}

describe('markup (news-html.js)', () => {
  const GOOD_LINK = 'https://good.example.com/a?b=1&amp;c=2';
  const view = buildNewsView(HOSTILE, {});

  test('a top card escapes every field, links only the safe source, and shows the rest as plain text', () => {
    const html = storyCardHtml(view.top[0], 0);
    assertSafeMarkup(html, [GOOD_LINK]);
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;&lt;script&gt;'));
    assert.equal((html.match(/<a /g) || []).length, 1, 'one link: the safe source');
    assert.equal((html.match(/class="nsrc-plain"/g) || []).length, 3, 'the three refused links are plain text');
    assert.match(html, /<span class="ntag region-other">Elsewhere<\/span>/);
  });

  test('link text is the source name, never the link', () => {
    const html = sourceLinksHtml([{ name: 'Rest of World', url: 'https://restofworld.org' }]);
    assert.equal(html, '<li><a href="https://restofworld.org" target="_blank" rel="noopener noreferrer">Rest of World<span class="sr"> (opens in a new tab)</span></a></li>');
  });

  test('a card has its number, tags, reading time, why, skeptic and a Mark read toggle', () => {
    const v = buildNewsView(SAMPLE, { read: { '2026-12-07/s2': 1 } });
    const first = storyCardHtml(v.top[0], 0);
    assert.match(first, /<span class="nrank"><span class="sr">Story <\/span>1<\/span>/);
    assert.match(first, /<span class="ntag region-china">China<\/span>/);
    assert.match(first, /<span class="ntag">Launch<\/span>/);
    assert.match(first, /\d+ min read/);
    assert.match(first, /Why it matters/);
    assert.match(first, /The skeptic’s view/);
    assert.match(first, /<h3 id="ns-t0">/);
    assert.match(first, /<button type="button" class="ab nread " data-read="t0" aria-pressed="false" aria-describedby="ns-t0">Mark read<\/button>/);
    assert.match(storyCardHtml(v.top[1], 1), /data-read="t1" aria-pressed="true"[^>]*>.*Read<\/button>/s);
    assertSafeMarkup(first, v.top[0].sources.map((s) => s.url));
  });

  test('a story assembled by code (no summary, why or skeptic) has no empty boxes, labels or "undefined"', () => {
    const bare = story();
    delete bare.summary;
    delete bare.why;
    delete bare.skeptic;
    const v = buildNewsView({ edition: '2026-12-07', stories: [bare], more: [{ ...bare, id: 'm1', rank: 4 }], note: 'Picked by code.' }, {});
    for (const html of [storyCardHtml(v.top[0], 0), shelfItemHtml(v.more[0], 0, true)]) {
      assert.doesNotMatch(html, /nsum|nboxes|nwhy|nskeptic|Why it matters|skeptic’s view/, html);
      assert.doesNotMatch(html, /undefined|null|NaN|<p>\s*<\/p>/, html);
      assert.match(html, /A headline/);
      assert.match(html, /<ul class="nsrcs"[^>]*><li><a href="https:\/\/one\.example\.com\/"/);
      assert.match(html, /Mark read/);
    }
    assert.equal(v.top[0].minutes, 1);
    // One box alone still shows, without the other's label.
    const onlyWhy = buildNewsView({ edition: '2026-12-07', stories: [{ ...bare, why: 'It matters.' }] }, {});
    const html = storyCardHtml(onlyWhy.top[0], 0);
    assert.match(html, /<div class="nboxes"><div class="nwhy"><p class="lbl">Why it matters<\/p><p>It matters\.<\/p><\/div><\/div>/);
    assert.doesNotMatch(html, /nskeptic|nsum/);
  });

  test('no Mark read button for a story whose key the server would refuse', () => {
    const v = buildNewsView({ edition: '2026-12-07', stories: [story({ id: 'bad id' })] }, {});
    assert.doesNotMatch(storyCardHtml(v.top[0], 0), /data-read/);
  });

  test('a shelf item: region, headline, kind and number of sources; closed until opened', () => {
    const v = buildNewsView(SAMPLE, {});
    const closed = shelfItemHtml(v.more[0], 0, false);
    assert.match(closed, /<button type="button" class="nitembtn" data-item="m0" aria-expanded="false" aria-controls="ns-m0-body">/);
    assert.match(closed, /<span class="nitemmeta">Deal · 2 sources<\/span>/);
    assert.match(closed, /<div class="nitembody" id="ns-m0-body" hidden>/);
    const open = shelfItemHtml(v.more[0], 0, true);
    assert.match(open, /aria-expanded="true"/);
    assert.match(open, /<div class="nitembody" id="ns-m0-body">/);
    assert.match(open, /data-read="m0"/);
  });

  test('every hostile shelf item is safe', () => {
    assert.equal(view.more.length, 7);
    view.more.forEach((s, i) => assertSafeMarkup(shelfItemHtml(s, i, true), [GOOD_LINK]));
  });

  test('the breaking banner: label with Toronto time, headline, a link to the first source, and the dismiss button', () => {
    const html = breakingHtml(breakingView(BREAKING));
    assert.match(html, /<h2 class="nblabel" id="newsBreakingLabel">Breaking · <time datetime="2026-12-07T12:04:00-05:00">12:04<\/time><\/h2>/);
    assert.match(html, /<button type="button" class="nbx" id="newsDismiss" aria-label="Dismiss breaking news">/);
    assert.match(html, /<a href="https:\/\/digital-strategy\.ec\.europa\.eu\/en\/policies\/ai-office" target="_blank" rel="noopener noreferrer">Read<span class="sr"> at EU AI Office \(opens in a new tab\)<\/span><\/a>/);
    assertSafeMarkup(html, ['https://digital-strategy.ec.europa.eu/en/policies/ai-office']);
  });

  test('a hostile breaking story is safe, and its refused link is plain text', () => {
    const html = breakingHtml(breakingView({ ...hostileStory('b1', 1), at: '2026-12-07T12:04:00-05:00' }));
    assertSafeMarkup(html, []);
    assert.match(html, /<span class="nbsrc">&lt;img/);
  });

  test('glance tiles from the hostile edition are safe', () => {
    const g = glanceHtml(view.glance);
    for (const part of Object.values(g)) assertSafeMarkup(part, []);
    assert.match(g.numbers, /<b>10<\/b><span>stories<\/span>/);
    assert.match(g.numbers, /<b>\d<\/b><span>regions?<\/span>/);
    assert.match(g.kinds, /&lt;img/);
  });

  test('glance tiles from the sample, and an empty edition', () => {
    const g = glanceHtml(buildNewsView(SAMPLE, {}).glance);
    assert.match(g.regions, /<span class="nrname">United States<\/span>/);
    assert.match(g.regions, /style="width:100%"/);
    assert.match(g.kinds, /<li class="pill">Policy · \d+<\/li>/);
    assert.match(g.numbers, /<b>5<\/b><span>regions<\/span>/);
    const empty = glanceHtml(buildNewsView(null, {}).glance);
    assert.match(empty.numbers, /<b>0<\/b><span>stories<\/span>/);
    assert.match(empty.numbers, /<b>0<\/b><span>regions<\/span>/);
    assert.match(empty.regions, /No stories yet/);
  });

  test('the no-stories panel: the desk\'s note, and a way to the shelf when it has stories', () => {
    const closed = noStoriesHtml({ note: 'A quiet night.', more: 4, shelfOpen: false });
    assert.match(closed, /^<div class="empty-state frost nempty"><p><strong>From the News desk:<\/strong> A quiet night\.<\/p>/);
    assert.match(closed, /<p>There are 4 more stories on the shelf\.<\/p><button type="button" class="ab nshelfgo" data-news-go="shelf">Open More stories<\/button>/);
    assert.match(noStoriesHtml({ note: 'x', more: 4, shelfOpen: true }), />Go to More stories<\/button>/);
    assert.match(noStoriesHtml({ note: 'x', more: 1 }), /There’s 1 more story on the shelf\./);
    assert.doesNotMatch(noStoriesHtml({ note: 'x', more: 0 }), /button|shelf/, 'an empty shelf: no invitation');
    assert.doesNotMatch(noStoriesHtml({ note: 'x', more: -2 }), /button/);
    assert.doesNotMatch(noStoriesHtml({ note: 'x', more: '4<b>' }), /button/);
    assert.match(noStoriesHtml(), /No top stories in this edition\.<\/strong> The News desk sent it without any\./, 'no note (the contract asks for one)');
    assert.doesNotMatch(noStoriesHtml() + closed, /still being written|<article/, 'never the late copy, never empty cards');
  });

  test('a hostile note stays text in every panel', () => {
    assertSafeMarkup(noStoriesHtml({ note: view.note, more: 7 }), []);
    assertSafeMarkup(deskNoteHtml(view.note), []);
    assert.match(deskNoteHtml(view.note), /^<p class="ndesknote frost"><strong>From the News desk:<\/strong> &lt;img src=x/);
    assertSafeMarkup(statusHtml({ state: 'late', status: { lead: EVIL, text: EVIL } }), []);
  });

  test("the desk's note panel: only when there is a note", () => {
    assert.equal(deskNoteHtml(''), '');
    assert.equal(deskNoteHtml('Two today.'), '<p class="ndesknote frost"><strong>From the News desk:</strong> Two today.</p>');
  });

  test('the top stories column: cards; the note above them when there are fewer than 3; one panel when there are none', () => {
    const edition = (n, note = 'Only these made it.', more = 2) => ({
      desk: 'news', edition: '2026-12-07', note,
      stories: Array.from({ length: n }, (_, i) => story({ id: `s${i + 1}`, rank: i + 1 })),
      more: Array.from({ length: more }, (_, i) => story({ id: `m${i + 1}`, rank: i + 4 })),
    });
    const full = topStoriesHtml(buildNewsView(edition(3, 'A busy day.'), {}));
    assert.equal((full.match(/<article /g) || []).length, 3);
    assert.doesNotMatch(full, /ndesknote/, 'a full edition keeps its note in the line under the capsule');
    const two = topStoriesHtml(buildNewsView(edition(2), {}));
    assert.match(two, /^<p class="ndesknote frost"><strong>From the News desk:<\/strong> Only these made it\.<\/p><article /, 'the note first, then the cards');
    assert.equal((two.match(/<article /g) || []).length, 2);
    assert.match(topStoriesHtml(buildNewsView(edition(1), {})), /^<p class="ndesknote frost">[\s\S]*<article /);
    const none = topStoriesHtml(buildNewsView(edition(0), {}), { shelfOpen: true });
    assert.doesNotMatch(none, /<article /, 'no empty cards');
    assert.match(none, /From the News desk:<\/strong> Only these made it\.[\s\S]*There are 2 more stories on the shelf\.[\s\S]*Go to More stories/);
    assert.doesNotMatch(topStoriesHtml(buildNewsView(edition(0, 'x', 0), {})), /button/, 'empty shelf: no invitation');
    for (const html of [full, two, none]) assertSafeMarkup(html, ['https://one.example.com/', 'https://two.example.com/']);
  });

  test('the status panel: one calm line per state, its first sentence in bold, nothing when all is well', () => {
    const now = new Date('2026-11-27T10:00:00-05:00');
    const ed = (edition, extra = {}) => ({ desk: 'news', edition, note: '', stories: [story(), story({ id: 's2' }), story({ id: 's3' })], ...extra });
    const cases = {
      late: editionState({ news: ed('2026-11-26'), now }),
      stale: editionState({ news: ed('2026-11-24'), now }),
      sample: editionState({ news: ed('2026-12-07', { sample: true }), now }),
      unreachable: editionState({ news: null, fetchFailed: true, now }),
    };
    assert.equal(statusHtml(cases.late), '<div class="nstate frost"><svg class="nstateic" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><path d="M6 26h20M9 26V12h14v14M12 12V7h8v5"/></svg>'
      + '<p><strong>Today’s edition is still being written.</strong> Wila will let you know when it lands. Yesterday’s top 3 are below in the meantime.</p></div>');
    assert.match(statusHtml(cases.stale), /<strong>No new edition since Tuesday\.<\/strong> Wila will let you know when one lands\./);
    assert.match(statusHtml(cases.sample), /<strong>These are sample stories, so you can see how the desk works\.<\/strong> The first real edition will replace them\./);
    assert.match(statusHtml(cases.unreachable), /<strong>I can’t reach the News desk right now\.<\/strong> I’ll try again when you come back\./);
    for (const es of Object.values(cases)) {
      assertSafeMarkup(statusHtml(es), []);
      assert.match(statusHtml(es), /<svg class="nstateic"[^>]*aria-hidden="true"/, 'the icon is decoration');
      assert.doesNotMatch(statusHtml(es).match(/<p>.*<\/p>/)[0], /error|failed|undefined|null|\d{3}/i, 'no error text, no status codes');
    }
    assert.notEqual(statusHtml(cases.sample).match(/<svg[\s\S]*?<\/svg>/)[0], statusHtml(cases.unreachable).match(/<svg[\s\S]*?<\/svg>/)[0]);
    assert.equal(statusHtml(editionState({ news: ed('2026-11-27'), now })), '', 'fresh: nothing');
    assert.equal(statusHtml(editionState({ news: ed('2026-11-26'), now: new Date('2026-11-27T05:00:00-05:00') })), '', 'early: nothing (a quiet line for Wila instead)');
    assert.equal(statusHtml(null), '');
  });
});

// ---------------- friendly states (N7) ----------------

describe('editionState: fresh, early, late, stale, sample or unreachable (Toronto time)', () => {
  // Friday 27 November 2026 in Toronto (EST, UTC-5) unless a test says otherwise.
  const at = (iso) => new Date(iso);
  const edition = (date, n = 3, extra = {}) => ({
    desk: 'news', edition: date, note: n < 3 ? 'Fewer today.' : '',
    stories: Array.from({ length: n }, (_, i) => story({ id: `s${i + 1}`, rank: i + 1 })), more: [], ...extra,
  });
  const es = (date, iso, { n = 3 } = {}) => editionState({ news: edition(date, n), now: at(iso) });

  test("today's edition is fresh: no panel, no quiet line, \"Today’s top 3\"", () => {
    assert.deepEqual(es('2026-11-27', '2026-11-27T10:00:00-05:00'), { state: 'fresh', today: true, label: 'Today’s top 3', status: null, quiet: '' });
    assert.equal(es('2026-11-27', '2026-11-27T05:31:00-05:00').state, 'fresh', 'it landed on time');
    assert.equal(es('2026-11-28', '2026-11-27T10:00:00-05:00').state, 'fresh', "one day ahead (the agent's clock a little ahead) counts as today");
    assert.equal(es('2026-11-28', '2026-11-27T10:00:00-05:00').label, 'Today’s top 3');
  });

  test('more than a day ahead is a mistake: named by its date, stale, never "today"', () => {
    const r = es('2026-11-29', '2026-11-27T10:00:00-05:00');
    assert.deepEqual(r, {
      state: 'stale', today: false, label: 'The 29 November edition', quiet: '',
      status: { lead: 'Today’s edition is still being written.', text: 'Wila will let you know when it lands. The 29 November edition is below in the meantime.' },
    });
    assert.equal(es('2027-11-27', '2026-11-27T10:00:00-05:00').label, 'The 27 November 2027 edition', 'a typo in the year');
    assert.equal(es('2026-12-07', '2026-11-27T03:00:00-05:00').state, 'stale', 'before 6:00 too');
    assert.equal(es('2026-11-28', '2026-11-27T23:59:59-05:00').state, 'fresh');
    assert.equal(es('2026-11-29', '2026-11-28T00:00:00-05:00').state, 'fresh', 'the next day it is a day ahead: today');
  });

  test("before 6:00, yesterday's edition is normal: early, with Wila's quiet line and no panel", () => {
    for (const hhmm of ['00:00', '03:15', '05:29']) {
      const r = es('2026-11-26', `2026-11-27T${hhmm}:00-05:00`);
      assert.deepEqual(r, { state: 'early', today: false, label: 'Yesterday’s top 3', status: null, quiet: 'This morning’s edition lands around 5:30.' }, hhmm);
    }
    for (const hhmm of ['05:30', '05:45', '05:59']) {
      const r = es('2026-11-26', `2026-11-27T${hhmm}:00-05:00`);
      assert.equal(r.state, 'early', hhmm);
      assert.equal(r.quiet, 'This morning’s edition is on its way.', hhmm);
      assert.equal(r.status, null);
    }
    assert.equal(es('2026-11-26', '2026-11-27T05:59:59.999-05:00').state, 'early', 'the last moment before 6:00');
  });

  test("from 6:00, yesterday's edition is late: the panel from the approved design", () => {
    for (const hhmm of ['06:00', '10:00', '17:30', '23:59']) {
      const r = es('2026-11-26', `2026-11-27T${hhmm}:00-05:00`);
      assert.deepEqual(r, {
        state: 'late', today: false, label: 'Yesterday’s top 3', quiet: '',
        status: { lead: 'Today’s edition is still being written.', text: 'Wila will let you know when it lands. Yesterday’s top 3 are below in the meantime.' },
      }, hhmm);
    }
  });

  test('around midnight: today turns into yesterday at 00:00 Toronto, not UTC', () => {
    assert.equal(es('2026-11-27', '2026-11-27T23:59:59-05:00').state, 'fresh');
    assert.equal(es('2026-11-27', '2026-11-28T00:00:00-05:00').state, 'early');
    assert.equal(es('2026-11-27', '2026-11-28T00:00:00-05:00').label, 'Yesterday’s top 3');
    assert.equal(es('2026-11-26', '2026-11-28T00:00:00-05:00').state, 'stale');
    // 20:00 in Toronto is already the next day in UTC: still today here.
    assert.equal(es('2026-11-27', '2026-11-28T01:00:00Z').state, 'fresh');
  });

  test('older than yesterday is stale at any hour, named by its weekday, or by its date from a week old', () => {
    const late = (date, iso = '2026-11-27T10:00:00-05:00') => es(date, iso);
    assert.equal(late('2026-11-25').state, 'stale');
    assert.equal(late('2026-11-25', '2026-11-27T03:00:00-05:00').state, 'stale', "before 6:00 too: yesterday's never came");
    assert.equal(late('2026-11-25').label, 'Wednesday’s top 3');
    assert.deepEqual(late('2026-11-25').status, { lead: 'No new edition since Wednesday.', text: 'Wila will let you know when one lands.' });
    assert.deepEqual(late('2026-11-25', '2026-11-27T03:00:00-05:00').status, { lead: 'No new edition since Wednesday.', text: 'Wila will let you know when one lands.' }, 'the same before 6:00');
    assert.equal(late('2026-11-21').label, 'Saturday’s top 3', '6 days old: still a weekday');
    assert.equal(late('2026-11-20').label, 'The 20 November edition', '7 days old: "Friday’s" would mean today');
    assert.equal(late('2026-11-20').status.lead, 'No new edition since 20 November.');
    assert.equal(late('2025-11-24').status.lead, 'No new edition since 24 November 2025.');
    assert.equal(late('2026-10-02').label, 'The 2 October edition');
    assert.equal(late('2025-11-24').label, 'The 24 November 2025 edition', 'another year says the year');
    assert.equal(late('2025-11-24').today, false);
  });

  test('a thin edition: "top 2", "top story", or the edition itself for none, with the right verb', () => {
    const now = '2026-11-27T10:00:00-05:00';
    assert.equal(es('2026-11-27', now, { n: 2 }).label, 'Today’s top 2');
    assert.equal(es('2026-11-27', now, { n: 1 }).label, 'Today’s top story');
    assert.equal(es('2026-11-27', now, { n: 0 }).label, 'Today’s edition');
    assert.equal(es('2026-11-26', now, { n: 2 }).status.text, 'Wila will let you know when it lands. Yesterday’s top 2 are below in the meantime.');
    assert.equal(es('2026-11-26', now, { n: 1 }).status.text, 'Wila will let you know when it lands. Yesterday’s top story is below in the meantime.');
    assert.equal(es('2026-11-26', now, { n: 0 }).status.text, 'Wila will let you know when it lands. Yesterday’s edition is below in the meantime.');
    assert.equal(es('2026-11-24', now, { n: 1 }).label, 'Tuesday’s top story');
    assert.equal(es('2026-11-20', now, { n: 2 }).label, 'The 20 November edition');
    assert.equal(es('2026-11-27', now, { n: 5 }).label, 'Today’s top 3', 'counts at most 3, as the page shows');
  });

  test("The Desk's sample: its own panel and \"Today’s top 3\", whatever its date; only the body's sample: true decides", () => {
    const sample = { lead: 'These are sample stories, so you can see how the desk works.', text: 'The first real edition will replace them.' };
    assert.deepEqual(editionState({ news: SAMPLE_SERVED, now: at('2026-11-27T10:00:00-05:00') }), { state: 'sample', today: true, label: 'Today’s top 3', status: sample, quiet: '' });
    assert.equal(editionState({ news: SAMPLE_SERVED, now: at('2027-03-01T04:00:00-05:00') }).label, 'Today’s top 3', 'months after its date, before 6:00');
    assert.equal(editionState({ news: SAMPLE, source: 'sample', now: at('2026-12-07T10:00:00-05:00') }).state, 'fresh', 'the header decides nothing (and is not an input)');
    assert.equal(editionState({ news: { ...SAMPLE, sample: 'yes' }, now: at('2026-12-07T10:00:00-05:00') }).state, 'fresh', 'only sample: true');
  });

  test("can't reach the desk: its own panel, and the edition that was showing keeps its name", () => {
    const unreachable = { lead: 'I can’t reach the News desk right now.', text: 'I’ll try again when you come back.' };
    const now = at('2026-11-27T10:00:00-05:00');
    assert.deepEqual(editionState({ news: null, fetchFailed: true, now }), { state: 'unreachable', today: true, label: 'Today’s edition', status: unreachable, quiet: '' });
    const kept = editionState({ news: edition('2026-11-27'), fetchFailed: true, now });
    assert.deepEqual(kept, { state: 'unreachable', today: true, label: 'Today’s top 3', status: unreachable, quiet: '' });
    const keptLate = editionState({ news: edition('2026-11-26'), fetchFailed: true, now });
    assert.equal(keptLate.state, 'unreachable');
    assert.equal(keptLate.label, 'Yesterday’s top 3');
    assert.equal(keptLate.today, false);
    assert.deepEqual(keptLate.status, unreachable, 'one panel: the newest truth');
    assert.equal(editionState({ news: SAMPLE_SERVED, fetchFailed: true, now }).state, 'unreachable');
    assert.equal(editionState({ news: edition('2026-11-26'), fetchFailed: true, now: at('2026-11-27T05:00:00-05:00') }).quiet, '', 'no quiet line under the panel');
  });

  test('no edition, or junk where the edition should be, is unreachable, never an error', () => {
    const now = at('2026-11-27T10:00:00-05:00');
    for (const junk of [null, undefined, [], 'edition', 42, {}, { stories: 'none' }, { edition: '2026-11-27' }]) {
      assert.equal(editionState({ news: junk, now }).state, 'unreachable', JSON.stringify(junk));
    }
    assert.equal(editionState().state, 'unreachable', 'no arguments at all');
    assert.equal(editionState({ news: { stories: [], edition: 'not a date' }, now }).state, 'fresh', "an edition without a usable date can't be judged late");
    assert.equal(editionState({ news: { stories: [], edition: '2026-02-30' }, now }).label, 'Today’s edition');
  });

  test('takes now as a Date or as milliseconds', () => {
    const ms = Date.parse('2026-11-27T06:00:00-05:00');
    assert.equal(es('2026-11-26', ms).state, 'late');
    assert.equal(es('2026-11-26', ms - 1).state, 'early');
  });

  test('spring forward (Sunday 8 March 2026): 6:00 is 10:00 UTC once clocks go to EDT', () => {
    // Midnight is still EST (UTC-5).
    assert.equal(es('2026-03-07', '2026-03-08T04:59:59Z').state, 'fresh', '23:59:59 on the 7th');
    assert.equal(es('2026-03-07', '2026-03-08T05:00:00Z').state, 'early', '00:00 on the 8th');
    // 2:00 EST jumps to 3:00 EDT (UTC-4).
    assert.equal(es('2026-03-07', '2026-03-08T09:29:00Z').quiet, 'This morning’s edition lands around 5:30.', '5:29 EDT');
    assert.equal(es('2026-03-07', '2026-03-08T09:30:00Z').quiet, 'This morning’s edition is on its way.', '5:30 EDT');
    assert.equal(es('2026-03-07', '2026-03-08T09:59:59Z').state, 'early', '5:59:59 EDT');
    assert.equal(es('2026-03-07', '2026-03-08T10:00:00Z').state, 'late', '6:00 EDT (only 5:00 by EST)');
    assert.equal(es('2026-03-06', '2026-03-08T10:00:00Z').label, 'Friday’s top 3');
    assert.equal(es('2026-03-08', '2026-03-09T03:59:59Z').state, 'fresh', '23:59:59 EDT on the 8th');
    assert.equal(es('2026-03-08', '2026-03-09T04:00:00Z').state, 'early', '00:00 EDT on the 9th');
  });

  test('fall back (Sunday 1 November 2026): 6:00 is 11:00 UTC once clocks go back to EST', () => {
    // Midnight is still EDT (UTC-4).
    assert.equal(es('2026-10-31', '2026-11-01T03:59:59Z').state, 'fresh', '23:59:59 EDT on the 31st');
    assert.equal(es('2026-10-31', '2026-11-01T04:00:00Z').state, 'early', '00:00 EDT on the 1st');
    // 2:00 EDT goes back to 1:00 EST (UTC-5): the hour from 1:00 happens twice, both early.
    assert.equal(es('2026-10-31', '2026-11-01T05:30:00Z').state, 'early', '1:30 EDT');
    assert.equal(es('2026-10-31', '2026-11-01T06:30:00Z').state, 'early', '1:30 EST');
    assert.equal(es('2026-10-31', '2026-11-01T10:29:00Z').quiet, 'This morning’s edition lands around 5:30.', '5:29 EST');
    assert.equal(es('2026-10-31', '2026-11-01T10:59:59Z').state, 'early', '5:59:59 EST (already 6:59 by EDT)');
    assert.equal(es('2026-10-31', '2026-11-01T11:00:00Z').state, 'late', '6:00 EST');
    assert.equal(es('2026-11-01', '2026-11-02T04:30:00Z').state, 'fresh', '23:30 EST on the 1st (already the 2nd by EDT)');
    assert.equal(es('2026-11-01', '2026-11-02T05:00:00Z').state, 'early', '00:00 EST on the 2nd');
    assert.equal(es('2026-10-30', '2026-11-01T11:00:00Z').label, 'Friday’s top 3');
  });

  test('days between two dates count calendar days, across both DST changes', () => {
    assert.equal(daysBetween('2026-03-07', '2026-03-09'), 2);
    assert.equal(daysBetween('2026-10-31', '2026-11-02'), 2);
    assert.equal(daysBetween('2026-12-31', '2027-01-01'), 1);
    assert.equal(daysBetween('2028-02-28', '2028-03-01'), 2, 'a leap year');
    assert.equal(daysBetween('2026-11-28', '2026-11-27'), -1);
  });

  test("Toronto's date agrees with the server's, at midnight and across DST", () => {
    for (const iso of ['2026-11-28T04:59:59Z', '2026-11-28T05:00:00Z', '2026-03-08T04:59:59Z', '2026-03-08T05:00:00Z', '2026-11-01T03:59:59Z', '2026-11-01T04:00:00Z', '2026-11-02T04:59:59Z', '2026-11-02T05:00:00Z']) {
      assert.equal(torontoDate(Date.parse(iso)), serverTorontoDate(Date.parse(iso)), iso);
    }
  });

  test("the same answers whatever the machine's timezone", () => {
    const lib = JSON.stringify(path.join(REPO_ROOT, 'app/news-lib.js'));
    const cases = [['2026-11-26', '2026-11-27T05:59:00-05:00'], ['2026-11-26', '2026-11-27T06:00:00-05:00'], ['2026-11-27', '2026-11-28T01:00:00Z'],
      ['2026-03-07', '2026-03-08T10:00:00Z'], ['2026-10-31', '2026-11-01T10:59:59Z'], ['2026-11-20', '2026-11-27T10:00:00-05:00']];
    const script = [
      `import { editionState } from ${lib};`,
      `const cases = ${JSON.stringify(cases)};`,
      "console.log(JSON.stringify(cases.map(([edition, now]) => { const r = editionState({ news: { edition, stories: [{}, {}, {}] }, now: new Date(now) }); return [r.state, r.label]; })));",
    ].join('\n');
    const expected = [['early', 'Yesterday’s top 3'], ['late', 'Yesterday’s top 3'], ['fresh', 'Today’s top 3'], ['late', 'Yesterday’s top 3'], ['early', 'Yesterday’s top 3'], ['stale', 'The 20 November edition']];
    for (const tz of ['UTC', 'Asia/Tokyo', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ: tz }, encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(JSON.parse(run.stdout), expected, tz);
    }
  });
});

describe('what the page gets from the server', () => {
  test('the source header: only the values the server sends', () => {
    for (const v of ['live', 'last-good', 'sample', 'edition:2026-11-26.json']) assert.equal(newsSource(v), v);
    for (const v of [null, undefined, '', 'LIVE', ' live', 'live ', 'edition:', 'edition:latest.json', 'edition:2026-11-26.json<b>', 'sample\n', 42, {}]) assert.equal(newsSource(v), '', String(v));
  });

  test('an edition is an object with a list of stories; anything else is junk', () => {
    assert.equal(looksLikeEdition(SAMPLE), true);
    assert.equal(looksLikeEdition({ stories: [] }), true);
    for (const junk of [null, undefined, [], [SAMPLE], 'news', 0, {}, { stories: {} }, { stories: null }]) assert.equal(looksLikeEdition(junk), false, JSON.stringify(junk));
  });

  test("Wila's line drops \"today\" when the edition isn't today's", () => {
    const v = (total, readCount, minutes, minutesLeft) => ({ total, readCount, minutes, minutesLeft });
    assert.equal(newsLine(v(3, 0, 6, 6), { today: false }), 'Three stories, about 6 minutes.');
    assert.equal(newsLine(v(1, 0, 1, 1), { today: false }), 'One story, about 1 minute.');
    assert.equal(newsLine(v(3, 1, 6, 4), { today: false }), 'Two left, about 4 minutes.');
    assert.equal(newsLine(v(1, 1, 1, 0), { today: false }), "The top story is read. You're up to date.");
    assert.equal(newsLine(v(3, 0, 6, 6), { today: true }), 'Three stories today, about 6 minutes.');
  });

  test('thin: fewer than 3 top stories', () => {
    assert.equal(buildNewsView(SAMPLE, {}).thin, false);
    assert.equal(buildNewsView({ edition: '2026-12-07', note: 'x', stories: [story()] }, {}).thin, true);
    assert.equal(buildNewsView({ edition: '2026-12-07', note: 'x', stories: [] }, {}).thin, true);
  });
});

describe('asking the server again (a desk left on screen)', () => {
  const at = (iso) => new Date(iso);
  const ed = (date, extra = {}) => ({ desk: 'news', edition: date, note: '', stories: [story(), story({ id: 's2' }), story({ id: 's3' })], ...extra });

  test('the check times: midnight, and every 5 minutes from 5:30 to 6:30', () => {
    assert.deepEqual(CHECK_TIMES, ['00:00', '05:30', '05:35', '05:40', '05:45', '05:50', '05:55', '06:00', '06:05', '06:10', '06:15', '06:20', '06:25', '06:30']);
  });

  test('the next check, on Toronto clocks', () => {
    const next = (iso) => new Date(nextCheckAt(Date.parse(iso))).toISOString();
    assert.equal(next('2026-11-27T03:00:00-05:00'), '2026-11-27T10:30:00.000Z', '5:30');
    assert.equal(next('2026-11-27T05:29:59-05:00'), '2026-11-27T10:30:00.000Z');
    assert.equal(next('2026-11-27T05:30:00-05:00'), '2026-11-27T10:35:00.000Z', 'strictly after now');
    assert.equal(next('2026-11-27T05:58:00-05:00'), '2026-11-27T11:00:00.000Z', '6:00');
    assert.equal(next('2026-11-27T06:29:59-05:00'), '2026-11-27T11:30:00.000Z', '6:30');
    assert.equal(next('2026-11-27T06:30:00-05:00'), '2026-11-28T05:00:00.000Z', 'then midnight');
    assert.equal(next('2026-11-27T23:59:59-05:00'), '2026-11-28T05:00:00.000Z');
    assert.equal(next('2026-11-28T00:00:00-05:00'), '2026-11-28T10:30:00.000Z', 'then 5:30');
    assert.equal(next(new Date(Date.parse('2026-11-27T05:30:00-05:00')).toISOString()), '2026-11-27T10:35:00.000Z', 'a Date or ms');
    assert.equal(new Date(nextCheckAt(new Date('2026-11-27T05:31:00-05:00'))).toISOString(), '2026-11-27T10:35:00.000Z');
  });

  test('the next check across both DST changes in 2026', () => {
    const next = (iso) => new Date(nextCheckAt(Date.parse(iso))).toISOString();
    // 8 March: 2:00 EST jumps to 3:00 EDT.
    assert.equal(next('2026-03-07T23:30:00-05:00'), '2026-03-08T05:00:00.000Z', 'midnight is still EST');
    assert.equal(next('2026-03-08T01:00:00-05:00'), '2026-03-08T09:30:00.000Z', '5:30 EDT');
    assert.equal(next('2026-03-08T06:30:00-04:00'), '2026-03-09T04:00:00.000Z', 'midnight EDT');
    // 1 November: 2:00 EDT goes back to 1:00 EST.
    assert.equal(next('2026-10-31T23:30:00-04:00'), '2026-11-01T04:00:00.000Z', 'midnight is still EDT');
    assert.equal(next('2026-11-01T01:30:00-04:00'), '2026-11-01T10:30:00.000Z', '5:30 EST, from the first 1:30');
    assert.equal(next('2026-11-01T01:30:00-05:00'), '2026-11-01T10:30:00.000Z', 'and from the second');
    assert.equal(next('2026-11-01T23:30:00-05:00'), '2026-11-02T05:00:00.000Z', 'midnight EST');
  });

  test("a breaking story counts only on its own Toronto day", () => {
    const b = { at: '2026-11-27T12:04:00-05:00', headline: 'x' };
    assert.equal(isBreakingToday(b, at('2026-11-27T23:59:59-05:00')), true);
    assert.equal(isBreakingToday(b, at('2026-11-28T00:00:00-05:00')), false);
    assert.equal(isBreakingToday({ at: '2026-11-28T01:30:00+09:00' }, at('2026-11-27T12:00:00-05:00')), true, 'written in another zone');
    for (const junk of [null, {}, { at: 'noon' }, { at: '2026-02-30T12:00:00Z' }]) assert.equal(isBreakingToday(junk, at('2026-11-27T12:00:00-05:00')), false);
  });

  test('the sample never replaces a real edition the page has shown', () => {
    const real = ed('2026-11-26');
    const sample = { ...SAMPLE, sample: true };
    const next = ed('2026-11-27');
    assert.equal(keepEdition(real, sample), real);
    assert.equal(keepEdition(real, next), next);
    assert.equal(keepEdition(null, sample), sample, 'nothing yet: the sample');
    assert.equal(keepEdition(sample, sample), sample);
    assert.equal(keepEdition(sample, next), next, 'the first edition replaces the sample');
    assert.equal(keepEdition(real, { ...SAMPLE, sample: 'yes' }).edition, SAMPLE.edition, 'only sample: true is the sample');
  });

  test('singleFlight: one run at a time; the next call after it ends starts a new one', async () => {
    let runs = 0;
    let release;
    const run = singleFlight(() => { runs += 1; return new Promise((r) => { release = r; }); });
    const a = run();
    const b = run();
    assert.equal(a, b);
    await Promise.resolve();
    assert.equal(runs, 1);
    release('done');
    assert.equal(await a, 'done');
    const c = run();
    assert.notEqual(c, a);
    await Promise.resolve();
    assert.equal(runs, 2);
    release();
    await c;
    const seen = [];
    const withOptions = singleFlight(async (options) => { seen.push(options); });
    await Promise.all([withOptions({ xp: false }), withOptions({ xp: true })]);
    assert.deepEqual(seen, [{ xp: false }], 'the run gets the starting call\'s options; a joining call doesn\'t start another');
    await withOptions({ xp: true });
    assert.deepEqual(seen, [{ xp: false }, { xp: true }]);
    const failing = singleFlight(async () => { throw new Error('no'); });
    await assert.rejects(failing());
    await assert.rejects(failing(), 'a failed run does not stick');
  });

});

describe('what the page says while only the clock has moved (pageState)', () => {
  const ed = (date, n = 3, extra = {}) => ({ desk: 'news', edition: date, note: n < 3 ? 'Fewer.' : '', stories: Array.from({ length: n }, (_, i) => story({ id: `s${i + 1}` })), ...extra });
  const at = (iso) => Date.parse(iso);

  test('no answer yet, or the state is the same as at the last answer: editionState as it is', () => {
    const now = at('2026-11-27T10:00:00-05:00');
    assert.deepEqual(pageState({ news: ed('2026-11-27'), now }), { ...editionState({ news: ed('2026-11-27'), now }), held: false });
    assert.deepEqual(pageState({ news: ed('2026-11-26'), now, answeredAt: at('2026-11-27T09:00:00-05:00') }), { ...editionState({ news: ed('2026-11-26'), now }), held: false });
  });

  test("midnight passed since the answer: still fresh, but no day named, no panel", () => {
    const r = pageState({ news: ed('2026-11-26'), now: at('2026-11-27T07:10:00-05:00'), answeredAt: at('2026-11-26T23:00:00-05:00') });
    assert.deepEqual(r, { state: 'fresh', today: false, label: 'Top 3', status: null, quiet: '', held: true });
    assert.equal(newsLine({ total: 3, readCount: 0, minutes: 3, minutesLeft: 3 }, { today: r.today }), 'Three stories, about 3 minutes.');
  });

  test('6:00 passed since an early answer: still early, neutral, without the quiet line', () => {
    const r = pageState({ news: ed('2026-11-26'), now: at('2026-11-27T06:20:00-05:00'), answeredAt: at('2026-11-27T05:40:00-05:00') });
    assert.deepEqual(r, { state: 'early', today: false, label: 'Top 3', status: null, quiet: '', held: true });
  });

  test('the neutral heading follows the count', () => {
    const held = (n) => pageState({ news: ed('2026-11-26', n), now: at('2026-11-27T07:10:00-05:00'), answeredAt: at('2026-11-26T23:00:00-05:00') }).label;
    assert.equal(held(2), 'Top 2');
    assert.equal(held(1), 'Top story');
    assert.equal(held(0), 'This edition');
  });

  test("the sample and can't-reach don't move with the clock, so they are never held", () => {
    const now = at('2026-11-28T07:00:00-05:00');
    const answeredAt = at('2026-11-27T23:00:00-05:00');
    assert.equal(pageState({ news: { ...SAMPLE, sample: true }, now, answeredAt }).held, false);
    assert.equal(pageState({ news: ed('2026-11-27'), fetchFailed: true, now, answeredAt }).state, 'unreachable');
    assert.equal(pageState({ news: ed('2026-11-27'), fetchFailed: true, now, answeredAt }).held, false);
  });
});

describe('a real edition seen before (seenRealEdition), so the sample never says "first edition"', () => {
  test("a real read or a dismissed breaking story counts; the sample's own reads don't", () => {
    assert.equal(seenRealEdition({ read: { '2026-11-25/s1': 1 } }), true);
    assert.equal(seenRealEdition({ read: {}, dismissed: { '2026-11-25T12:04:00-05:00': 1 } }), true);
    assert.equal(seenRealEdition({ read: { '2026-12-07/sample-s1': 1, '2026-12-07/sample-m3': 2 } }), false);
    assert.equal(seenRealEdition({ read: { '2026-12-07/sample-s1': 1, '2026-12-07/s1': 2 } }), true);
    assert.equal(seenRealEdition({ read: { 'not a key': 1 }, dismissed: { noon: 1 } }), false);
    for (const junk of [null, undefined, {}, { read: [] }, 'state']) assert.equal(seenRealEdition(junk), false);
  });

  test('then the sample panel says "for now" and "next edition"', () => {
    const now = Date.parse('2026-11-27T10:00:00-05:00');
    const news = { ...SAMPLE, sample: true };
    assert.deepEqual(editionState({ news, now, seenReal: true }).status, { lead: 'These are sample stories for now.', text: 'The next real edition will replace them.' });
    assert.match(editionState({ news, now }).status.text, /first real edition/);
    assert.deepEqual(pageState({ news, now, seenReal: true }).status, editionState({ news, now, seenReal: true }).status);
  });
});
