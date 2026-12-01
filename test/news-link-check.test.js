// N9: the link check before the edition is written (agents/news/link-check.js), with a fake fetch.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { prepareGroups } from '../agents/news/editor.js';
import { LINK_CHECK_AT_A_TIME, LINK_CHECK_CAP, MIN_BODY_CHARS, checkLink, editWithLinkCheck, pageVerdict, paragraphText } from '../agents/news/link-check.js';
import { NOW, TODAY, articlePage, fakeFetch, msAgo } from './helpers/news-code.js';

describe('pageVerdict', () => {
  test('a normal article passes; a challenge page or a page that says it is not free fails', () => {
    assert.deepEqual(pageVerdict(articlePage()), { ok: true });
    assert.deepEqual(pageVerdict(articlePage({ challenge: true })), { ok: false, reason: 'a bot wall or challenge page' });
    for (const page of [
      '<html><head><title>Attention Required! | Cloudflare</title></head></html>',
      '<html><head><title>Bloomberg - Are you a robot?</title></head></html>',
      '<html><head><title>Vercel Security Checkpoint</title></head></html>',
      '<html><head><title>正在进行安全检测</title></head></html>',
      '<html><script>window._cf_chl_opt = {}</script></html>',
    ]) assert.equal(pageVerdict(page).ok, false, page);
    assert.deepEqual(pageVerdict(articlePage({ notFree: true })), { ok: false, reason: 'the page says it is not free (isAccessibleForFree: false)' });
    assert.equal(pageVerdict('<script type="application/ld+json">{"isAccessibleForFree": "False"}</script>').ok, false);
    assert.equal(pageVerdict('<p>A page that merely loads a reCAPTCHA script.</p><script src="https://www.google.com/recaptcha/api.js"></script>').ok, true);
  });

  test('a mostly-free source also needs real body text and no paid-post wording', () => {
    assert.deepEqual(pageVerdict(articlePage({ chars: 3000 }), { mostlyFree: true }), { ok: true });
    const short = pageVerdict(articlePage({ chars: 300 }), { mostlyFree: true });
    assert.equal(short.ok, false);
    assert.match(short.reason, /^too little body text for a mostly-free source \(\d+ characters\)$/);
    assert.equal(pageVerdict(articlePage({ chars: 300 })).ok, true, 'a free source needs no body text (some are JavaScript apps)');
    assert.deepEqual(pageVerdict(articlePage({ chars: 3000, paidWords: 'This post is for paid subscribers' }), { mostlyFree: true }), { ok: false, reason: 'a paid post' });
  });

  test('paragraph text is plain text from the <p> elements', () => {
    const { text, chars } = paragraphText('<p>One <b>two</b></p><div>not this</div><p class="x">three &amp; four</p><p></p>');
    assert.equal(text, 'One two three & four');
    assert.equal(chars, 'One two'.length + 'three & four'.length);
    assert.equal(MIN_BODY_CHARS, 1500);
  });
});

describe('checkLink', () => {
  test('opens the link with the honest fetcher; a status, an http hop or a challenge fails with a short reason', async () => {
    const { fetchImpl, calls } = fakeFetch({
      'https://a.example/ok': articlePage(),
      'https://a.example/403': { body: 'Forbidden', status: 403 },
      'https://a.example/hop': { body: '', status: 301, headers: { location: 'http://a.example/plain' } },
      'https://a.example/wall': articlePage({ challenge: true }),
    });
    assert.deepEqual(await checkLink('https://a.example/ok', { fetchImpl }), { ok: true });
    assert.deepEqual(await checkLink('https://a.example/403', { fetchImpl }), { ok: false, reason: '403' });
    assert.deepEqual(await checkLink('https://a.example/hop', { fetchImpl }), { ok: false, reason: 'redirect to a non-https address' });
    assert.deepEqual(await checkLink('https://a.example/wall', { fetchImpl }), { ok: false, reason: 'a bot wall or challenge page' });
    assert.deepEqual(await checkLink('https://a.example/missing', { fetchImpl }), { ok: false, reason: '404' });
    assert.ok(calls.every((c) => c.opts.redirect === 'manual'));
  });
});

