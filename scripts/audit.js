#!/usr/bin/env node
// node scripts/audit.js <baseUrl> [--views=room,feed,news] [--sizes=1440x900,...] [--phases=morning,golden,night]
//                                  [--tags=320x700,...] [--passes=contrast,tags,map,states,scrollbars] [--step=60]
//                                  [--hover] [--max-minutes=180] [--json=<file>]
//
// Every page step has a time limit (a wait that runs out fails, named, and the run goes on); a watchdog ends
// the run with exit 3 if nothing finishes for 10 minutes, or after --max-minutes. Run it under `timeout` too.
//
// Design checks on The Desk in a real browser, for N6 and the tester. Every check runs at real
// viewport sizes (a width at or under 760 is a phone: touch, no hover).
//
//   contrast   Every visible text run (text nodes, input values and placeholders, SVG labels) against the
//              real pixels behind its letters. The page is scrolled from top to bottom in --step px steps;
//              at each step the screen is shot with all text transparent, then with every letter in a
//              marker colour, and where the two differ (grown by a pixel) is where the letters are. The
//              text colour (with its alpha and its ancestors' opacity) is laid over each of those pixels;
//              each run keeps its worst value over every step it shows in (so text that passes over a
//              bright part of the fixed study as the page scrolls is caught). 4.5:1, no large-text exception.
//   targets    Every control by what a finger can hit: each pixel around it is hit-tested with
//              elementFromPoint, and the largest circle that is all "this control" is measured (a distance
//              transform, strict; a control within a pixel of the line is measured again on a 0.5 px grid).
//              Pass: a 44 px finger fits. Invisible hit areas count; anything covering the control doesn't.
//              On a phone a hotspot under 44 passes only through its own row in the desk list under Wila
//              (WCAG's equivalent control), and is listed as such.
//   tags       The room on a touch screen, where every tag shows: each tag's letters, hit-tested with the
//              hotspots live, must land on the tag's own button (not another hotspot, tag, badge, the TV's
//              mark, Wila, the HUD or Wila's card), inside the painting's clip; each tag is scrolled into view
//              first. In each state the TV can show on this Desk (as it loads, banner dismissed, all read), at
//              each --tags size. With a mouse (1024x768, 1280x800, 1440x900): each object hovered, its tag must
//              show clear of the HUD and Wila's card and inside the painting.
//   neighbours On the same screens (and at 1440 with a mouse): every part of each object's art (measured from
//              the painting in data/room-art.json, not the hotspot boxes) and Wila's orb must open that object,
//              scrolled into view: no other hotspot's hit area or tag takes it, and no more than 2% opens nothing.
//   map        The Product Feed's theme map at each size, and again with three more themes: no label touches
//              another label or a node, and every label stays inside the map.
//   scrollbars Each page at each size with classic 15px scrollbars: nothing reaches past the window's edge.
//   states     A Save menu, the notes drawer, a folder rename field, toasts, the News "more" shelf, Wila's line
//              after "Not now", each measured in every light with its targets. And the News desk's friendly
//              states (N7: fresh, early, late, stale, sample, thin, can't reach), forced through GET /api/news
//              the way N7's screens force them, the whole page column measured at 1440, 1100 and 390 in every
//              light and at 844x390 and 768x1024 in the morning; with --hover every control hovered in each.
//   --hover    Contrast with each control hovered (widths over 760): the full screen is shot hovered and
//              each run's box cut out afterwards. A room tag that should show but is covered fails.
//
// Like scripts/screens.js: frozen clock (2026-11-27 10:00 Toronto; desk pages later in the day for golden
// and night), reduced motion, saves answered here (the Desk it looks at never changes). The test Desk's
// breaking story (today's) is moved to the frozen day, since the page shows one only on its own day. Use a
// test Desk (scripts/screens-home.js), never port 4321. Exits 1 if any check fails.
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import zlib from 'node:zlib';
import { chromium } from 'playwright-core';

const USAGE = 'Usage: node scripts/audit.js <baseUrl> [--views=room,feed,news] [--sizes=1440x900,...] [--phases=morning,golden,night] [--tags=320x700,...] [--passes=contrast,tags,map,states,scrollbars] [--step=60] [--hover] [--max-minutes=180] [--json=<file>]';
const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help') || !argv.length) { console.log(USAGE); process.exit(argv.length ? 0 : 2); }
const flag = (name, dflt) => { const f = argv.find(a => a.startsWith(`--${name}=`)); return f ? f.slice(name.length + 3) : dflt; };
const list = (name, dflt) => flag(name, dflt).split(',').filter(Boolean);
const size = s => { const [w, h] = s.split('x').map(Number); return { w, h: h || (w <= 760 ? 844 : 900) }; };
const base = new URL(argv.find(a => !a.startsWith('--')));
const VIEWS = list('views', 'room,feed,news');
const SIZES = list('sizes', '1440x900,1366x768,1300x760,1100x800,1024x768,1000x620,980x600,900x800,768x1024,844x390,390x844,430x740,390x700,375x667,360x740').map(size);
const PHASES = list('phases', 'morning,golden,night');
const TAG_SIZES = list('tags', '320x700,360x740,375x667,390x844,430x740,768x1024,820x1180,1024x768,1180x820,844x390,932x430').map(size);
const STEP = Number(flag('step', '60'));
const HOVER = argv.includes('--hover');
const JSON_OUT = flag('json', '');
// Which passes run (all by default): contrast (with targets and hover), tags (touch and mouse, with the art),
// map (the stress maps), states, scrollbars.
const PASSES = new Set(list('passes', 'contrast,tags,map,states,scrollbars'));
// Time limits: every page step has one, so a wait that never ends fails with its name instead of hanging;
// and a watchdog ends the run (exit 3) if nothing has finished for STALL minutes, or after --max-minutes.
const STALL = 10;
const MAX_MINUTES = Number(flag('max-minutes', '180'));
const NOW = new Date('2026-11-27T10:00:00-05:00');
const PHASE_HOURS = { morning: 0, golden: 6, night: 10.5 };
const MIN_RATIO = 4.5;
const MIN_TARGET = 44;
const isPhone = w => w <= 760;
// A phone either way up: touch, no hover.
const isTouch = ({ w, h }) => w <= 760 || (h <= 500 && w <= 950);
// The widest HUD: a golden-hour preview on a long date ("Wednesday, September 30 · Golden hour (preview)"),
// at level 12. Room runs add it as a light of its own.
const LONG = { at: new Date('2026-09-30T18:00:00-04:00'), xp: 1150 };
const ART = JSON.parse(readFileSync(new URL('../data/room-art.json', import.meta.url), 'utf8'));
// A mouse: a desktop window zoomed to 400% (320 CSS px), a narrow window, and the laptop layout.
const MOUSE_TAG_SIZES = [{ w: 320, h: 568 }, { w: 768, h: 1024 }, { w: 980, h: 600 }, { w: 1024, h: 768 }, { w: 1280, h: 800 }, { w: 1440, h: 900 }];
// Under the HUD, only the bookcase may lose any of its art, at most this share (its top); nothing else may lie
// under the HUD or Wila's card at all.
const UNDER_ALLOWED = 10;
const SCROLLBAR_SIZES = [{ w: 1440, h: 900 }, { w: 1100, h: 800 }, { w: 900, h: 800 }, { w: 768, h: 1024 }, { w: 390, h: 844 }, { w: 320, h: 568 }];

// ---------- PNG (8-bit RGB or RGBA, no interlace: what Chrome's screenshots are) ----------
function readPng(buf) {
  let pos = 8, w = 0, h = 0, ch = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('ascii', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); ch = { 2: 3, 6: 4 }[body[9]]; }
    else if (type === 'IDAT') idat.push(body);
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch, out = Buffer.alloc(w * h * 3);
  let prev = Buffer.alloc(stride), i = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[i++]; const line = Buffer.from(raw.subarray(i, i + stride)); i += stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? line[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      if (f === 1) line[x] = (line[x] + a) & 255;
      else if (f === 2) line[x] = (line[x] + b) & 255;
      else if (f === 3) line[x] = (line[x] + ((a + b) >> 1)) & 255;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); line[x] = (line[x] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255; }
    }
    for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) out[(y * w + x) * 3 + k] = line[x * ch + k];
    prev = line;
  }
  return { w, h, px: out };
}
// Relative luminance through a 256-entry table (a blended colour is rounded to whole channel values).
const LIN = Float64Array.from({ length: 256 }, (_, v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
const lum = (r, g, b) => 0.2126 * LIN[Math.round(r)] + 0.7152 * LIN[Math.round(g)] + 0.0722 * LIN[Math.round(b)];
// Worst contrast of a colour [r,g,b,a] over the masked pixels of a box (CSS px = image px here).
function worstOver(img, box, [r, g, b, a], mask = null) {
  const x0 = Math.max(0, Math.floor(box.x)), y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(img.w, Math.ceil(box.x + box.w)), y1 = Math.min(img.h, Math.ceil(box.y + box.h));
  let worst = Infinity;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (mask && !mask[y * img.w + x]) continue;
    const o = (y * img.w + x) * 3, br = img.px[o], bg = img.px[o + 1], bb = img.px[o + 2];
    const L1 = lum(r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)), L2 = lum(br, bg, bb);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    if (ratio < worst) worst = ratio;
  }
  return worst;
}
const HIDE_TEXT = `*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important;text-decoration-color:transparent!important}
::placeholder{color:transparent!important}svg text{fill:transparent!important}`;
// Every letter in one marker colour: where this shot differs from the HIDE_TEXT one is where the letters
// are. (SVG strokes, such as a label's halo, stay as they are in both.)
const MARK_TEXT = `*{color:#ff00ff!important;-webkit-text-fill-color:#ff00ff!important;text-shadow:none!important;caret-color:transparent!important;text-decoration-color:transparent!important}
::placeholder{color:#ff00ff!important;opacity:1!important}svg text{fill:#ff00ff!important}`;
function glyphMask(a, b) {
  const n = a.w * a.h, raw = new Uint8Array(n), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const o = i * 3; if (Math.max(Math.abs(a.px[o] - b.px[o]), Math.abs(a.px[o + 1] - b.px[o + 1]), Math.abs(a.px[o + 2] - b.px[o + 2])) > 40) raw[i] = 1; }
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
    if (!raw[y * a.w + x]) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && xx >= 0 && yy < a.h && xx < a.w) out[yy * a.w + xx] = 1; }
  }
  return out;
}

