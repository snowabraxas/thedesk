#!/usr/bin/env node
// node scripts/audit.js <baseUrl> [--views=room,feed,news] [--sizes=1440x900,...] [--phases=morning,golden,night]
//                                  [--tags=320x700,...] [--step=60] [--hover] [--json=<file>]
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
//   tags       The room on a touch screen, where every tag shows: each tag's letters, hit-tested with the
//              hotspots live, must land on the tag's own button (not another hotspot, tag, badge, the TV's
//              mark, Wila, the HUD or Wila's card), inside the painting's clip and the screen. In each state
//              the TV can show on this Desk (as it loads, banner dismissed, all read), at each --tags size.
//   neighbours On the same screens (and at 1440): each object's own painted box, and Wila's orb, must
//              hit-test to that object everywhere: no other hotspot's hit area or tag takes its taps.
//   --hover    Contrast with each control hovered (widths over 760): the full screen is shot hovered and
//              each run's box cut out afterwards.
//
// Like scripts/screens.js: frozen clock (2026-11-27 10:00 Toronto; desk pages later in the day for golden
// and night), reduced motion, saves answered here (the Desk it looks at never changes). Use a test Desk
// (scripts/screens-home.js), never port 4321. Exits 1 if any check fails.
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import zlib from 'node:zlib';
import { chromium } from 'playwright-core';

