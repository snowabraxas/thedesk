#!/usr/bin/env node
// npm run feed:gather   (node agents/product-feed/gather.js; DESK_HOME picks the house, default ~/agent-house)
//
// The plain-code half of the Product Feed agent's morning. It reads the live reading list,
// fetches every feed, looks at the sites that have no feed, drops what is older than 72 hours or
// was sent in the last 14 days, and writes what's left to work/candidates.json for the agent
// (agents/product-feed/AGENTS.md says what the agent does with it). No model is involved here.
//
// Files under $DESK_HOME/desks/product-feed/:
//   sources.yaml          the live reading list (copied from the repo's default when missing)
//   work/seen.json        every link seen in the last 60 days, so an undated item or a site's
//                         links count as new only once
//   work/candidates.json  today's candidates, for the agent
//   sources-status.json   how each source did, for The Desk (story P2)
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileAtomic } from '../../server/atomic-file.js';
import { REPO_ROOT, editionsDir, feedPath, productFeedDir, resolveDeskHome } from '../../server/config.js';
import { localTimestamp } from '../../server/log-file.js';
import { torontoDate } from '../../server/news.js';
import { isHttpsLink, linkKey, plain, readJsonFile, show } from '../../server/schema-common.js';
import { cleanText, parseFeed } from './feed-parser.js';
import { findArticleLinks, findFeedLinks } from './site-links.js';
import { SourcesError, parseSources } from './sources-yaml.js';

