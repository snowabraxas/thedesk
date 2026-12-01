// The News desk's pure logic: no DOM, no network. Imported by news.js in the browser and by the tests in Node.
//
// Everything in an edition or a breaking story is untrusted agent text. These functions only pass
// it through as plain strings (collapsed to one line, never markup); news.js escapes every one of
// them before it touches HTML, and links go through safeUrl.
import { DATE_TIME_PARTS, isCalendarDate, isDateTime, safeUrl } from './lib.js';

export const NEWS_TIME_ZONE = 'America/Toronto';
/** The contract's caps: 3 top stories, up to 7 on the shelf, up to 8 sources a story. */
export const MAX_STORIES = 3;
export const MAX_MORE = 7;
export const MAX_SOURCES = 8;
export const WORDS_PER_MINUTE = 200;
/** XP for reading a story, the same as an article on the Product Feed. */
export const READ_XP = 10;

export const REGION_LABEL = Object.freeze({ us: 'United States', china: 'China', eu: 'European Union', global: 'Global', other: 'Elsewhere' });
export const KIND_LABEL = Object.freeze({ launch: 'Launch', policy: 'Policy', research: 'Research', deal: 'Deal', event: 'Event' });
const REGION_ORDER = Object.keys(REGION_LABEL);
const KIND_ORDER = Object.keys(KIND_LABEL);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isPlainObject(o) && typeof k === 'string' && Object.hasOwn(o, k);
const list = (v) => (Array.isArray(v) ? v : []);

/** Agent text as one tidy line of plain text: strings and finite numbers only, whitespace collapsed. */
export function text(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
}

/* ================= dates and keys (the same rules as server/state-store.js) ================= */

// isCalendarDate, isDateTime and DATE_TIME_PARTS live in lib.js (the state client needs them too).
export { DATE_TIME_PARTS, isCalendarDate, isDateTime };

const STORY_ID = /^[A-Za-z0-9_-]{1,40}$/;
const STORY_KEY = /^(\d{4}-\d{2}-\d{2})\/[A-Za-z0-9_-]{1,40}$/;

/**
 * The key a story is saved under: "<edition>/<story id>", like "2026-12-07/s1" (ids repeat every
 * morning). A story in The Desk's sample edition is "<edition>/sample-<id>", so reading the sample
 * never marks the agent's real stories of that day as read. null when the edition or id doesn't fit
 * the server's rule, so a key the server would refuse never reaches the saved state (one refused
 * key would stop every later save).
 */
export function storyKey(edition, id, { sample = false } = {}) {
  if (!isCalendarDate(edition) || typeof id !== 'string' || !STORY_ID.test(id)) return null;
  const key = `${edition}/${sample ? `sample-${id}` : id}`;
  return isStoryKey(key) ? key : null;
}
export function isStoryKey(k) {
  return typeof k === 'string' && STORY_KEY.test(k) && isCalendarDate(k.slice(0, 10));
}
const isTime = (v) => (typeof v === 'number' && Number.isFinite(v)) || isDateTime(v);

/* ================= Snow's News state ================= */

/** read and awarded: { "<edition>/<id>": time }; dismissed: { "<breaking at>": time }; shelfOpen: the shelf was left open. */
export const blankNewsState = () => ({ read: {}, dismissed: {}, shelfOpen: false, awarded: {} });

// Only entries the server accepts: one bad key would make every later PUT fail with a 400.
function timesWhere(value, isKey) {
  const out = {};
  if (!isPlainObject(value)) return out;
  for (const [k, time] of Object.entries(value)) if (isKey(k) && isTime(time)) out[k] = time;
  return out;
}

/**
 * Turns what GET /api/news/state answered into a usable state. Known keys are cleaned (entries the
 * server would refuse are dropped, a wrong type becomes blank); unknown keys are kept, so a newer
 * page's data isn't thrown away on save.
 */
