// app/news.js itself, in Node (test/helpers/news-page.js: a fake DOM, a fake server, the mock clock):
// a tab left open overnight, coming back to the tab, a desk left on screen through 5:30, one request
// at a time, the status region, and the friendly states as the page draws them. npm test runs with
// TZ=America/Toronto, but every time here carries its offset.
//
// Coming back to the tab is app.js's one catch-up round (N5); for News it calls refresh({ xp: false })
// outside the Product Feed and sync() on it (test/app.test.js checks that wiring). comeBack() does the same.
import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';
import { STATUS_REVEAL_MS, createNewsPage } from '../app/news.js';
import { at, edition, flush, installPage } from './helpers/news-page.js';
import { newsWords, tvLook } from '../app/tv-lib.js';

const MIN = 60_000;
let page = null;

/** A News page at a Toronto time; setup(server) before it loads. start() loads, marks it ready and draws it (as app.js does). */
function open(nowIso, setup = () => {}) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: at(nowIso) });
  page = installPage();
  setup(page.server);
  let ready = false;
  const news = createNewsPage({ award() {}, toast() {}, isReady: () => ready, canAward: () => true });
  return {
    news,
    async start() {
      await news.load();
      ready = true;
      news.render();
      await flush();
    },
  };
}
const state = () => page.$('#news').dataset.state;
/** What app.js's catch-up round does for News when the tab comes back (N5). */
const comeBack = (p, { onFeed = false } = {}) => (onFeed ? p.news.sync() : p.news.refresh({ xp: false }));
const saidLate = () => page.statusWrites().some((t) => /still being written|No new edition/.test(t));
/** Moves the clock forward in steps (so each wake-up's follow-up runs), letting fetches answer. */
async function wait(ms, step = MIN) {
  for (let done = 0; done < ms; done += step) {
    mock.timers.tick(Math.min(step, ms - done));
    await flush();
  }
}

afterEach(() => {
  page?.restore();
  page = null;
  mock.timers.reset();
});

