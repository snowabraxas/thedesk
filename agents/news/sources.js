// The News desk's source list (agents/news/sources.json), read and checked before anything is
// fetched. Reviewed source by source in docs/notes/news-sources-review.md; the collector
// (collect.js) and the editor (editor.js) both work from the checked list this returns.
//
// Each entry:
//   name         unique; the key in sources-status.json and in the logs
//   label        the name shown on the page next to the link (a story source's `name`)
//   bucket       ai_ar | hardware | daily | signal | policy | critics | vc | china
//   outlet       who publishes it: two entries with one outlet never count as two independent sources
//   url          the feed, page or API address (https only)
//   kind         feed | page | api (this first build reads feed only; page and api wait for adapters)
//   tier         A primary, B original reporting, C analysis, D aggregator or preprint
//   role         story | corroborate (can be shown) | signal | deals | baseline (archive only)
//   free         free | mostly-free | metered | paywalled | unknown
//   window       how far back an item may be: a number of hours or days, like 36h or 8d
//   status       keep | fix | watch | proposed | disabled (disabled is never fetched)
//   region_hint  optional: us | china | eu | global | other, where the source says where a story is
//   count_only   optional, true: the source adds to a story's score but is never shown as a link and
//                never counts toward the 2 outlets (a site that rewrites another's reporting, like Pandaily)
//   note         optional, for people
//   filters      optional:
//     exclude_url    substrings: an item whose link contains one is dropped
//     include_title  a regular expression (case-insensitive): only items whose title matches are kept
//     exclude_category  a regular expression (case-insensitive): an item with a feed category that
//                    matches is dropped (sponsored posts)
//     also           more https feed addresses read as part of this source (a second page of the feed)
//     truncate_kb    read at most this many KB and keep the complete items (for a huge feed)
//
// A bad entry stops the run with a message naming it, so a typo never silently changes the edition.
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../server/config.js';
import { isBlank, isHttpsLink, plain, show } from '../../server/schema-common.js';

export const DEFAULT_SOURCES_PATH = path.join(REPO_ROOT, 'agents', 'news', 'sources.json');

export const BUCKETS = Object.freeze(['ai_ar', 'hardware', 'daily', 'signal', 'policy', 'critics', 'vc', 'china']);
export const ROLES = Object.freeze(['story', 'corroborate', 'signal', 'deals', 'baseline']);
export const TIERS = Object.freeze(['A', 'B', 'C', 'D']);
export const FREE_VALUES = Object.freeze(['free', 'mostly-free', 'metered', 'paywalled', 'unknown']);
export const KINDS = Object.freeze(['feed', 'page', 'api']);
export const STATUSES = Object.freeze(['keep', 'fix', 'watch', 'proposed', 'disabled']);
export const REGIONS = Object.freeze(['us', 'china', 'eu', 'global', 'other']);

/** The longest window a source may have: a year. */
export const MAX_WINDOW_HOURS = 365 * 24;
export const MAX_SOURCES = 300;
const MAX_TEXT = 80; // name, label and outlet (label is shown, and a story source's name allows 80)
const MAX_NOTE = 500;
const MAX_EXCLUDES = 30;
const MAX_ALSO = 5;
const MAX_PATTERN = 300;
const TRUNCATE_KB = Object.freeze({ min: 16, max: 4096 });
const WINDOW = /^([1-9]\d{0,4})(h|d)$/;
const MAX_PROBLEMS = 20;

const ENTRY_KEYS = new Set(['name', 'label', 'bucket', 'outlet', 'url', 'kind', 'tier', 'role', 'free', 'window', 'status', 'region_hint', 'count_only', 'note', 'filters']);
const FILTER_KEYS = new Set(['exclude_url', 'include_title', 'exclude_category', 'also', 'truncate_kb']);
// Characters that could disguise a log line or the page: controls, format characters, separators.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