export function normalizeNewsState(raw) {
  const N = blankNewsState();
  if (!isPlainObject(raw)) return N;
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'read' || k === 'awarded') N[k] = timesWhere(v, isStoryKey);
    else if (k === 'dismissed') N.dismissed = timesWhere(v, isDateTime);
    else if (k === 'shelfOpen') N.shelfOpen = v === true;
    else if (k !== '__proto__') N[k] = v;
  }
  return N;
}

/**
 * Folds the server's copy into this tab's state before paying for a read: `awarded` and `dismissed`
 * become the union of both, so a story another tab already paid for counts here. `read` and
 * `shelfOpen` stay this tab's, so un-marking still works. (Saves are merged on the server too:
 * server/state-store.js.)
 * @returns the local state, changed in place
 */
export function mergeNewsState(local, server) {
  for (const key of ['awarded', 'dismissed']) {
    if (!isPlainObject(local[key])) local[key] = {};
    const theirs = isPlainObject(server) && isPlainObject(server[key]) ? server[key] : {};
    for (const [k, time] of Object.entries(theirs)) if (!Object.hasOwn(local[key], k)) local[key][k] = time;
  }
  return local;
}

/**
 * Marks a story read, or unread if it was read. Reading pays XP once per story key, ever: the key
 * goes into `awarded` the first time, so un-marking and re-marking never pays twice.
 * canAward false (Snow's saved state couldn't be opened) marks it read without paying or recording.
 * @returns {{ read: boolean, award: boolean }} award: pay READ_XP now.
 */
export function toggleRead(N, key, { now = Date.now(), canAward = true } = {}) {
  if (!isStoryKey(key)) return { read: false, award: false };
  if (has(N.read, key)) {
    delete N.read[key];
    return { read: false, award: false };
  }
  return markStoryRead(N, key, { now, canAward });
}

/** Marks a story read (it stays read if it already was) and pays if it hasn't been paid. Same rules as toggleRead. */
export function markStoryRead(N, key, { now = Date.now(), canAward = true } = {}) {
  if (!isStoryKey(key)) return { read: false, award: false };
  if (!has(N.read, key)) N.read[key] = now;
  if (!isPlainObject(N.awarded)) N.awarded = {};
  const award = canAward && !has(N.awarded, key);
  if (award) N.awarded[key] = now;
  return { read: true, award };
}

/**
 * Marks a story read or unread like toggleRead, but before paying it checks the server's copy, so a
 * story another tab already paid for doesn't pay again here. Read or unread is decided when Snow
 * clicks: a reload that lands during the check can't turn "Mark read" into an un-mark. getState
 * returns the current state (the page may swap it for a reloaded one while the check is on its way).
 * peek() reads the server's copy ({ ok, state }); also() runs alongside it (the page picks up the
 * latest XP). If the copy can't be read, the story is marked read without paying.
 * @returns {Promise<{ read: boolean, award: boolean }>}
 */
export async function readStory(getState, key, { canPay = true, peek, also = async () => {} }) {
  if (!isStoryKey(key)) return { read: false, award: false };
  const N = getState();
  if (has(N.read, key)) return toggleRead(N, key);
  let pay = canPay && !has(N.awarded, key);
  if (pay) {
    const [server] = await Promise.all([peek(), also()]);
    if (server && server.ok) mergeNewsState(getState(), server.state);
    else pay = false;
  }
  return markStoryRead(getState(), key, { canAward: pay });
}

/* ================= reading time ================= */

const wordsIn = (v) => (text(v).match(/\S+/g) || []).length;

/** Minutes to read a story on the page (headline, summary, why, skeptic) at about 200 words a minute; at least 1. */
export function readingMinutes(story) {
  const s = isPlainObject(story) ? story : {};
  const words = wordsIn(s.headline) + wordsIn(s.summary) + wordsIn(s.why) + wordsIn(s.skeptic);
  return Math.max(1, Math.ceil(words / WORDS_PER_MINUTE));
}

/* ================= the edition as the page shows it ================= */

