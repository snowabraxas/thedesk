// The backup writer. When Claude isn't available (an outage, the monthly cap, a bad file), the
// runner (run.js) makes the edition itself with this module instead of asking the OpenClaw agent:
// it sends each candidate's excerpt to a local Ollama model over HTTP (POST /api/chat, with a JSON
// schema as the reply's format), keeps only replies that pass the checks here, and builds, checks
// and writes the edition in plain code. The model writes summaries only: no tools, no web, no file
// access, and it never sees more than the excerpt the feed gave. Its note starts "Written by the
// backup model today", so Snow knows the summaries come from the feeds' teasers, not the pages.
//
// Why no agent run: none of the local models makes real tool calls through OpenClaw (tested
// 28 Nov; they print the call as text), so the backup can't depend on tools at all. The OpenClaw
// agent is only ever the main writer (Claude).
//
// writeBackupEdition(options) -> { ok: true, articles, leftOut, skipped } | { ok: false, reason }
//   articles  how many articles the edition has
//   leftOut   candidates with an excerpt beyond the 12 the contract allows (the note says so)
//   skipped   candidates with no excerpt (or no title, source or https link) plus those whose
//             replies failed the checks twice (the note says so too)
// It never throws. It writes nothing unless the whole edition passes validateFeed.
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../../server/atomic-file.js';
import { editionsDir, feedPath, productFeedDir } from '../../server/config.js';
import { checkFeedFile, validateFeed } from '../../server/feed-schema.js';
import { RESERVED_IDS, isCalendarDate, linkProblem, plain } from '../../server/schema-common.js';
import { cleanText, cutText } from './feed-parser.js';

export const BACKUP_NOTE = 'Written by the backup model today';
export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
export const MAX_ARTICLES = 12; // the contract's limit
export const MAX_THEMES = 50;
/** Always on the list the model chooses from, so a piece outside Snow's themes still has a home. */
export const GENERIC_THEMES = Object.freeze([
  { id: 'product-management', name: 'Product management' },
  { id: 'ai-tools', name: 'AI tools' },
  { id: 'data-and-ml', name: 'Data and ML' },
  { id: 'growth', name: 'Growth' },
  { id: 'strategy', name: 'Strategy' },
  { id: 'career', name: 'Career' },
]);
const MAX_NOTE = 300;
const MAX_THEME_ID = 40;
const MAX_THEME_NAME = 40;
const MAX_TITLE = 200;
const MAX_SOURCE = 80;
const MAX_AUTHOR = 120;
const MAX_EXCERPT = 1200;
const SUMMARY = { min: 20, max: 500, asked: 450 }; // the contract's limits, and what the model is asked for
const WHY = { min: 10, max: 200, asked: 180 };
const MAX_ARTICLE_THEMES = 3;
const LONG_EXCERPT = 900; // a post whose teaser is this long is probably a longer read
const MINUTES = { long: 6, short: 4 };
const MIN_TITLE_IN_NOTE = 12; // a top pick's title is never shortened below this in the note
const MAX_REPLY_CHARS = 1024 * 1024;
const PREVIOUS_FILES_TRIED = 5;
const EDITION_NAME = /^(\d{4}-\d{2}-\d{2})\.json$/;
const THEME_ID = /^[a-z0-9-]{1,40}$/;

// ---- Themes --------------------------------------------------------------------------------

/** "the AI PM role" -> "the-ai-pm-role": lowercase letters, digits and dashes, at most 40, never a reserved id. '' when nothing is left. */
export function slugTheme(name) {
  const slug = String(name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_THEME_ID)
    .replace(/-+$/, '');
  if (!slug) return '';
  return RESERVED_IDS.has(slug) ? `${slug}-theme` : slug;
}

const isTheme = (t) => t && typeof t === 'object' && typeof t.id === 'string' && THEME_ID.test(t.id) && !RESERVED_IDS.has(t.id) && typeof t.name === 'string' && cleanText(t.name) !== '';

/**
 * The closed list the model chooses from: yesterday's themes first (so ids stay stable from day
 * to day), then Snow's favoured themes that aren't there yet (matched by id or by name, ignoring
 * case), then the generic ones, capped at 50.
 * @param {{ previous?: object[], themesToFavour?: string[] }} options previous: the newest valid edition's themes
 * @returns {{ themes: { id: string, name: string }[], favoured: string[] }} favoured: the ids of Snow's themes, in her order
 */