// ---------- page helpers ----------
const SAVE_PATH = /^\/api\/(news\/)?state$/;
async function keepDataUntouched(page, xp = null) {
  const saved = new Map();
  await page.route(url => url.origin === base.origin && SAVE_PATH.test(url.pathname), async route => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() === 'PUT') {
      try { const { _sync, ...state } = JSON.parse(route.request().postData() || '{}'); saved.set(pathname, JSON.stringify(state)); } catch { /* keep */ }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    }
    if (saved.has(pathname)) return route.fulfill({ status: 200, contentType: 'application/json', body: saved.get(pathname) });
    if (xp === null || pathname !== '/api/state') return route.continue();
    const res = await route.fetch(); const state = await res.json();
    return route.fulfill({ response: res, json: { ...state, xp } });
  });
}
const OPEN = new Set();
// In every audited page: writes sent with keepalive (or as beacons) never leave it.
const NO_EXIT_WRITES = () => {
  const real = window.fetch.bind(window);
  window.fetch = (url, opts) => (opts && opts.keepalive && opts.method && opts.method !== 'GET' ? Promise.resolve(new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })) : real(url, opts));
  if (navigator.sendBeacon) navigator.sendBeacon = () => true;
};
// YYYY-MM-DD in Toronto, and a date-time moved to another Toronto day at the same wall time and offset.
const torontoDay = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const onDay = (at, d) => (/^\d{4}-\d{2}-\d{2}T/.test(at) ? `${torontoDay(d)}${at.slice(10)}` : at);
const contextFor = async (browser, { w, h }, touch = isTouch({ w, h })) => {
  const ctx = await browser.newContext({
    viewport: { width: w, height: h }, deviceScaleFactor: 1, isMobile: touch, hasTouch: touch,
    reducedMotion: 'reduce', locale: 'en-CA', timezoneId: 'America/Toronto', colorScheme: 'dark',
  });
  ctx.setDefaultTimeout(20000);
  ctx.setDefaultNavigationTimeout(30000);
  // Nothing written ever reaches the Desk: any write the pages' own mocks don't answer is answered here, and
  // each page leaves through about:blank before its context closes, so the save it sends as it goes (a
  // keepalive PUT on pagehide, which a closing context doesn't route) is answered by its mock too. (A
  // folder deleted in the states pass once reached the used test Desk that way.)
  await ctx.route(url => url.origin === base.origin && url.pathname.startsWith('/api/'), route => (route.request().method() === 'GET' ? route.fallback() : route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })));
  // A keepalive fetch sent as a page goes (the stores' flush on exit) leaves through the browser, past any
  // route: here it is answered in the page instead, and beacons are dropped.
  await ctx.addInitScript(NO_EXIT_WRITES);
  // The test Desk's breaking story is dated the day it was made (the server only sends today's), but the clock
  // here is frozen on another day, and the page shows a breaking story only on its own Toronto day (N7). So it
  // is moved to the frozen day, same time of day: the banner and the TV's mark show, as the test Desk means.
  await ctx.route(url => url.origin === base.origin && url.pathname === '/api/breaking', async route => {
    if (route.request().method() !== 'GET' || !ctx.auditNow) return route.fallback();
    const res = await route.fetch();
    let body;
    try { body = await res.json(); } catch { return route.fulfill({ response: res }); }
    if (body?.breaking && typeof body.breaking.at === 'string') body.breaking.at = onDay(body.breaking.at, ctx.auditNow);
    return route.fulfill({ response: res, json: body });
  });
  const close = ctx.close.bind(ctx);
  ctx.close = async () => {
    for (const pg of ctx.pages()) await Promise.race([pg.goto('about:blank').catch(() => {}), new Promise(r => setTimeout(r, 5000))]);
    return close();
  };
  OPEN.add(ctx); ctx.on('close', () => OPEN.delete(ctx));
  return ctx;
};
// Runs one step with a time limit. If it runs out the step fails, named, and its browser contexts are closed
// (which ends whatever it was still waiting on); the run goes on with the next step.
let current = 'starting';
// Which step a log line or a failure comes from: one from a step that already timed out is dropped (its
// pages are closing; what it still says would be counted twice).
const STEP_OF = new AsyncLocalStorage();
async function limit(label, ms, fn) {
  current = label;
  let timer;
  const before = new Set(OPEN);
  const step = { label, dead: false };
  const out = await Promise.race([
    STEP_OF.run(step, fn).then(() => 'done', e => e),
    new Promise(res => { timer = setTimeout(() => res('timeout'), ms); }),
  ]);
  clearTimeout(timer);
  if (out === 'done') return;
  step.dead = true;
  const why = out === 'timeout' ? `timed out after ${Math.round(ms / 1000)}s` : `failed: ${String(out?.message || out).split('\n')[0]}`;
  console.log(`STEP     ${label}: ${why}`);
  fail(`${label}: ${why}`);
  for (const c of OPEN) if (!before.has(c)) await Promise.race([c.close().catch(() => {}), new Promise(r => setTimeout(r, 5000))]);
}
const frames = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
// A toast stays up while it is measured (it would hide itself after a few seconds).
const holdToast = page => page.evaluate(() => new Promise((done, fail) => {
  const t = document.querySelector('#toast'); const t0 = performance.now();
  const wait = () => { if (t.classList.contains('on')) { new MutationObserver(() => { if (!t.classList.contains('on')) t.classList.add('on'); }).observe(t, { attributes: true, attributeFilter: ['class'] }); done(); } else if (performance.now() - t0 > 5000) fail(new Error('no toast')); else requestAnimationFrame(wait); };
  wait();
}));
// at: the frozen time instead of the light's own (N7's early state is 5:00 in every light).
async function openView(context, view, light, { at = null } = {}) {
  const long = light === 'golden-long', phase = long ? 'golden' : light;
  context.auditNow = at || (long ? LONG.at : new Date(NOW.getTime() + (view === 'room' ? 0 : PHASE_HOURS[phase]) * 3600e3));
  await context.clock.setFixedTime(context.auditNow);
  const page = await context.newPage();
  await keepDataUntouched(page, long ? LONG.xp : null);
  await page.goto(base.href, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => document.querySelector('#streakChip')?.textContent.trim() !== '');
  for (let i = 0; i < 5; i++) {
    const ok = await page.evaluate(p => document.querySelector('.plate.on')?.dataset.phase === p && document.querySelector('#phaseName').textContent.trim() !== 'auto', phase);
    if (ok) break;
    await page.click('#phaseBtn');
  }
  if (view !== 'room') {
    await page.evaluate(h => { location.hash = h; }, `#${view}`);
    // News with no edition at all (N7's can't-reach) has no stories, only its status panel.
    await page.locator(view === 'feed' ? '#list .art, #list .empty-state' : '#newsStories .nstory, #newsStories .empty-state, #newsStatus .nstate').first().waitFor();
    // The status panel is held hidden a moment when the page comes on screen (so a screen reader hears it):
    // measured once it shows.
    if (view === 'news') await page.waitForFunction(() => !document.querySelector('#newsStatus.nhold'));
  }
  await page.mouse.move(0, 0);
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  await page.waitForLoadState('networkidle');
  await frames(page);
  return page;
}