export const regionOf = (v) => (has(REGION_LABEL, v) ? v : 'other');
/** The kind as a label: the five kinds by name, anything else capitalised, nothing for none. */
export function kindLabel(v) {
  if (has(KIND_LABEL, v)) return KIND_LABEL[v];
  const t = text(v).slice(0, 30);
  return t ? t[0].toUpperCase() + t.slice(1) : '';
}

/** A story's sources: each with a name to show (never the link itself) and its link, or null when the link isn't safe. */
export function sourcesOf(sources) {
  return list(sources)
    .filter(isPlainObject)
    .slice(0, MAX_SOURCES)
    .map((src, i) => ({ name: text(src.name) || `Source ${i + 1}`, url: safeUrl(src.url) }));
}

const rankOf = (v) => (Number.isInteger(v) && v > 0 ? v : null);

function storyView(raw, edition, read, sample) {
  const s = isPlainObject(raw) ? raw : {};
  const key = storyKey(edition, s.id, { sample });
  const region = regionOf(s.region);
  return {
    id: text(s.id),
    key,
    rank: rankOf(s.rank),
    headline: text(s.headline),
    summary: text(s.summary),
    why: text(s.why),
    skeptic: text(s.skeptic),
    region,
    regionLabel: REGION_LABEL[region],
    kind: has(KIND_LABEL, s.kind) ? s.kind : '',
    kindLabel: kindLabel(s.kind),
    minutes: readingMinutes(s),
    sources: sourcesOf(s.sources),
    read: key !== null && has(read, key),
  };
}

