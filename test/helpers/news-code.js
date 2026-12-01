// The News code edition's test world (agents/news: collect, editor, link-check, run): a fixed
// morning, feed builders, a fake fetch, and the fixture feeds behind test/fixtures/news-code/sources.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from '../../server/config.js';

/** 6:00 on Tuesday 1 December 2026 in Toronto (11:00 UTC). */
export const NOW = new Date('2026-12-01T06:00:00-05:00');
export const TODAY = '2026-12-01';
export const now = () => NOW;
export const FIXTURE_SOURCES = path.join(REPO_ROOT, 'test', 'fixtures', 'news-code', 'sources.json');

export const msAgo = (hours) => NOW.getTime() - hours * 3_600_000;
export const rfcAgo = (hours) => new Date(msAgo(hours)).toUTCString();
export const isoAgo = (hours) => new Date(msAgo(hours)).toISOString();

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An RSS feed: items { title, url, hours (ago), desc, content }. */
export function rss(items, title = 'A feed') {
  const body = items
    .map((i) => `<item><title>${esc(i.title)}</title><link>${esc(i.url)}</link>${i.hours === undefined ? '' : `<pubDate>${rfcAgo(i.hours)}</pubDate>`}${i.desc ? `<description>${esc(i.desc)}</description>` : ''}${i.content ? `<content:encoded><![CDATA[${i.content}]]></content:encoded>` : ''}</item>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>${esc(title)}</title>\n${body}\n</channel></rss>\n`;
}

/** An Atom feed: entries { title, url, hours (ago), content }. */
export function atom(entries, title = 'A feed') {
  const body = entries
    .map((e) => `<entry><title>${esc(e.title)}</title><link rel="alternate" href="${esc(e.url)}"/><published>${isoAgo(e.hours)}</published>${e.content ? `<content type="html">${esc(e.content)}</content>` : ''}</entry>`)
    .join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom"><title>${esc(title)}</title>\n${body}\n</feed>\n`;
}

/** An article page: paragraphs of text, optionally marked not free in JSON-LD or swapped for a challenge. */
export function articlePage({ chars = 2400, notFree = false, challenge = false, paidWords = '' } = {}) {
  if (challenge) return '<!doctype html><html><head><title>Just a moment...</title></head><body><p>Checking your browser.</p></body></html>';
  const sentence = 'The company said the change takes effect next quarter, and analysts expect rivals to respond. ';
  const paragraphs = [];
  for (let n = 0; n < chars; n += sentence.length * 4) paragraphs.push(`<p>${sentence.repeat(4)}</p>`);
  const ld = `<script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":${notFree ? 'false' : 'true'}}</script>`;
  return `<!doctype html><html><head><title>An article</title>${ld}</head><body><article>${paragraphs.join('')}${paidWords ? `<p>${paidWords}</p>` : ''}</article></body></html>`;
}

/** A fetch that answers from a table of url -> body | { body, status, headers } | function(url, opts); anything else is a 404. */
export function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    const r = routes[url];
    if (r === undefined) return new Response('not here', { status: 404 });
    if (typeof r === 'function') return r(url, opts);
    if (typeof r === 'string') return new Response(r);
    return new Response(r.body, { status: r.status ?? 200, headers: r.headers });
  };
  return { fetchImpl, calls };
}

