// The News page (app/news.js) running in Node, for behaviour tests of the page itself: just enough
// of a DOM for createNewsPage, a fake server answering its fetches, and the clock from node:test's
// mock timers (Date and setTimeout), so tests can leave a tab open overnight or a desk on screen.
//
// What the fake DOM keeps: every element's textContent, innerHTML (and each write to it), hidden,
// dataset, classes and attributes; focus; and #news's "hidden" changes for the MutationObserver.
// Selectors are only keys: querySelector('#newsStatus') always returns the same element.

/** A Toronto time as a timestamp, e.g. at('2026-11-27T07:00') (Toronto is UTC-5 in winter, UTC-4 in summer: pass the offset). */
export const at = (iso) => Date.parse(iso);

class FakeElement {
  constructor(sel, doc) {
    this.sel = sel;
    this.doc = doc;
    this.textContent = '';
    this.html = '';
    this.htmlWrites = [];
    this.isHidden = false;
    this.dataset = {};
    this.style = {};
    this.attrs = {};
    this.listeners = {};
    const classes = new Set();
    this.classList = { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) };
  }

  get innerHTML() { return this.html; }
  set innerHTML(v) {
    this.html = String(v);
    this.htmlWrites.push(this.html);
    this.doc.log.push(`${this.sel} = ${this.html}`);
    // A focused control inside this element is gone once it is redrawn (as in a browser).
    const active = this.doc.activeElement;
    if (active && !(active instanceof FakeElement) && active.inside === this.sel) active.alive = false;
  }

  get hidden() { return this.isHidden; }
  set hidden(v) {
    const was = this.isHidden;
    this.isHidden = !!v;
    if (was !== this.isHidden) for (const o of this.doc.observers) if (o.target === this) queueMicrotask(() => o.callback([]));
  }

  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
  focus() { this.doc.activeElement = this; }
  scrollIntoView() {}
  addEventListener(type, fn) { this.listeners[type] = fn; }
  contains(el) { return !!el && (el instanceof FakeElement || el.alive !== false); }
}

/**
 * A fake server for GET /api/news, GET /api/breaking and GET/PUT /api/news/state.
 * edition: what GET /api/news answers (with X-Desk-News-Source: source); fail: 500, 'network' or 'junk';
 * hold: true makes the next GET /api/news (or /api/breaking with holdBreaking) wait for release().
 */
export function fakeServer(doc) {
  const s = {
    edition: null,
    source: 'live',
    breaking: null,
    fail: null,
    state: {},
    calls: { news: 0, breaking: 0 },
    held: [],
    hold: false,
    holdBreaking: false,
    release(i = 0) { const [r] = s.held.splice(i, 1); r(); },
  };
  const reply = (status, body, headers = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (Object.hasOwn(headers, k) ? headers[k] : null) },
    json: async () => (typeof body === 'string' ? JSON.parse(body) : structuredClone(body)),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const wait = async (flag) => {
    if (!s[flag]) return;
    s[flag] = false;
    await new Promise((resolve) => s.held.push(resolve));
  };
  s.fetch = async (url, options = {}) => {
    const u = String(url);
    if (u === '/api/news') {
      s.calls.news += 1;
      doc.log.push('GET /api/news');
      const answer = { edition: s.edition, source: s.source, fail: s.fail }; // what the server had when asked
      await wait('hold');
      if (answer.fail === 'network') throw new TypeError('Failed to fetch');
      if (answer.fail === 'junk') return reply(200, '<html>proxy error</html>');
      if (answer.fail) return reply(answer.fail, 'Internal error: stack trace here');
      return reply(200, answer.edition, { 'X-Desk-News-Source': answer.source });
    }
    if (u === '/api/breaking') {
      s.calls.breaking += 1;
      const answer = s.breaking;
      await wait('holdBreaking');
      return reply(200, { breaking: answer });
    }
    if (u === '/api/news/state') return options.method === 'PUT' ? reply(200, { ok: true }) : reply(200, s.state);
    return reply(404, 'not found');
  };
  return s;
}

/** Lets every pending promise chain run (fetches here answer at once unless held). */
export async function flush() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}

/**
 * Installs the fake DOM and server as globals and returns them. Call restore() when done.
 * The mock clock must already be on (mock.timers.enable({ apis: ['setTimeout', 'Date'], now })).
 */
export function installPage() {
  const doc = { activeElement: null, observers: [], log: [], elements: new Map(), visibilityState: 'visible' };
  doc.querySelector = (sel) => {
    if (!doc.elements.has(sel)) doc.elements.set(sel, new FakeElement(sel, doc));
    return doc.elements.get(sel);
  };
  const server = fakeServer(doc);
  const saved = {};
  const set = (name, value) => {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  set('document', doc);
  set('window', { addEventListener() {} });
  set('matchMedia', () => ({ matches: true }));
  set('location', { reload() {} });
  set('fetch', server.fetch);
  set('MutationObserver', class {
    constructor(callback) { this.callback = callback; }
    observe(target) { doc.observers.push({ target, callback: this.callback }); }
  });
  const $ = (sel) => doc.querySelector(sel);
  return {
    doc,
    server,
    $,
    /** The status panel's words as plain text ('' when empty). */
    status: () => $('#newsStatus').innerHTML.replace(/<[^>]*>/g, '').trim(),
    /** Every status panel write so far, as plain text. */
    statusWrites: () => $('#newsStatus').htmlWrites.map((h) => h.replace(/<[^>]*>/g, '').trim()),
    /** Clicks a button in #news: { dataset, id }. */
    click: (button) => $('#news').listeners.click({ target: { closest: () => button } }),
    restore() {
      for (const [name, d] of Object.entries(saved)) {
        if (d) Object.defineProperty(globalThis, name, d);
        else delete globalThis[name];
      }
    },
  };
}

/** A valid-looking edition for the page: n top stories and a short shelf. */
export function edition(date, { n = 3, more = 2, note = n < 3 ? 'Fewer today.' : '', sample = false } = {}) {
  const story = (id, rank) => ({
    id, rank, headline: `Headline ${id}`, summary: 'A summary.', why: 'Why.', skeptic: 'But.', date, region: 'us', kind: 'launch',
    sources: [{ name: 'One', url: 'https://one.example.com/' }, { name: 'Two', url: 'https://two.example.com/' }],
  });
  return {
    desk: 'news', edition: date, note,
    stories: Array.from({ length: n }, (_, i) => story(`s${i + 1}`, i + 1)),
    more: Array.from({ length: more }, (_, i) => story(`m${i + 1}`, i + 4)),
    ...(sample ? { sample: true } : {}),
  };
}