export function buildThemeList({ previous = [], themesToFavour = [] } = {}) {
  const themes = [];
  const byId = new Map();
  const byName = new Map();
  const find = (id, name) => byId.get(id) ?? byName.get(name.toLowerCase()) ?? null;
  const add = (id, name) => {
    if (!id || !name || byId.has(id) || themes.length >= MAX_THEMES) return null;
    const theme = { id, name };
    themes.push(theme);
    byId.set(id, theme);
    if (!byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), theme);
    return theme;
  };
  for (const t of Array.isArray(previous) ? previous : []) if (isTheme(t)) add(t.id, cleanText(t.name, MAX_THEME_NAME));
  const favoured = [];
  for (const raw of Array.isArray(themesToFavour) ? themesToFavour : []) {
    const name = cleanText(raw, MAX_THEME_NAME);
    const id = slugTheme(name);
    const theme = id ? find(id, name) ?? add(id, name) : null;
    if (theme && !favoured.includes(theme.id)) favoured.push(theme.id);
  }
  for (const g of GENERIC_THEMES) if (!find(g.id, g.name)) add(g.id, g.name);
  return { themes, favoured };
}

// The themes of the newest valid file in editions/, so today's ids match yesterday's.
async function previousThemes(deskHome, log) {
  const dir = editionsDir(deskHome, 'product-feed');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => EDITION_NAME.test(n)).sort().reverse();
  } catch {
    return [];
  }
  for (const name of names.slice(0, PREVIOUS_FILES_TRIED)) {
    const r = await checkFeedFile(path.join(dir, name));
    if (r.ok) {
      log(`backup: themes start from editions/${name} (${r.feed.themes.length} there)`);
      return r.feed.themes;
    }
  }
  return [];
}

// ---- Top picks and the note ----------------------------------------------------------------

/**
 * Today's top picks: the first two (three when there are 6 or more articles) whose themes include
 * a favoured theme, filled up with the newest, and moved to the front.
 * @returns {{ top: object[], ordered: object[] }}
 */
export function pickTop(articles, favoured = []) {
  const count = Math.min(articles.length, articles.length >= 6 ? 3 : 2);
  const fav = new Set(favoured);
  const top = articles.filter((a) => Array.isArray(a.themes) && a.themes.some((t) => fav.has(t))).slice(0, count);
  for (const a of articles) {
    if (top.length >= count) break;
    if (!top.includes(a)) top.push(a);
  }
  return { top, ordered: [...top, ...articles.filter((a) => !top.includes(a))] };
}

const joinNames = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

/**
 * "Written by the backup model today. Top picks: A and B. 3 more new pieces were left out. 1 couldn't be summarised."
 * At most `max` characters: the titles are shortened first (never below 12 characters each), then
 * the counts go, and the first sentence always stays whole.
 */
export function buildNote({ titles = [], leftOut = 0, skipped = 0, max = MAX_NOTE } = {}) {
  const first = `${BACKUP_NOTE}.`;
  const tail = `${leftOut > 0 ? ` ${leftOut} more new ${leftOut === 1 ? 'piece was' : 'pieces were'} left out.` : ''}${skipped > 0 ? ` ${skipped} couldn't be summarised.` : ''}`;
  const names = titles.map((t) => cleanText(t)).filter(Boolean);
  const length = (s) => [...s].length;
  const build = (limit, withTail) => {
    const picks = names.length ? ` Top pick${names.length === 1 ? '' : 's'}: ${joinNames(names.map((n) => cutText(n, limit)))}.` : '';
    return `${first}${picks}${withTail ? tail : ''}`;
  };
  let limit = Math.max(MIN_TITLE_IN_NOTE, ...names.map(length));
  let note = build(limit, true);
  while (length(note) > max && limit > MIN_TITLE_IN_NOTE) note = build(--limit, true);
  if (length(note) > max) note = build(limit, false);
  return cutText(note, max);
}

// ---- The model -----------------------------------------------------------------------------

