// The link check before the edition is written: every source link the edition would show is opened
// once (GET, the Product Feed fetcher: https on every redirect hop, the honest User-Agent; up to 6
// sites at a time, one request at a time per site), and a
// link that fails is never shown. Then eligibility is checked again and the stories re-picked over
// the same groups (editor.js), until every link shown has passed or the budget is spent. A link
// that was never checked is not shown either: "a link code can't check is never shown".
//
// A link passes when:
//   - it answers 2xx after at most 5 https redirects;
//   - the page isn't a bot wall or a Cloudflare-style challenge;
//   - its JSON-LD doesn't say "isAccessibleForFree": false;
//   - for a mostly-free source, the page has real body text (1,500+ characters in its paragraphs)
//     and no paid-post wording.
import { cleanText, htmlToText } from '../product-feed/feed-parser.js';
import { FETCH_TIMEOUT_MS, fetchText, hostOf, mapLimitByHost } from '../product-feed/gather.js';
import { MAX_SOURCES, edit } from './editor.js';

/** At most this many links are opened in one run. */
export const LINK_CHECK_CAP = 40;
export const LINK_CHECK_AT_A_TIME = 6;
/** Pages are read up to here: plenty for the head's JSON-LD and the article's first paragraphs. */
export const PAGE_READ_BYTES = 1536 * 1024;
/** A mostly-free page needs at least this many characters of paragraph text. */
export const MIN_BODY_CHARS = 1500;
const MAX_ROUNDS = 6;

const CHALLENGE = [
  /<title>\s*Just a moment\.\.\.\s*<\/title>/i,
  /<title>[^<]*Attention Required![^<]*<\/title>/i,
  /<title>[^<]*Are you a robot\?[^<]*<\/title>/i,
  /<title>[^<]*Vercel Security Checkpoint[^<]*<\/title>/i,
  /<title>[^<]*正在进行安全检测[^<]*<\/title>/,
  /window\._cf_chl_opt\b/,
  /Enable JavaScript and cookies to continue/i,
];
const NOT_FREE = /"isAccessibleForFree"\s*:\s*(?:false|"false")/i;
const PAID_WORDS = [
  /This post is for paid subscribers/i,
  /This post is for paying subscribers/i,
  /to read the full story/i,
  /Subscribe to continue reading/i,
  /This (?:article|content) is for (?:paid )?(?:members|subscribers) only/i,
];
const PARAGRAPH = /<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi;

/** The text in a page's paragraphs, as plain text, and its length in characters. */
export function paragraphText(html) {
  let total = 0;
  const parts = [];
  PARAGRAPH.lastIndex = 0;
  for (let m = PARAGRAPH.exec(html); m && total < 50_000; m = PARAGRAPH.exec(html)) {
    const text = htmlToText(m[1]);
    if (!text) continue;
    parts.push(text);
    total += [...text].length;
  }
  return { text: parts.join(' '), chars: total };
}

/**
 * Whether a fetched page may be shown. Pure.
 * @param {string} html the page as fetched
 * @param {{ mostlyFree?: boolean }} [options] the source is mostly-free: it also needs real body text
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function pageVerdict(html, { mostlyFree = false } = {}) {
  const page = String(html ?? '');
  if (CHALLENGE.some((re) => re.test(page))) return { ok: false, reason: 'a bot wall or challenge page' };
  if (NOT_FREE.test(page)) return { ok: false, reason: 'the page says it is not free (isAccessibleForFree: false)' };
  if (mostlyFree) {
    const { text, chars } = paragraphText(page);
    if (PAID_WORDS.some((re) => re.test(text))) return { ok: false, reason: 'a paid post' };
    if (chars < MIN_BODY_CHARS) return { ok: false, reason: `too little body text for a mostly-free source (${chars} characters)` };
  }
  return { ok: true };
}

/**
 * Opens one link and judges it. Never throws.
 * @returns {Promise<{ ok: boolean, reason?: string }>} reason is short and safe to log
 */
export async function checkLink(url, { fetchImpl = fetch, mostlyFree = false, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  try {
    const page = await fetchText(url, { fetchImpl, timeoutMs, truncateAt: PAGE_READ_BYTES });
    return pageVerdict(page.text, { mostlyFree });
  } catch (err) {
    return { ok: false, reason: cleanText(err?.message || String(err), 120) };
  }
}

/**
 * The editor's pick with the link check: picks, opens the links the picked stories would show (the
 * first link of every story, then every story's second, and so on, at most `cap` in all), drops
 * the ones that fail, re-picks, and repeats. The final pick shows passed links only.
 * @param {object} options edit()'s options (items, nowMs, date, recentLinks, answered, tried), plus:
 * @param {object} options.prepared editor.prepareGroups(items, { pageCheck: true })
 * @param {(item: object) => Promise<{ ok: boolean, reason?: string }>} options.check opens one item's link
 * @param {number} [options.cap]
 * @param {number} [options.atATime]
 * @param {(line: string) => void} [options.log]
 * @returns {Promise<{ result: object, verdicts: Map<string, { ok: boolean, reason?: string }>, checked: number }>}
 *   result: edit()'s result for the final pick
 */
export async function editWithLinkCheck({ check, cap = LINK_CHECK_CAP, atATime = LINK_CHECK_AT_A_TIME, log = () => {}, ...options }) {
  const verdicts = new Map();
  let budget = cap;
  for (let round = 0; round < MAX_ROUNDS && budget > 0; round++) {
    const { picked } = edit({ ...options, linkOk: (item) => verdicts.get(item.url)?.ok !== false });
    // Breadth first: every story's first link, then every story's second, and so on.
    const queue = [];
    for (let place = 0; place < MAX_SOURCES; place++) {
      for (const story of picked) {
        const item = story.items[place];
        if (item && !verdicts.has(item.url) && !queue.includes(item)) queue.push(item);
      }
    }
    if (!queue.length) break;
    const batch = queue.slice(0, budget);
    budget -= batch.length;
    const results = await mapLimitByHost(batch, atATime, (item) => hostOf(item.url), (item) => check(item));
    batch.forEach((item, i) => {
      verdicts.set(item.url, results[i]);
      if (!results[i].ok) log(`link check: dropped ${item.label} ${item.url} (${results[i].reason})`);
    });
  }
  const result = edit({ ...options, linkOk: (item) => verdicts.get(item.url)?.ok === true });
  return { result, verdicts, checked: verdicts.size };
}