describe('a tab left open overnight (when Snow comes back to it)', () => {
  test('shows the 5:30 edition, asking the server first, and never says "late"', async () => {
    const p = open('2026-11-26T23:00:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    assert.equal(state(), 'fresh');
    mock.timers.setTime(at('2026-11-27T07:10:00-05:00'));
    page.server.edition = edition('2026-11-27');
    const asked = page.server.calls.news;
    await comeBack(p);
    assert.equal(page.server.calls.news, asked + 1, 'asked for the edition before deciding');
    assert.equal(state(), 'fresh');
    assert.equal(page.$('#newsTopTitle').textContent, 'Today’s top 3');
    assert.equal(saidLate(), false, 'never a false "late", not even for a moment');
  });

  test("says \"late\" only after the server said it still has yesterday's", async () => {
    const p = open('2026-11-26T23:00:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    mock.timers.setTime(at('2026-11-27T07:10:00-05:00'));
    const from = page.doc.log.length;
    await comeBack(p);
    assert.equal(state(), 'late');
    const log = page.doc.log.slice(from);
    const lateAt = log.findIndex((l) => l.startsWith('#newsStatus') && l.includes('still being written'));
    assert.ok(lateAt > log.indexOf('GET /api/news') && log.indexOf('GET /api/news') >= 0, log.join('\n'));
  });

  test("opening the desk again with last night's data doesn't say \"late\" before asking (route: render, then refresh)", async () => {
    const p = open('2026-11-26T23:00:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    page.$('#news').hidden = true; // back to the room
    await flush();
    mock.timers.setTime(at('2026-11-27T07:10:00-05:00'));
    page.server.edition = edition('2026-11-27');
    page.$('#news').hidden = false;
    p.news.render();
    assert.notEqual(state(), 'late', 'the last answered state stays until the server is asked');
    // ... in neutral words: last night's edition isn't called "Today's" any more, nor "late" yet.
    assert.equal(page.$('#newsTopTitle').textContent, 'Top 3');
    assert.equal(page.$('#newsLine').textContent, 'Three stories, about 3 minutes.');
    assert.equal(page.$('#newsGlanceTitle').textContent, 'At a glance');
    assert.equal(page.$('#newsMoreCount').textContent, '· 2 more');
    assert.equal(page.status(), '', 'no panel while held');
    await p.news.refresh();
    assert.equal(state(), 'fresh');
    assert.equal(saidLate(), false);
  });

  test('coming back asks once each for the edition and the breaking story; on the Product Feed, for neither', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-27'); });
    await p.start();
    const { news, breaking } = page.server.calls;
    page.server.breaking = { id: 'b1', rank: 1, headline: 'A big vote', at: '2026-11-27T12:04:00-05:00', sources: [] };
    mock.timers.setTime(at('2026-11-27T12:30:00-05:00'));
    await comeBack(p);
    assert.equal(page.server.calls.news, news + 1);
    assert.equal(page.server.calls.breaking, breaking + 1);
    assert.equal(page.$('#newsBreaking').hidden, false);
    assert.match(page.$('#newsBreaking').innerHTML, /A big vote/);
    page.$('#news').hidden = true; // on the Product Feed
    await flush();
    const writes = page.$('#newsStatus').htmlWrites.length;
    mock.timers.setTime(at('2026-11-28T07:00:00-05:00')); // the edition is yesterday's now
    await comeBack(p, { onFeed: true });
    assert.equal(page.server.calls.news, news + 1, 'no edition request from the feed');
    assert.equal(page.server.calls.breaking, breaking + 1);
    assert.equal(page.$('#newsStatus').htmlWrites.length, writes, 'and nothing said on the hidden News page');
  });

  test("yesterday's breaking story hides itself after midnight, before the server is asked again", async () => {
    const p = open('2026-11-27T20:00:00-05:00', (s) => {
      s.edition = edition('2026-11-27');
      s.breaking = { id: 'b1', rank: 1, headline: 'A big vote', at: '2026-11-27T12:04:00-05:00', sources: [] };
    });
    await p.start();
    assert.equal(page.$('#newsBreaking').hidden, false);
    assert.equal(p.news.signals().breaking, true);
    mock.timers.setTime(at('2026-11-28T00:30:00-05:00'));
    p.news.render();
    assert.equal(page.$('#newsBreaking').hidden, true);
    assert.equal(p.news.signals().breaking, false, 'nor on the TV');
  });
});

describe('the room agrees with the page (N7 merged with N6\'s desk list)', () => {
  test('a stale edition: the signals say stale, so the TV is quiet and the desk list says "No new edition"', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-24'); });
    await p.start();
    assert.equal(state(), 'stale');
    const s = p.news.signals();
    assert.equal(s.stale, true);
    assert.equal(s.unread, 3);
    assert.equal(s.loaded, true);
  });

  test('late, early, fresh, sample and can\'t reach are not stale: their unread stories still count', async () => {
    for (const [now, setup, want] of [
      ['2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-26'); }, 'late'],
      ['2026-11-27T05:00:00-05:00', (s) => { s.edition = edition('2026-11-26'); }, 'early'],
      ['2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-27'); }, 'fresh'],
      ['2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-12-07', { sample: true }); s.source = 'sample'; }, 'sample'],
      ['2026-11-27T10:00:00-05:00', (s) => { s.fail = 500; }, 'unreachable'],
    ]) {
      const p = open(now, setup);
      await p.start();
      assert.equal(state(), want);
      assert.equal(p.news.signals().stale, false, want);
      page.restore();
      page = null;
      mock.timers.reset();
    }
  });

  test('a page holding last night\'s answer past midnight keeps its answered state for the room too, until it asks', async () => {
    const p = open('2026-11-27T23:50:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    assert.equal(state(), 'late');
    mock.timers.setTime(at('2026-11-28T00:05:00-05:00')); // the edition is two days old now, but nobody has asked
    assert.equal(p.news.signals().stale, false, 'not "stale" before the server is asked (the page holds "late")');
  });
});