/** What the runner asks the model, per candidate: a system prompt with the rules and the theme list, and the candidate as text. */
export function buildPrompts(candidate, themes, favoured = []) {
  // Snow's themes first, so a small model reaches for them before the generic ones.
  const fav = new Set(favoured);
  const line = (t) => `- ${t.id}: ${t.name}`;
  const first = themes.filter((t) => fav.has(t.id)).map(line);
  const rest = themes.filter((t) => !fav.has(t.id)).map(line);
  const list = first.length
    ? ["Snow's own themes (use one of these whenever it fits):", ...first, 'Only when none of those fits:', ...rest].join('\n')
    : rest.join('\n');
  const system = [
    "You are the backup writer for Snow's Product Feed, a daily reading list for an AI product manager in Toronto who is building toward a solo product.",
    'Write only from the excerpt you are given. Never add a fact, a name, a number or a date that is not in it. If the excerpt says little, say little.',
    'If the excerpt does not say how something ended or what the result was, do not say it: describe what the piece is about, not what happened.',
    'Answer with JSON only, with exactly these fields:',
    `- "summary": two or three sentences in plain words on what the piece says, at most ${SUMMARY.asked} characters.`,
    `- "why": one line on why it matters for an AI product manager building toward a solo product, at most ${WHY.asked} characters.`,
    `- "themes": 1 to ${MAX_ARTICLE_THEMES} ids from the list below and nothing else. Prefer a specific theme over a general one when it fits.`,
    list,
    'No quotes longer than 15 words. No hype and no marketing words. Do not mention the excerpt, the feed or yourself.',
  ].join('\n');
  const kind = candidate.kind === 'episode' ? 'episode (the excerpt is its show notes)' : 'post';
  const user = [
    `Source: ${candidate.source}`,
    `Title: ${candidate.title}`,
    ...(candidate.author ? [`Author: ${candidate.author}`] : []),
    ...(candidate.date ? [`Date: ${candidate.date}`] : []),
    `Kind: ${kind}`,
    'Excerpt:',
    candidate.excerpt,
  ].join('\n');
  return { system, user };
}

/** The JSON schema Ollama holds the reply to (its `format`), with the theme ids as a closed list. */
export function replySchema(themeIds) {
  return {
    type: 'object',
    required: ['summary', 'why', 'themes'],
    properties: {
      summary: { type: 'string' },
      why: { type: 'string' },
      themes: { type: 'array', items: { type: 'string', enum: themeIds }, minItems: 1, maxItems: MAX_ARTICLE_THEMES },
    },
    additionalProperties: false,
  };
}

const networkError = (err) => String(err?.cause?.code || err?.code || plain(err?.message || 'fetch failed', 80));

// Ollama's error body is {"error": "model 'x' not found"}; anything else is shown cut short.
function errorText(text) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value.error === 'string') return plain(value.error, 120);
  } catch {
    /* not JSON */
  }
  return plain(cleanText(text), 120);
}