const tmpDirs = [];
/** A fresh temp house; removeTempHomes() in an after() hook cleans them all. */
export function tempHome(prefix = 'the-desk-news-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}
export function removeTempHomes() {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

const LONG = 'Moonshot said the round values the Kimi maker at about $9 billion, and it plans to spend most of it on compute for training. '.repeat(6);
const filler = (i) => ({
  title: `Shenzhen hardware maker number ${i} posts quarterly results`,
  url: `https://china-wire.example/2026/11/filler-${i}/`,
  hours: 7 + i / 10,
  content: `<p>${'A long brief from the Shenzhen trade press about component prices and factory orders. '.repeat(4)}</p>`,
});

/** The links of the fixture stories, by name. */
export const LINKS = {
  gpt6Lab: 'https://lab.example/index/introducing-gpt-6',
  gpt6Wire: 'https://wire.example/2026/12/01/openai-launches-gpt-6/',
  gpt6Paper: 'https://paper.example/ai/2026/12/openai-gpt-6-arrives/',
  texasWire: 'https://wire.example/2026/11/30/texas-data-center-freeze/',
  texasPaper: 'https://paper.example/ai/2026/11/texas-ends-freeze/',
  kyberWire: 'https://wire.example/2026/11/30/nvidia-kyber-galaxy/',
  kyberPaper: 'https://paper.example/ai/2026/11/nvidia-kyber-galaxy-explained/',
  moonshotWire: 'https://china-wire.example/2026/12/01/moonshot-raises/',
  moonshotRewrite: 'https://china-rewrites.example/2026/12/01/kimi-moonshot-raises',
  moonshotTc: 'https://wire.example/2026/12/01/moonshot-kimi-round/',
  olmoPaper: 'https://paper.example/ai/2026/11/ai2-olmo-4/',
  olmoLetter: 'https://letter.example/p/olmo-4',
};

/**
 * The fixture feeds, keyed by the addresses in test/fixtures/news-code/sources.json. Five stories
 * with two or more outlets: GPT-6 (the lab, the wire and the paper; the metered mag and the
 * aggregator don't count), Texas's data-center freeze, Nvidia's Kyber Galaxy rack, Moonshot's round
 * (China: the China wire and the wire; the rewrites site is count_only, so it adds to the score and
 * is never shown), and Ai2's Olmo 4 (the newsletter's long excerpt makes it showable). Plus items that
 * must go: a customer story, an old post, a plain http link, and singles.
 */
export function fixtureFeeds() {
  return {
    'https://lab.example/news/rss.xml': rss([
      { title: 'Introducing GPT-6', url: LINKS.gpt6Lab, hours: 5, desc: 'Our most capable model yet, with a new reasoning mode.' },
      { title: 'How Acme builds with our API', url: 'https://lab.example/business/customer-stories/acme', hours: 4 },
      { title: 'Introducing ChatGPT Health', url: 'https://lab.example/index/chatgpt-health', hours: 10 },
      { title: 'Our 2026 safety report', url: 'https://lab.example/index/safety-report', hours: 70 },
    ]),
    'https://wire.example/feed/': rss([
      { title: 'OpenAI launches GPT-6, its most capable model yet', url: `${LINKS.gpt6Wire}?utm_source=rss&utm_medium=feed#comments`, hours: 3 },
      { title: 'Texas lifts its data center construction freeze', url: LINKS.texasWire, hours: 14 },
      { title: 'Nvidia unveils Kyber Galaxy rack for AI factories', url: LINKS.kyberWire, hours: 20 },
      { title: 'Petwise raises $3M to put a chatbot in your dog bowl', url: 'https://wire.example/2026/12/01/petwise/', hours: 6 },
      { title: 'Moonshot AI raises $1.2 billion for its Kimi models', url: LINKS.moonshotTc, hours: 4 },
      { title: 'A plain http link', url: 'http://wire.example/2026/12/01/insecure/', hours: 2 },
    ]),
    'https://wire.example/category/ai/feed/': rss([
      { title: 'OpenAI launches GPT-6, its most capable model yet', url: LINKS.gpt6Wire, hours: 3 },
      { title: 'Anthropic hires a new policy chief', url: 'https://wire.example/2026/11/30/anthropic-policy-chief/', hours: 8 },
    ]),
    'https://paper.example/ai/feed/': rss([
      { title: "OpenAI's GPT-6 model launches with a new reasoning mode", url: LINKS.gpt6Paper, hours: 2 },
      { title: 'Texas ends freeze on new data center construction', url: LINKS.texasPaper, hours: 12 },
    ]),
    'https://paper.example/ai/feed/?paged=2': rss([
      { title: 'Nvidia Kyber Galaxy rack explained', url: LINKS.kyberPaper, hours: 18 },
      { title: 'Ai2 releases Olmo 4 open model family', url: LINKS.olmoPaper, hours: 30 },
    ]),
    'https://metered.example/rss/ai.xml': rss([{ title: 'GPT-6 is here, and OpenAI says it reasons better', url: 'https://metered.example/ai/gpt-6', hours: 4 }]),
    'https://china-wire.example/feed/': rss([
      { title: 'Moonshot AI raises $1.2 billion as Kimi K3.1 tops charts', url: LINKS.moonshotWire, hours: 6, content: `<p>${LONG}</p>` },
      ...Array.from({ length: 60 }, (_, i) => filler(i)),
    ]),
    'https://china-rewrites.example/feed/': rss([{ title: 'Kimi maker Moonshot AI raises $1.2B in new round', url: LINKS.moonshotRewrite, hours: 5, content: `<p>${LONG}</p>` }]),
    'https://aggregator.example/feed.xml': rss([{ title: 'OpenAI launches GPT-6 (TechCrunch)', url: 'https://aggregator.example/261201/p1', hours: 3 }]),
    'https://letter.example/feed': atom([
      { title: "Olmo 4: Ai2's open model family, reviewed", url: LINKS.olmoLetter, hours: 40, content: `<p>${'Ai2 shipped Olmo 4 with open weights, open data and open training code, and it is the strongest fully open model so far. '.repeat(6)}</p>` },
      { title: 'How big is the open model economy?', url: 'https://letter.example/p/open-model-economy', hours: 72, content: '<p>A short preview before the paywall.</p>' },
    ]),
  };
}