describe('a stale edition kept under the can\'t-reach panel is still stale for the room', () => {
  for (const [how, fail] of [['answers 503', 500], ['refuses the connection', 'network']]) {
    test(`stale, then the server ${how} on a tab return: no "3 new" in the room`, async () => {
      const p = open('2026-11-30T10:00:00-05:00', (s) => { s.edition = edition('2026-11-27'); });
      await p.start();
      assert.equal(state(), 'stale');
      assert.equal(p.news.signals().stale, true);
      page.server.fail = fail === 500 ? 503 : fail;
      await comeBack(p);
      p.news.render();
      assert.equal(state(), 'unreachable', 'the page says it can\'t reach the desk');
      assert.equal(page.$('#newsTopTitle').textContent, 'Friday’s top 3', 'the kept edition under its own heading');
      const s = p.news.signals();
      assert.equal(s.stale, true, 'still stale by its own date');
      assert.equal(s.loaded, true);
      assert.equal(tvLook(s).on, false, 'a quiet TV');
      assert.equal(newsWords(s).row, 'No new edition');
    });
  }

  test('a fresh edition kept under the can\'t-reach panel still counts its unread stories', async () => {
    const p = open('2026-11-30T10:00:00-05:00', (s) => { s.edition = edition('2026-11-30'); });
    await p.start();
    page.server.fail = 'network';
    await comeBack(p);
    assert.equal(p.news.signals().stale, false);
    assert.equal(newsWords(p.news.signals()).row, '3 new');
  });
});

describe('the room and the page agree in the corners (N7)', () => {
  test("the News state couldn't load but the edition did: the room says \"News\" (no \"Not ready yet\"), and keeps a known breaking story", async () => {
    const p = open('2026-11-30T10:00:00-05:00', (s) => {
      s.edition = edition('2026-11-30');
      s.breaking = { id: 'b1', rank: 1, headline: 'A big vote', at: '2026-11-30T08:30:00-05:00', sources: [] };
    });
    const real = globalThis.fetch; // the fake server's (page.restore() puts the real one back)
    globalThis.fetch = async (url, o) => (String(url) === '/api/news/state' && (!o || !o.method || o.method === 'GET') ? { ok: false, status: 503, headers: { get: () => null }, json: async () => ({}), text: async () => 'down' } : real(url, o));
    await p.start();
    const s = p.news.signals();
    assert.equal(s.stateMissing, true);
    assert.equal(s.unread, 0, 'no story counted as unread: her reads are unknown');
    assert.equal(newsWords(s).tag, 'News · breaking story');
    assert.equal(newsWords(s).row, 'breaking story');
    assert.equal(state(), 'fresh', 'while the page shows today\'s stories');
  });

  test('an edition dated two days ahead: the page says today\'s is still being written, the room "Not ready yet"', async () => {
    const p = open('2026-11-30T10:00:00-05:00', (s) => { s.edition = edition('2026-12-02'); });
    await p.start();
    assert.equal(state(), 'stale');
    assert.match(page.$('#newsStatus').innerHTML, /still being written/);
    assert.equal(newsWords(p.news.signals()).row, 'Not ready yet');
  });
});