export const USER_AGENT = 'Mozilla/5.0 (compatible; TheDeskFeedReader/0.1)';
const ACCEPT = 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.8, */*;q=0.5';
export const MAX_BODY_BYTES = 4 * 1024 * 1024;
export const MAX_CANDIDATES = 60;
export const SEEN_DAYS = 60;
export const FETCH_TIMEOUT_MS = 20_000;
const MAX_SEEN = 20_000;
const AT_A_TIME = 4;
const DAY_MS = 24 * 60 * 60 * 1000;
const EDITION_NAME = /^(\d{4}-\d{2}-\d{2})\.json$/;

export const workDir = (deskHome) => path.join(productFeedDir(deskHome), 'work');
export const sourcesPath = (deskHome) => path.join(productFeedDir(deskHome), 'sources.yaml');
export const sourcesStatusPath = (deskHome) => path.join(productFeedDir(deskHome), 'sources-status.json');
export const seenPath = (deskHome) => path.join(workDir(deskHome), 'seen.json');
export const candidatesPath = (deskHome) => path.join(workDir(deskHome), 'candidates.json');
export const defaultSourcesPath = (repoRoot = REPO_ROOT) => path.join(repoRoot, 'agents', 'product-feed', 'sources.yaml');

// ---- Fetching -----------------------------------------------------------------------------

function fetchFailure(err, aborted, timeoutMs) {
  if (aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError') return new Error(`timed out after ${Math.round(timeoutMs / 1000)} s`);
  const code = err?.cause?.code || err?.code;
  return new Error(code ? String(code) : plain(err?.message || 'fetch failed', 80));
}

/** Redirects followed by hand, each hop checked: more than this many is an error. */
export const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetches a page or feed as text: https only, on the first address and on every redirect hop (each
 * is followed by hand, at most MAX_REDIRECTS, and a hop to anything but a whole https:// link is
 * refused), one timeout for the whole request, at most maxBytes read. Errors are short and safe to
 * log ("403", "timed out after 20 s", "ENOTFOUND", "too big (over 4 MB)", "redirect to a non-https
 * address", "too many redirects").
 *
 * truncateAt (bytes), when given, replaces the size limit: reading stops there and what was read
 * comes back with truncated: true, instead of "too big" (for a feed far bigger than its newest items,
 * like TechNode's 12 MB one). The text may then end mid-item, or mid-character: cut it with
 * cutAtLastItem (feed-parser.js) before parsing.
 * @returns {Promise<{ text: string, url: string, truncated?: true }>} url is the final address after redirects
 */
export async function fetchText(url, { fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_BODY_BYTES, truncateAt } = {}) {
  if (!isHttpsLink(url)) throw new Error('not an https:// link');
  const truncating = Number.isInteger(truncateAt) && truncateAt > 0;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const tooBig = () => new Error(`too big (over ${Math.round(maxBytes / 1024 / 1024)} MB)`);
  try {
    let res;
    let current = url;
    for (let hops = 0; ; hops++) {
      try {
        res = await fetchImpl(current, { signal: controller.signal, redirect: 'manual', headers: { 'User-Agent': USER_AGENT, Accept: ACCEPT } });
      } catch (err) {
        throw fetchFailure(err, controller.signal.aborted, timeoutMs);
      }
      const location = REDIRECT_STATUSES.has(res.status) ? res.headers?.get?.('location') : null;
      if (!location) break;
      await res.body?.cancel().catch(() => {});
      if (hops >= MAX_REDIRECTS) throw new Error('too many redirects');
      let next;
      try {
        next = new URL(location, current).href;
      } catch {
        throw new Error('redirect to an address that does not parse');
      }
      if (!isHttpsLink(next)) throw new Error('redirect to a non-https address');
      current = next;
    }
    if (res.status < 200 || res.status > 299) {
      await res.body?.cancel().catch(() => {});
      throw new Error(String(res.status));
    }
    const declared = Number(res.headers?.get?.('content-length'));
    if (!truncating && Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw tooBig();
    }
    const chunks = [];
    let size = 0;
    let truncated = false;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        let chunk;
        try {
          chunk = await reader.read();
        } catch (err) {
          throw fetchFailure(err, controller.signal.aborted, timeoutMs);
        }
        if (chunk.done) break;
        if (truncating && size + chunk.value.byteLength > truncateAt) {
          chunks.push(chunk.value.subarray(0, truncateAt - size));
          size = truncateAt;
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        size += chunk.value.byteLength;
        if (!truncating && size > maxBytes) {
          await reader.cancel().catch(() => {});
          throw tooBig();
        }
        chunks.push(chunk.value);
      }
    }
    const text = new TextDecoder('utf-8').decode(Buffer.concat(chunks));
    return truncated ? { text, url: current, truncated: true } : { text, url: current };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Like mapLimit, but items on the same host (hostOf(item)) run one after another, never at once,
 * so a site with several feeds or links is asked politely; different hosts run up to `limit` at a time.
 * Results keep the items' order.
 */
export async function mapLimitByHost(items, limit, hostOf, fn) {
  const byHost = new Map();
  items.forEach((item, i) => {
    let host;
    try {
      host = hostOf(item) || '';
    } catch {
      host = '';
    }
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push(i);
  });
  const results = new Array(items.length);
  await mapLimit([...byHost.values()], limit, async (indexes) => {
    for (const i of indexes) results[i] = await fn(items[i], i);
  });
  return results;
}

/** The host of a link, lowercased, or '' when it doesn't parse. */
export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Runs fn over items with at most `limit` in flight; results keep the items' order. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// ---- The files the gather owns -----------------------------------------------------------

async function loadSeen(deskHome, nowMs, log) {
  const file = seenPath(deskHome);
  const seen = Object.create(null);
  if (!fs.existsSync(file)) return seen;
  const read = await readJsonFile(file, { maxBytes: 8 * 1024 * 1024 });
  const value = read.ok ? read.value : null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    log(`work/seen.json is damaged (${read.ok ? 'not an object' : read.errors[0].replace(`${file}: `, '')}); starting it fresh`);
    return seen;
  }
  const cutoff = nowMs - SEEN_DAYS * DAY_MS;
  const kept = Object.entries(value)
    .filter(([key, at]) => typeof key === 'string' && typeof at === 'string' && Number.isFinite(Date.parse(at)) && Date.parse(at) >= cutoff)
    .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
    .slice(0, MAX_SEEN);
  for (const [key, at] of kept) seen[key] = at;
  return seen;
}

// The links of the articles in a parsed edition, as linkKeys (only links The Desk would show).
function sentKeysOf(value) {
  const keys = [];
  if (!value || typeof value !== 'object' || !Array.isArray(value.articles)) return keys;
  for (const article of value.articles.slice(0, 50)) {
    const url = article && typeof article === 'object' ? article.url : null;
    if (typeof url === 'string' && isHttpsLink(url)) keys.push(linkKey(url));
  }
  return keys;
}

// Every article link in feed.json and in the editions named with a day in the last `sentDays` days.
async function loadSent(deskHome, today, sentDays) {
  const sent = new Set();
  const feed = await readJsonFile(feedPath(deskHome));
  if (feed.ok) for (const key of sentKeysOf(feed.value)) sent.add(key);
  const dir = editionsDir(deskHome, 'product-feed');
  const cutoff = torontoDate(Date.parse(`${today}T12:00:00Z`) - sentDays * DAY_MS);
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return sent;
  }
  for (const name of names) {
    const m = EDITION_NAME.exec(name);
    if (!m || m[1] < cutoff) continue;
    const read = await readJsonFile(path.join(dir, name));
    if (read.ok) for (const key of sentKeysOf(read.value)) sent.add(key);
  }
  return sent;
}

async function loadSources(deskHome, repoRoot, log) {
  const file = sourcesPath(deskHome);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(defaultSourcesPath(repoRoot), file);
    log(`no sources.yaml yet: copied the default reading list to ${file}`);
  }
  return parseSources(fs.readFileSync(file, 'utf8'));
}

