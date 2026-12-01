// The News collector (layer 1 of docs/proposals/news-code-first.md): plain code, no model.
//
// It reads the checked source list (sources.js), fetches every `kind: feed` source that isn't
// disabled (plus its `filters.also` pages) a few sites at a time (one request at a time per site)
// with the Product Feed gatherer's honest User-Agent and its https-only fetch, parses each feed, applies the source's filters, cleans the
// links (https only, no utm_* or other tracking parameters, no #fragment) and keeps the items
// published inside the source's window. `page` and `api` sources are skipped for now and logged as
// "not yet supported".
//
// What it writes under $DESK_HOME/desks/news/:
//   items/YYYY-MM-DD.jsonl  the first sighting of every kept link, one JSON object a line, in the
//                           file for the day it was first seen (Toronto). Each line: seenAt, label,
//                           name, outlet, bucket, tier, role, free, title, url, date (the item's
//                           Toronto day, or ''), time (ISO, or null) and excerpt (plain text, at
//                           most 300 characters). Titles, links, dates and short excerpts only.
//   work/seen.json          every kept link and the day it was first seen; entries older than 60
//                           days are pruned (so a link seen again after that is archived again)
//   sources-status.json     how each source did on this run, merged over the last run's
//
// Everything from a feed is untrusted text: feed-parser.js strips it to plain text and cuts it to
// size, links must pass isHttpsLink, and nothing here is ever turned into markup.
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../../server/atomic-file.js';
import { newsDir } from '../../server/config.js';
import { localTimestamp } from '../../server/log-file.js';
import { torontoDate } from '../../server/news.js';
import { isHttpsLink, linkKey, plain, readJsonFile } from '../../server/schema-common.js';
import { cleanText, cutAtLastItem, parseFeed } from '../product-feed/feed-parser.js';
import { FETCH_TIMEOUT_MS, fetchText, hostOf, mapLimitByHost } from '../product-feed/gather.js';
import { DEFAULT_SOURCES_PATH, loadNewsSources } from './sources.js';

/** Feeds fetched at once: polite to the sites, quick enough for 77 of them. */
export const AT_A_TIME = 5;
/** An item dated up to this far in the future still counts (a clock or a time zone a little off). */
export const FUTURE_SLACK_MS = 60 * 60 * 1000;
export const SEEN_DAYS = 60;
export const ARCHIVE_EXCERPT_CHARS = 300;
const MAX_SEEN_BYTES = 64 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Tracking parameters dropped from every link, so one page is one link wherever it was found. */
const TRACKING_PARAM = /^(utm_[^=]*|at_medium|at_campaign)(=|$)/i;

export const newsWorkDir = (deskHome) => path.join(newsDir(deskHome), 'work');
export const itemsDir = (deskHome) => path.join(newsDir(deskHome), 'items');
export const newsSeenPath = (deskHome) => path.join(newsWorkDir(deskHome), 'seen.json');
export const newsSourcesStatusPath = (deskHome) => path.join(newsDir(deskHome), 'sources-status.json');
export const archivePath = (deskHome, day) => path.join(itemsDir(deskHome), `${day}.jsonl`);

/**
 * A feed item's link as the desk keeps it: a whole https:// link (isHttpsLink), with utm_* (and the
 * BBC's at_medium and at_campaign) parameters and any #fragment removed. null when it isn't one.
 */
export function cleanLink(url) {
  if (!isHttpsLink(url)) return null;
  const parsed = new URL(linkKey(url));
  parsed.hash = '';
  parsed.search = parsed.search
    .slice(1)
    .split('&')
    .filter((pair) => pair !== '' && !TRACKING_PARAM.test(pair))
    .join('&');
  const href = parsed.href;
  return isHttpsLink(href) ? href : null;
}

/**
 * The items a source's filters keep: no link containing an exclude_url piece; a title matching
 * include_title when it has one; no category matching exclude_category.
 */
export function applyFilters(items, filters) {
  return items.filter((item) => {
    if (filters.excludeUrl.some((part) => String(item.url).includes(part))) return false;
    if (filters.includeTitle && !filters.includeTitle.test(String(item.title))) return false;
    if (filters.excludeCategory && Array.isArray(item.categories) && item.categories.some((c) => filters.excludeCategory.test(String(c)))) return false;
    return true;
  });
}

/** True when an item is dated inside its source's window: at most windowHours old, at most an hour ahead. An undated item never is. */
export function inWindow(item, windowHoursValue, nowMs) {
  if (typeof item.time !== 'number' || !Number.isFinite(item.time)) return false;
  return item.time >= nowMs - windowHoursValue * 60 * 60 * 1000 && item.time <= nowMs + FUTURE_SLACK_MS;
}

