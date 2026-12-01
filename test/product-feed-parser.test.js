// The feed parser (agents/product-feed/feed-parser.js) on the shapes the real sources use, and
// the site-link finder (agents/product-feed/site-links.js) on the real pages' link shapes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { REPO_ROOT } from '../server/config.js';
import { MAX_EXCERPT, MAX_FEED_CHARS, MAX_ITEMS, cleanText, cutText, decodeEntities, durationMinutes, htmlToText, parseFeed, parseMoment } from '../agents/product-feed/feed-parser.js';
import { findArticleLinks, findFeedLinks, looksLikeArticlePath } from '../agents/product-feed/site-links.js';

const fixture = (name) => fs.readFileSync(path.join(REPO_ROOT, 'test', 'fixtures', 'product-feed', name), 'utf8');
const urls = (links) => links.map((l) => l.url);

describe('parseFeed', () => {
  test('Substack RSS: CDATA, dc:creator, an audio enclosure with itunes:duration, content:encoded as the excerpt', () => {
    const { title, items } = parseFeed(fixture('substack.xml'), { baseUrl: 'https://amankhan1.substack.com/feed' });
    assert.equal(title, 'AI Product Playbook');
    assert.equal(items.length, 3);
    assert.deepEqual(items[0], {
      title: 'How I AI, ep. 7: evals & the "last mile"',
      url: 'https://amankhan1.substack.com/p/how-i-ai-ep-7-evals',
      date: '2026-11-27',
      time: Date.parse('2026-11-27T14:03:12Z'),
      author: 'Aman Khan',
      excerpt: 'Full show notes with a link and a quote “here”.',
      kind: 'episode',
      minutes: 63,
    });
    assert.equal(items[1].kind, 'post');
    assert.equal('minutes' in items[1], false);
    assert.equal(items[1].excerpt, 'Section First paragraph. Second paragraph.');
  });

  test('entities, a relative link and an entity-encoded description', () => {
    const item = parseFeed(fixture('substack.xml'), { baseUrl: 'https://amankhan1.substack.com/feed' }).items[2];
    assert.equal(item.title, 'Relative & entity-encoded title’s test');
    assert.equal(item.url, 'https://amankhan1.substack.com/p/relative-link?a=1&b=2');
    assert.equal(item.excerpt, 'An entity-encoded “description” with a…');
    assert.equal(item.date, '2026-11-24'); // 23:30 -05:00 is still the 24th in Toronto
    assert.equal(item.author, '');
  });

  test('WordPress RSS: numeric entities in the title, a non-permalink guid, content:encoded over description', () => {
    const { title, items } = parseFeed(fixture('wordpress.xml'), { baseUrl: 'https://mdalmijn.com/feed' });
    assert.equal(title, "Maarten's Newsletter");
    assert.equal(items[0].title, 'Why “evals” are the new PRD');
    assert.equal(items[0].url, 'https://mdalmijn.com/p/why-evals-are-the-new-prd/');
    assert.equal(items[0].author, 'Maarten Dalmijn');
    assert.equal(items[0].date, '2026-11-27');
    assert.equal(items[0].excerpt, 'You can’t spec an AI product the old way. Here is what to do instead, in three steps. Discover failures Write evals Ship');
    assert.equal(items[1].excerpt, 'Just the description, with & in it.');
  });

  test('Ghost RSS: CDATA everywhere, media:content ignored, images dropped from the excerpt', () => {
    const { items } = parseFeed(fixture('ghost.xml'));
    assert.equal(items.length, 1);
    assert.equal(items[0].title, "Building agents that don't loop forever");
    assert.equal(items[0].url, 'https://blog.dailydoseofds.com/p/building-agents-that-dont-loop-forever/');
    assert.equal(items[0].excerpt, 'Agents loop when nothing tells them to stop. A loop Here are four stop conditions.');
    assert.equal(items[0].kind, 'post');
  });

  test('the anchor.fm podcast RSS: episodes with minutes from seconds or H:MM:SS, show notes as the excerpt', () => {
    const { title, items } = parseFeed(fixture('anchor.xml'));
    assert.equal(title, 'How I AI');
    assert.equal(items[0].kind, 'episode');
    assert.equal(items[0].minutes, 63);
    assert.equal(items[0].excerpt, 'Claire walks through her agent setup. Links: ChatPRD');
    assert.equal(items[0].author, 'ChatPRD');
    assert.equal(items[1].minutes, 63);
    assert.equal(items[1].url, 'https://podcasters.spotify.com/pod/show/how-i-ai/episodes/evals-with-hamel-e2def');
  });

  test('Atom: alternate links, published or updated, author/name, html content and titles, relative hrefs, an audio enclosure', () => {
    const { title, items } = parseFeed(fixture('atom.xml'), { baseUrl: 'https://www.braintrust.dev/blog/atom' });
    assert.equal(title, 'Braintrust Blog');
    assert.equal(items.length, 3);
    assert.deepEqual(items[0], {
      title: 'Evals are the new PRD',
      url: 'https://www.braintrust.dev/blog/evals-are-the-new-prd',
      date: '2026-11-27',
      time: Date.parse('2026-11-27T10:00:00Z'),
      author: 'Ankur Goyal',
      excerpt: 'PRDs assume you can specify behaviour up front. AI products & agents can’t be specified that way.',
      kind: 'post',
    });
    assert.equal(items[1].title, 'A second entry');
    assert.equal(items[1].url, 'https://www.braintrust.dev/blog/a-second-entry-here');
    assert.equal(items[1].date, '2026-11-25'); // 03:30Z on the 26th is the evening of the 25th in Toronto
    assert.equal(items[1].excerpt, 'Only a summary, and only an updated date.');
    assert.equal(items[2].kind, 'episode');
    assert.equal(items[2].minutes, 45);
    assert.equal(items[2].url, 'https://www.braintrust.dev/podcast/an-audio-entry');
    assert.equal(items[2].excerpt, 'Show notes in plain text.');
  });

  test('RDF: item rdf:about as the fallback link, dc:date, dc:creator', () => {
    const { title, items } = parseFeed(fixture('rdf.xml'));
    assert.equal(title, 'An RDF feed');
    assert.equal(items[0].url, 'https://rdf.example/post/one-two-three');
    assert.equal(items[0].date, '2026-11-27');
    assert.equal(items[0].author, 'Rae Smith');
    assert.equal(items[0].excerpt, 'A plain description.');
    assert.equal(items[1].url, 'https://rdf.example/post/no-link-element');
    assert.equal(items[1].date, '2026-11-26');
  });

  test('bad dates give an empty date and a null time; good ones become the Toronto day', () => {
    const feed = (date) => parseFeed(`<rss><channel><item><title>x</title><link>https://a.example/p/x</link><pubDate>${date}</pubDate></item></channel></rss>`).items[0];
    assert.deepEqual([feed('soon').date, feed('soon').time], ['', null]);
    assert.deepEqual([feed('').date, feed('2026-13-45').date, feed('1066-01-01').date], ['', '', '']);
    assert.equal(feed('Tue, 25 Nov 2026 14:00:00 EST').date, '2026-11-25');
    assert.equal(feed('2026-11-26T03:30:00Z').date, '2026-11-25');
    assert.equal(feed('2026-11-26').date, '2026-11-26');
    assert.equal(feed('2026-11-26 09:15:00').date, '2026-11-26');
    assert.equal(parseMoment('Thu, 27 Nov 2026 08:12:40 +0000'), Date.parse('2026-11-27T08:12:40Z'));
  });

  test('a guid is the link only when it is a permalink; an item with no link has an empty url', () => {
    const item = (inner) => parseFeed(`<rss><channel><item>${inner}</item></channel></rss>`).items[0];
    assert.equal(item('<guid isPermaLink="true">https://a.example/p/one</guid>').url, 'https://a.example/p/one');
    assert.equal(item('<guid>https://a.example/p/two</guid>').url, 'https://a.example/p/two');
    assert.equal(item('<guid isPermaLink="false">https://a.example/?p=3</guid>').url, '');
    assert.equal(item('<guid>abc-123</guid>').url, '');
    assert.equal(item('<link>/relative</link>').url, ''); // no baseUrl to resolve against
  });

  test('an RSS author in the "mail (Name)" form keeps the name', () => {
    const item = parseFeed('<rss><channel><item><title>x</title><author>ann@example.com (Ann Lee)</author></item></channel></rss>').items[0];
    assert.equal(item.author, 'Ann Lee');
  });

  test('text is cut to size at a word boundary, and control characters are stripped', () => {
    const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
    const item = parseFeed(`<rss><channel><item><title>A\u0000 ti\u202etle\twith\ncontrols</title><link>https://a.example/p/x</link><description>${long}</description></item></channel></rss>`).items[0];
    assert.equal(item.title, 'A title with controls');
    assert.ok(item.excerpt.endsWith('…'));
    assert.ok([...item.excerpt].length <= MAX_EXCERPT);
    assert.doesNotMatch(item.excerpt, /…[^…]*word\d*…|\s…$/); // cut after a whole word
    assert.equal(cutText('short', 10), 'short');
    assert.equal(cutText('one two three four', 12), 'one two…');
    assert.equal(cleanText(' a \u200b b \r\n c '), 'a b c');
  });

  test('durations: seconds, MM:SS, H:MM:SS; nonsense is undefined; clamped to 1..240', () => {
    assert.equal(durationMinutes('3755'), 63);
    assert.equal(durationMinutes('62:35'), 63);
    assert.equal(durationMinutes('1:02:35'), 63);
    assert.equal(durationMinutes('20'), 1);
    assert.equal(durationMinutes('36000'), 240);
    assert.equal(durationMinutes('an hour'), undefined);
    assert.equal(durationMinutes(''), undefined);
  });

  test('caps: 4 MB of input and 200 items, without choking', () => {
    const item = (i) => `<item><title>Item ${i}</title><link>https://a.example/p/${i}</link></item>`;
    const many = `<rss><channel>${Array.from({ length: MAX_ITEMS + 50 }, (_, i) => item(i)).join('')}</channel></rss>`;
    assert.equal(parseFeed(many).items.length, MAX_ITEMS);
    const padded = `<rss><channel><title>Big</title>${'<x>'.repeat(MAX_FEED_CHARS / 3)}${item(1)}</channel></rss>`;
    const started = Date.now();
    const result = parseFeed(padded);
    assert.ok(Date.now() - started < 5000);
    assert.equal(result.items.length, 0); // the item sat past the cap
    assert.equal(result.title, 'Big');
  });

  test('htmlToText drops scripts and styles, spaces block tags, strips tags, decodes entities', () => {
    assert.equal(htmlToText('<p>Hello &amp; <b>world</b>&#8217;s</p><script>alert(1)</script><style>p{}</style><div>next</div><!-- c -->'), 'Hello & world’s next');
    assert.equal(htmlToText('a < b and c > d'), 'a < b and c > d');
    assert.equal(htmlToText('<p>x&nbsp;&nbsp;y</p>'), 'x y');
    assert.equal(htmlToText(''), '');
    assert.equal(decodeEntities('&#x2019;&hellip;&unknown;&#0;&#1114112;'), '’…&unknown;');
  });
});