describe('the room left open picks up the new edition by itself (N7)', () => {
  test('stale at 5:50, the edition written at 5:55, "3 new" by 6:01 with no tab return', async () => {
    let checked = 0;
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: at('2026-11-30T05:50:00-05:00') });
    page = installPage();
    page.server.edition = edition('2026-11-26');
    let ready = false;
    const news = createNewsPage({ award() {}, toast() {}, isReady: () => ready, canAward: () => true, roomShown: () => true, onChecked: () => { checked += 1; } });
    await news.load();
    ready = true;
    page.$('#news').hidden = true; // the room is on screen, not the News page
    await flush();
    news.watch(); // app.js's renderRoom ends with this
    assert.equal(newsWords(news.signals()).row, 'No new edition');
    const asked = page.server.calls.news;
    await wait(5 * MIN, 15_000);
    page.server.edition = edition('2026-11-30'); // the agent writes the edition at 5:55
    await wait(6 * MIN, 15_000); // to 6:01
    assert.ok(page.server.calls.news > asked, 'it asked the server, with no tab return');
    assert.ok(checked >= 1, 'and asked the room to redraw');
    const s = news.signals();
    assert.equal(s.stale, false);
    assert.equal(newsWords(s).row, '3 new');
    assert.equal(newsWords(s).tag, 'News · 3 new');
  });

  test('no checks while neither the room nor the desk is on screen (another desk), or the tab is hidden', async () => {
    let shown = false;
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: at('2026-11-30T05:50:00-05:00') });
    page = installPage();
    page.server.edition = edition('2026-11-26');
    let ready = false;
    const news = createNewsPage({ award() {}, toast() {}, isReady: () => ready, canAward: () => true, roomShown: () => shown });
    await news.load();
    ready = true;
    page.$('#news').hidden = true;
    await flush();
    news.watch();
    const asked = page.server.calls.news;
    await wait(15 * MIN, 30_000);
    assert.equal(page.server.calls.news, asked, 'on the Product Feed or Games: nothing asked');
    shown = true;
    news.watch();
    await wait(15 * MIN, 30_000);
    assert.ok(page.server.calls.news > asked, 'back in the room: asked');
  });
});

describe('the date line while the sample shows', () => {
  test("today's date in Toronto, not the sample's made-up one; a real edition keeps its own", async () => {
    const p = open('2026-11-30T10:00:00-05:00', (s) => { s.edition = edition('2026-12-07', { sample: true }); s.source = 'sample'; });
    await p.start();
    assert.equal(state(), 'sample');
    assert.equal(page.$('#newsDate').textContent, 'Monday 30 November · Morning edition');
    assert.equal(page.$('#newsSample').hidden, false, 'with "· Sample stories" after it');
    page.server.edition = edition('2026-11-30');
    page.server.source = 'live';
    await p.news.refresh();
    assert.equal(page.$('#newsDate').textContent, 'Monday 30 November · Morning edition');
    page.server.edition = edition('2019-01-01');
    await p.news.refresh();
    assert.equal(page.$('#newsDate').textContent, 'Tuesday 1 January 2019 · Morning edition', 'another year is named');
  });
});

describe("\"I'll try again when you come back\"", () => {
  for (const fail of [500, 'network', 'junk']) {
    test(`coming back to the tab retries, and recovers (${fail})`, async () => {
      const p = open('2026-11-27T10:00:00-05:00', (s) => { s.fail = fail; });
      await p.start();
      assert.equal(state(), 'unreachable');
      assert.equal(page.status(), 'I can’t reach the News desk right now. I’ll try again when you come back.');
      assert.equal(page.$('#newsTop').hidden, true, 'no empty heading');
      const asked = page.server.calls.news;
      await comeBack(p); // still down
      assert.equal(page.server.calls.news, asked + 1);
      assert.equal(state(), 'unreachable');
      page.server.fail = null;
      page.server.edition = edition('2026-11-27');
      await comeBack(p); // back
      assert.equal(page.server.calls.news, asked + 2);
      assert.equal(state(), 'fresh');
      assert.equal(page.status(), '');
      assert.equal(page.$('#newsTop').hidden, false);
      assert.match(page.$('#newsStories').innerHTML, /<article /);
      const everything = page.doc.log.join('\n') + [...page.doc.elements.values()].map((e) => e.textContent).join('\n');
      assert.doesNotMatch(everything, /stack trace|proxy error|Failed to fetch|answered 500/, 'the error itself never reaches the page');
    });
  }

  test('a failure after an edition keeps it on the page, with the line above it', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-27'); });
    await p.start();
    page.server.fail = 503;
    await p.news.refresh();
    assert.equal(state(), 'unreachable');
    assert.equal((page.$('#newsStories').innerHTML.match(/<article /g) || []).length, 3);
    assert.equal(page.$('#newsTopTitle').textContent, 'Today’s top 3');
  });
});