// Rank order; a story without a usable rank goes after the ranked ones, in the order it came.
function inRankOrder(stories, max) {
  const big = Number.MAX_SAFE_INTEGER;
  return stories
    .map((s, i) => ({ s, i }))
    .sort((a, b) => (a.s.rank ?? big) - (b.s.rank ?? big) || a.i - b.i)
    .slice(0, max)
    .map(({ s }, i) => ({ ...s, position: i + 1 }));
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/**
 * Everything the News page draws from an edition and Snow's News state.
 * - sample: The Desk's own sample edition (story keys are "<edition>/sample-<id>", and reading pays no XP)
 * - top: the top stories in rank order (at most 3), each with `position` (1, 2, 3: the number on its card)
 * - more: the shelf, in rank order (at most 7)
 * - thin: fewer than 3 top stories (the contract then needs a note, which the page shows above them)
 * - readCount / total: top stories read, for "N of 3 read"; minutes / minutesLeft: reading time of the top stories
 * - glance: stories (top and shelf), sources (different source names), regions and kinds with counts
 * Every text field is plain text to escape; every source url is safe or null.
 */
export function buildNewsView(news, state) {
  const n = isPlainObject(news) ? news : {};
  const read = isPlainObject(state) && isPlainObject(state.read) ? state.read : {};
  const edition = isCalendarDate(n.edition) ? n.edition : '';
  const sample = n.sample === true;
  const top = inRankOrder(list(n.stories).map((s) => storyView(s, edition, read, sample)), MAX_STORIES);
  const more = inRankOrder(list(n.more).map((s) => storyView(s, edition, read, sample)), MAX_MORE);
  const all = [...top, ...more];

  const regions = REGION_ORDER.map((region) => ({ region, label: REGION_LABEL[region], count: all.filter((s) => s.region === region).length })).filter((r) => r.count);
  const most = Math.max(1, ...regions.map((r) => r.count));
  const kinds = new Map();
  for (const s of all) if (s.kindLabel) kinds.set(s.kindLabel, { kind: s.kind, label: s.kindLabel, count: (kinds.get(s.kindLabel)?.count || 0) + 1 });
  const kindRank = (k) => (KIND_ORDER.includes(k.kind) ? KIND_ORDER.indexOf(k.kind) : KIND_ORDER.length);

  return {
    edition,
    sample,
    note: text(n.note),
    top,
    more,
    thin: top.length < MAX_STORIES,
    total: top.length,
    readCount: top.filter((s) => s.read).length,
    minutes: sum(top.map((s) => s.minutes)),
    minutesLeft: sum(top.filter((s) => !s.read).map((s) => s.minutes)),
    glance: {
      stories: all.length,
      sources: new Set(all.flatMap((s) => s.sources.map((src) => src.name.toLowerCase()))).size,
      regions: regions.map((r) => ({ ...r, share: r.count / most })),
      kinds: [...kinds.values()].sort((a, b) => b.count - a.count || kindRank(a) - kindRank(b)),
    },
  };
}

/* ================= the words at the top ================= */

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const numberWord = (n) => NUMBER_WORDS[n] ?? String(n);
const minutesText = (m) => `about ${m} minute${m === 1 ? '' : 's'}`;

/**
 * Wila's one line, from the top stories and what Snow has read:
 * "Three stories today, about 4 minutes." / "Two left, about 3 minutes." / "All three read. You're up to date."
 * today: false when the edition isn't today's (editionState), so the line doesn't say "today":
 * "Three stories, about 4 minutes." / "The top story is read. You're up to date."
 */
export function newsLine(view, { today = true } = {}) {
  const { total = 0, readCount = 0, minutes = 0, minutesLeft = 0 } = isPlainObject(view) ? view : {};
  if (!total) return 'No top stories in this edition.';
  if (!readCount) return `${numberWord(total)} ${total === 1 ? 'story' : 'stories'}${today ? ' today' : ''}, ${minutesText(minutes)}.`;
  if (readCount < total) return `${numberWord(total - readCount)} left, ${minutesText(minutesLeft)}.`;
  if (total === 1) return `${today ? "Today's" : 'The top'} story is read. You're up to date.`;
  return `All ${numberWord(total).toLowerCase()} read. You're up to date.`;
}

const hourFormat = new Intl.DateTimeFormat('en-CA', { timeZone: NEWS_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function torontoClock(ms) {
  const p = Object.fromEntries(hourFormat.formatToParts(new Date(ms)).map(({ type, value }) => [type, value]));
  return { hour: Number(p.hour) % 24, hh: String(Number(p.hour) % 24).padStart(2, '0'), mm: p.minute };
}

/** "Good morning, Snow" (5:00 to 11:59 in Toronto), "Good afternoon" (to 16:59), "Good evening" (to 23:59), "Hello" overnight. */
export function greeting(now = new Date()) {
  const { hour } = torontoClock(now.valueOf());
  if (hour >= 5 && hour < 12) return 'Good morning, Snow';
  if (hour >= 12 && hour < 17) return 'Good afternoon, Snow';
  if (hour >= 17) return 'Good evening, Snow';
  return 'Hello, Snow';
}

const dayFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
/**
 * "Monday 7 December · Morning edition"; with the year when the edition isn't from this year in Toronto
 * ("Tuesday 1 January 2019 · Morning edition"); just "Morning edition" without a usable date.
 * now: the moment that decides "this year" (tests inject it).
 */
export function editionLine(edition, now = Date.now()) {
  if (!isCalendarDate(edition)) return 'Morning edition';
  const [y, m, d] = edition.split('-').map(Number);
  const p = Object.fromEntries(dayFormat.formatToParts(new Date(Date.UTC(y, m - 1, d, 12))).map(({ type, value }) => [type, value]));
  const year = edition.slice(0, 4) === torontoDate(now).slice(0, 4) ? '' : ` ${y}`;
  return `${p.weekday} ${p.day} ${p.month}${year} · Morning edition`;
}

/**
 * The date line over the edition: the edition's own date, but today's (Toronto) while The Desk's sample
 * shows, since the sample's date is made up (data/samples/news.sample.json is dated a week ahead).
 */
export function dateLine(view, now = Date.now()) {
  return editionLine(view && view.sample ? torontoDate(now) : view && view.edition, now);
}

/* ================= friendly states: late, early, stale, sample, can't reach (N7) ================= */

/** The agent's morning edition lands around 5:30 Toronto time (agents/news/AGENTS.md). */
export const EDITION_LANDS_AT = '5:30';
const LANDS_MINUTE = 5 * 60 + 30;
/** From 6:00 Toronto time, an edition older than today means today's is late. Before that, yesterday's is normal. */
const LATE_FROM_MINUTE = 6 * 60;
/** From 7 days old, an edition is named by its date ("The 20 November edition"), not its weekday ("Friday's"), which would be ambiguous. */
const NAME_BY_DATE_FROM_DAYS = 7;

const torontoDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: NEWS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
/** The calendar day in Toronto at a moment (a Date or milliseconds), as YYYY-MM-DD, whatever the machine's timezone. */
export function torontoDate(now) {
  const p = Object.fromEntries(torontoDayFormat.formatToParts(new Date(now.valueOf())).map(({ type, value }) => [type, value]));
  return `${p.year}-${p.month}-${p.day}`;
}

const utcNoon = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 12);
};
/** Whole days from one YYYY-MM-DD to a later one (negative when `from` is later). Calendar days, so DST never shifts it. */
export function daysBetween(from, to) {
  return Math.round((utcNoon(to) - utcNoon(from)) / 86_400_000);
}

const dateNameFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
function dateParts(date) {
  return Object.fromEntries(dateNameFormat.formatToParts(new Date(utcNoon(date))).map(({ type, value }) => [type, value]));
}

/** The values the server sends in X-Desk-News-Source. Anything else (a proxy, a missing header) is ''. */
const NEWS_SOURCE = /^(live|last-good|sample|edition:\d{4}-\d{2}-\d{2}\.json)$/;
/** Which file the edition came from, from the X-Desk-News-Source header: "live", "last-good", "edition:<YYYY-MM-DD.json>", "sample", or ''. */
export function newsSource(header) {
  return typeof header === 'string' && NEWS_SOURCE.test(header) ? header : '';
}

/** True when what GET /api/news answered can be an edition (an object with a list of stories). Anything else is junk: treated as a failed fetch. */
export function looksLikeEdition(d) {
  return isPlainObject(d) && Array.isArray(d.stories);
}

// How old an edition is: 1 yesterday, 0 today, -1 one day ahead (a clock a little ahead counts as
// today); further ahead is a mistake, named by its date like a week-old edition.
const isToday = (age) => age === 0 || age === -1;
const namedByDate = (age) => age >= NAME_BY_DATE_FROM_DAYS || age < -1;
function longDate(date, today) {
  const p = dateParts(date);
  return `${p.day} ${p.month}${p.year === today.slice(0, 4) ? '' : ` ${p.year}`}`;
}

/**
 * What to call the edition on the page, from its date and how many top stories it has.
 * whose: "Today’s", "Yesterday’s", "Thursday’s" (2 to 6 days old); from 7 days old, or more than a
 * day ahead, it is named by its date instead: "The 20 November edition" ("The 20 November 2025
 * edition" in another year).
 */
function editionLabel(date, today, count) {
  const age = date ? daysBetween(date, today) : 0;
  if (namedByDate(age)) return { label: `The ${longDate(date, today)} edition`, plural: false };
  let whose = 'Today’s';
  if (age === 1) whose = 'Yesterday’s';
  else if (age > 1) whose = `${dateParts(date).weekday}’s`;
  if (count >= 2) return { label: `${whose} top ${count}`, plural: true };
  return { label: count === 1 ? `${whose} top story` : `${whose} edition`, plural: false };
}

const STATUS = Object.freeze({
  unreachable: { lead: 'I can’t reach the News desk right now.', text: 'I’ll try again when you come back.' },
  sample: { lead: 'These are sample stories, so you can see how the desk works.', text: 'Your News agent’s first edition will replace them.' },
  // The sample again, after a real edition was seen (the server fell back to it): never "first".
  sampleAgain: { lead: 'These are sample stories for now.', text: 'Your News agent’s next edition will replace them.' },
  late: { lead: 'Today’s edition is still being written.', text: 'Wila will let you know when it lands.' },
  stale: { text: 'Wila will let you know when one lands.' },
});

/**
 * Which friendly state the News page is in. All dates and hours are Toronto time.
 *   fresh        today's edition (one dated a day ahead counts as today: a clock a little ahead)
 *   early        yesterday's edition before 6:00: normal, today's lands around 5:30
 *   late         yesterday's edition from 6:00 on: today's hasn't landed
 *   stale        an edition older than yesterday, at any hour ("No new edition since Thursday."),
 *                or one dated more than a day ahead (a mistake: named by its date)
 *   sample       The Desk's own sample edition (the body says "sample": true; nothing else decides it).
 *                Its panel says "first edition" only while no real edition has been seen (seenReal).
 *   unreachable  the last GET /api/news failed (network, an error status or junk), or there is no
 *                edition at all; whatever edition was showing stays on the page
 *
 * @param {{ news?: object | null, fetchFailed?: boolean, now?: Date | number, seenReal?: boolean }} input
 *   news: the edition the page has (kept from before when the last fetch failed); now: the moment to
 *   judge by (tests inject it); seenReal: a real edition has been seen (this visit, or Snow's saved
 *   News state says so: seenRealEdition).
 * @returns {{
 *   state: 'fresh' | 'early' | 'late' | 'stale' | 'sample' | 'unreachable',
 *   today: boolean,   the edition shown is today's (or the sample), so "today" wording fits
 *   label: string,    the heading over the top stories: "Today’s top 3", "Yesterday’s top story", "Thursday’s edition", "The 20 November edition"
 *   status: { lead: string, text: string } | null,   the status panel (late, stale, sample, can't reach), else null
 *   quiet: string,    a quiet line for Wila before 6:00 ("This morning’s edition lands around 5:30."), else ''
 * }}
 * Every string is our own copy, never agent text.
 */
export function editionState({ news = null, fetchFailed = false, now = Date.now(), seenReal = false } = {}) {
  const n = looksLikeEdition(news) ? news : null;
  const sample = !!n && n.sample === true;
  const today = torontoDate(now);
  const date = n && isCalendarDate(n.edition) && !sample ? n.edition : '';
  const age = date ? daysBetween(date, today) : 0;
  const { hour, mm } = torontoClock(now.valueOf());
  const minute = hour * 60 + Number(mm);
  const count = n ? Math.min(MAX_STORIES, n.stories.length) : 0;
  const { label, plural } = editionLabel(date, today, count);

  let state = 'fresh';
  if (fetchFailed || !n) state = 'unreachable';
  else if (sample) state = 'sample';
  else if (age === 1) state = minute < LATE_FROM_MINUTE ? 'early' : 'late';
  else if (!isToday(age)) state = 'stale';

  let status = null;
  const below = `${label} ${plural ? 'are' : 'is'} below in the meantime.`;
  if (state === 'unreachable') status = { ...STATUS.unreachable };
  else if (state === 'sample') status = { ...STATUS[seenReal ? 'sampleAgain' : 'sample'] };
  else if (state === 'late' || (state === 'stale' && age < 0)) status = { lead: STATUS.late.lead, text: `${STATUS.late.text} ${below}` };
  else if (state === 'stale') status = { lead: `No new edition since ${namedByDate(age) ? longDate(date, today) : dateParts(date).weekday}.`, text: STATUS.stale.text };

  let quiet = '';
  if (state === 'early') quiet = minute < LANDS_MINUTE ? `This morning’s edition lands around ${EDITION_LANDS_AT}.` : 'This morning’s edition is on its way.';

  return { state, today: isToday(age), label, status, quiet };
}

/**
 * True when a real edition is dated more than a day ahead of today in Toronto (a wrong clock somewhere):
 * editionState calls it stale, but its page says today's edition is still being written, so the room
 * says "Not ready yet" for it, not "No new edition".
 */
export function editionAhead(news, now = Date.now()) {
  const n = looksLikeEdition(news) && news.sample !== true ? news : null;
  return !!n && isCalendarDate(n.edition) && daysBetween(n.edition, torontoDate(now)) < -1;
}

/** The heading while the page holds a state only the clock has moved on (pageState): no day named. */
function neutralLabel(count) {
  if (count >= 2) return `Top ${count}`;
  return count === 1 ? 'Top story' : 'This edition';
}

/**
 * What the page says: editionState now, unless only the clock has moved the state on since the server
 * last answered (answeredAt: ms), as when today's edition became yesterday's at midnight or early
 * became late at 6:00. Then nothing new is claimed until the server is asked: the state stays the one
 * last answered (held: true), with neutral words: no day in the heading ("Top 3"), none in Wila's line
 * (today: false), no panel and no quiet line. So "late" is never said, or read out, before asking, and
 * yesterday's edition is never called "Today's top 3".
 * @returns editionState's answer, plus held: boolean
 */
export function pageState({ news = null, fetchFailed = false, now = Date.now(), answeredAt = null, seenReal = false } = {}) {
  const current = editionState({ news, fetchFailed, now, seenReal });
  if (answeredAt === null) return { ...current, held: false };
  const then = editionState({ news, fetchFailed, now: answeredAt, seenReal });
  if (then.state === current.state) return { ...current, held: false };
  const count = looksLikeEdition(news) ? Math.min(MAX_STORIES, news.stories.length) : 0;
  return { ...then, held: true, today: false, label: neutralLabel(count), status: null, quiet: '' };
}

/**
 * True when Snow's saved News state shows a real edition was seen before: a read story that isn't the
 * sample's ("<edition>/<id>", not "<edition>/sample-<id>"), or a dismissed breaking story (only the
 * agent sends those). Then the sample, if the server falls back to it, never says "first edition".
 */
export function seenRealEdition(state) {
  const keys = (key) => (isPlainObject(state) && isPlainObject(state[key]) ? Object.keys(state[key]) : []);
  return keys('read').some((k) => isStoryKey(k) && !k.slice(11).startsWith('sample-')) || keys('dismissed').some(isDateTime);
}

/**
 * The edition to keep when GET /api/news answers: the answer, except that The Desk's sample never
 * replaces a real edition this page has already shown (the server falls back to it only when it has
 * nothing valid; the real one, now late or stale, says more).
 */
export function keepEdition(current, incoming) {
  if (looksLikeEdition(incoming) && incoming.sample === true && looksLikeEdition(current) && current.sample !== true) return current;
  return incoming;
}

/* ================= when to ask the server again (a desk left on screen) ================= */

/** The Toronto times at which a desk left on screen asks again: midnight, then every 5 minutes from 5:30 to 6:30 (the edition lands around 5:30). */
export const CHECK_TIMES = Object.freeze(['00:00', ...Array.from({ length: 13 }, (_, i) => {
  const m = 5 * 60 + 30 + i * 5;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
})]);

const wallFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: NEWS_TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
// Toronto's wall clock at a moment, written as if it were UTC (so the difference is the offset).
function torontoWall(ms) {
  const p = Object.fromEntries(wallFormat.formatToParts(new Date(ms)).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) + (ms % 1000 + 1000) % 1000;
}
/** The moment Toronto's clock reads hh:mm on a day (for times DST never skips: midnight and 5:30 to 6:30). */
function torontoMoment(date, hhmm) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let t = wall + 5 * 3_600_000;
  for (let i = 0; i < 3; i++) t = wall - (torontoWall(t) - t);
  return t;
}