// One POST /api/chat. Returns { content } (the model's text), or { error, message } where error is
// 'network' (nothing answered), 'timeout', 'http' (a status outside 2xx) or 'reply' (not usable).
async function askOllama({ url, body, fetchImpl, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const failure = (err) => (controller.signal.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError' ? { error: 'timeout', message: `timed out after ${Math.round(timeoutMs / 1000)} s` } : { error: 'network', message: networkError(err) });
  try {
    let res;
    try {
      res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
    } catch (err) {
      return failure(err);
    }
    let text;
    try {
      text = (await res.text()).slice(0, MAX_REPLY_CHARS);
    } catch (err) {
      return failure(err);
    }
    if (res.status < 200 || res.status > 299) return { error: 'http', message: `HTTP ${res.status}${text.trim() ? ` (${errorText(text)})` : ''}` };
    let reply;
    try {
      reply = JSON.parse(text);
    } catch {
      return { error: 'reply', message: 'the reply was not JSON' };
    }
    const content = reply && typeof reply === 'object' ? reply.message?.content : undefined;
    if (typeof content !== 'string' || !content.trim()) return { error: 'reply', message: 'the reply had no message content' };
    return { content };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The model's answer as the three fields the edition needs, or why it can't be used. Text is
 * cleaned (no control or invisible characters) and cut at a word boundary when too long; too
 * short is a bad reply. Unknown theme ids are dropped; none left means the fallback theme.
 * @returns {{ ok: true, summary: string, why: string, themes: string[] } | { ok: false, reason: string }}
 */
export function checkReply(content, { ids, fallbackTheme }) {
  let value;
  try {
    value = JSON.parse(String(content ?? ''));
  } catch {
    return { ok: false, reason: 'the answer was not JSON' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'the answer was not a JSON object' };
  const summary = cutText(cleanText(value.summary), SUMMARY.max);
  if ([...summary].length < SUMMARY.min) return { ok: false, reason: summary ? `the summary was too short (${[...summary].length} characters)` : 'no summary in the answer' };
  const why = cutText(cleanText(value.why), WHY.max);
  if ([...why].length < WHY.min) return { ok: false, reason: why ? `the why line was too short (${[...why].length} characters)` : 'no why line in the answer' };
  const known = new Set(ids);
  const raw = Array.isArray(value.themes) ? value.themes : typeof value.themes === 'string' ? [value.themes] : [];
  const themes = [...new Set(raw.filter((t) => typeof t === 'string' && known.has(t)))].slice(0, MAX_ARTICLE_THEMES);
  return { ok: true, summary, why, themes: themes.length ? themes : [fallbackTheme] };
}

// ---- The candidates ------------------------------------------------------------------------

// A candidate as the edition will show it, or null when it can't be used (no excerpt, no title, no source, a refused link).
function usable(candidate) {
  if (!candidate || typeof candidate !== 'object') return null;
  const excerpt = cutText(cleanText(candidate.excerpt), MAX_EXCERPT);
  const title = cutText(cleanText(candidate.title), MAX_TITLE);
  const source = cutText(cleanText(candidate.source), MAX_SOURCE);
  const url = typeof candidate.url === 'string' ? candidate.url : '';
  if (!excerpt || !title || !source || !url.startsWith('https://') || linkProblem(url)) return null;
  const minutes = Number.isInteger(candidate.minutes) && candidate.minutes >= 1 && candidate.minutes <= 240 ? candidate.minutes : null;
  return {
    title,
    source,
    author: cutText(cleanText(candidate.author), MAX_AUTHOR),
    date: typeof candidate.date === 'string' && isCalendarDate(candidate.date) ? candidate.date : '',
    url,
    kind: candidate.kind === 'episode' ? 'episode' : 'post',
    minutes: candidate.kind === 'episode' && minutes ? minutes : [...excerpt].length >= LONG_EXCERPT ? MINUTES.long : MINUTES.short,
    excerpt,
  };
}

// ---- The run -------------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {string} options.deskHome
 * @param {string} options.date the edition's day, YYYY-MM-DD
 * @param {object[]} options.candidates from gather.js, newest first
 * @param {string[]} [options.themesToFavour] Snow's themes, by name; the top picks come from these first
 * @param {string} options.model the Ollama model's name (what comes after "ollama/" in the runner's setting)
 * @param {string} [options.ollamaUrl]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {(line: string) => void} [options.log] one detail line at a time, without a timestamp
 * @param {() => Date} [options.now]
 * @param {number} [options.callTimeoutMs] per Ollama call
 * @param {number} [options.maxArticles]
 * @returns {Promise<{ ok: true, articles: number, leftOut: number, skipped: number } | { ok: false, reason: string }>}
 */
export async function writeBackupEdition(options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {};
  try {
    return await write({ ...options, log });
  } catch (err) {
    log(`backup: crashed: ${plain(err?.stack || err, 2000)}`);
    return { ok: false, reason: `the backup writer crashed: ${plain(err?.message || err, 200)}` };
  }
}

async function write({ deskHome, date, candidates, themesToFavour = [], model, ollamaUrl = DEFAULT_OLLAMA_URL, fetchImpl = fetch, log, now = () => new Date(), callTimeoutMs = 120_000, maxArticles = MAX_ARTICLES }) {
  if (typeof deskHome !== 'string' || !deskHome) return { ok: false, reason: 'the backup writer needs a deskHome' };
  if (!isCalendarDate(date)) return { ok: false, reason: `the backup writer needs a date like 2026-11-28 (got ${plain(String(date), 40)})` };
  if (typeof model !== 'string' || !model.trim()) return { ok: false, reason: 'the backup writer needs an Ollama model name' };
  if (!Array.isArray(candidates)) return { ok: false, reason: 'the backup writer needs the candidates list' };
  const base = String(ollamaUrl).replace(/\/+$/, '');
  const chatUrl = `${base}/api/chat`;
  const startedAt = now();
  const took = () => `${Math.max(0, Math.round((now() - startedAt) / 1000))} s`;

  // 1. Only candidates with something to write from; the newest 12 of those.
  const ready = candidates.map(usable).filter(Boolean);
  let skipped = candidates.length - ready.length;
  if (!ready.length) return { ok: false, reason: `no candidate has an excerpt to write from (${candidates.length} candidates)` };
  const chosen = ready.slice(0, maxArticles);
  const leftOut = ready.length - chosen.length;
  log(`backup: ${ready.length} of ${candidates.length} candidates have an excerpt${skipped ? ` (${skipped} without, skipped)` : ''}; writing ${chosen.length}${leftOut ? `, ${leftOut} left out` : ''}`);

  // 2. The themes the model may choose from.
  const { themes, favoured } = buildThemeList({ previous: await previousThemes(deskHome, log), themesToFavour });
  const ids = themes.map((t) => t.id);
  const fallbackTheme = favoured[0] ?? ids[0];
  const format = replySchema(ids);

  // 3. One call per candidate, a retry on a bad answer, then on to the next.
  const written = [];
  for (let i = 0; i < chosen.length; i++) {
    const c = chosen[i];
    const label = `${i + 1}/${chosen.length} ${JSON.stringify(cutText(c.title, 40))}`;
    const { system, user } = buildPrompts(c, themes, favoured);
    const body = { model, stream: false, format, options: { temperature: 0 }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
    let result = null;
    let reason = '';
    for (let attempt = 0; attempt < 2 && !result; attempt++) {
      const r = await askOllama({ url: chatUrl, body, fetchImpl, timeoutMs: callTimeoutMs });
      if (i === 0 && attempt === 0 && r.error === 'network') return { ok: false, reason: `Ollama did not answer at ${base}: ${r.message}` };
      if (i === 0 && attempt === 0 && r.error === 'http') return { ok: false, reason: `Ollama at ${base} answered ${r.message}` };
      if (r.error) {
        reason = r.message;
        continue;
      }
      const checked = checkReply(r.content, { ids, fallbackTheme });
      if (checked.ok) result = checked;
      else reason = checked.reason;
    }
    if (!result) {
      skipped++;
      log(`backup: ${label} skipped (${reason}; retried once)`);
      continue;
    }
    written.push({ ...c, ...result });
    log(`backup: ${label} ok`);
  }
  if (!written.length) return { ok: false, reason: `no summary could be written (${chosen.length} tried, every answer failed the checks)` };

  // 4. The edition: top picks first, themes limited to the ones used, the note that says who wrote it.
  const { top, ordered } = pickTop(written, favoured);
  const used = new Set(ordered.flatMap((a) => a.themes));
  const articles = ordered.map((a, i) => ({
    id: `a${i + 1}`,
    title: a.title,
    source: a.source,
    ...(a.author ? { author: a.author } : {}),
    date: a.date,
    url: a.url,
    minutes: a.minutes,
    themes: a.themes,
    summary: a.summary,
    why: a.why,
  }));
  const edition = {
    desk: 'product-feed',
    edition: date,
    note: buildNote({ titles: top.map((a) => a.title), leftOut, skipped }),
    themes: themes.filter((t) => used.has(t.id)),
    articles,
  };
  const check = validateFeed(edition);
  if (!check.ok) return { ok: false, reason: `the edition it built is not valid: ${check.errors[0]}` };

  // 5. The files: feed.json and its copy with the same bytes, then the line for Wila.
  const bytes = `${JSON.stringify(edition, null, 2)}\n`;
  const copyFile = path.join(editionsDir(deskHome, 'product-feed'), `${date}.json`);
  await writeFileAtomic(feedPath(deskHome), bytes);
  await writeFileAtomic(copyFile, bytes);
  const n = articles.length;
  await writeFileAtomic(path.join(productFeedDir(deskHome), 'brief.txt'), `Written by the backup model: ${n} new ${n === 1 ? 'piece' : 'pieces'} today; start with ${top[0].title}.\n`);
  log(`backup: ${model} wrote ${n} of ${chosen.length} summaries in ${took()}; feed.json, editions/${date}.json and brief.txt written`);
  return { ok: true, articles: n, leftOut, skipped };
}