describe('editWithLinkCheck', () => {
  let serial = 0;
  const item = (over) => ({ source: 'S', label: `L${++serial}`, outlet: `o${serial}.example`, bucket: 'daily', tier: 'B', role: 'story', free: 'free', regionHint: null, time: msAgo(2), date: TODAY, excerpt: '', url: `https://o${serial}.example/p`, ...over });
  const base = { nowMs: NOW.getTime(), date: TODAY, answered: 5, tried: 5 };

  test('drops failing links, re-checks the stories and re-picks; only links that passed are shown', async () => {
    const items = [
      item({ title: 'Nvidia unveils Kyber Galaxy rack for AI factories', time: msAgo(3) }),
      item({ title: 'Nvidia Kyber Galaxy rack explained', time: msAgo(2) }),
      item({ title: 'Texas lifts its data center construction freeze', time: msAgo(5) }),
      item({ title: 'Texas ends freeze on new data center construction', time: msAgo(4) }),
      item({ title: 'Texas lifts data center construction freeze after a long fight', time: msAgo(1) }),
    ];
    const bad = new Set([items[1].url, items[3].url]);
    const checked = [];
    const { result, verdicts, checked: count } = await editWithLinkCheck({
      ...base,
      items,
      prepared: prepareGroups(items, { pageCheck: true }),
      check: async (i) => {
        checked.push(i.url);
        return bad.has(i.url) ? { ok: false, reason: '403' } : { ok: true };
      },
    });
    const { edition } = result;
    assert.equal(edition.stories.length, 1, 'Kyber lost its second outlet; Texas kept two');
    assert.match(edition.stories[0].headline, /^Texas lifts/);
    assert.deepEqual(edition.stories[0].sources.map((s) => s.url), [items[2].url, items[4].url]);
    assert.equal(count, 5);
    assert.equal(new Set(checked).size, checked.length, 'each link opened once');
    assert.equal(verdicts.get(items[1].url).ok, false);
  });

  test('a link never checked (over the cap) is never shown', async () => {
    const items = [];
    for (let i = 0; i < 4; i++) {
      items.push(item({ title: `Acme${i} Washington unveils Model${i}X robot arm`, time: msAgo(i + 1) }));
      items.push(item({ title: `Washington Acme${i} Model${i}X robot arm unveiled`, time: msAgo(i + 2) }));
    }
    const { result, checked } = await editWithLinkCheck({ ...base, items, prepared: prepareGroups(items, { pageCheck: true }), check: async () => ({ ok: true }), cap: 5 });
    assert.equal(checked, 5);
    const all = [...result.edition.stories, ...result.edition.more];
    assert.equal(all.length, 1, 'breadth first: the 4 stories\' first links, then the top story\'s second; only it has two checked links');
    for (const s of all) assert.equal(s.sources.length, 2);
  });

  test('the defaults: about 40 links, 6 at a time', async () => {
    assert.equal(LINK_CHECK_CAP, 40);
    assert.equal(LINK_CHECK_AT_A_TIME, 6);
    const items = Array.from({ length: 30 }, (_, i) => item({ title: `Acme${i % 15} Washington unveils Model${i % 15}X robot arm ${i < 15 ? 'today' : 'officially'}`, time: msAgo(i % 15 + 1 + (i < 15 ? 0 : 0.5)) }));
    let inFlight = 0;
    let most = 0;
    const { checked } = await editWithLinkCheck({
      ...base,
      items,
      prepared: prepareGroups(items, { pageCheck: true }),
      check: async () => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        inFlight--;
        return { ok: true };
      },
    });
    assert.ok(checked <= 40);
    assert.ok(most <= 6, `at most 6 at a time (saw ${most})`);
  });

  test('a mostly-free item with a short excerpt takes part only through its page check', async () => {
    const items = [
      item({ title: 'Ai2 releases Olmo 4 open model family' }),
      item({ title: "Olmo 4: Ai2's open model family, reviewed", free: 'mostly-free', excerpt: 'A short preview.' }),
    ];
    const run = (ok) => editWithLinkCheck({ ...base, items, prepared: prepareGroups(items, { pageCheck: true }), check: async (i) => (i.free === 'mostly-free' ? { ok, reason: 'a paid post' } : { ok: true }) });
    assert.equal((await run(true)).result.edition.stories.length, 1);
    assert.equal((await run(false)).result.edition.stories.length, 0);
  });
});