describe('findFeedLinks', () => {
  test('finds advertised RSS and Atom feeds, resolved, https only, each once', () => {
    assert.deepEqual(findFeedLinks(fixture('mindtheproduct.html'), 'https://www.mindtheproduct.com/'), [
      'https://www.mindtheproduct.com/feed/',
      'https://www.mindtheproduct.com/comments/feed/',
      'https://www.mindtheproduct.com/feed/atom/',
    ]);
    assert.deepEqual(findFeedLinks(fixture('beehiiv.html'), 'https://drbartpm.beehiiv.com'), []);
    assert.deepEqual(findFeedLinks('<link rel="alternate" type="application/rss+xml" href="http://x.example/feed">', 'https://x.example/'), []);
    assert.deepEqual(findFeedLinks('<link type="application/rss+xml; charset=utf-8" rel="feed alternate" href="/rss"/>', 'https://x.example/'), ['https://x.example/rss']);
  });
});

describe('findArticleLinks', () => {
  test('Product School: /blog/<category>/<slug>, not the category pages, tags, authors, paging or site pages', () => {
    const links = findArticleLinks(fixture('productschool.html'), 'https://productschool.com/blog');
    assert.deepEqual(links, [
      { url: 'https://productschool.com/blog/product-strategy/how-to-write-a-product-strategy-in-2027', title: 'How to write a product strategy in 2027' },
      { url: 'https://productschool.com/blog/ai-for-product-managers/ai-evals-for-pms', title: 'AI evals for PMs' },
    ]);
  });

  test('Anthropic: /news/<slug>, an image link gets its title from the text link, no fragments, files or other hosts', () => {
    assert.deepEqual(findArticleLinks(fixture('anthropic.html'), 'https://www.anthropic.com/news'), [
      { url: 'https://www.anthropic.com/news/claude-opus-5-5', title: 'Introducing Claude Opus 5.5 Our most capable model yet.' },
      { url: 'https://www.anthropic.com/news/agent-skills-for-enterprises', title: 'Agent Skills for enterprises' },
      { url: 'https://www.anthropic.com/engineering/building-effective-agents', title: 'Building effective agents' },
    ]);
  });

  test('Reforge: ./blog/<slug> resolved against the page, collections, queries, bare relative and non-http links skipped', () => {
    assert.deepEqual(urls(findArticleLinks(fixture('reforge.html'), 'https://www.reforge.com/blog')), [
      'https://www.reforge.com/blog/pricing-ai-products-in-2026',
      'https://www.reforge.com/blog/the-pm-operating-model',
      'https://www.reforge.com/blog/why-growth-teams-need-ai-now',
    ]);
  });

  test('Mind the Product: /<long-slug>/ at the root, not categories, authors, paging, search or events', () => {
    assert.deepEqual(urls(findArticleLinks(fixture('mindtheproduct.html'), 'https://www.mindtheproduct.com')), [
      'https://www.mindtheproduct.com/how-to-run-a-discovery-sprint-with-ai/',
      'https://www.mindtheproduct.com/the-ai-pm-skill-stack/',
      'https://www.mindtheproduct.com/product-tank/',
    ]);
  });

  test('beehiiv: /p/<slug>, utm parameters dropped, short slugs and other hosts skipped, one entry per page', () => {
    assert.deepEqual(findArticleLinks(fixture('beehiiv.html'), 'https://drbartpm.beehiiv.com'), [
      { url: 'https://drbartpm.beehiiv.com/p/ai-pm-skills-for-2027', title: 'AI PM skills for 2027' },
      { url: 'https://drbartpm.beehiiv.com/p/evals-are-a-pm-job', title: 'Evals are a PM job' },
      { url: 'https://drbartpm.beehiiv.com/p/the-agent-era-of-product-management/', title: 'The agent era of product management' },
    ]);
  });

  test('the skip list and the slug rule', () => {
    for (const p of ['/tag/ai', '/tags/ai-things', '/category/product-management', '/collection/growth-things', '/author/jane-doe', '/page/2', '/search', '/login', '/signup', '/subscribe', '/privacy', '/terms-of-service', '/jobs', '/about', '/feed', '/rss', '/sitemap.xml', '/static/app.js', '/img/a-long-file-name.png', '/a-long-file-name.webmanifest', '/', '/news', '/p/abc']) {
      assert.equal(looksLikeArticlePath(p), false, p);
    }
    for (const p of ['/news/claude-opus-5-5', '/p/a-b-c', '/twelve-chars', '/blog/x/why-evals-matter-now.html', '/p/%E2%80%9Cencoded%E2%80%9D-slug-here']) {
      assert.equal(looksLikeArticlePath(p), true, p);
    }
  });

  test('a page that is not a URL, a link with a password, and the title length cap', () => {
    assert.deepEqual(findArticleLinks('<a href="/p/a-b-c">x</a>', 'not a url'), []);
    assert.deepEqual(findArticleLinks('<a href="https://u:p@x.example/p/a-b-c">x</a>', 'https://x.example/'), []);
    const [link] = findArticleLinks(`<a href="/p/a-b-c">${'t'.repeat(300)}</a>`, 'https://x.example/');
    assert.equal([...link.title].length, 200);
    assert.ok(link.title.endsWith('…'));
  });
});