async function writeSourcesStatus(deskHome, statuses, at) {
  const file = sourcesStatusPath(deskHome);
  const previous = await readJsonFile(file);
  const before = previous.ok && previous.value && typeof previous.value.sources === 'object' && previous.value.sources ? previous.value.sources : {};
  const sources = {};
  for (const s of statuses) {
    const old = Object.hasOwn(before, s.name) && before[s.name] && typeof before[s.name] === 'object' ? before[s.name] : {};
    sources[s.name] = {
      url: s.url,
      type: s.type,
      lastOk: s.ok ? at : old.lastOk ?? null,
      lastError: s.ok ? old.lastError ?? null : s.error,
      lastErrorAt: s.ok ? old.lastErrorAt ?? null : at,
      feedUrl: s.feedUrl ?? (s.ok ? null : old.feedUrl ?? null),
      items: s.items,
      new: s.new,
    };
  }
  await writeFileAtomic(file, `${JSON.stringify({ updatedAt: at, sources }, null, 2)}\n`);
}

// ---- One source ---------------------------------------------------------------------------

// An item is a candidate when it is dated within the window, or undated and never seen before.
function pickNew(items, { cutoffMs, seenBefore, sent }) {
  const picked = [];
  for (const item of items) {
    if (!isHttpsLink(item.url)) continue;
    const key = linkKey(item.url);
    const fresh = item.time === null ? !seenBefore.has(key) : item.time >= cutoffMs;
    if (fresh && !sent.has(key)) picked.push({ ...item, url: key });
  }
  return picked;
}

async function readSource(source, ctx) {
  const { fetchOptions, seen, seenBefore, sent, cutoffMs, log, nowStamp } = ctx;
  const status = { name: source.name, url: source.url, type: source.type, ok: false, items: 0, new: 0 };
  const remember = (keys) => {
    for (const key of keys) if (!(key in seen)) seen[key] = nowStamp;
  };
  const fromFeed = (text, url) => {
    const { items } = parseFeed(text, { baseUrl: url });
    remember(items.filter((i) => isHttpsLink(i.url)).map((i) => linkKey(i.url)));
    const picked = pickNew(items, { cutoffMs, seenBefore, sent });
    status.items = items.length;
    status.new = picked.length;
    return picked;
  };
  try {
    const page = await fetchText(source.url, fetchOptions);
    if (source.type === 'feed') {
      const items = fromFeed(page.text, page.url); // before the status is copied: fromFeed fills in its counts
      return { status: { ...status, ok: true }, items };
    }

    const feeds = findFeedLinks(page.text, page.url);
    for (const feedUrl of feeds.slice(0, 2)) {
      try {
        const feed = await fetchText(feedUrl, fetchOptions);
        const items = fromFeed(feed.text, feed.url);
        return { status: { ...status, ok: true, feedUrl }, items };
      } catch (err) {
        log(`${source.name}: its feed ${feedUrl} failed (${err.message}); using the page's links instead`);
      }
    }
    const links = findArticleLinks(page.text, page.url);
    const keys = links.map((l) => linkKey(l.url));
    const firstRun = links.length > 0 && keys.every((key) => !seenBefore.has(key));
    remember(keys);
    status.items = links.length;
    if (firstRun) {
      log(`${source.name}: first look at the page; remembered ${links.length} links, none sent until something new appears`);
      return { status: { ...status, ok: true, firstRun: true }, items: [] };
    }
    const items = links.map((l) => ({ title: l.title, url: l.url, date: '', time: null, author: '', excerpt: '', kind: 'post' }));
    const picked = pickNew(items, { cutoffMs, seenBefore, sent });
    status.new = picked.length;
    return { status: { ...status, ok: true }, items: picked };
  } catch (err) {
    const error = plain(err?.message || String(err), 120);
    log(`${source.name}: ${error}`);
    return { status: { ...status, error }, items: [] };
  }
}