export class NewsSourcesError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NewsSourcesError';
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A window like "36h" or "8d" in hours, or null when it isn't one (or is over a year). */
export function windowHours(text) {
  const m = typeof text === 'string' ? WINDOW.exec(text) : null;
  if (!m) return null;
  const hours = Number(m[1]) * (m[2] === 'd' ? 24 : 1);
  return hours <= MAX_WINDOW_HOURS ? hours : null;
}

function textProblem(value, field, max) {
  if (typeof value !== 'string' || isBlank(value)) return `${field} must be text you can see (got ${show(value)})`;
  if (UNSAFE.test(value)) return `${field} must not contain control or invisible characters (got ${show(value)})`;
  if ([...value].length > max) return `${field} must be at most ${max} characters (it has ${[...value].length})`;
  return null;
}

const oneOf = (value, field, list) => (list.includes(value) ? null : `${field} must be one of ${list.join(', ')} (got ${show(value)})`);

// The problems with one entry's filters, and the filters in the form the collector uses.
function checkFilters(raw, problems) {
  const filters = { excludeUrl: [], includeTitle: null, excludeCategory: null, also: [], truncateKb: null };
  if (raw === undefined) return filters;
  if (!isObject(raw)) {
    problems.push(`filters must be an object (got ${show(raw)})`);
    return filters;
  }
  for (const key of Object.keys(raw)) if (!FILTER_KEYS.has(key)) problems.push(`filters has an unknown key ${show(key)} (known: ${[...FILTER_KEYS].join(', ')})`);
  if (raw.exclude_url !== undefined) {
    const list = raw.exclude_url;
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_EXCLUDES) problems.push(`filters.exclude_url must be a list of 1 to ${MAX_EXCLUDES} pieces of a link`);
    else list.forEach((part, i) => {
      if (typeof part !== 'string' || part.trim() === '' || part.length > 200 || UNSAFE.test(part)) problems.push(`filters.exclude_url[${i}] must be a piece of a link (got ${show(part)})`);
      else filters.excludeUrl.push(part);
    });
  }
  for (const [key, field] of [['include_title', 'includeTitle'], ['exclude_category', 'excludeCategory']]) {
    if (raw[key] === undefined) continue;
    const pattern = raw[key];
    if (typeof pattern !== 'string' || pattern.trim() === '' || pattern.length > MAX_PATTERN) {
      problems.push(`filters.${key} must be a regular expression of at most ${MAX_PATTERN} characters (got ${show(pattern)})`);
      continue;
    }
    try {
      filters[field] = new RegExp(pattern, 'i');
    } catch (err) {
      problems.push(`filters.${key} is not a regular expression that works (${plain(err.message, 120)})`);
    }
  }
  if (raw.also !== undefined) {
    const list = raw.also;
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_ALSO) problems.push(`filters.also must be a list of 1 to ${MAX_ALSO} https:// feed addresses`);
    else list.forEach((url, i) => {
      if (!isHttpsLink(url)) problems.push(`filters.also[${i}] must be a whole https:// link (got ${show(url)})`);
      else filters.also.push(url);
    });
  }
  if (raw.truncate_kb !== undefined) {
    const kb = raw.truncate_kb;
    if (!Number.isInteger(kb) || kb < TRUNCATE_KB.min || kb > TRUNCATE_KB.max) problems.push(`filters.truncate_kb must be a whole number of KB from ${TRUNCATE_KB.min} to ${TRUNCATE_KB.max} (got ${show(kb)})`);
    else filters.truncateKb = kb;
  }
  return filters;
}