// Every visible text run on screen now, in viewport px, with a key that stays the same as the page scrolls.
const COLLECT_TEXT = (root) => {
  const runs = [];
  // Each element's opacity (times its ancestors') and whether it shows, worked out once per call.
  const memo = new Map();
  const info = el => {
    if (!el || el.nodeType !== 1) return { o: 1, hid: false };
    if (memo.has(el)) return memo.get(el);
    const s = getComputedStyle(el), up = info(el.parentElement);
    const hid = up.hid || s.display === 'none' || s.visibility === 'hidden' || s.clip === 'rect(0px, 0px, 0px, 0px)' || (s.position === 'absolute' && el.offsetWidth <= 1 && el.offsetHeight <= 1)
      || (el.parentElement?.tagName === 'DETAILS' && !el.parentElement.open && el.tagName !== 'SUMMARY');
    const v = { o: up.o * Number(s.opacity), hid };
    memo.set(el, v);
    return v;
  };
  const opacityOf = el => info(el).o;
  const rgba = c => { const m = c.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m.length > 3 ? m[3] : 1]; };
  const hidden = el => info(el).hid;
  const clipped = (el, r) => { // what the overflow-clipping ancestors (an ellipsis, a scroller, the painting) and the screen let show
    let left = Math.max(0, r.left), top = Math.max(0, r.top), right = Math.min(innerWidth, r.right), bottom = Math.min(innerHeight, r.bottom);
    for (let e = el; e && e.nodeType === 1 && e !== document.body; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const c = e.getBoundingClientRect();
      if (s.overflowX !== 'visible') { left = Math.max(left, c.left); right = Math.min(right, c.right); }
      if (s.overflowY !== 'visible') { top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); }
    }
    return { x: left, y: top, w: right - left, h: bottom - top };
  };
  const label = el => { const id = el.id ? `#${el.id}` : ''; const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''; return `${el.tagName.toLowerCase()}${id}${cls}`; };
  // Fixed or sticky things above the page (the phone's bottom bar, a toast): the part of a box under one
  // isn't seen, so it's cut off (they span the screen's width, so the cut is top or bottom).
  const occluders = [...document.querySelectorAll('body *')].filter(e => {
    const s = getComputedStyle(e);
    return (s.position === 'fixed' || s.position === 'sticky') && Number(s.zIndex) > 0 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0.1;
  }).map(e => { const b = e.getBoundingClientRect(); return { e, r: { left: b.left, right: b.right, top: b.top - 24, bottom: b.bottom + 24 } }; }); // with its shadow: text sliding under it isn't read there
  const cutOff = (el, b) => {
    for (const { e, r } of occluders) {
      if (e.contains(el) || r.right <= b.x || r.left >= b.x + b.w || r.bottom <= b.y || r.top >= b.y + b.h) continue;
      // Only where it is on top of this text (a dialogue above a full-screen scrim isn't cut by the scrim):
      // tested inside the thing itself, not its shadow margin.
      const er = e.getBoundingClientRect();
      const ix0 = Math.max(er.left, b.x), ix1 = Math.min(er.right, b.x + b.w), iy0 = Math.max(er.top, b.y), iy1 = Math.min(er.bottom, b.y + b.h);
      if (ix1 > ix0 && iy1 > iy0) {
        const top = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, (ix0 + ix1) / 2)), Math.min(innerHeight - 1, Math.max(0, (iy0 + iy1) / 2)));
        if (top && !e.contains(top)) continue;
      }
      if (r.top > b.y) b = { ...b, h: r.top - b.y };
      else if (r.bottom < b.y + b.h) b = { ...b, y: r.bottom, h: b.y + b.h - r.bottom };
      else b = { ...b, h: 0 };
    }
    return b;
  };
  let i = 0;
  const push = (el, text, rects, color) => {
    const key = i++;
    const o = opacityOf(el);
    if (o < 0.05) return;
    // Only what shows: a box whose middle is covered by something else (the phone's fixed bottom bar as the
    // page scrolls under it, a toast) isn't seen there. Text that lets taps through lands on its container,
    // which counts as showing.
    // A room tag lets taps through with a mouse (pointer-events:none), so for it the test is what is painted
    // on top: it takes the hit for a moment.
    const tag = el.closest('.hs .tag');
    const topAt = (x, y) => { if (!tag) return document.elementFromPoint(x, y); const pe = tag.style.pointerEvents; tag.style.pointerEvents = 'auto'; const hit = document.elementFromPoint(x, y); tag.style.pointerEvents = pe; return hit; };
    const shows = b => {
      const x = b.x + b.w / 2, y = b.y + b.h / 2;
      const hit = topAt(x, y);
      return !hit || hit === el || el.contains(hit) || hit.contains(el);
    };
    const all = [...rects].map(r => clipped(el, r)).map(b => cutOff(el, b)).filter(b => b.w > 0.5 && b.h > 0.5);
    const boxes = all.filter(shows);
    const c = rgba(color);
    // A room tag that shows (on a touch screen, or hovered or focused) but lies under something is a fault,
    // not text to skip: it is read as covered.
    if (boxes.length < all.length && el.closest('.hs .tag')) {
      const hit = topAt(all[0].x + all[0].w / 2, all[0].y + all[0].h / 2);
      runs.push({ key, where: `${label(el.parentElement || el)} > ${label(el)}`, text: text.slice(0, 48), color: [c[0], c[1], c[2], c[3] * o], boxes: all, covered: hit ? label(hit) : 'nothing' });
      return;
    }
    if (!boxes.length) return;
    runs.push({ key, where: `${label(el.parentElement || el)} > ${label(el)}`, text: text.slice(0, 48), color: [c[0], c[1], c[2], c[3] * o], boxes });
  };
  const scope = root ? document.querySelector(root) : document.body;
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !el || el.closest('script,style,svg')) { if (n.textContent.trim()) i++; continue; }
    if (hidden(el)) { i++; continue; }
    const range = document.createRange(); range.selectNodeContents(n);
    push(el, n.textContent.trim(), range.getClientRects(), getComputedStyle(el).color);
  }
  for (const t of scope.querySelectorAll('svg text')) {
    if (hidden(t) || !t.textContent.trim()) { i++; continue; }
    push(t, t.textContent.trim(), [t.getBoundingClientRect()], getComputedStyle(t).fill);
  }
  for (const f of scope.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), textarea')) {
    if (hidden(f)) { i++; continue; }
    const s = getComputedStyle(f), r = f.getBoundingClientRect();
    const pad = { l: parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth), t: parseFloat(s.paddingTop) + parseFloat(s.borderTopWidth) };
    const top = f.tagName === 'TEXTAREA' ? r.top + pad.t : r.top + Math.max(pad.t, (r.height - parseFloat(s.fontSize) * 1.3) / 2); // a text area's words start at its top
    const box = new DOMRect(r.left + pad.l, top, Math.min(r.width - 2 * pad.l, 220), parseFloat(s.fontSize) * 1.25);
    if (f.value) push(f, f.value, [box], s.color);
    else if (f.placeholder) { const ps = getComputedStyle(f, '::placeholder'); const c = rgba(ps.color); c[3] *= Number(ps.opacity || 1); push(f, `[placeholder] ${f.placeholder}`, [box], `rgba(${c.join(',')})`); }
    else i++;
  }
  return runs;
};

// The screen shot twice (text hidden, letters marked) and decoded, with the letters' mask.
async function shotPair(page) {
  const shot = async css => { const st = await page.addStyleTag({ content: css }); await frames(page); const img = readPng(await page.screenshot({ animations: 'disabled' })); await st.evaluate(el => el.remove()); return img; };
  const hide = await shot(HIDE_TEXT);
  const marked = await shot(MARK_TEXT);
  return { img: hide, mask: glyphMask(hide, marked) };
}

// Contrast down the whole page at the real screen size, in steps.
async function contrast(page, root = null) {
  const { height, inner, from, to, fixed, now, inside } = await page.evaluate(root => {
    const el = root && document.querySelector(root);
    let fixed = false;
    for (let e = el; e; e = e.parentElement) if (getComputedStyle(e).position === 'fixed') fixed = true;
    const r = el ? el.getBoundingClientRect() : null;
    // A fixed state that scrolls inside (the notes drawer's pane on a short screen): how far it scrolls.
    let inside = 0;
    if (el && fixed) for (const d of [el, ...el.querySelectorAll('*')]) { const st = getComputedStyle(d); if (/(auto|scroll)/.test(st.overflowY) && d.scrollHeight > d.clientHeight + 1) { d.dataset.auditScroller = '1'; inside = d.scrollHeight - d.clientHeight; break; } }
    return { height: document.documentElement.scrollHeight, inner: innerHeight, now: scrollY, fixed, inside, from: r ? scrollY + r.top - 80 : 0, to: r ? scrollY + r.bottom + 80 : document.documentElement.scrollHeight };
  }, root);
  const stops = [];
  if (fixed) { for (let y = 0; y < inside; y += STEP) stops.push(-1 - y); stops.push(-1 - inside); } // a toast or a drawer: where it is, its own scroller stepped through
  else {
    const last = Math.max(0, Math.min(height - inner, to - inner));
    for (let y = Math.max(0, Math.min(from, last)); y < last; y += STEP) stops.push(y);
    stops.push(last);
  }
  const best = new Map(), blind = new Map(), seen = new Map();
  for (const y of stops) {
    if (y >= 0) await page.evaluate(top => window.scrollTo(0, top), y);
    else await page.evaluate(top => { const d = document.querySelector('[data-audit-scroller]'); if (d) d.scrollTop = top; }, -1 - y);
    await frames(page);
    const runs = await page.evaluate(COLLECT_TEXT, root);
    const { img, mask } = await shotPair(page);
    for (const run of runs) {
      seen.set(run.key, run);
      if (run.covered) { best.set(run.key, { text: run.text, where: `${run.where}, covered by ${run.covered}`, worst: 0, at: y }); continue; }
      let worst = Infinity;
      for (const b of run.boxes) worst = Math.min(worst, worstOver(img, b, run.color, mask));
      // Text that should show but leaves no mark between the two shots (covered by something that lets taps
      // through, transparent, filtered away) is not measured against its box: it fails as not visible.
      if (!Number.isFinite(worst)) { if (run.boxes.some(b => b.w > 2 && b.h > 2)) blind.set(run.key, { text: run.text, where: `${run.where}, letters not visible`, worst: 0, at: y }); continue; }
      const prev = best.get(run.key);
      if (!prev || worst < prev.worst) best.set(run.key, { text: run.text, where: run.where, worst, at: y });
    }
  }
  for (const [k, b] of blind) if (!best.has(k)) best.set(k, b);
  await page.evaluate(() => window.scrollTo(0, 0));
  const out = [...best.values()];
  // In a state's own part, every piece of visible text must have been measured somewhere.
  if (root) {
    const want = await page.evaluate(root => { const el = document.querySelector(root); const out = []; if (!el) return out; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let t = w.nextNode(); t; t = w.nextNode()) { const txt = t.textContent.trim(); if (!txt || t.parentElement.closest('.sr,[aria-hidden="true"],script,style')) continue; const r = document.createRange(); r.selectNodeContents(t); if ([...r.getClientRects()].some(b => b.width > 1 && b.height > 1)) out.push(txt.slice(0, 48)); } return out; }, root);
    const got = new Set(out.map(r => r.text));
    for (const t of want) if (!got.has(t)) out.push({ text: t, where: `${root}, never measured`, worst: 0, at: -1 });
  }
  return out;
}