const USAGE = 'Usage: node scripts/audit.js <baseUrl> [--views=room,feed,news] [--sizes=1440x900,...] [--phases=morning,golden,night] [--tags=320x700,...] [--step=60] [--hover] [--json=<file>]';
const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help') || !argv.length) { console.log(USAGE); process.exit(argv.length ? 0 : 2); }
const flag = (name, dflt) => { const f = argv.find(a => a.startsWith(`--${name}=`)); return f ? f.slice(name.length + 3) : dflt; };
const list = (name, dflt) => flag(name, dflt).split(',').filter(Boolean);
const size = s => { const [w, h] = s.split('x').map(Number); return { w, h: h || (w <= 760 ? 844 : 900) }; };
const base = new URL(argv.find(a => !a.startsWith('--')));
const VIEWS = list('views', 'room,feed,news');
const SIZES = list('sizes', '1440x900,1100x800,900x800,768x1024,390x844,430x740,390x700,375x667,360x740').map(size);
const PHASES = list('phases', 'morning,golden,night');
const TAG_SIZES = list('tags', '320x700,360x740,375x667,390x844,430x740,768x1024,820x1180,1024x768,844x390,932x430').map(size);
const STEP = Number(flag('step', '60'));
const HOVER = argv.includes('--hover');
const JSON_OUT = flag('json', '');
const NOW = new Date('2026-11-27T10:00:00-05:00');
const PHASE_HOURS = { morning: 0, golden: 6, night: 10.5 };
const MIN_RATIO = 4.5;
const MIN_TARGET = 44;
const isPhone = w => w <= 760;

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
async function keepDataUntouched(page) {
  const saved = new Map();
  await page.route(url => url.origin === base.origin && SAVE_PATH.test(url.pathname), route => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() === 'PUT') {
      try { const { _sync, ...state } = JSON.parse(route.request().postData() || '{}'); saved.set(pathname, JSON.stringify(state)); } catch { /* keep */ }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    }
    return saved.has(pathname) ? route.fulfill({ status: 200, contentType: 'application/json', body: saved.get(pathname) }) : route.continue();
  });
}
const contextFor = (browser, { w, h }, touch = isPhone(w)) => browser.newContext({
  viewport: { width: w, height: h }, deviceScaleFactor: 1, isMobile: touch, hasTouch: touch,
  reducedMotion: 'reduce', locale: 'en-CA', timezoneId: 'America/Toronto', colorScheme: 'dark',
});
const frames = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
async function openView(context, view, phase) {
  await context.clock.setFixedTime(new Date(NOW.getTime() + (view === 'room' ? 0 : PHASE_HOURS[phase]) * 3600e3));
  const page = await context.newPage();
  await keepDataUntouched(page);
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
    await page.locator(view === 'feed' ? '#list .art, #list .empty-state' : '#newsStories .nstory, #newsStories .empty-state').first().waitFor();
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
    const shows = b => {
      const x = b.x + b.w / 2, y = b.y + b.h / 2;
      const hit = document.elementFromPoint(x, y);
      return !hit || hit === el || el.contains(hit) || hit.contains(el);
    };
    const boxes = [...rects].map(r => clipped(el, r)).map(b => cutOff(el, b)).filter(b => b.w > 0.5 && b.h > 0.5 && shows(b));
    if (!boxes.length) return;
    const c = rgba(color);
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
    const box = new DOMRect(r.left + pad.l, r.top + Math.max(pad.t, (r.height - parseFloat(s.fontSize) * 1.3) / 2), Math.min(r.width - 2 * pad.l, 220), parseFloat(s.fontSize) * 1.25);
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
async function contrast(page) {
  const { height, inner } = await page.evaluate(() => ({ height: document.documentElement.scrollHeight, inner: innerHeight }));
  const stops = [];
  for (let y = 0; y < height - inner; y += STEP) stops.push(y);
  stops.push(Math.max(0, height - inner));
  const best = new Map();
  for (const y of stops) {
    await page.evaluate(top => window.scrollTo(0, top), y);
    await frames(page);
    const runs = await page.evaluate(COLLECT_TEXT, null);
    const { img, mask } = await shotPair(page);
    for (const run of runs) {
      let worst = Infinity;
      for (const b of run.boxes) {
        const g = worstOver(img, b, run.color, mask);
        worst = Math.min(worst, Number.isFinite(g) ? g : worstOver(img, b, run.color)); // letters not in the mask: the whole box
      }
      if (!Number.isFinite(worst)) continue;
      const prev = best.get(run.key);
      if (!prev || worst < prev.worst) best.set(run.key, { text: run.text, where: run.where, worst, at: y });
    }
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  return [...best.values()];
}

// The largest all-"this control" circle around each control. Every pixel around it is hit-tested and a
// distance transform finds the point farthest from anything else; the circle's diameter is twice that
// distance less the grid's own step (strict: a band exactly 44 px tall reads 43 on a 1 px grid). A control
// within a pixel of the line is measured again on a 0.5 px grid, which is exact to a quarter pixel.
const MEASURE_TARGETS = async (min) => {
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
  for (const el of document.querySelectorAll(sel)) {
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
    out.push({ name: name(el), box: `${Math.round(r.width)}x${Math.round(r.height)}`, diameter, ok: diameter >= min });
  }
  window.scrollTo(0, 0);
  return out;
};

// Room tags on a touch screen, with the hotspots live: whose button each letter lands on.
const CHECK_TAGS = () => {
  const out = [];
  const stage = document.querySelector('#stage').getBoundingClientRect();
  const owner = el => el && (el.closest('.hs')?.dataset.id || (el.closest('.wila') && 'Wila') || (el.closest('.hud') && 'the HUD') || (el.closest('.dialogue') && "Wila's card") || el.tagName.toLowerCase());
  for (const tag of document.querySelectorAll('#hotspots .hs .tag')) {
    const own = tag.closest('.hs').dataset.id;
    const range = document.createRange(); range.selectNodeContents(tag);
    const boxes = [...range.getClientRects()].filter(r => r.width > 0);
    const by = new Map(), under = new Map(); let off = 0, total = 0;
    for (const b of boxes) for (let y = b.top + 1; y < b.bottom - 1; y += 2) for (let x = b.left + 1; x < b.right - 1; x += 2) {
      total++;
      if (x < Math.max(0, stage.left) || y < Math.max(0, stage.top) || x >= Math.min(innerWidth, stage.right) || y >= Math.min(innerHeight, stage.bottom)) { off++; continue; }
      const who = owner(document.elementFromPoint(x, y));
      if (who === 'the HUD' || who === "Wila's card") under.set(who, (under.get(who) || 0) + 1);
      else if (who !== own) by.set(who, (by.get(who) || 0) + 1);
    }
    out.push({ id: own, text: tag.innerText.trim(), covered: [...by.entries()].map(([k, n]) => `${k} (${n})`), under: [...under.entries()].map(([k, n]) => `${k} (${n})`), off, total });
  }
  return out;
};
// Each object's painted box (and Wila's round orb) must hit-test to that object: no other hotspot's hit
// area or tag, and not Wila, takes its taps. (A rounded corner landing on the room behind is no one's.)
// What the HUD or Wila's card covers (the laptop layout lays them over the painting) is listed apart.
const CHECK_NEIGHBOURS = () => {
  const out = [];
  const owner = el => el && (el.closest('.hs')?.dataset.id || (el.closest('.wila') && 'Wila') || (el.closest('.hud') && 'the HUD') || (el.closest('.dialogue') && "Wila's card") || null);
  const items = [...document.querySelectorAll('#hotspots .hs')].map(el => ({ id: el.dataset.id, r: el.getBoundingClientRect(), round: false }));
  items.push({ id: 'Wila', r: document.querySelector('.wila').getBoundingClientRect(), round: true });
  for (const { id, r, round } of items) {
    const by = new Map(), over = new Map(); let total = 0;
    const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2, rad = Math.min(r.width, r.height) / 2;
    // 1.5 px in from the edge: two objects sharing an edge snap that column of pixels to the later one.
    for (let y = r.top + 1.5; y < r.bottom - 1.5; y += 2) for (let x = r.left + 1.5; x < r.right - 1.5; x += 2) {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      if (round && (x - cx) ** 2 + (y - cy) ** 2 > (rad - 1) ** 2) continue;
      total++;
      const who = owner(document.elementFromPoint(x, y));
      if (!who || who === id) continue;
      const map = who === 'the HUD' || who === "Wila's card" ? over : by;
      map.set(who, (map.get(who) || 0) + 1);
    }
    if (by.size || over.size) out.push({ id, total, taken: [...by.entries()].map(([k, n]) => `${k} ${Math.round(100 * n / total)}%`), under: [...over.entries()].map(([k, n]) => `${k} ${Math.round(100 * n / total)}%`) });
  }
  return out;
};

// ---------- run ----------
const failures = [];
const report = { contrast: [], targets: [], tags: [], neighbours: [], hover: [] };
const fail = (msg) => { failures.push(msg); };
async function run() {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const sz of SIZES) for (const view of VIEWS) for (const phase of PHASES) {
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
      if (phase === PHASES[0]) {
        const t = await page.evaluate(MEASURE_TARGETS, MIN_TARGET);
        const small = t.filter(x => !x.ok);
        report.targets.push({ where: `${view} @${sz.w}x${sz.h}`, total: t.length, small });
        console.log(`targets  ${`${view} @${sz.w}x${sz.h}`.padEnd(30)} ${t.length} controls, ${small.length} where a ${MIN_TARGET}px finger doesn't fit${small.length ? ': ' + small.map(x => `${x.name} (${x.diameter})`).join(', ') : ''}`);
        for (const x of small) fail(`target ${view} @${sz.w}x${sz.h}: "${x.name}" fits a ${x.diameter}px circle`);
      }
      if (HOVER && !isPhone(sz.w)) {
        const n = await page.evaluate(() => [...document.querySelectorAll('a[href], button, summary')].filter(el => { const r = el.getBoundingClientRect(); return r.width && r.height && el.textContent.trim() && getComputedStyle(el).visibility !== 'hidden' && !el.closest('details:not([open]) > :not(summary)'); }).map((el, i) => { el.dataset.auditHover = i; return i; }).length);
        for (let i = 0; i < n; i++) {
          const loc = page.locator(`[data-audit-hover="${i}"]`);
          try { await loc.scrollIntoViewIfNeeded({ timeout: 2000 }); await loc.hover({ timeout: 2000 }); } catch { continue; }
          await frames(page);
          const runs = (await page.evaluate(COLLECT_TEXT, `[data-audit-hover="${i}"]`)).filter(r => !r.where.includes('.sr'));
          if (!runs.length) continue;
          const { img, mask } = await shotPair(page);
          for (const r of runs) {
            let w = Infinity;
            for (const b of r.boxes) { const g = worstOver(img, b, r.color, mask); w = Math.min(w, Number.isFinite(g) ? g : worstOver(img, b, r.color)); }
            if (w < MIN_RATIO) { report.hover.push({ where, text: r.text, ratio: +w.toFixed(2) }); fail(`hover ${where}: ${w.toFixed(2)} "${r.text}"`); console.log(`hover    ${where.padEnd(30)} ${w.toFixed(2)} "${r.text}"`); }
          }
        }
        await page.mouse.move(0, 0);
      }
      await ctx.close();
    }

    // Room tags and neighbours on touch screens, in each state the TV can show; neighbours at 1440 too.
    if (VIEWS.includes('room')) {
      for (const sz of TAG_SIZES) {
        const ctx = await contextFor(browser, sz, true);
        const page = await openView(ctx, 'room', 'morning');
        const tvState = () => page.evaluate(() => { const b = document.querySelector('.hs.tv'); return b ? `${b.classList.contains('tv-on') ? 'unread' : 'quiet'}${b.classList.contains('tv-breaking') ? '+breaking' : ''}` : 'no TV'; });
        const check = async () => {
          await page.evaluate(() => window.scrollTo(0, 0)); await frames(page);
          const state = await tvState();
          const tagsAll = await page.evaluate(CHECK_TAGS);
          const tags = tagsAll.filter(t => t.covered.length || t.off);
          const tagsUnder = tagsAll.filter(t => t.under.length);
          const all = await page.evaluate(CHECK_NEIGHBOURS);
          const nb = all.filter(n => n.taken.length), under = all.filter(n => n.under.length);
          report.tags.push({ size: `${sz.w}x${sz.h}`, state, bad: tags, underOverlays: tagsUnder.map(t => t.id) });
          report.neighbours.push({ size: `${sz.w}x${sz.h}`, state, bad: nb, underOverlays: under });
          const at = `@${sz.w}x${sz.h} ${state}`;
          console.log(`tags     room ${at}`.padEnd(46) + (tags.length ? tags.map(t => `${t.id}${t.covered.length ? ` under ${t.covered.join('+')}` : ''}${t.off ? ` ${t.off}/${t.total} clipped` : ''}`).join('; ') : 'every letter lands on its own button, inside the painting') + (tagsUnder.length ? `   (under the HUD or Wila's card: ${tagsUnder.map(t => t.id).join(', ')})` : ''));
          console.log(`neighbrs room ${at}`.padEnd(46) + (nb.length ? nb.map(n => `${n.id}: ${n.taken.join(', ')}`).join('; ') : 'every painted box is its own') + (under.length ? `   (under the HUD or Wila's card: ${under.map(n => `${n.id} ${n.under.join('+')}`).join(', ')})` : ''));
          for (const t of tags) fail(`tags ${at}: ${t.id}${t.covered.length ? ` under ${t.covered.join('+')}` : ''}${t.off ? ' clipped' : ''}`);
          for (const n of nb) fail(`neighbours ${at}: ${n.id} taken by ${n.taken.join(', ')}`);
        };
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
      }
      const ctx = await contextFor(browser, { w: 1440, h: 900 }, false);
      const page = await openView(ctx, 'room', 'morning');
      const nb = (await page.evaluate(CHECK_NEIGHBOURS)).filter(n => n.taken.length);
      report.neighbours.push({ size: '1440x900', state: 'mouse', bad: nb });
      console.log(`neighbrs room @1440x900 (mouse)`.padEnd(46) + (nb.length ? nb.map(n => `${n.id}: ${n.taken.join(', ')}`).join('; ') : 'every painted box is its own'));
      for (const n of nb) fail(`neighbours @1440: ${n.id} taken by ${n.taken.join(', ')}`);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  if (JSON_OUT) await writeFile(path.resolve(JSON_OUT), JSON.stringify(report, null, 2));
  console.log(failures.length ? `\n${failures.length} problem(s).` : '\nAll checks pass.');
  process.exit(failures.length ? 1 : 0);
}
run().catch(e => { console.error(`audit failed: ${e.stack || e}`); process.exit(2); });