describe('parseFeed extras (for the News collector): categories and the sponsored flag', () => {
  const RSS_ITEM = `<rss xmlns:metadata="x"><channel><item><title>T</title><link>https://a.example/p</link>
    <category><![CDATA[Sponsor-Post]]></category><category domain="x">AI &amp; ML</category><category>AI &amp; ML</category>
    <metadata:sponsored>true</metadata:sponsored></item>
    <item><title>U</title><link>https://a.example/q</link><metadata:sponsored>false</metadata:sponsored></item></channel></rss>`;
  const ATOM_ENTRY = '<feed><entry><title>T</title><link href="https://a.example/p"/><category term="ai" label="Artificial intelligence"/><category term="llms"/></entry></feed>';

  test('RSS categories (CDATA and entities decoded, once each) and <metadata:sponsored>', () => {
    const { items } = parseFeed(RSS_ITEM, { extras: true });
    assert.deepEqual(items[0].categories, ['Sponsor-Post', 'AI & ML']);
    assert.equal(items[0].sponsored, true);
    assert.deepEqual(items[1].categories, []);
    assert.equal(items[1].sponsored, false);
  });

  test('Atom categories: term and label', () => {
    assert.deepEqual(parseFeed(ATOM_ENTRY, { extras: true }).items[0].categories, ['ai', 'Artificial intelligence', 'llms']);
  });

  test('categories are plain text, at most 80 characters each and 20 an item', () => {
    const many = Array.from({ length: 30 }, (_, i) => `<category>c${i}<b>x</b>\u0007</category>`).join('');
    const { items } = parseFeed(`<rss><channel><item><title>T</title><link>https://a.example/p</link>${many}<category>${'k'.repeat(200)}</category></item></channel></rss>`, { extras: true });
    assert.equal(items[0].categories.length, 20);
    assert.equal(items[0].categories[0], 'c0x');
  });

  test('without extras (Product Feed) items are exactly as before: no categories, no sponsored', () => {
    for (const feed of [RSS_ITEM, ATOM_ENTRY]) {
      const [item] = parseFeed(feed).items;
      assert.equal('categories' in item, false);
      assert.equal('sponsored' in item, false);
    }
  });
});
