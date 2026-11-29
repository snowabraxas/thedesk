// For a reading-list source of type "site" (a page with no known feed): the feed the page
// advertises, if any, and otherwise the links on it that look like articles. Regex and string
// based, like feed-parser.js; the page is untrusted text and only https links on the same site
// come out.
import { isHttpsLink, linkKey } from '../../server/schema-common.js';
import { MAX_FEED_CHARS, MAX_TITLE, cleanText, htmlToText, parseAttrs } from './feed-parser.js';

const FEED_TYPES = new Set(['application/rss+xml', 'application/atom+xml']);
const MAX_LINKS = 500;

// A path with one of these as a segment is an index, a form or a site page, not an article.
export const SKIP_SEGMENTS = new Set([
  'tag', 'tags', 'category', 'categories', 'collection', 'collections', 'topic', 'topics', 'author', 'authors',
  'page', 'pages', 'search', 'login', 'signin', 'sign-in', 'signup', 'sign-up', 'register', 'subscribe',
  'privacy', 'privacy-policy', 'terms', 'terms-of-service', 'terms-of-use', 'terms-and-conditions',
  'jobs', 'careers', 'about', 'about-us', 'contact', 'feed', 'rss', 'sitemap', 'pricing', 'events', 'webinars',
]);
const EXTENSION = /\.([a-z0-9]{1,12})$/i;
const PAGE_EXTENSIONS = new Set(['html', 'htm']);

function resolve(href, pageUrl) {
  try {
    return new URL(cleanText(href), pageUrl).href;
  } catch {
    return '';
  }
}

/**
 * The feeds a page advertises: <link rel="alternate" type="application/rss+xml" href="...">
 * (or atom+xml), resolved against the page, https only, each page once, in the page's order.
 */
export function findFeedLinks(html, pageUrl) {
  const text = String(html ?? '').slice(0, MAX_FEED_CHARS);
  const out = [];
  const keys = new Set();
  for (const m of text.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = parseAttrs(m[1]);
    const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
    const type = (attrs.type || '').toLowerCase().split(';')[0].trim();
    if (!rel.includes('alternate') || !FEED_TYPES.has(type) || !attrs.href) continue;
    const url = resolve(attrs.href, pageUrl);
    if (!isHttpsLink(url)) continue;
    const key = linkKey(url);
    if (keys.has(key)) continue;
    keys.add(key);
    out.push(url);
    if (out.length >= 20) break;
  }
  return out;
}

/** True for a path whose last segment reads like an article slug, on no index or site page. */
export function looksLikeArticlePath(pathname) {
  const segments = pathname.split('/').filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s).toLowerCase();
    } catch {
      return s.toLowerCase();
    }
  });
  if (!segments.length || segments.some((s) => SKIP_SEGMENTS.has(s))) return false;
  const last = segments.at(-1);
  const ext = EXTENSION.exec(last);
  if (ext && !PAGE_EXTENSIONS.has(ext[1].toLowerCase())) return false;
  const slug = ext ? last.slice(0, -ext[0].length) : last;
  return slug.split('-').length - 1 >= 2 || slug.length >= 12;
}

/**
 * Links on the page that look like articles on the same site: absolute, /path or ./path hrefs,
 * https, the page's host, no query (utm_* parameters are dropped) or fragment, and a slug-like
 * last path segment. One entry per page (linkKey); the title is the anchor's text, which may be
 * empty (an image link) and is filled in from a later link to the same page when one has text.
 * @returns {{ url: string, title: string }[]}
 */
export function findArticleLinks(html, pageUrl) {
  let page;
  try {
    page = new URL(pageUrl);
  } catch {
    return [];
  }
  const text = String(html ?? '').slice(0, MAX_FEED_CHARS);
  const byKey = new Map();
  const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let m;
  while ((m = anchor.exec(text)) && byKey.size < MAX_LINKS) {
    const href = cleanText(parseAttrs(m[1]).href || '');
    if (!/^(https:\/\/|\/|\.\/)/i.test(href)) continue;
    const resolved = resolve(href, page);
    if (!isHttpsLink(resolved)) continue;
    const url = new URL(linkKey(resolved));
    if (url.hostname !== page.hostname || url.search || url.hash || !looksLikeArticlePath(url.pathname)) continue;
    const title = cleanText(htmlToText(m[2]), MAX_TITLE);
    const seen = byKey.get(url.href);
    if (seen) {
      if (!seen.title && title) seen.title = title;
    } else {
      byKey.set(url.href, { url: url.href, title });
    }
  }
  // A link that is a parent path of another kept link (/blog/strategy next to /blog/strategy/<slug>)
  // is a category index, not an article.
  const links = [...byKey.values()];
  const paths = links.map((l) => new URL(l.url).pathname.replace(/\/$/, ''));
  return links.filter((l, i) => !paths.some((p, j) => j !== i && p.startsWith(`${paths[i]}/`)));
}