describe('a desk left on screen asks again at midnight and every 5 minutes from 5:30 to 6:30', () => {
  test('picks up the edition when it lands, and says "late" from 6:00 only after asking', async () => {
    const p = open('2026-11-27T05:20:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    assert.equal(state(), 'early');
    assert.match(page.$('#newsLine').textContent, /This morning’s edition lands around 5:30\.$/);
    let asked = page.server.calls.news;
    await wait(10 * MIN); // 5:30
    assert.equal(page.server.calls.news, asked + 1, '5:30');
    assert.match(page.$('#newsLine').textContent, /This morning’s edition is on its way\.$/);
    for (const t of ['5:35', '5:40', '5:45', '5:50', '5:55']) {
      asked = page.server.calls.news;
      await wait(5 * MIN);
      assert.equal(page.server.calls.news, asked + 1, t);
      assert.equal(state(), 'early', t);
    }
    asked = page.server.calls.news;
    await wait(5 * MIN); // 6:00, still yesterday's
    assert.equal(page.server.calls.news, asked + 1, '6:00');
    assert.equal(state(), 'late');
    page.server.edition = edition('2026-11-27'); // lands at 6:03
    await wait(5 * MIN); // 6:05
    assert.equal(state(), 'fresh');
    assert.equal(page.status(), '');
    asked = page.server.calls.news;
    await wait(25 * MIN); // to 6:30: 6:10, 6:15, 6:20, 6:25, 6:30
    assert.equal(page.server.calls.news, asked + 5);
    asked = page.server.calls.news;
    await wait(17 * 60 * MIN, 10 * MIN); // through the day to 23:30: it wakes, but doesn't ask
    assert.equal(page.server.calls.news, asked, 'nothing between 6:30 and midnight');
    await wait(30 * MIN, 10 * MIN); // midnight
    assert.equal(page.server.calls.news, asked + 1, 'midnight');
    assert.equal(state(), 'early', "today's edition became yesterday's, as the server confirmed");
  });

  test('a check missed while the Mac slept still runs on waking, even after a click (counted from the last answer)', async () => {
    const p = open('2026-11-26T23:50:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    assert.equal(page.$('#newsTopTitle').textContent, 'Today’s top 3');
    mock.timers.setTime(at('2026-11-27T07:30:00-05:00')); // asleep through midnight and 5:30 to 6:30: no timer ran
    page.click({ id: 'newsMoreBtn', dataset: {} }); // the first thing Snow does: a click, which redraws
    assert.equal(page.$('#newsTopTitle').textContent, 'Top 3', 'not "Today’s top 3" for yesterday’s edition');
    assert.equal(state(), 'fresh', 'held until the server is asked');
    const asked = page.server.calls.news;
    await wait(999, 999);
    assert.equal(page.server.calls.news, asked, 'not at once: at least a second (no tight loop for a check already due)');
    await wait(1, 1);
    assert.equal(page.server.calls.news, asked + 1, 'the missed midnight check runs a second later, not at the next midnight');
    assert.equal(state(), 'late');
    assert.equal(page.$('#newsTopTitle').textContent, 'Yesterday’s top 3');
  });

  test('no checks while the tab is hidden; coming back (the round asks) starts them again', async () => {
    const p = open('2026-11-27T05:20:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    page.doc.visibilityState = 'hidden';
    const asked = page.server.calls.news;
    await wait(40 * MIN, 5 * MIN); // through 5:30 to 6:00, hidden
    assert.equal(page.server.calls.news, asked, 'nothing asked while hidden');
    page.doc.visibilityState = 'visible';
    await comeBack(p); // app.js's round asks, and its redraw starts the checks again
    assert.equal(page.server.calls.news, asked + 1);
    await wait(5 * MIN); // 6:05
    assert.equal(page.server.calls.news, asked + 2);
  });

  test('stops when Snow leaves the desk', async () => {
    const p = open('2026-11-27T05:20:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    page.$('#news').hidden = true;
    const asked = page.server.calls.news;
    await wait(60 * MIN, 5 * MIN);
    assert.equal(page.server.calls.news, asked);
  });

  test('across the fall-back night (1 November 2026), it still asks at 5:30 Toronto time', async () => {
    const p = open('2026-11-01T01:30:00-04:00', (s) => { s.edition = edition('2026-10-31'); }); // 1:30 EDT
    await p.start();
    const asked = page.server.calls.news;
    await wait(4 * 60 * MIN + 55 * MIN, 5 * MIN); // to 5:25 EST (an hour repeats in between)
    assert.equal(page.server.calls.news, asked, 'not yet');
    await wait(5 * MIN); // 5:30 EST = 10:30 UTC
    assert.equal(page.server.calls.news, asked + 1);
    assert.equal(new Date(Date.now()).toISOString(), '2026-11-01T10:30:00.000Z');
  });
});

// (Answers can't overlap through the page now: one refresh and one request at a time. The newest-answer
// rule behind them is lib.js's newestAnswer, tested in lib.test.js; app.test.js checks news.js uses it.)
describe('one request at a time', () => {
  test('a second refresh while one is out waits for it: one request', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-27'); });
    await p.start();
    const asked = page.server.calls.news;
    page.server.hold = true;
    const a = p.news.refresh();
    const b = p.news.refresh();
    assert.equal(a, b, 'the same run');
    await flush();
    assert.equal(page.server.calls.news, asked + 1);
    page.server.release();
    await Promise.all([a, b]);
    assert.equal(page.server.calls.news, asked + 1);
  });

  test('coming back to the tab while a refresh is out joins its request', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-26'); }); // late: sync asks
    await p.start();
    const asked = page.server.calls.news;
    page.server.hold = true;
    const refreshing = p.news.refresh();
    await flush();
    const returning = comeBack(p);
    await flush();
    assert.equal(page.server.calls.news, asked + 1);
    page.server.release();
    await Promise.all([refreshing, returning]);
    assert.equal(page.server.calls.news, asked + 1);
  });

});

describe('the sample, decided by the body only', () => {
  test('a sample answer after a real edition keeps the real one, late, and never says "first edition"', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    assert.equal(state(), 'late');
    page.server.edition = edition('2026-12-07', { sample: true });
    page.server.source = 'sample';
    await comeBack(p);
    assert.equal(state(), 'late');
    assert.equal(page.$('#newsSample').hidden, true);
    assert.equal(page.$('#newsTopTitle').textContent, 'Yesterday’s top 3');
    assert.ok(!page.statusWrites().some((t) => /\bfirst\b/.test(t)));
  });

  test('after a reload, a sample the server falls back to never says "first edition" if Snow has read real stories', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => {
      s.edition = edition('2026-12-07', { sample: true });
      s.source = 'sample';
      s.state = { read: { '2026-11-25/s1': 1 } }; // a real edition, read on another day
    });
    await p.start();
    assert.equal(state(), 'sample');
    assert.equal(page.status(), 'These are sample stories for now. The next real edition will replace them.');
    assert.ok(!page.statusWrites().some((t) => /\bfirst\b/.test(t)));
  });

  test('a page that only ever had the sample says so; the header alone decides nothing', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-12-07', { sample: true }); s.source = 'sample'; });
    await p.start();
    assert.equal(state(), 'sample');
    assert.equal(page.$('#news').dataset.source, 'sample');
    page.server.edition = edition('2026-11-27');
    page.server.source = 'sample'; // a wrong header on a real edition
    await comeBack(p); // the first edition may have landed
    assert.equal(state(), 'fresh');
  });
});