// The largest all-"this control" circle around each control. Every pixel around it is hit-tested and a
// distance transform finds the point farthest from anything else; the circle's diameter is twice that
// distance less the grid's own step (strict: a band exactly 44 px tall reads 43 on a 1 px grid). A control
// within a pixel of the line is measured again on a 0.5 px grid, which is exact to a quarter pixel.
const MEASURE_TARGETS = async (arg) => {
  const [min, root] = Array.isArray(arg) ? arg : [arg, null];
  const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [tabindex]:not([tabindex="-1"])';
  const out = [];
  const visible = el => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.01) return false; } const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const name = el => (el.getAttribute('aria-label') || el.textContent || el.placeholder || el.id || el.className || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  // Measures inside the box r grown by pad; returns the diameter and the box the hits were found in.
  const measure = (el, r, step, pad) => {
    const x0 = Math.max(0, Math.floor(r.left - pad)), y0 = Math.max(0, Math.floor(r.top - pad)), x1 = Math.min(innerWidth - step, Math.ceil(r.right + pad)), y1 = Math.min(innerHeight - step, Math.ceil(r.bottom + pad));
    const cols = Math.floor((x1 - x0) / step) + 1, rows = Math.floor((y1 - y0) / step) + 1;
    const d = new Float64Array(cols * rows);
    let hl = Infinity, ht = Infinity, hr = -Infinity, hb = -Infinity;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const x = x0 + (i + 0.5) * step, y = y0 + (j + 0.5) * step;
      const hit = document.elementFromPoint(x, y);
      const mine = hit && (hit === el || el.contains(hit) || (el.labels && [...el.labels].some(l => l.contains(hit))));
      d[j * cols + i] = mine ? 1e9 : 0;
      if (mine) { hl = Math.min(hl, x); ht = Math.min(ht, y); hr = Math.max(hr, x); hb = Math.max(hb, y); }
    }
    const a = step, b = step * Math.SQRT2;
    const at = (i, j) => (i < 0 || j < 0 || i >= cols || j >= rows ? 0 : d[j * cols + i]);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const k = j * cols + i; if (d[k]) d[k] = Math.min(d[k], at(i - 1, j) + a, at(i, j - 1) + a, at(i - 1, j - 1) + b, at(i + 1, j - 1) + b); }
    for (let j = rows - 1; j >= 0; j--) for (let i = cols - 1; i >= 0; i--) { const k = j * cols + i; if (d[k]) d[k] = Math.min(d[k], at(i + 1, j) + a, at(i, j + 1) + a, at(i + 1, j + 1) + b, at(i - 1, j + 1) + b); }
    let best = 0;
    for (const v of d) if (v > best) best = v;
    return { diameter: Math.max(0, 2 * best - step), hits: Number.isFinite(hl) ? { left: hl, top: ht, right: hr, bottom: hb } : r };
  };
  for (const el of (root ? document.querySelector(root) : document).querySelectorAll(sel)) {
    if (!visible(el) || el.closest('[inert]') || el.closest('details:not([open]) > :not(summary)')) continue;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    await new Promise(r => requestAnimationFrame(r));
    const r = el.getBoundingClientRect();
    // Coarse to fine: a 2 px pass settles the clear cases (on these shapes, boxes, pills and circles, the
    // measure reads exact or low: the nearest edge lies along an axis, where the distance is exact),
    // then 1 px within 3 px of the line, then 0.5 px within a pixel of it.
    // The first pass looks up to 48 px around the control (the most a hit area reaches past a tiny
    // object); the finer ones only where the first found hits, plus 3 px.
    const coarse = measure(el, r, 2, 48);
    let diameter = coarse.diameter;
    if (diameter < min + 3) diameter = measure(el, coarse.hits, 1, 3).diameter;
    if (diameter < min && diameter >= min - 1.5) diameter = measure(el, coarse.hits, 0.5, 3).diameter;
    diameter = Math.round(diameter * 10) / 10;
    out.push({ name: name(el), id: el.matches('.hs') ? el.dataset.id : '', row: el.matches('.dl') ? el.dataset.id : '', box: `${Math.round(r.width)}x${Math.round(r.height)}`, diameter, ok: diameter >= min });
  }
  window.scrollTo(0, 0);
  // A hotspot under the line whose desk has a row in the phone's desk list that fits a finger is reachable
  // through that row (WCAG 2.5.5's equivalent control): it passes, listed apart.
  // Only the objects whose art leaves no room on a phone (data/room-art.json: the record player and the mat;
  // at 320 the bookcase and the monitor too), each no smaller than it measures now (so a change that shrinks
  // one still fails): the record player 27px at 320, 30 from 360; the mat 33.5 at 320, 39.5 from 360; the
  // bookcase 40.5 and the monitor 38.5 at 320.
  const small = innerWidth <= 340;
  const floor = { lang: small ? 27 : 30, workout: small ? 33.5 : 39.5, ...(small ? { books: 40.5, projects: 38.5 } : {}) };
  for (const t of out) if (!t.ok && t.id && t.id in floor && t.diameter >= floor[t.id]) { const row = out.find(x => x.row === t.id); if (row && row.ok) { t.ok = true; t.equivalent = row.diameter; } }
  return out;
};