/** Which source is kept when two carry the same link: one that can be shown first, then the higher tier. */
const ROLE_ORDER = { story: 0, corroborate: 1, signal: 2, deals: 3, baseline: 4 };
const TIER_ORDER = { A: 0, B: 1, C: 2, D: 3 };
const preference = (item) => ROLE_ORDER[item.role] * 10 + TIER_ORDER[item.tier];

// ---- The files the collector owns -------------------------------------------------------

async function loadSeen(deskHome, today, log) {
  const file = newsSeenPath(deskHome);
  const seen = Object.create(null);
  if (!fs.existsSync(file)) return seen;
  const read = await readJsonFile(file, { maxBytes: MAX_SEEN_BYTES });
  const value = read.ok ? read.value : null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    log(`work/seen.json is damaged (${read.ok ? 'not an object' : plain(read.errors[0].replace(`${file}: `, ''), 120)}); starting it fresh`);
    return seen;
  }
  const cutoff = torontoDate(Date.parse(`${today}T12:00:00Z`) - SEEN_DAYS * DAY_MS);
  for (const [link, day] of Object.entries(value)) {
    if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= cutoff && isHttpsLink(link)) seen[link] = day;
  }
  return seen;
}

async function writeSourcesStatus(deskHome, statuses, at) {
  const file = newsSourcesStatusPath(deskHome);
  const previous = await readJsonFile(file);
  const before = previous.ok && previous.value && typeof previous.value.sources === 'object' && previous.value.sources ? previous.value.sources : {};
  const sources = {};
  for (const s of statuses) {
    const old = Object.hasOwn(before, s.name) && before[s.name] && typeof before[s.name] === 'object' ? before[s.name] : {};
    const entry = {
      url: s.url,
      kind: s.kind,
      lastOk: s.ok ? at : old.lastOk ?? null,
      lastError: s.ok ? old.lastError ?? null : s.error ?? null,
      lastErrorAt: s.ok ? old.lastErrorAt ?? null : s.error ? at : old.lastErrorAt ?? null,
      items: s.items,
      kept: s.kept,
      new: s.new,
    };
    if (s.skipped) entry.skipped = s.skipped;
    if (s.truncated) entry.truncated = true;
    sources[s.name] = entry;
  }
  await writeFileAtomic(file, `${JSON.stringify({ updatedAt: at, sources }, null, 2)}\n`);
}

// ---- One source -------------------------------------------------------------------------

async function readOne(url, source, fetchOptions) {
  const truncateAt = source.filters.truncateKb ? source.filters.truncateKb * 1024 : undefined;
  const page = await fetchText(url, { ...fetchOptions, truncateAt });
  const text = page.truncated ? cutAtLastItem(page.text) : page.text;
  return { items: parseFeed(text, { baseUrl: page.url, extras: true }).items, truncated: Boolean(page.truncated) };
}

// Fetches a source's feed and its `also` pages, then filters, cleans and windows the items.
async function readSource(source, ctx) {
  const status = { name: source.name, url: source.url, kind: source.kind, ok: false, items: 0, kept: 0, new: 0 };
  const urls = [source.url, ...source.filters.also];
  const results = [];
  for (const url of urls) {
    // One after another: a source's pages are on one site.
    results.push(await readOne(url, source, ctx.fetchOptions).then(
      (r) => ({ ok: true, ...r }),
      (err) => ({ ok: false, error: plain(err?.message || String(err), 120), url }),
    ));
  }
  const failed = results.filter((r) => !r.ok);
  for (const r of failed) ctx.log(`${source.name}: ${r.url === source.url ? '' : `${r.url}: `}${r.error}`);
  if (failed.length === results.length) return { status: { ...status, error: failed[0].error }, items: [] };

  const parsed = results.filter((r) => r.ok).flatMap((r) => r.items);
  status.items = parsed.length;
  if (results.some((r) => r.ok && r.truncated)) status.truncated = true;
  const kept = [];
  const links = new Set();
  for (const item of applyFilters(parsed, source.filters)) {
    const url = cleanLink(item.url);
    const title = cleanText(item.title, 200);
    if (!url || !title || links.has(url) || !inWindow(item, source.windowHours, ctx.nowMs)) continue;
    links.add(url);
    kept.push({
      source: source.name,
      label: source.label,
      outlet: source.outlet,
      bucket: source.bucket,
      tier: source.tier,
      role: source.role,
      free: source.free,
      regionHint: source.regionHint,
      countOnly: source.countOnly,
      sponsored: item.sponsored === true,
      title,
      url,
      time: item.time,
      date: item.date,
      excerpt: cleanText(item.excerpt, 1200),
    });
  }
  status.kept = kept.length;
  // A source whose main feed failed but whose second page answered still counts as answering, with its error noted.
  const error = failed.length ? failed[0].error : undefined;
  return { status: { ...status, ok: true, ...(error ? { partialError: error } : {}) }, items: kept };
}