/** The next moment after `now` (ms) when a desk left on screen should ask again (CHECK_TIMES, Toronto time). */
export function nextCheckAt(now) {
  const ms = now.valueOf();
  const today = torontoDate(ms);
  const tomorrow = new Date(utcNoon(today) + 86_400_000).toISOString().slice(0, 10);
  for (const date of [today, tomorrow]) {
    for (const t of CHECK_TIMES) {
      const at = torontoMoment(date, t);
      if (at > ms) return at;
    }
  }
  return torontoMoment(tomorrow, CHECK_TIMES[0]) + 86_400_000; // not reached
}

/**
 * One run at a time: calling it while a run is out returns that run's promise instead of starting
 * another. The run gets the arguments of the call that started it; a call that joins one doesn't.
 * (Overlapping fetches that do both run keep their answers in order with lib.js's newestAnswer.)
 */
export function singleFlight(fn) {
  let running = null;
  return (...args) => {
    if (!running) running = Promise.resolve().then(() => fn(...args)).finally(() => { running = null; });
    return running;
  };
}

/* ================= breaking ================= */

/**
 * True when the breaking story's `at` falls on today in Toronto. The server only sends today's, but a
 * page left open past midnight still holds yesterday's: it hides it until the server is asked again.
 */
export function isBreakingToday(breaking, now = Date.now()) {
  return isPlainObject(breaking) && isDateTime(breaking.at) && torontoDate(Date.parse(breaking.at)) === torontoDate(now);
}