describe('the status region', () => {
  test('is written only when its words change, so clicks never read it out again', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    assert.equal(page.$('#newsStatus').htmlWrites.length, 1);
    for (let i = 0; i < 3; i++) page.click({ id: 'newsMoreBtn', dataset: {} });
    p.news.render();
    await comeBack(p);
    assert.equal(page.$('#newsStatus').htmlWrites.length, 1);
    page.server.fail = 500;
    await comeBack(p);
    assert.equal(page.$('#newsStatus').htmlWrites.length, 2, 'new words: written once');
  });

  test('is in the page before its first words: the panel waits a moment the first time, and each time the desk opens', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-26'); });
    await p.start();
    const box = page.$('#newsStatus');
    assert.match(box.innerHTML, /still being written/, 'its place is kept (no jump when it shows)');
    assert.equal(box.classList.contains('nhold'), true);
    mock.timers.tick(STATUS_REVEAL_MS);
    assert.equal(box.classList.contains('nhold'), false);
    page.click({ id: 'newsMoreBtn', dataset: {} });
    assert.equal(box.classList.contains('nhold'), false, 'not on a click');
    page.$('#news').hidden = true;
    await flush();
    page.$('#news').hidden = false;
    p.news.render();
    assert.equal(box.classList.contains('nhold'), true, 'opening the desk again reads it out again');
    assert.equal(box.htmlWrites.length, 1, 'without rewriting it');
    mock.timers.tick(STATUS_REVEAL_MS);
    assert.equal(box.classList.contains('nhold'), false);
  });

  test('nothing to say, nothing held', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-27'); });
    await p.start();
    assert.equal(page.$('#newsStatus').innerHTML, '');
    assert.equal(page.$('#newsStatus').classList.contains('nhold'), false);
  });
});