// ---- The run ----------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {string} options.deskHome
 * @param {string} [options.sourcesPath] the source list (default agents/news/sources.json)
 * @param {() => Date} [options.now]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(line: string) => void} [options.log] one detail line at a time, without a timestamp
 * @param {number} [options.timeoutMs] per request
 * @param {number} [options.atATime] feeds fetched at once
 * @returns {Promise<{ items: object[], statuses: object[], tried: number, answered: number, archived: number, summary: string }>}
 *   items: every kept item, one per link (the source that can be shown wins a shared link), each
 *   with its source's label, outlet, bucket, tier, role, free and regionHint, plus title, url, time
 *   (ms), date (Toronto) and excerpt (plain text, at most 1200 characters). tried: feeds fetched.
 * @throws {NewsSourcesError} when the source list can't be read or has a bad entry
 */
export async function collect({ deskHome, sourcesPath = DEFAULT_SOURCES_PATH, now = () => new Date(), fetchImpl = fetch, log = () => {}, timeoutMs = FETCH_TIMEOUT_MS, atATime = AT_A_TIME } = {}) {
  if (!deskHome) throw new Error('collect needs a deskHome');
  const { sources } = loadNewsSources(sourcesPath);
  const startedAt = now();
  const nowMs = startedAt.getTime();
  const stamp = localTimestamp(startedAt);
  const today = torontoDate(nowMs);

  const toRead = [];
  const skipped = [];
  for (const source of sources) {
    if (source.status === 'disabled') skipped.push({ source, why: 'disabled' });
    else if (source.kind !== 'feed') skipped.push({ source, why: `kind ${source.kind} not yet supported` });
    else toRead.push(source);
  }
  for (const { source, why } of skipped) log(`${source.name}: skipped (${why})`);

  const ctx = { fetchOptions: { fetchImpl, timeoutMs }, nowMs, log };
  // Different sites a few at a time; feeds on one site (arXiv's five, TechCrunch's three) one after another.
  const results = await mapLimitByHost(toRead, atATime, (source) => hostOf(source.url), (source) => readSource(source, ctx));

  // One item per link across sources: the one that can be shown, then the higher tier, then list order.
  const byLink = new Map();
  for (const r of results) {
    for (const item of r.items) {
      const held = byLink.get(item.url);
      if (!held || preference(item) < preference(held)) byLink.set(item.url, item);
    }
  }
  const items = [...byLink.values()];

  // The archive: each link the first time it's seen (in the last 60 days).
  const seen = await loadSeen(deskHome, today, log);
  const fresh = items.filter((item) => !(item.url in seen));
  const newBySource = new Map();
  if (fresh.length) {
    const lines = fresh.map((item) => {
      seen[item.url] = today;
      newBySource.set(item.source, (newBySource.get(item.source) || 0) + 1);
      return JSON.stringify({
        seenAt: stamp,
        label: item.label,
        name: item.source,
        outlet: item.outlet,
        bucket: item.bucket,
        tier: item.tier,
        role: item.role,
        free: item.free,
        title: item.title,
        url: item.url,
        date: item.date,
        time: item.time === null ? null : new Date(item.time).toISOString(),
        excerpt: cleanText(item.excerpt, ARCHIVE_EXCERPT_CHARS),
      });
    });
    fs.mkdirSync(itemsDir(deskHome), { recursive: true });
    fs.appendFileSync(archivePath(deskHome, today), `${lines.join('\n')}\n`);
  }
  fs.mkdirSync(newsWorkDir(deskHome), { recursive: true });
  await writeFileAtomic(newsSeenPath(deskHome), `${JSON.stringify(seen, null, 1)}\n`);

  const statuses = [
    ...results.map((r) => ({ ...r.status, new: newBySource.get(r.status.name) || 0 })),
    ...skipped.map(({ source, why }) => ({ name: source.name, url: source.url, kind: source.kind, ok: false, items: 0, kept: 0, new: 0, skipped: why })),
  ];
  for (const s of statuses) if (s.ok) log(`${s.name}: ${s.items} items, ${s.kept} kept, ${s.new} new${s.truncated ? ' (read the first part only)' : ''}${s.partialError ? `; a second page failed (${s.partialError})` : ''}`);
  await writeSourcesStatus(deskHome, statuses, stamp);

  const tried = results.length;
  const answered = results.filter((r) => r.status.ok).length;
  const failed = results.filter((r) => !r.status.ok).map((r) => `${cleanText(r.status.name, 80)} (${r.status.error})`);
  const summary = `news collect: ${items.length} items kept from ${answered} of ${tried} sources, ${fresh.length} new in the archive${failed.length ? `; failed: ${failed.join(', ')}` : ''}`;
  return { items, statuses, tried, answered, archived: fresh.length, summary };
}