/** True when there is a breaking story to show: it has a real `at` and a headline, and Snow hasn't dismissed that `at`. */
export function isBreakingVisible(breaking, state) {
  if (!isPlainObject(breaking) || !isDateTime(breaking.at) || !text(breaking.headline)) return false;
  return !has(isPlainObject(state) ? state.dismissed : null, breaking.at);
}

/** "12:04": the breaking story's time on a Toronto clock (24-hour). '' when `at` isn't a real moment. */
export function breakingTime(at) {
  if (!isDateTime(at)) return '';
  const { hh, mm } = torontoClock(Date.parse(at));
  return `${hh}:${mm}`;
}

/** The breaking story as the banner shows it: time, headline, and its first source with a safe link (or null). */
export function breakingView(breaking) {
  const b = isPlainObject(breaking) ? breaking : {};
  const [first = null] = sourcesOf(b.sources);
  return { at: typeof b.at === 'string' ? b.at : '', time: breakingTime(b.at), headline: text(b.headline), source: first };
}

/** Dismisses a breaking story for good: dismissed[at] = now. Returns false when there was nothing to dismiss. */
export function dismissBreaking(N, at, now = Date.now()) {
  if (!isDateTime(at) || has(N.dismissed, at)) return false;
  N.dismissed[at] = now;
  return true;
}

