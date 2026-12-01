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
//     and no paid-post wording;
//   - a site's own paywall markers aren't there (The Decoder: a pw-offer element without the
//     --promo modifier, or a paywall label with text in it).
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
/** At most this much paragraph text is gathered from a page (plenty to judge it). */
const MAX_PARAGRAPH_CHARS = 50_000;
const P_END = /^[\s>/]/; // what follows "<p" or "</p" in a paragraph tag (not <pre>, <path>, </param>)

/**
 * The text in a page's paragraphs, as plain text, and its length in characters. One pass with
 * indexOf, never a regular expression over the page: each <p> runs to the next </p>, and the scan
 * stops when there is no later </p> (so a hostile page of 1.5 MB of unclosed <p> costs one pass).
 */
export function paragraphText(html) {
  const page = String(html ?? '');
  const lower = page.replace(/[A-Z]/g, (c) => c.toLowerCase()); // ASCII only, so positions match the page
  const parts = [];
  let total = 0;
  let at = 0;
  while (total < MAX_PARAGRAPH_CHARS) {
    const open = lower.indexOf('<p', at);
    if (open === -1) break;
    if (!P_END.test(lower.slice(open + 2, open + 3))) {
      at = open + 2;
      continue;
    }
    const gt = lower.indexOf('>', open + 2);
    if (gt === -1) break;
    let close = lower.indexOf('</p', gt + 1);
    while (close !== -1 && !P_END.test(lower.slice(close + 3, close + 4))) close = lower.indexOf('</p', close + 3);
    if (close === -1) break; // no later </p>: nothing more to read
    const text = htmlToText(page.slice(gt + 1, close));
    if (text) {
      parts.push(text);
      total += [...text].length;
    }
    at = close + 3;
  }
  return { text: parts.join(' '), chars: total };
}

// The class attribute values on a page that contain `needle`, found with indexOf and short windows
// only (so a page full of the word costs one pass). Each: { tokens, tag, gt }, where gt is the index
// of the end of the element's opening tag, or -1.
function classesWith(lower, needle, window = 400) {
  const found = [];
  for (let i = lower.indexOf(needle); i !== -1 && found.length < 50; i = lower.indexOf(needle, i + needle.length)) {
    const from = Math.max(0, i - window);
    const before = lower.slice(from, i);
    const q = Math.max(before.lastIndexOf('"'), before.lastIndexOf("'"));
    if (q === -1 || !/\bclass\s*=\s*$/.test(before.slice(Math.max(0, q - 24), q))) continue;
    const end = lower.indexOf(before[q], i);
    if (end === -1 || end - i > window) continue;
    const lt = before.lastIndexOf('<', q);
    const tag = lt === -1 ? '' : (/^<([a-z][\w-]*)/.exec(before.slice(lt)) || [])[1] || '';
    const gt = lower.indexOf('>', end);
    found.push({ tokens: lower.slice(from + q + 1, end).split(/\s+/).filter(Boolean), tag, gt: gt !== -1 && gt - end < window ? gt : -1 });
  }
  return found;
}

/**
 * The Decoder's own paywall markers (docs/notes/news-sources-review.md): a pw-offer element without
 * the pw-offer--promo modifier (the promo box sits under every free article; the real offer is on a
 * paid one), or a paywall label with text in it (the label's slot is empty on free articles).
 * Returns the reason, or null.
 */
export function decoderWall(html) {
  const page = String(html ?? '');
  const lower = page.replace(/[A-Z]/g, (c) => c.toLowerCase()); // ASCII only, so positions match the page
  for (const { tokens } of classesWith(lower, 'pw-offer')) {
    if (tokens.includes('pw-offer') && !tokens.includes('pw-offer--promo')) return 'a paid article (a paywall offer)';
  }
  for (const { tokens, tag, gt } of classesWith(lower, 'label')) {
    if (!tokens.some((t) => t.includes('paywall') && t.includes('label')) || !tag || gt === -1) continue;
    const close = lower.indexOf(`</${tag}`, gt);
    const inner = page.slice(gt + 1, close === -1 ? gt + 1 + 800 : Math.min(close, gt + 1 + 800));
    if (htmlToText(inner)) return 'a paid article (a paywall label)';
  }
  return null;
}

/** Paywall markers only some sites use, by the host of the page's link (without www.). */
export const SITE_WALLS = Object.freeze({ 'the-decoder.com': decoderWall });

/**
 * Whether a fetched page may be shown. Pure.
 * @param {string} html the page as fetched
 * @param {{ mostlyFree?: boolean, url?: string }} [options] mostlyFree: the source is mostly-free, so
 *   it also needs real body text; url: the link, for a site's own paywall markers (SITE_WALLS)
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function pageVerdict(html, { mostlyFree = false, url = '' } = {}) {
  const page = String(html ?? '');
  if (CHALLENGE.some((re) => re.test(page))) return { ok: false, reason: 'a bot wall or challenge page' };
  if (NOT_FREE.test(page)) return { ok: false, reason: 'the page says it is not free (isAccessibleForFree: false)' };
  const siteWall = SITE_WALLS[hostOf(url).replace(/^www\./, '')];
  const wall = siteWall ? siteWall(page) : null;
  if (wall) return { ok: false, reason: wall };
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
    return pageVerdict(page.text, { mostlyFree, url });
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