// Room tags: every tag that should show is there, visible, and each of its letters is its own on top: no
// other tag, hotspot, badge, mark, Wila, the HUD or Wila's card paints over it (things that let taps through,
// pointer-events:none, count too: for the test everything in the painting takes the hit), and it is inside
// the painting's clip. Each tag is scrolled into view first (a stacked room can be taller than the screen).
// only: just that object's tag (a mouse hovering it). Only the record player's tag on a phone touch screen
// may be missing (it has no room; its name is in the desk list).
const CHECK_TAGS = (only) => {
  const out = [];
  const touchPhone = matchMedia('(hover:none) and (max-width:720px)').matches;
  const owner = el => el && (el.closest('.hs')?.dataset.id || (el.closest('.wila') && 'Wila') || (el.closest('.hud') && 'the HUD') || (el.closest('.dialogue') && "Wila's card") || el.tagName.toLowerCase());
  const shown = el => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const st = getComputedStyle(e); if (st.visibility === 'hidden' || st.display === 'none') return 0; o *= Number(st.opacity); } return o; };
  const force = document.createElement('style');
  force.textContent = '#stage *,.wila,.wila *{pointer-events:auto!important}';
  document.head.appendChild(force);
  const tags = [...document.querySelectorAll('#hotspots .hs .tag')];
  let expected = 0;
  for (const tag of tags) {
    const own = tag.closest('.hs').dataset.id;
    if (only && own !== only) continue;
    const exempt = touchPhone && own === 'lang';
    if (!exempt) expected++;
    if (getComputedStyle(tag).display === 'none') { if (!exempt) out.push({ id: own, text: own, covered: ['hidden (display:none)'], under: [], off: 0, total: 0 }); continue; }
    const opacity = shown(tag);
    const tr = tag.getBoundingClientRect();
    if (tr.top < 0 || tr.bottom > innerHeight) window.scrollBy(0, tr.top + tr.height / 2 - innerHeight / 2);
    const stage = document.querySelector('#stage').getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(tag);
    const boxes = [...range.getClientRects()].filter(r => r.width > 0);
    const by = new Map(), under = new Map(); let off = 0, total = 0;
    for (const b of boxes) for (let y = b.top + 1; y < b.bottom - 1; y += 2) for (let x = b.left + 1; x < b.right - 1; x += 2) {
      total++;
      if (x < Math.max(0, stage.left) || y < Math.max(0, stage.top) || x >= Math.min(innerWidth, stage.right) || y >= Math.min(innerHeight, stage.bottom)) { off++; continue; }
      // The topmost thing that shows at this point (a fully transparent glow doesn't).
      const top = document.elementsFromPoint(x, y).find(e => tag.contains(e) || shown(e) >= 0.05);
      if (!top || tag.contains(top)) continue;
      const who = owner(top);
      if (who === 'the HUD' || who === "Wila's card") under.set(who, (under.get(who) || 0) + 1);
      else by.set(who === own ? `its own ${top.className || top.tagName.toLowerCase()}` : who, (by.get(who) || 0) + 1);
    }
    const covered = [...by.entries()].map(([k, n]) => `${k} (${n})`);
    if (opacity < 0.9) covered.push(`opacity ${opacity.toFixed(2)}`);
    out.push({ id: own, text: tag.innerText.trim(), covered, under: [...under.entries()].map(([k, n]) => `${k} (${n})`), off, total });
  }
  force.remove();
  window.scrollTo(0, 0);
  return { tags: out, expected, measured: out.filter(t => t.total > 0).length };
};
// Each tag that should show leaves its letters on screen: shot with all letters hidden and with them marked,
// the difference must fill a fair share of each tag's letter boxes (a tag under a layer that lets taps
// through, transparent, or filtered away leaves almost none). only: just that object's tag.
async function tagGlyphs(page, only = null) {
  const out = [];
  const groups = await page.evaluate(only => {
    const touchPhone = matchMedia('(hover:none) and (max-width:720px)').matches;
    const ys = new Map();
    for (const tag of document.querySelectorAll('#hotspots .hs .tag')) {
      const id = tag.closest('.hs').dataset.id;
      if ((only && id !== only) || (touchPhone && id === 'lang') || getComputedStyle(tag).display === 'none') continue;
      const r = tag.getBoundingClientRect();
      const y = r.top >= 0 && r.bottom <= innerHeight ? 0 : Math.max(0, Math.round(scrollY + r.top + r.height / 2 - innerHeight / 2));
      ys.set(y, [...(ys.get(y) || []), id]);
    }
    return [...ys.entries()];
  }, only);
  for (const [y, ids] of groups) {
    await page.evaluate(top => window.scrollTo(0, top), y); await frames(page);
    const { img, mask } = await shotPair(page);
    const boxes = await page.evaluate(ids => ids.map(id => { const tag = document.querySelector(`#hotspots .hs[data-id="${id}"] .tag`); const r = document.createRange(); r.selectNodeContents(tag); return { id, rects: [...r.getClientRects()].filter(b => b.width > 1).map(b => ({ x: b.left, y: b.top, w: b.width, h: b.height })) }; }), ids);
    for (const { id, rects } of boxes) {
      let n = 0, hit = 0;
      for (const b of rects) for (let yy = Math.max(0, Math.floor(b.y)); yy < Math.min(img.h, Math.ceil(b.y + b.h)); yy++) for (let xx = Math.max(0, Math.floor(b.x)); xx < Math.min(img.w, Math.ceil(b.x + b.w)); xx++) { n++; if (mask[yy * img.w + xx]) hit++; }
      out.push({ id, cover: n ? hit / n : 0 });
    }
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  return out;
}
const GLYPH_MIN = 0.3; // a tag's letters, grown by a pixel, fill about half its letter boxes; covered ones almost none

// Every part of each object's art (data/room-art.json, measured from the painting) and Wila's orb must open
// that object: no other hotspot's hit area or tag, and not Wila, takes it (the laptop's badge, painted in
// front of the monitor, is the laptop's), no more than 2% opens nothing (the measure is by eye) and no dead
// patch is bigger than 8 x 8px. Each region is scrolled into view first. What the HUD or Wila's card covers
// (the laptop layout lays them over the painting) is listed, and fails past UNDER_ALLOWED percent.
const CHECK_NEIGHBOURS = ([art, under_allowed]) => {
  const owner = el => el && (el.closest('.hs')?.dataset.id || (el.closest('.wila') && 'Wila') || (el.closest('.hud') && 'the HUD') || (el.closest('.dialogue') && "Wila's card") || null);
  const stageEl = document.querySelector('#stage');
  const regions = [];
  for (const [id, rs] of Object.entries(art)) if (Array.isArray(rs)) for (const pct of rs) regions.push({ id, pct });
  regions.push({ id: 'Wila', el: document.querySelector('.wila'), round: true });
  const rectOf = g => {
    if (g.el) return g.el.getBoundingClientRect();
    const s = stageEl.getBoundingClientRect(), [l, t, w, h] = g.pct;
    return { left: s.left + (s.width * l) / 100, top: s.top + (s.height * t) / 100, right: s.left + (s.width * (l + w)) / 100, bottom: s.top + (s.height * (t + h)) / 100, width: (s.width * w) / 100, height: (s.height * h) / 100 };
  };
  const tally = new Map();
  for (const g of regions) {
    let r = rectOf(g);
    if (r.top < 0 || r.bottom > innerHeight) { window.scrollBy(0, r.top + r.height / 2 - innerHeight / 2); r = rectOf(g); }
    const t = tally.get(g.id) || { total: 0, none: 0, by: new Map(), over: new Map(), patch: 0 };
    const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2, rad = Math.min(r.width, r.height) / 2;
    const dead = new Set();
    // 1.5 px in from the edge: two objects sharing an edge snap that column of pixels to the later one.
    for (let j = 0, y = r.top + 1.5; y < r.bottom - 1.5; y += 2, j++) for (let i = 0, x = r.left + 1.5; x < r.right - 1.5; x += 2, i++) {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      if (g.round && (x - cx) ** 2 + (y - cy) ** 2 > (rad - 1) ** 2) continue;
      t.total++;
      const hit = document.elementFromPoint(x, y), who = owner(hit);
      if (who === g.id || (hit && hit.closest('.badge'))) continue;
      if (!who) { t.none++; dead.add(`${i},${j}`); continue; }
      const map = who === 'the HUD' || who === "Wila's card" ? t.over : t.by;
      map.set(who, (map.get(who) || 0) + 1);
    }
    // The biggest patch that opens nothing, by its bounding box on the 2 px grid.
    const seen = new Set();
    for (const k of dead) {
      if (seen.has(k)) continue;
      let [x0, y0] = k.split(',').map(Number), x1 = x0, y1 = y0;
      const stack = [k]; seen.add(k);
      while (stack.length) {
        const [i, j] = stack.pop().split(',').map(Number);
        x0 = Math.min(x0, i); x1 = Math.max(x1, i); y0 = Math.min(y0, j); y1 = Math.max(y1, j);
        for (const n of [`${i + 1},${j}`, `${i - 1},${j}`, `${i},${j + 1}`, `${i},${j - 1}`]) if (dead.has(n) && !seen.has(n)) { seen.add(n); stack.push(n); }
      }
      t.patch = Math.max(t.patch, Math.min((x1 - x0 + 1) * 2, (y1 - y0 + 1) * 2));
    }
    tally.set(g.id, t);
  }
  window.scrollTo(0, 0);
  const out = [];
  for (const [id, t] of tally) {
    const pc = n => Math.round((1000 * n) / Math.max(1, t.total)) / 10;
    const taken = [...t.by.entries()].map(([k, n]) => `${k} ${pc(n)}%`);
    if (pc(t.none) > 2) taken.push(`nothing ${pc(t.none)}%`);
    if (t.patch > 8) taken.push(`a dead patch ${t.patch}px across`);
    const under = [...t.over.entries()].map(([k, n]) => `${k} ${pc(n)}%`);
    const underPc = pc([...t.over.values()].reduce((a, b) => a + b, 0));
    if (underPc > (id === 'books' ? under_allowed : 0)) taken.push(`under the HUD or Wila's card ${underPc}%`);
    if (taken.length || under.length) out.push({ id, total: t.total, taken, under });
  }
  return out;
};
// The theme map: there, with the labels it wants (one per theme up to the map's limit; drawMap records the
// numbers), and no label within 2.5px of another label or a node (true circles), every label inside the map.
// Nodes never overlap each other either.
const CHECK_MAP = async () => {
  const svg = document.querySelector('#mapSvg');
  if (!svg || !svg.clientWidth) return { labels: 0, problems: ['the map is missing'] };
  // What it should show, from the edition it was served: a node per theme, a label per theme up to 9 (7 on a
  // map under 300px wide).
  const served = await fetch('/api/feed').then(r => r.json()).catch(() => null);
  const themeCount = Array.isArray(served?.themes) ? served.themes.length : NaN;
  svg.scrollIntoView({ block: 'center' });
  const sr = svg.getBoundingClientRect();
  const labels = [...svg.querySelectorAll('.labels text')].map(t => ({ t: t.textContent.trim(), r: t.getBoundingClientRect() }));
  const k = sr.width / svg.clientWidth;
  const circles = [...svg.querySelectorAll('.node .node-ring, circle.you-ring')].map(c => ({ x: sr.left + Number(c.getAttribute('cx')) * k, y: sr.top + Number(c.getAttribute('cy')) * k, r: Number(c.getAttribute('r')) * k }));
  const problems = [];
  const nodes = svg.querySelectorAll('.node').length;
  const wanted = Math.min(themeCount, svg.clientWidth < 300 ? 7 : 9);
  if (!Number.isFinite(themeCount)) problems.push("couldn't read the served themes");
  else {
    if (nodes !== themeCount) problems.push(`${nodes} nodes for ${themeCount} themes`);
    if (themeCount > 0 && !labels.length) problems.push('no labels');
    if (labels.length !== wanted) problems.push(`${labels.length} labels for ${themeCount} themes (wants ${wanted})`);
  }
  for (const k of ['themes', 'labelled', 'wanted']) if (!Number.isFinite(Number(svg.dataset[k])) || svg.dataset[k] === undefined) problems.push(`data-${k} missing or not a number`);
  const GAP = 2.5;
  const rings = [...svg.querySelectorAll('.node .node-ring')].map(c => ({ x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')), r: Number(c.getAttribute('r')) }));
  rings.forEach((a, i) => rings.forEach((b, j) => { if (j > i && Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r - 0.01) problems.push(`nodes ${i} and ${j} overlap`); }));
  labels.forEach((a, i) => {
    const r = a.r;
    if (r.left < sr.left - 0.5 || r.top < sr.top - 0.5 || r.right > sr.right + 0.5 || r.bottom > sr.bottom + 0.5) problems.push(`"${a.t}" leaves the map`);
    for (const c of circles) {
      const nx = Math.max(r.left, Math.min(c.x, r.right)), ny = Math.max(r.top, Math.min(c.y, r.bottom));
      if (Math.hypot(nx - c.x, ny - c.y) < c.r + GAP - 0.01) { problems.push(`"${a.t}" within ${GAP}px of a node`); break; }
    }
    labels.forEach((b, j) => { if (j > i && Math.min(r.right, b.r.right) - Math.max(r.left, b.r.left) > -GAP + 0.01 && Math.min(r.bottom, b.r.bottom) - Math.max(r.top, b.r.top) > -GAP + 0.01) problems.push(`"${a.t}" within ${GAP}px of "${b.t}"`); });
  });
  window.scrollTo(0, 0);
  return { labels: labels.length, problems };
};
// Anything reaching past the window's edge (with classic scrollbars, the window is narrower than 100vw).
// Things inside a scroller or a clipping box are that box's business.
const CHECK_OVERFLOW = () => {
  const cw = document.documentElement.clientWidth, out = [];
  const clips = el => { for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) { const s = getComputedStyle(e); if (s.overflowX !== 'visible') return true; } return false; };
  for (const el of document.querySelectorAll('body *')) {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.position === 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1 || (r.right <= cw + 0.5 && r.left >= -0.5)) continue;
    if (clips(el) || el.closest('[hidden]')) continue;
    const id = el.id ? `#${el.id}` : `.${String(el.className).trim().split(/\s+/)[0]}`;
    out.push(`${el.tagName.toLowerCase()}${id} ${Math.round(r.right - cw)}px past the right edge`);
    if (out.length >= 4) break;
  }
  return { cw, out };
};

// ---------- run ----------
const failures = [];
const report = { contrast: [], targets: [], tags: [], neighbours: [], map: [], scrollbars: [], hover: [] };
const fail = (msg) => { if (STEP_OF.getStore()?.dead) return; failures.push(msg); };
const tagText = t => `${t.id}${t.covered.length ? ` on ${t.covered.join('+')}` : ''}${t.under.length ? ` under ${t.under.join('+')}` : ''}${t.off ? ` ${t.off}/${t.total} clipped` : ''}`;
function mapCheck({ labels, problems }, where) {
  report.map.push({ where, labels, problems });
  console.log(`map      ${where.padEnd(30)} ${labels} labels: ${problems.length ? problems.join('; ') : 'none touches a label or a node, all inside the map'}`);
  for (const pr of problems) fail(`map ${where}: ${pr}`);
}
// The News desk's friendly states (N7), forced the way N7's screens force them (scripts/screens-home.js
// --state and scripts/screens.js --news): GET /api/news answers the server's own sample edition re-dated for the
// state and no longer marked a sample (as the agent's edition would be), or fails. Dates count from NOW's day.
const N7_DAY = torontoDay(NOW); // Friday 27 November 2026
const daysBefore = n => { const [y, m, d] = N7_DAY.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d - n, 12)).toISOString().slice(0, 10); };
const asEdition = (date, more = () => ({})) => answer => { const { sample, ...e } = answer; return { ...e, edition: date, ...more(e) }; };
const THIN_2 = e => ({ note: 'Only two stories had two independent sources by press time. Three smaller ones are on the shelf.', stories: e.stories.slice(0, 2), more: e.more.slice(0, 3) });
const THIN_0 = e => ({ note: 'A quiet night: nothing cleared the bar for a top story. Four smaller ones are on the shelf.', stories: [], more: e.more.slice(0, 4) });
// fail: 'drops' (the first GET is answered, every later one is a 503: the edition that was showing stays) or
// 'down' (every GET is refused: no edition at all). noBreaking: GET /api/breaking answers none (the early
// state is at 5:00, before the test Desk's 08:30 story, as screens-home's early state has none).
async function forceNews(ctx, { edition = null, fail: how = '', noBreaking = false }) {
  if (noBreaking) await ctx.route(url => url.origin === base.origin && url.pathname === '/api/breaking', route => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: '{"breaking":null}' }) : route.fallback()));
  if (!edition && !how) return;
  let seen = 0;
  await ctx.route(url => url.origin === base.origin && url.pathname === '/api/news', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    seen += 1;
    if (how === 'down') return route.abort('connectionrefused');
    if (how === 'drops' && seen > 1) return route.fulfill({ status: 503, contentType: 'text/plain', body: 'Service Unavailable' });
    const res = await route.fetch();
    const answer = await res.json();
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'X-Desk-News-Source': 'live', 'Cache-Control': 'no-store' }, body: JSON.stringify(edition ? edition(answer) : answer) });
  });
}