/* ================= for the TV in the room (N5) ================= */

/**
 * What the TV shows in the room: unread top stories in the edition, and whether a breaking story
 * is waiting that Snow hasn't dismissed. sample: the edition is The Desk's sample, not the agent's.
 * loaded: there is an edition (one that couldn't be fetched leaves none), so the room's desk list can
 * tell "not ready yet" from an edition with no stories.
 * stale: the News page is in its stale state (an edition older than yesterday: "No new edition since
 * Tuesday."), so the room doesn't call its unread stories new (N7; the caller knows the page's state).
 * ahead: stale because it is dated more than a day ahead (the page says today's is still being written).
 * stateMissing: false here; true from tvSignalsWithoutState.
 * @returns {{ unread: number, total: number, breaking: boolean, sample: boolean, loaded: boolean, stale: boolean, ahead: boolean, stateMissing: boolean }}
 */
export function tvSignals(news, breaking, state, { stale = false, ahead = false } = {}) {
  const v = buildNewsView(news, state);
  return { unread: v.total - v.readCount, total: v.total, breaking: isBreakingVisible(breaking, state), sample: v.sample, loaded: v.edition !== '', stale: stale === true, ahead: stale === true && ahead === true, stateMissing: false };
}

/**
 * The same, when Snow's News state couldn't load (her reads and dismissals are unknown): no stories are
 * counted (unread 0, so the TV doesn't glow), but whether an edition loaded and a breaking story that is
 * known still count, as the News page shows them. stateMissing: true, so the room says nothing about reads.
 */
export function tvSignalsWithoutState(news, breaking) {
  const v = buildNewsView(news, null);
  return { unread: 0, total: 0, breaking: isBreakingVisible(breaking, null), sample: v.sample, loaded: v.edition !== '', stale: false, ahead: false, stateMissing: true };
}