describe('focus', () => {
  test('goes back to "Open More stories" after a redraw', async () => {
    const p = open('2026-11-27T10:00:00-05:00', (s) => { s.edition = edition('2026-11-27', { n: 0, more: 4 }); });
    await p.start();
    assert.match(page.$('#newsStories').innerHTML, /data-news-go="shelf"/);
    page.doc.activeElement = { dataset: { newsGo: 'shelf' }, inside: '#newsStories' };
    p.news.render();
    assert.equal(page.doc.activeElement, page.$('[data-news-go="shelf"]'));
  });
});

describe('an edition assembled by code (headlines and sources, no analysis yet)', () => {
  test('draws clean cards, shelf and glance: no empty boxes, no "undefined", the note shown when there are fewer than 3', async () => {
    const bare = (e) => {
      for (const s of [...e.stories, ...e.more]) {
        delete s.summary;
        delete s.why;
        delete s.skeptic;
      }
      return e;
    };
    const p = open('2026-11-27T07:00:00-05:00', (s) => { s.edition = bare(edition('2026-11-27', { n: 2, more: 3, note: 'Only 2 stories had two independent free sources this morning.' })); });
    await p.start();
    assert.equal(state(), 'fresh');
    const stories = page.$('#newsStories').innerHTML;
    assert.equal((stories.match(/<article class="nstory/g) || []).length, 2);
    assert.match(stories, /From the News desk:<\/strong> Only 2 stories had two independent free sources this morning\./);
    page.click({ id: 'newsMoreBtn', dataset: {} });
    page.click({ dataset: { item: 'm0' } });
    const shelf = page.$('#newsMoreList').innerHTML;
    for (const html of [stories, shelf, page.$('#newsGlance').innerHTML, page.$('#newsRegions').innerHTML, page.$('#newsKinds').innerHTML]) {
      assert.doesNotMatch(html, /undefined|null|NaN/, html);
      assert.doesNotMatch(html, /nboxes|nsum|Why it matters|skeptic’s view/, html);
    }
    assert.match(stories, /Headline s1/);
    assert.match(stories, /1 min read/);
    assert.match(shelf, /Headline m1/);
    assert.match(shelf, /2 sources/);
  });
});
