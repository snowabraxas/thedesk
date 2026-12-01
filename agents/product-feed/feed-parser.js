// Reads a feed (RSS 2.0, Atom or RDF) into plain items, with regexes and strings only: no DOM, no
// dependency. Everything in a feed is untrusted text from the web: it is decoded, stripped of tags
// and control characters, and cut to size here, and nothing is ever turned back into markup.
//
// parseFeed(text, { baseUrl }) -> { title, items }, each item:
//   { title, url, date, time, author, excerpt, kind, minutes }
//   date    the Toronto day (YYYY-MM-DD) the item was published, or '' when it has no usable date
//   time    the same moment in milliseconds since 1970, or null (the gather script's 72-hour window)
//   kind    'post', or 'episode' when the item has an audio enclosure or an itunes:duration
//   minutes the episode's length, rounded, 1 to 240 (undefined for posts or when the feed gives none)
import { torontoDate } from '../../server/news.js';

/** Feeds and pages over this many characters are cut here (the gather script refuses bigger bodies). */
export const MAX_FEED_CHARS = 4 * 1024 * 1024;
export const MAX_ITEMS = 200;
export const MAX_TITLE = 200; // the edition schema's limits for title and author
export const MAX_AUTHOR = 120;
export const MAX_EXCERPT = 1200;
const MAX_MINUTES = 240; // the schema's ceiling for an article's minutes

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  copy: '©', reg: '®', trade: '™', bull: '•', middot: '·',
  laquo: '«', raquo: '»', euro: '€', pound: '£', deg: '°', times: '×',
};
const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,15}));/g;