// ---- The run ------------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {string} options.deskHome
 * @param {string} [options.repoRoot] where the default sources.yaml is (this repo)
 * @param {() => Date} [options.now]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(line: string) => void} [options.log] one detail line at a time, without a timestamp
 * @param {number} [options.windowHours] how far back a dated item may be
 * @param {number} [options.sentDays] editions this many days back count as already sent
 * @param {number} [options.timeoutMs] per request
 * @returns {Promise<{ candidates: object[], sources: object[], summary: string }>}
 * @throws {SourcesError} when sources.yaml can't be read (the message names the line)
 */
export async function gather({ deskHome, repoRoot = REPO_ROOT, now = () => new Date(), fetchImpl = fetch, log = () => {}, windowHours = 72, sentDays = 14, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  if (!deskHome) throw new Error('gather needs a deskHome');
  const startedAt = now();
  const nowMs = startedAt.getTime();
  const nowStamp = localTimestamp(startedAt);
  const today = torontoDate(nowMs);

  const { sources } = await loadSources(deskHome, repoRoot, log);
  const seen = await loadSeen(deskHome, nowMs, log);
  const seenBefore = new Set(Object.keys(seen));
  const sent = await loadSent(deskHome, today, sentDays);

  const ctx = { fetchOptions: { fetchImpl, timeoutMs }, seen, seenBefore, sent, cutoffMs: nowMs - windowHours * 60 * 60 * 1000, log, nowStamp };
  const results = await mapLimit(sources, AT_A_TIME, (source) => readSource(source, ctx));

  // One candidate per page, newest first, undated ones after in reading-list order, at most 60.
  const byKey = new Map();
  results.forEach((r, i) => {
    for (const item of r.items) {
      if (byKey.has(item.url)) continue;
      byKey.set(item.url, { ...item, source: sources[i].name, order: byKey.size });
    }
  });
  const picked = [...byKey.values()]
    .sort((a, b) => (b.time ?? -Infinity) - (a.time ?? -Infinity) || a.order - b.order)
    .slice(0, MAX_CANDIDATES);
  const candidates = picked.map((item, i) => ({
    id: `c${String(i + 1).padStart(2, '0')}`,
    source: cleanText(item.source, 80),
    title: cleanText(item.title, 200),
    url: item.url,
    date: item.date,
    author: cleanText(item.author, 120),
    excerpt: cleanText(item.excerpt, 1200),
    kind: item.kind,
    ...(item.kind === 'episode' && item.minutes ? { minutes: item.minutes } : {}),
  }));

  const statuses = results.map((r) => r.status);
  const work = workDir(deskHome);
  fs.mkdirSync(work, { recursive: true });
  await writeFileAtomic(candidatesPath(deskHome), `${JSON.stringify({ desk: 'product-feed', date: today, gatheredAt: nowStamp, windowHours, sources: statuses, candidates }, null, 2)}\n`);
  await writeFileAtomic(seenPath(deskHome), `${JSON.stringify(seen, null, 1)}\n`);
  await writeSourcesStatus(deskHome, statuses, nowStamp);

  const answered = statuses.filter((s) => s.ok).length;
  const failed = statuses.filter((s) => !s.ok).map((s) => `${cleanText(s.name, 80)} (${s.error})`);
  const summary = `product-feed gather: ${candidates.length} new from ${answered} of ${statuses.length} sources${failed.length ? `; failed: ${failed.join(', ')}` : ''}`;
  return { candidates, sources: statuses, summary };
}

function runDirectly() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (runDirectly()) {
  const deskHome = resolveDeskHome();
  const log = (line) => process.stderr.write(`${localTimestamp()} product-feed: ${line}\n`);
  try {
    const { summary } = await gather({ deskHome, log });
    console.log(summary);
  } catch (err) {
    if (err instanceof SourcesError) {
      console.error(`product-feed: ${err.message}`);
      process.exit(2);
    }
    console.error(`product-feed: gather failed: ${plain(err?.stack || err, 2000)}`);
    process.exit(1);
  }
}