// One entry: its problems (each a line without the entry's name), and the checked source.
function checkEntry(raw) {
  const problems = [];
  if (!isObject(raw)) return { problems: ['must be an object'], source: null };
  for (const key of Object.keys(raw)) if (!ENTRY_KEYS.has(key)) problems.push(`has an unknown key ${show(key)}`);
  for (const [field, max] of [['name', MAX_TEXT], ['label', MAX_TEXT], ['outlet', MAX_TEXT]]) {
    const p = textProblem(raw[field], field, max);
    if (p) problems.push(p);
  }
  if (!isHttpsLink(raw.url)) problems.push(`url must be a whole https:// link (got ${show(raw.url)})`);
  for (const [field, list] of [['bucket', BUCKETS], ['kind', KINDS], ['tier', TIERS], ['role', ROLES], ['free', FREE_VALUES], ['status', STATUSES]]) {
    const p = oneOf(raw[field], field, list);
    if (p) problems.push(p);
  }
  const hours = windowHours(raw.window);
  if (hours === null) problems.push(`window must be a number of hours or days like 36h or 8d, at most a year (got ${show(raw.window)})`);
  if (raw.region_hint !== undefined) {
    const p = oneOf(raw.region_hint, 'region_hint', REGIONS);
    if (p) problems.push(p);
  }
  if (raw.count_only !== undefined && typeof raw.count_only !== 'boolean') problems.push(`count_only must be true or false (got ${show(raw.count_only)})`);
  if (raw.note !== undefined && (typeof raw.note !== 'string' || raw.note.length > MAX_NOTE)) problems.push(`note must be text of at most ${MAX_NOTE} characters`);
  const filters = checkFilters(raw.filters, problems);
  if (problems.length) return { problems, source: null };
  return {
    problems,
    source: {
      name: raw.name,
      label: raw.label,
      bucket: raw.bucket,
      outlet: raw.outlet,
      url: raw.url,
      kind: raw.kind,
      tier: raw.tier,
      role: raw.role,
      free: raw.free,
      window: raw.window,
      windowHours: hours,
      status: raw.status,
      regionHint: raw.region_hint ?? null,
      countOnly: raw.count_only === true,
      filters,
    },
  };
}

/**
 * Checks a parsed sources.json.
 * @param {unknown} value
 * @param {{ file?: string }} [options] the file's name, for the message
 * @returns {{ sources: object[] }} every entry, checked, in the file's order
 * @throws {NewsSourcesError} naming each bad entry (by its place and name) and what is wrong with it
 */
export function parseNewsSources(value, { file = 'sources.json' } = {}) {
  const where = plain(file, 200);
  if (!isObject(value) || !Array.isArray(value.sources)) throw new NewsSourcesError(`${where}: must be an object with a "sources" list`);
  if (value.sources.length === 0) throw new NewsSourcesError(`${where}: the sources list is empty`);
  if (value.sources.length > MAX_SOURCES) throw new NewsSourcesError(`${where}: at most ${MAX_SOURCES} sources (has ${value.sources.length})`);
  const problems = [];
  const sources = [];
  const names = new Map();
  value.sources.forEach((raw, i) => {
    const label = `sources[${i}]${isObject(raw) && typeof raw.name === 'string' ? ` ${show(raw.name)}` : ''}`;
    const { problems: own, source } = checkEntry(raw);
    for (const p of own) problems.push(`${label}: ${p}`);
    if (!source) return;
    if (names.has(source.name)) problems.push(`${label}: the name is already used by sources[${names.get(source.name)}]; names must be unique`);
    else names.set(source.name, i);
    sources.push(source);
  });
  if (problems.length) {
    const shown = problems.slice(0, MAX_PROBLEMS);
    const more = problems.length > MAX_PROBLEMS ? `; and ${problems.length - MAX_PROBLEMS} more` : '';
    throw new NewsSourcesError(`${where}: ${problems.length === 1 ? 'a bad entry' : `${problems.length} problems`}: ${shown.join('; ')}${more}`);
  }
  return { sources };
}

/** Reads and checks a sources file. Throws NewsSourcesError when it can't be read, parsed or checked. */
export function loadNewsSources(file = DEFAULT_SOURCES_PATH) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new NewsSourcesError(`${plain(file, 200)}: can't be read (${plain(err.code || err.message, 80)})`);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new NewsSourcesError(`${plain(file, 200)}: not valid JSON (${plain(err.message, 120)})`);
  }
  return parseNewsSources(value, { file: path.relative(REPO_ROOT, file).startsWith('..') ? file : path.relative(REPO_ROOT, file) });
}