/** Decodes numeric (&#8217; &#x2019;) and the common named entities. Unknown names are left as they are. */
export function decodeEntities(text) {
  return String(text ?? '').replace(ENTITY, (whole, dec, hex, name) => {
    if (name) return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : whole;
    const point = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
    if (!point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return '';
    return String.fromCodePoint(point);
  });
}

// Controls, format characters (bidi marks, zero-width, soft hyphen), lone surrogates and line
// separators: the same set schema-common.js escapes when it quotes a value. Here they are dropped.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/**
 * Cuts text to at most `max` characters (code points), at a word boundary when one is near, and
 * ends it with "…" when it was cut.
 */
export function cutText(text, max) {
  const points = Array.from(text);
  if (points.length <= max) return text;
  const head = points.slice(0, max - 1).join('');
  const space = head.lastIndexOf(' ');
  const body = space > (max - 1) * 0.6 ? head.slice(0, space) : head;
  return `${body.trimEnd()}…`;
}

/** Plain text, safe to log or store: tabs and newlines become spaces, unsafe characters go, runs of spaces collapse. */
export function cleanText(text, max = Infinity) {
  const s = String(text ?? '').replace(/[\t\n\r\f\v]/g, ' ').replace(UNSAFE, '').replace(/\s+/g, ' ').trim();
  return cutText(s, max);
}

const COMMENT = /<!--[\s\S]*?-->/g;
const DROPPED = /<(script|style|template|noscript|svg|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const BLOCK = /<\/?(?:p|div|br|li|ul|ol|h[1-6]|tr|td|th|table|thead|tbody|blockquote|pre|section|article|header|footer|figure|figcaption|hr|dd|dt|dl|nav|aside|main|form|address|summary|details|img)\b[^>]*>/gi;
const TAG = /<\/?[a-zA-Z!?][^>]*>/g;

/** The readable text of some HTML: scripts and styles dropped, block tags as spaces, tags gone, entities decoded, whitespace collapsed. */
export function htmlToText(html) {
  if (typeof html !== 'string' || !html) return '';
  const text = html.slice(0, MAX_FEED_CHARS).replace(COMMENT, ' ').replace(DROPPED, ' ').replace(BLOCK, ' ').replace(TAG, '');
  return cleanText(decodeEntities(text));
}

// ---- XML pieces ---------------------------------------------------------------------------

const escapeRe = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const regexCache = new Map();
const re = (key, make) => {
  if (!regexCache.has(key)) regexCache.set(key, make());
  const r = regexCache.get(key);
  r.lastIndex = 0;
  return r;
};

/** The inner XML of the first <name> ... </name> element, or null. Namespaced names (dc:creator) are fine. */
function inner(block, name) {
  const m = re(`inner:${name}`, () => new RegExp(`<${escapeRe(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escapeRe(name)}\\s*>`, 'i')).exec(block);
  return m ? m[1] : null;
}

/** The attribute text of the first <name ...> tag (opening or self-closing), or null. */
function firstTag(block, name) {
  const m = re(`tag:${name}`, () => new RegExp(`<${escapeRe(name)}(\\s[^>]*)?/?>`, 'i')).exec(block);
  return m ? m[1] || '' : null;
}

/** The attribute text of every <name ...> tag. */
function allTags(block, name) {
  const r = re(`all:${name}`, () => new RegExp(`<${escapeRe(name)}(\\s[^>]*)?/?>`, 'gi'));
  const out = [];
  let m;
  while ((m = r.exec(block)) && out.length < 50) out.push(m[1] || '');
  return out;
}

const ATTR = /([A-Za-z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

/** The attributes of a tag as a plain object (names lowercased, values entity-decoded). */
export function parseAttrs(text) {
  const attrs = Object.create(null);
  for (const m of String(text ?? '').matchAll(ATTR)) {
    const name = m[1].toLowerCase();
    if (!(name in attrs)) attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/**
 * An element's content as the text it carries: CDATA sections raw, the rest entity-decoded.
 * The result may still be HTML (a description), which htmlToText then flattens.
 */
function elementText(xml) {
  if (xml == null) return '';
  return xml
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map((part, i) => (i % 2 ? part.slice(9, -3) : decodeEntities(part)))
    .join('');
}

const plainField = (block, name, max) => cleanText(htmlToText(elementText(inner(block, name))), max);

/** A link's text or href resolved against the feed's address. '' when it won't resolve. */
export function resolveLink(href, baseUrl) {
  const text = cleanText(decodeEntities(href ?? ''));
  if (!text) return '';
  try {
    return new URL(text, baseUrl || undefined).href;
  } catch {
    return '';
  }
}

// ---- Dates and durations ------------------------------------------------------------------

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const EARLIEST = Date.UTC(1995, 0, 1);
const LATEST = Date.UTC(2100, 0, 1);

/** The moment a feed date names, in milliseconds, or null. RFC 822 (pubDate) and ISO 8601 both parse. */
export function parseMoment(text) {
  const t = cleanText(text);
  if (!t) return null;
  // A bare day has no hour: noon UTC keeps it on the same calendar day in Toronto.
  let ms = DATE_ONLY.test(t) ? Date.parse(`${t}T12:00:00Z`) : Date.parse(t);
  if (!Number.isFinite(ms)) ms = Date.parse(t.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/, '$1T$2'));
  if (!Number.isFinite(ms) || ms < EARLIEST || ms > LATEST) return null;
  return ms;
}

/** An itunes:duration ("3755", "1:02:35" or "62:35") as whole minutes, 1 to 240, or undefined. */
export function durationMinutes(text) {
  const t = cleanText(text);
  let seconds;
  if (/^\d+(\.\d+)?$/.test(t)) seconds = Number(t);
  else if (/^\d{1,3}(:\d{1,2}){1,2}(\.\d+)?$/.test(t)) seconds = t.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
  else return undefined;
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(MAX_MINUTES, Math.max(1, Math.round(seconds / 60)));
}

// ---- Items --------------------------------------------------------------------------------

// RSS <author> is "name@example.com (Real Name)" by the spec; keep the name.
function rssAuthor(block) {
  const creator = plainField(block, 'dc:creator', MAX_AUTHOR);
  if (creator) return creator;
  const author = plainField(block, 'author', MAX_AUTHOR);
  const m = /^\S+@\S+\s*\((.+)\)$/.exec(author);
  return cleanText(m ? m[1] : author, MAX_AUTHOR);
}

function excerptOf(block, names) {
  for (const name of names) {
    const text = plainField(block, name, MAX_EXCERPT);
    if (text) return text;
  }
  return '';
}

function makeItem({ title, url, time, author, excerpt, episode, duration }) {
  const minutes = episode ? durationMinutes(duration ?? '') : undefined;
  return {
    title,
    url,
    date: time === null ? '' : torontoDate(time),
    time,
    author,
    excerpt,
    kind: episode ? 'episode' : 'post',
    ...(minutes === undefined ? {} : { minutes }),
  };
}

function rssItem(attrs, block, baseUrl) {
  let link = elementText(inner(block, 'link'));
  if (!cleanText(link)) {
    const guidAttrs = parseAttrs(firstTag(block, 'guid'));
    const guid = elementText(inner(block, 'guid'));
    const permalink = guidAttrs.ispermalink === undefined ? /^https?:\/\//i.test(cleanText(guid)) : guidAttrs.ispermalink.toLowerCase() === 'true';
    if (permalink) link = guid;
  }
  if (!cleanText(link)) link = parseAttrs(attrs)['rdf:about'] || ''; // RDF: <item rdf:about="...">
  const enclosure = parseAttrs(firstTag(block, 'enclosure'));
  const duration = inner(block, 'itunes:duration');
  const episode = /^audio\//i.test(enclosure.type || '') || duration !== null;
  return makeItem({
    title: plainField(block, 'title', MAX_TITLE),
    url: resolveLink(link, baseUrl),
    time: parseMoment(elementText(inner(block, 'pubDate') ?? inner(block, 'dc:date') ?? inner(block, 'published') ?? inner(block, 'updated'))),
    author: rssAuthor(block),
    excerpt: excerptOf(block, ['content:encoded', 'description', 'summary', 'content']),
    episode,
    duration: duration === null ? undefined : elementText(duration),
  });
}

function atomItem(block, baseUrl) {
  const links = allTags(block, 'link').map(parseAttrs).filter((a) => a.href);
  const alternate = links.find((a) => (a.rel || 'alternate').toLowerCase() === 'alternate') || links[0];
  const audio = links.find((a) => (a.rel || '').toLowerCase() === 'enclosure' && /^audio\//i.test(a.type || ''));
  const authorBlock = inner(block, 'author');
  const duration = inner(block, 'itunes:duration');
  return makeItem({
    title: plainField(block, 'title', MAX_TITLE),
    url: resolveLink(alternate ? alternate.href : '', baseUrl),
    time: parseMoment(elementText(inner(block, 'published') ?? inner(block, 'updated'))),
    author: authorBlock === null ? '' : plainField(authorBlock, 'name', MAX_AUTHOR),
    excerpt: excerptOf(block, ['content', 'summary']),
    episode: Boolean(audio) || duration !== null,
    duration: duration === null ? undefined : elementText(duration),
  });
}

export const MAX_CATEGORIES = 20;
export const MAX_CATEGORY = 80;

/**
 * An item's categories and sponsored flag (the News collector asks for them; Product Feed doesn't,
 * so its items are unchanged): RSS <category> texts, Atom <category term label>, each plain text of
 * at most 80 characters, at most 20; sponsored is true when the item says <metadata:sponsored>true
 * (CNBC's feeds do).
 */
function extrasOf(block, atom) {
  const categories = [];
  const add = (text) => {
    const c = cleanText(htmlToText(text), MAX_CATEGORY);
    if (c && !categories.includes(c) && categories.length < MAX_CATEGORIES) categories.push(c);
  };
  if (atom) {
    for (const attrs of allTags(block, 'category').map(parseAttrs)) {
      if (attrs.term) add(attrs.term);
      if (attrs.label) add(attrs.label);
    }
  } else {
    const r = re('cats', () => /<category(?:\s[^>]*)?>([\s\S]*?)<\/category\s*>/gi);
    let m;
    while ((m = r.exec(block)) && categories.length < MAX_CATEGORIES) add(elementText(m[1]));
  }
  const sponsored = /^true$/i.test(cleanText(elementText(inner(block, 'metadata:sponsored'))));
  return { categories, sponsored };
}

/**
 * @param {string} text the feed as fetched
 * @param {{ baseUrl?: string, extras?: boolean }} [options] baseUrl: the feed's own address, for
 *   relative links. extras: also give each item `categories` (strings) and `sponsored` (boolean).
 * @returns {{ title: string, items: object[] }} at most MAX_ITEMS items, in the feed's order
 */
export function parseFeed(text, { baseUrl = '', extras = false } = {}) {
  let xml = String(text ?? '');
  if (xml.length > MAX_FEED_CHARS) xml = xml.slice(0, MAX_FEED_CHARS);
  if (xml.charCodeAt(0) === 0xfeff) xml = xml.slice(1);
  xml = xml.replace(COMMENT, '');

  const atom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const itemRe = atom ? /<entry(\s[^>]*)?>([\s\S]*?)<\/entry\s*>/gi : /<item(\s[^>]*)?>([\s\S]*?)<\/item\s*>/gi;
  const items = [];
  let firstAt = -1;
  let m;
  while ((m = itemRe.exec(xml)) && items.length < MAX_ITEMS) {
    if (firstAt === -1) firstAt = m.index;
    const item = atom ? atomItem(m[2], baseUrl) : rssItem(m[1] || '', m[2], baseUrl);
    items.push(extras ? { ...item, ...extrasOf(m[2], atom) } : item);
  }
  const head = firstAt === -1 ? xml : xml.slice(0, firstAt);
  return { title: plainField(head, 'title', MAX_TITLE), items };
}

const ITEM_END = /<\/(item|entry)\s*>/gi;

/**
 * A feed cut short (fetchText's truncateAt) made whole again: everything up to the end of its last
 * complete <item> or <entry>, then the closing tags a feed of that kind needs. '' when not even one
 * item is complete. A feed that wasn't cut parses the same either way.
 */
export function cutAtLastItem(text) {
  const s = String(text ?? '');
  let last = null;
  ITEM_END.lastIndex = 0;
  for (let m = ITEM_END.exec(s); m; m = ITEM_END.exec(s)) last = m;
  if (!last) return '';
  const head = s.slice(0, last.index + last[0].length);
  if (last[1].toLowerCase() === 'entry') return `${head}</feed>`;
  if (/<rdf:RDF[\s>]/i.test(head)) return `${head}</rdf:RDF>`; // RDF items sit after the channel, not in it
  return `${head}</channel></rss>`;
}