// Every control with words on it, hovered; one that can't be hovered, or whose words aren't measured
// (hidden, or covered), fails.
async function hoverControls(page, where) {
  const n = await page.evaluate(() => [...document.querySelectorAll('a[href], button, summary')].filter(el => { const r = el.getBoundingClientRect(); return r.width && r.height && el.textContent.trim() && getComputedStyle(el).visibility !== 'hidden' && !el.closest('details:not([open]) > :not(summary)') && !el.closest('[inert]'); }).map((el, i) => { el.dataset.auditHover = i; return i; }).length);
  let hovered = 0, skipped = 0;
  for (let i = 0; i < n; i++) {
    const loc = page.locator(`[data-audit-hover="${i}"]`);
    try { await loc.scrollIntoViewIfNeeded({ timeout: 2000 }); await loc.hover({ timeout: 2000 }); } catch { skipped++; fail(`hover ${where}: control ${i} couldn't be hovered`); continue; }
    hovered++;
    await frames(page);
    const runs = (await page.evaluate(COLLECT_TEXT, `[data-audit-hover="${i}"]`)).filter(r => !r.where.includes('.sr'));
    const words = await page.evaluate(i => { const el = document.querySelector(`[data-audit-hover="${i}"]`); const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let t = w.nextNode(); t; t = w.nextNode()) if (t.textContent.trim() && !t.parentElement.closest('.sr,[aria-hidden="true"]') && t.parentElement.getClientRects().length) return t.textContent.trim().slice(0, 40); return ''; }, i);
    if (!runs.length) { if (words) { report.hover.push({ where, text: words, ratio: 0, unmeasured: true }); fail(`hover ${where}: "${words}" shows no measurable text when hovered`); console.log(`hover    ${where.padEnd(30)} "${words}" shows no measurable text`); } continue; }
    const { img, mask } = await shotPair(page);
    for (const r of runs) {
      if (r.covered) { report.hover.push({ where, text: r.text, ratio: 0, covered: r.covered }); fail(`hover ${where}: "${r.text}" covered by ${r.covered}`); console.log(`hover    ${where.padEnd(30)} "${r.text}" covered by ${r.covered}`); continue; }
      let w = Infinity;
      for (const b of r.boxes) w = Math.min(w, worstOver(img, b, r.color, mask));
      // As in contrast(): letters that leave no mark when hovered fail as not visible (no whole-box fallback).
      if (!Number.isFinite(w)) { if (r.boxes.some(b => b.w > 2 && b.h > 2)) { report.hover.push({ where, text: r.text, ratio: 0, unmeasured: true }); fail(`hover ${where}: "${r.text}" letters not visible when hovered`); console.log(`hover    ${where.padEnd(30)} "${r.text}" letters not visible`); } continue; }
      if (w < MIN_RATIO) { report.hover.push({ where, text: r.text, ratio: +w.toFixed(2) }); fail(`hover ${where}: ${w.toFixed(2)} "${r.text}"`); console.log(`hover    ${where.padEnd(30)} ${w.toFixed(2)} "${r.text}"`); }
    }
  }
  await page.mouse.move(0, 0);
  console.log(`hover    ${where.padEnd(30)} ${hovered} controls hovered, ${skipped} skipped`);
}
async function run() {
  const started = Date.now();
  let progress = Date.now();
  const log = console.log.bind(console);
  console.log = (...a) => { if (STEP_OF.getStore()?.dead) return; progress = Date.now(); log(...a); };
  setInterval(() => {
    const stalled = (Date.now() - progress) / 60000, total = (Date.now() - started) / 60000;
    if (stalled > STALL || total > MAX_MINUTES) {
      log(`\naudit stopped: ${stalled > STALL ? `nothing finished for ${STALL} minutes` : `over ${MAX_MINUTES} minutes`} (last step: ${current}). ${failures.length} problem(s) before that.`);
      process.exit(3);
    }
  }, 15000).unref();
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const lightsFor = view => (view === 'room' && PHASES.includes('golden') ? [...PHASES, 'golden-long'] : PHASES);
    if (PASSES.has('contrast')) for (const sz of SIZES) for (const view of VIEWS) for (const phase of lightsFor(view)) await limit(`contrast ${view} ${phase} @${sz.w}x${sz.h}`, HOVER ? 1200e3 : 240e3, async () => {
      const ctx = await contextFor(browser, sz);
      const page = await openView(ctx, view, phase);
      const where = `${view} ${phase} @${sz.w}x${sz.h}`;
      const t0 = Date.now();
      const runs = await contrast(page);
      const secs = ((Date.now() - t0) / 1000).toFixed(0);
      const low = runs.filter(r => r.worst < MIN_RATIO).sort((a, b) => a.worst - b.worst);
      const worst = runs.reduce((m, r) => (r.worst < m.worst ? r : m), { worst: Infinity });
      report.contrast.push({ where, runs: runs.length, worst: +worst.worst.toFixed(2), worstText: worst.text, worstWhere: worst.where, low: low.map(r => ({ text: r.text, where: r.where, ratio: +r.worst.toFixed(2), scrolledTo: r.at })) });
      console.log(`contrast ${where.padEnd(30)} ${String(runs.length).padStart(4)} runs, worst ${worst.worst.toFixed(2)} "${worst.text}"${low.length ? `  ${low.length} UNDER ${MIN_RATIO}` : ''}  (${secs}s)`);
      for (const r of low.slice(0, 8)) { console.log(`    ${r.worst.toFixed(2)}  "${r.text}"  ${r.where} (scrolled to ${r.at})`); fail(`contrast ${where}: ${r.worst.toFixed(2)} "${r.text}"`); }
      // Targets once per page; the room's in every light (a preview's longer words widen the HUD over it).
      if (phase === PHASES[0] || view === 'room') {
        const t = await page.evaluate(MEASURE_TARGETS, MIN_TARGET);
        const small = t.filter(x => !x.ok), viaRow = t.filter(x => x.equivalent);
        const tw = view === 'room' ? `room ${phase} @${sz.w}x${sz.h}` : `${view} @${sz.w}x${sz.h}`;
        report.targets.push({ where: tw, total: t.length, small, viaRow });
        console.log(`targets  ${tw.padEnd(30)} ${t.length} controls, ${small.length} where a ${MIN_TARGET}px finger doesn't fit${small.length ? ': ' + small.map(x => `${x.name} (${x.diameter})`).join(', ') : ''}${viaRow.length ? `   (through their desk-list rows: ${viaRow.map(x => `${x.name} ${x.diameter}`).join(', ')})` : ''}`);
        for (const x of small) fail(`target ${tw}: "${x.name}" fits a ${x.diameter}px circle`);
        if (view === 'feed' && phase === PHASES[0]) mapCheck(await page.evaluate(CHECK_MAP), `feed @${sz.w}x${sz.h}`);
      }
      if (HOVER && !isTouch(sz)) await hoverControls(page, where);
      await ctx.close();
    });

    // Room tags and the art on touch screens, in each state the TV can show and with the widest HUD (the
    // long-date golden preview); with a mouse too, each object hovered.
    const roomCheck = async (page, at, sizeKey, state) => {
      await page.evaluate(() => window.scrollTo(0, 0)); await frames(page);
      const { tags: all, expected, measured } = await page.evaluate(CHECK_TAGS, null);
      for (const g of await tagGlyphs(page)) if (g.cover < GLYPH_MIN) { const t = all.find(x => x.id === g.id); if (t) t.covered.push(`letters not visible (${Math.round(100 * g.cover)}% of their boxes)`); }
      const tags = all.filter(t => t.covered.length || t.under.length || t.off);
      const nbAll = await page.evaluate(CHECK_NEIGHBOURS, [ART, UNDER_ALLOWED]);
      const nb = nbAll.filter(n => n.taken.length), under = nbAll.filter(n => n.under.length);
      report.tags.push({ size: sizeKey, state, bad: tags, expected, measured });
      report.neighbours.push({ size: sizeKey, state, bad: nb, underOverlays: under });
      const count = measured === expected ? '' : `  only ${measured} of ${expected} tags measured`;
      console.log(`tags     room ${at}`.padEnd(46) + (tags.length ? tags.map(tagText).join('; ') : `all ${measured} tags show, each letter its own, inside the painting`) + count);
      console.log(`neighbrs room ${at}`.padEnd(46) + (nb.length ? nb.map(n => `${n.id}: ${n.taken.join(', ')}`).join('; ') : "every part of each object's art opens it") + (under.length ? `   (under the HUD or Wila's card: ${under.map(n => `${n.id} ${n.under.join('+')}`).join(', ')})` : ''));
      if (count) fail(`tags ${at}:${count}`);
      for (const t of tags) fail(`tags ${at}: ${tagText(t)}`);
      for (const n of nb) fail(`neighbours ${at}: ${n.id}: ${n.taken.join(', ')}`);
    };
    if (VIEWS.includes('room') && PASSES.has('tags')) {
      for (const sz of TAG_SIZES) await limit(`tags and art @${sz.w}x${sz.h} (touch)`, 300e3, async () => {
        const ctx = await contextFor(browser, sz, true);
        const page = await openView(ctx, 'room', 'morning');
        const tvState = () => page.evaluate(() => { const b = document.querySelector('.hs.tv'); return b ? `${b.classList.contains('tv-on') ? 'unread' : 'quiet'}${b.classList.contains('tv-breaking') ? '+breaking' : ''}` : 'no TV'; });
        const check = async () => { const state = await tvState(); await roomCheck(page, `@${sz.w}x${sz.h} ${state}`, `${sz.w}x${sz.h}`, state); };
        const viaNews = async (act) => {
          await page.locator('#hotspots .hs.tv').click();
          await page.locator('#newsStories .nstory, #newsStories .empty-state').first().waitFor();
          await act();
          await page.locator('#newsRail .rb.back').click();
          await page.locator('#room').waitFor();
          await page.waitForFunction(() => !document.querySelector('#frame').classList.contains('zoom'));
          await page.waitForLoadState('networkidle');
        };
        await check();
        if (await page.locator('#hotspots .hs.tv').count()) {
          await viaNews(async () => { if (await page.locator('#newsDismiss').isVisible()) await page.click('#newsDismiss'); });
          await check();
          await viaNews(async () => {
            for (let i = 0; i < 3; i++) {
              const b = page.locator(`#newsStories [data-read="t${i}"]`);
              if ((await b.count()) && (await b.getAttribute('aria-pressed')) !== 'true') { await b.click(); await page.locator(`#newsStories [data-read="t${i}"][aria-pressed="true"]`).waitFor(); }
            }
          });
          await page.waitForFunction(() => !document.querySelector('#toast.on'), null, { timeout: 10000 }).catch(() => {});
          await check();
        }
        await ctx.close();
        const wide = await contextFor(browser, sz, true);
        const wpage = await openView(wide, 'room', 'golden-long');
        await roomCheck(wpage, `@${sz.w}x${sz.h} golden, long date`, `${sz.w}x${sz.h}`, 'golden, long date');
        await wide.close();
      });
      for (const sz of MOUSE_TAG_SIZES) for (const light of ['morning', 'golden-long']) await limit(`tags and art @${sz.w}x${sz.h} (mouse, ${light})`, 240e3, async () => {
        const ctx = await contextFor(browser, sz, false);
        const page = await openView(ctx, 'room', light);
        const at = `@${sz.w}x${sz.h} (mouse${light === 'golden-long' ? ', golden, long date' : ''})`;
        const nbAll = await page.evaluate(CHECK_NEIGHBOURS, [ART, UNDER_ALLOWED]);
        const nb = nbAll.filter(n => n.taken.length), under = nbAll.filter(n => n.under.length);
        report.neighbours.push({ size: `${sz.w}x${sz.h}`, state: `mouse ${light}`, bad: nb, underOverlays: under });
        console.log(`neighbrs room ${at}`.padEnd(46) + (nb.length ? nb.map(n => `${n.id}: ${n.taken.join(', ')}`).join('; ') : "every part of each object's art opens it") + (under.length ? `   (under the HUD or Wila's card: ${under.map(n => `${n.id} ${n.under.join('+')}`).join(', ')})` : ''));
        for (const n of nb) fail(`neighbours ${at}: ${n.id}: ${n.taken.join(', ')}`);
        // Each object hovered at a point of its own (the same rule shows a focused one: .hs:hover .tag,
        // .hs:focus-visible .tag); its tag must show, fully, each letter on top, inside the painting.
        const ids = await page.evaluate(() => [...document.querySelectorAll('#hotspots .hs')].map(b => b.dataset.id));
        const bad = []; let hovered = 0, skipped = 0;
        for (const id of ids) {
          const pt = await page.evaluate(id => { const b = document.querySelector(`.hs[data-id="${id}"]`); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); for (let fy = 0.5; fy < 1; fy += 0.1) for (const fx of [0.5, 0.3, 0.7]) { const x = r.left + r.width * fx, y = r.top + r.height * fy; if (document.elementFromPoint(x, y)?.closest('.hs') === b) return { x, y }; } return null; }, id);
          if (!pt) { skipped++; bad.push({ id, text: id, covered: ['no point of its own to hover'], under: [], off: 0 }); continue; }
          await page.mouse.move(pt.x, pt.y); await frames(page);
          hovered++;
          const { tags: [t], expected, measured } = await page.evaluate(CHECK_TAGS, id);
          const [g] = await tagGlyphs(page, id);
          if (t && g && g.cover < GLYPH_MIN) t.covered.push(`letters not visible (${Math.round(100 * g.cover)}% of their boxes)`);
          if (expected && !measured) bad.push({ id, text: id, covered: ['its tag shows no letters'], under: [], off: 0 });
          else if (t && (t.under.length || t.covered.length || t.off)) bad.push(t);
          await page.mouse.move(0, 0);
        }
        report.tags.push({ size: `${sz.w}x${sz.h}`, state: `mouse ${light}`, bad, hovered, skipped });
        console.log(`tags     room ${at}`.padEnd(46) + (bad.length ? bad.map(tagText).join('; ') : `each of ${hovered} tags, hovered, shows clear and whole`) + (skipped ? `  ${skipped} skipped` : ''));
        for (const t of bad) fail(`tags ${at}: ${tagText(t)}`);
        await ctx.close();
      });
    }
    // The theme map with more themes than the test Desk has: three more, twelve in all, and twelve named at
    // the feed's 40-character limit, at a few sizes.
    if (VIEWS.includes('feed') && PASSES.has('map')) {
      const extra = [['Product strategy'], ['Research operations'], ['Design systems'], ['Infrastructure costs'], ['Pricing'], ['Hiring and teams']];
      const stress = [
        { name: '3 more themes', themes: f => [...f, ...extra.slice(0, 3).map(([n], i) => ({ id: `n6-x${i}`, name: n }))] },
        { name: '12 themes', themes: f => [...f, ...extra.map(([n], i) => ({ id: `n6-x${i}`, name: n }))].slice(0, 12) },
        { name: '12 themes, 40-character names', themes: f => [...f, ...extra.map(([n], i) => ({ id: `n6-x${i}`, name: n }))].slice(0, 12).map((t, i) => ({ ...t, name: `Responsible AI governance in large org ${String(i).padStart(2, '0')}`.slice(0, 40) })) },
      ];
      for (const sz of [{ w: 1440, h: 900 }, { w: 1100, h: 800 }, { w: 900, h: 800 }, { w: 390, h: 844 }, { w: 320, h: 568 }]) for (const st of stress) await limit(`map @${sz.w}x${sz.h}, ${st.name}`, 90e3, async () => {
        const ctx = await contextFor(browser, sz);
        await ctx.route(url => url.origin === base.origin && url.pathname === '/api/feed', async route => {
          const res = await route.fetch(); const feed = await res.json();
          feed.themes = st.themes(feed.themes || []);
          if (feed.articles?.[0]) feed.articles[0].themes = [...new Set([...(feed.articles[0].themes || []), feed.themes[feed.themes.length - 1].id])];
          return route.fulfill({ response: res, json: feed });
        });
        const page = await openView(ctx, 'feed', 'morning');
        mapCheck(await page.evaluate(CHECK_MAP), `feed @${sz.w}x${sz.h}, ${st.name}`);
        await ctx.close();
      });
    }
    // The states a page can be in, each measured like the page: contrast in every light and the targets.
    const STATES = {
      room: [
        { name: "Wila's line after Not now", root: '#dialogue', act: async p => { await p.click('#hideDialogue'); await p.click('#wilaOrb'); await p.locator('#dialogue:not([hidden])').waitFor(); } },
        { name: 'a toast', root: '#toast', act: async p => { await p.locator('#hotspots .hs[data-id=opps]').click({ force: true }); await holdToast(p); } },
        // N7: the desk list's News row in the states whose words are longest (a stale edition, or none, with
        // the test Desk's breaking story), on a phone (the list shows up to 720px wide), in every light.
        ...[
          { name: 'stale edition, breaking story', row: 'No new edition · breaking story', edition: asEdition(daysBefore(3)) },
          { name: 'no edition, breaking story', row: 'Not ready yet · breaking story', fail: 'down' },
        ].map(n7 => ({
          ...n7, n7room: true, name: `N7 desk list, ${n7.name}`, root: '#deskList',
          setup: ctx => forceNews(ctx, n7),
          // (The row is drawn with no-break spaces inside each part: read as plain spaces here.)
          act: async p => { await p.waitForFunction(w => document.querySelector('.dl[data-id="news"] .dlstate')?.textContent.replace(/\u00a0/g, ' ') === w, n7.row, { timeout: 15000 }); },
        })),
      ],
      feed: [
        { name: 'a Save menu', root: '#list details.savebox[open] .menu', act: async p => { await p.locator('#list details.savebox summary').first().click(); } },
        { name: 'the notes drawer', root: '#drawer', act: async p => { await p.locator('#list [data-notes]').first().click(); await p.locator('#drawer:not([hidden])').waitFor(); } },
        // The field opens with its name selected; measured with the caret at the end (selected text takes the
        // system's selection colours, not the field's).
        { name: 'a folder rename field', root: '#shelfList', when: p => p.locator('#shelfList [data-edit]').count(), act: async p => { await p.locator('#shelfList [data-edit]').first().click(); await p.evaluate(() => { const i = document.querySelector('#shelfList input'); i?.setSelectionRange(i.value.length, i.value.length); }); } },
        { name: 'a toast', root: '#toast', act: async p => { const unread = p.locator('#list [data-read][aria-pressed="false"]'); if (await unread.count()) await unread.first().click(); else { await p.locator('#shelfList [data-del]').first().click(); await p.locator('#shelfList [data-del-yes]').click(); } await holdToast(p); } },
        // On any Desk: a folder made and then deleted, which leaves an Undo in the toast.
        { name: 'an Undo toast', root: '#toast', act: async p => { await p.fill('#folderName', 'Audit folder'); await p.locator('.newfolder .addbtn, #folderName + .addbtn').first().click(); await p.locator('#shelfList [data-del]').last().click(); await p.locator('#shelfList [data-del-yes]').click(); await holdToast(p); if (!(await p.locator('#toast button').count())) throw new Error('no Undo in the toast'); } },
      ],
      news: [
        { name: 'the more shelf', root: '#newsShelf', act: async p => { await p.click('#newsMoreBtn'); } },
        { name: 'a toast', root: '#toast', act: async p => { await p.locator('#newsStories [data-read][aria-pressed="false"]').first().click(); await holdToast(p); } },
        // N7's friendly states: the whole page column in each (the status panel, the heading that names the
        // edition, Wila's line, the desk's note, the no-stories panel and its button, the glance tiles' title).
        // want: the page's own word for the state (#news[data-state]), checked before anything is measured.
        ...[
          { name: 'fresh', want: 'fresh', edition: asEdition(N7_DAY) },
          { name: 'early (5:00)', want: 'early', edition: asEdition(daysBefore(1)), at: new Date(`${N7_DAY}T05:00:00-05:00`), noBreaking: true },
          { name: 'late', want: 'late', edition: asEdition(daysBefore(1)) },
          { name: 'stale (Tuesday)', want: 'stale', edition: asEdition(daysBefore(3)) },
          { name: 'stale (a week)', want: 'stale', edition: asEdition(daysBefore(8)) },
          { name: 'sample', want: 'sample' },
          { name: 'thin (2 stories)', want: 'fresh', edition: asEdition(N7_DAY, THIN_2), has: '#newsStories .ndesknote' },
          { name: 'thin (no stories)', want: 'fresh', edition: asEdition(N7_DAY, THIN_0), has: '#newsStories .nempty .nshelfgo' },
          { name: "can't reach (edition kept)", want: 'unreachable', edition: asEdition(N7_DAY), fail: 'drops', has: '#newsStories .nstory' },
          { name: "can't reach (no edition)", want: 'unreachable', fail: 'down' },
        ].map(n7 => ({
          ...n7, n7: true, name: `N7 ${n7.name}`, root: '#news .fmain',
          setup: ctx => forceNews(ctx, n7),
          act: async p => {
            await p.waitForFunction(w => document.querySelector('#news')?.dataset.state === w && !document.querySelector('#newsStatus.nhold'), n7.want, { timeout: 15000 });
            if (n7.has) await p.locator(n7.has).first().waitFor({ timeout: 5000 });
            await p.waitForLoadState('networkidle');
          },
        })),
      ],
    };
    // Every state at 1440x900 and 390x844; the notes drawer also on a phone held sideways; toasts also at
    // 1366x768, 1024x768 and 768x1024 (the toast sits over a different part of the study at each). N7's News
    // states also at 1100x800 in every light (one column, the deeper veil under 1440), and at 844x390 and
    // 768x1024 in the morning (the phone held sideways, the tablet: nothing covered, every control a finger).
    // The room's desk list with N7's longest News rows at 390 in every light. Only the sizes --sizes names
    // (all of these by default).
    const stateSizes = [{ w: 1440, h: 900 }, { w: 390, h: 844 }, { w: 844, h: 390 }, { w: 1366, h: 768 }, { w: 1100, h: 800 }, { w: 1024, h: 768 }, { w: 768, h: 1024 }]
      .filter(sz => SIZES.some(x => x.w === sz.w && x.h === sz.h));
    const stateHere = (sz, st, phase) => (st.n7room
      ? sz.w === 390
      : st.n7
      ? sz.w === 1440 || sz.w === 390 || sz.w === 1100 || ((sz.w === 844 || sz.w === 768) && phase === PHASES[0])
      : sz.w === 1100 ? false : sz.w === 1440 || sz.w === 390 ? true : sz.h < 500 ? st.name === 'the notes drawer' : /toast/.test(st.name));
    if (PASSES.has('states')) for (const sz of stateSizes) for (const view of VIEWS) for (const st of STATES[view] || []) for (const phase of PHASES) await limit(`state ${view} ${phase} @${sz.w}x${sz.h}, ${st.name}`, st.n7 && HOVER ? 900e3 : st.n7 ? 300e3 : 120e3, async () => {
      if (!stateHere(sz, st, phase)) return;
      const ctx = await contextFor(browser, sz);
      if (st.setup) await st.setup(ctx);
      const page = await openView(ctx, view, phase, { at: st.at });
      const where = `${view} ${phase} @${sz.w}x${sz.h}, ${st.name}`;
      if (st.when && !(await st.when(page))) { console.log(`state    ${where.padEnd(30)} not on this Desk`); await ctx.close(); return; }
      try { await st.act(page); } catch (e) { fail(`state ${where}: couldn't open it (${String(e.message || e).split('\n')[0]})`); console.log(`state    ${where.padEnd(30)} couldn't open it`); await ctx.close(); return; }
      // A state can bring a font the page hadn't used yet (the notes drawer's handwriting): measured once it has
      // arrived, so nothing moves between the shots.
      await page.evaluate(() => document.fonts.ready); await frames(page);
      const runs = await contrast(page, st.root);
      const low = runs.filter(r => r.worst < MIN_RATIO).sort((a, b) => a.worst - b.worst);
      const worst = runs.reduce((m, r) => (r.worst < m.worst ? r : m), { worst: Infinity });
      // N7's states keep every run's worst in --json, so a state's own words (its panel, its heading) can be read apart from the page's.
      report.contrast.push({ where, runs: runs.length, worst: +worst.worst.toFixed(2), worstText: worst.text, worstWhere: worst.where, low: low.map(r => ({ text: r.text, where: r.where, ratio: +r.worst.toFixed(2), scrolledTo: r.at })), ...(st.n7 ? { each: runs.map(r => ({ text: r.text, where: r.where, ratio: +r.worst.toFixed(2) })) } : {}) });
      console.log(`state    ${where.padEnd(30)} ${runs.length} runs, worst ${worst.worst.toFixed(2)} "${worst.text}"${low.length ? `  ${low.length} UNDER ${MIN_RATIO}` : ''}`);
      if (!runs.length) fail(`state ${where}: no text measured in ${st.root}`);
      for (const r of low.slice(0, 8)) { console.log(`    ${r.worst.toFixed(2)}  "${r.text}"  ${r.where} (scrolled to ${r.at})`); fail(`contrast ${where}: ${r.worst.toFixed(2)} "${r.text}"`); }
      if (phase === PHASES[0]) {
        const t = await page.evaluate(MEASURE_TARGETS, [MIN_TARGET, st.root]);
        const small = t.filter(x => !x.ok);
        report.targets.push({ where, total: t.length, small, viaRow: t.filter(x => x.equivalent) });
        console.log(`targets  ${where.padEnd(30)} ${t.length} controls, ${small.length} where a ${MIN_TARGET}px finger doesn't fit${small.length ? ': ' + small.map(x => `${x.name} (${x.diameter})`).join(', ') : ''}`);
        for (const x of small) fail(`target ${where}: "${x.name}" fits a ${x.diameter}px circle`);
      }
      // N7's states with a mouse: every control hovered, as on the page itself.
      if (st.n7 && HOVER && !isTouch(sz)) await hoverControls(page, where);
      await ctx.close();
    });
    // Classic scrollbars (Windows, or macOS set to always show them): 15px less window than 100vw. Headless
    // Chrome hides scrollbars unless told not to, so this pass has a browser of its own.
    const withBars = PASSES.has('scrollbars') ? await chromium.launch({ channel: 'chrome', ignoreDefaultArgs: ['--hide-scrollbars'] }) : null;
    if (withBars) for (const sz of SCROLLBAR_SIZES) for (const view of VIEWS) await limit(`scrollbars ${view} @${sz.w}x${sz.h}`, 60e3, async () => {
      const ctx = await contextFor(withBars, sz, false);
      await ctx.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = 'html{overflow-y:scroll}::-webkit-scrollbar{width:15px;height:15px;background:#ddd}::-webkit-scrollbar-thumb{background:#888}'; document.head.appendChild(st); }); });
      const page = await openView(ctx, view, 'morning');
      const { cw, out } = await page.evaluate(CHECK_OVERFLOW);
      report.scrollbars.push({ where: `${view} @${sz.w}x${sz.h}`, window: cw, out });
      console.log(`scrollbr ${`${view} @${sz.w}x${sz.h}`.padEnd(30)} window ${cw}px: ${out.length ? out.join('; ') : 'nothing past its edge'}`);
      if (cw >= sz.w) fail(`scrollbars ${view} @${sz.w}x${sz.h}: no scrollbar showed, so this pass proved nothing`);
      for (const o of out) fail(`scrollbars ${view} @${sz.w}x${sz.h}: ${o}`);
      await ctx.close();
    });
    if (withBars) await withBars.close();
  } finally {
    await browser.close();
  }
  if (JSON_OUT) await writeFile(path.resolve(JSON_OUT), JSON.stringify(report, null, 2));
  console.log(failures.length ? `\n${failures.length} problem(s).` : '\nAll checks pass.');
  process.exit(failures.length ? 1 : 0);
}
run().catch(e => { console.error(`audit failed: ${e.stack || e}`); process.exit(2); });
