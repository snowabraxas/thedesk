#!/usr/bin/env node
// node scripts/audit.js <baseUrl> [--views=room,feed,news] [--widths=1440,390] [--phases=morning,golden,night]
//                                  [--tags=360,375,390,430] [--hover] [--json=<file>]
//
// Design checks on The Desk, in a real browser, for N6 and the tester:
//   contrast  Every visible text run (text nodes, input values and placeholders, SVG labels) against the
//             real pixels behind its letters: all text is made transparent and the page shot, then shot
//             again with every letter in a marker colour; where the two differ (grown by a pixel) is where
//             the letters are. The text colour (with its alpha and its ancestors' opacity) is laid over
//             each of those pixels and the worst counts. ("box" in --json is the stricter worst over the
//             whole line box, gaps between letters included.) House rule: 4.5:1, no large-text exception.
//   targets   Every control (links, buttons, inputs, summaries, [tabindex]) by what a finger can hit:
//             points around it are hit-tested with elementFromPoint, and the largest circle that is all
//             "this control" is measured (so invisible hit areas count, and anything covering it doesn't).
//             House rule: a 44 px finger fits (a 44 x 44 button does; so does a round 52 px one).
//   tags      The room on a touch screen (every tag shows): no tag's text covered by another tag, a badge,
//             the TV's mark or Wila's orb, and none off the screen, at each --tags width.
//   --hover   Contrast again with each control hovered (laptop widths only).
//
// Like scripts/screens.js: frozen clock (2026-11-27 10:00 Toronto; desk pages shot later in the day for
// golden and night), reduced motion, saves answered here (the Desk it looks at never changes). Use a test
// Desk (scripts/screens-home.js), never port 4321. Exits 1 if any check fails.
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import zlib from 'node:zlib';
import { chromium } from 'playwright-core';

const USAGE = 'Usage: node scripts/audit.js <baseUrl> [--views=room,feed,news] [--widths=1440,390] [--phases=morning,golden,night] [--tags=360,375,390,430] [--hover] [--json=<file>]';
const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help') || !argv.length) { console.log(USAGE); process.exit(argv.length ? 0 : 2); }
const flag = (name, dflt) => { const f = argv.find(a => a.startsWith(`--${name}=`)); return f ? f.slice(name.length + 3) : dflt; };
const list = (name, dflt) => flag(name, dflt).split(',').filter(Boolean);
const base = new URL(argv.find(a => !a.startsWith('--')));
const VIEWS = list('views', 'room,feed,news');
const WIDTHS = list('widths', '1440,390').map(Number);
const PHASES = list('phases', 'morning,golden,night');
const TAG_WIDTHS = list('tags', '360,375,390,430').map(Number);
const HOVER = argv.includes('--hover');
const JSON_OUT = flag('json', '');
const NOW = new Date('2026-11-27T10:00:00-05:00');
const PHASE_HOURS = { morning: 0, golden: 6, night: 10.5 };
const MIN_RATIO = 4.5;
const MIN_TARGET = 44;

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
const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lum = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
// Worst contrast of a colour [r,g,b,a] laid over the pixels of the box (in CSS px; scale = device px per
// CSS px). With a mask (a Uint8Array over the image), only the masked pixels count: the letters and the
// pixel around them.
function worstOver(img, box, [r, g, b, a], scale, mask = null) {
  const x0 = Math.max(0, Math.floor(box.x * scale)), y0 = Math.max(0, Math.floor(box.y * scale));
  const x1 = Math.min(img.w, Math.ceil((box.x + box.w) * scale)), y1 = Math.min(img.h, Math.ceil((box.y + box.h) * scale));
  let worst = Infinity, at = null;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (mask && !mask[y * img.w + x]) continue;
    const o = (y * img.w + x) * 3, br = img.px[o], bg = img.px[o + 1], bb = img.px[o + 2];
    const tr = r * a + br * (1 - a), tg = g * a + bg * (1 - a), tb = b * a + bb * (1 - a);
    const L1 = lum(tr, tg, tb), L2 = lum(br, bg, bb);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    if (ratio < worst) { worst = ratio; at = [br, bg, bb]; }
  }
  return { worst, at };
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
const contextFor = (browser, w, extra = {}) => browser.newContext({
  viewport: { width: w, height: w < 761 ? 844 : 900 }, deviceScaleFactor: 1, isMobile: w < 761, hasTouch: w < 761,
  reducedMotion: 'reduce', locale: 'en-CA', timezoneId: 'America/Toronto', colorScheme: 'dark', ...extra,
});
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
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  return page;
}

// Every visible text run: its colour (with alpha times its ancestors' opacity) and its boxes (page px).
const COLLECT_TEXT = () => {
  const runs = [];
  const opacityOf = el => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
  const rgba = c => { const m = c.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m.length > 3 ? m[3] : 1]; };
  const hidden = el => {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden') return true;
      if (s.clip === 'rect(0px, 0px, 0px, 0px)' || (s.position === 'absolute' && e.offsetWidth <= 1 && e.offsetHeight <= 1)) return true;
      if (e.parentElement?.tagName === 'DETAILS' && !e.parentElement.open && e.tagName !== 'SUMMARY') return true; // a closed menu
    }
    return false;
  };
  // A box cut to what its overflow-clipping ancestors let show (an ellipsis, a scroller).
  const clipped = (el, r) => {
    let { left, top, right, bottom } = r;
    for (let e = el; e && e.nodeType === 1 && e !== document.body; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
        const c = e.getBoundingClientRect();
        if (s.overflowX !== 'visible') { left = Math.max(left, c.left); right = Math.min(right, c.right); }
        if (s.overflowY !== 'visible') { top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); }
      }
    }
    return { left, top, width: right - left, height: bottom - top };
  };
  const label = el => { const id = el.id ? `#${el.id}` : ''; const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''; return `${el.tagName.toLowerCase()}${id}${cls}`; };
  const push = (el, text, rects, color) => {
    const o = opacityOf(el);
    if (o < 0.05) return;
    const boxes = [...rects].map(r => clipped(el, r)).filter(r => r.width > 0.5 && r.height > 0.5).map(r => ({ x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }));
    if (!boxes.length) return;
    const c = rgba(color);
    runs.push({ where: `${label(el.parentElement || el)} > ${label(el)}`, text: text.slice(0, 48), color: [c[0], c[1], c[2], c[3] * o], boxes });
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !el || hidden(el) || el.closest('script,style,svg')) continue;
    const range = document.createRange(); range.selectNodeContents(n);
    push(el, n.textContent.trim(), range.getClientRects(), getComputedStyle(el).color);
  }
  for (const t of document.querySelectorAll('svg text')) {
    if (hidden(t) || !t.textContent.trim()) continue;
    push(t, t.textContent.trim(), [t.getBoundingClientRect()], getComputedStyle(t).fill);
  }
  for (const f of document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), textarea')) {
    if (hidden(f)) continue;
    const s = getComputedStyle(f), r = f.getBoundingClientRect();
    const pad = { l: parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth), t: parseFloat(s.paddingTop) + parseFloat(s.borderTopWidth) };
    const box = new DOMRect(r.left + pad.l, r.top + Math.max(pad.t, (r.height - parseFloat(s.fontSize) * 1.3) / 2), Math.min(r.width - 2 * pad.l, 220), parseFloat(s.fontSize) * 1.25);
    if (f.value) push(f, f.value, [box], s.color);
    else if (f.placeholder) { const ps = getComputedStyle(f, '::placeholder'); const c = rgba(ps.color); c[3] *= Number(ps.opacity || 1); push(f, `[placeholder] ${f.placeholder}`, [box], `rgba(${c.join(',')})`); }
  }
  return runs;
};
const HIDE_TEXT = `*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important;text-decoration-color:transparent!important}
::placeholder{color:transparent!important}svg text{fill:transparent!important}`;
// The same page with every letter in one marker colour: where it differs from the HIDE_TEXT shot is where
// the letters are. (SVG strokes, such as a label's halo, stay as they are in both.)
const MARK_TEXT = `*{color:#ff00ff!important;-webkit-text-fill-color:#ff00ff!important;text-shadow:none!important;caret-color:transparent!important;text-decoration-color:transparent!important}
::placeholder{color:#ff00ff!important;opacity:1!important}svg text{fill:#ff00ff!important}`;
// Pixels that change between the two shots, grown by one pixel: the letters and what touches them.
function glyphMask(a, b) {
  const n = a.w * a.h, raw = new Uint8Array(n), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const o = i * 3; if (Math.max(Math.abs(a.px[o] - b.px[o]), Math.abs(a.px[o + 1] - b.px[o + 1]), Math.abs(a.px[o + 2] - b.px[o + 2])) > 40) raw[i] = 1; }
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
    if (!raw[y * a.w + x]) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && xx >= 0 && yy < a.h && xx < a.w) out[yy * a.w + xx] = 1; }
  }
  return out;
}

// The whole page as one shot, decoded: the viewport is stretched to the page height (as screens.js does,
// so the fixed study sits behind every part of it), the runs are collected in that layout, all text is
// made transparent, and the page is shot.
async function contrast(page) {
  const vp = page.viewportSize();
  const height = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
  if (height > vp.height) await page.setViewportSize({ width: vp.width, height });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const runs = await page.evaluate(COLLECT_TEXT);
  const shot = async (css) => {
    const style = await page.addStyleTag({ content: css });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const img = readPng(await page.screenshot({ fullPage: true, animations: 'disabled' }));
    await style.evaluate(el => el.remove());
    return img;
  };
  const img = await shot(HIDE_TEXT);
  const marked = await shot(MARK_TEXT);
  await page.setViewportSize(vp);
  const mask = marked.w === img.w && marked.h === img.h ? glyphMask(img, marked) : null;
  return runs.map(run => {
    let worst = Infinity, at = null, box = Infinity;
    for (const b of run.boxes) {
      const g = worstOver(img, b, run.color, 1, mask);
      const all = worstOver(img, b, run.color, 1);
      if (all.worst < box) box = all.worst;
      const r = Number.isFinite(g.worst) ? g : all; // a run whose letters didn't show in the mask: the whole box
      if (r.worst < worst) ({ worst, at } = r);
    }
    return { ...run, worst, box, at };
  }).filter(r => Number.isFinite(r.worst));
}

// What a finger can hit: around each control, every 2 px is hit-tested, and the largest circle that is all
// "this control" is measured (a chamfer distance transform). A 44 px finger pad fits when its diameter is
// 44 or more: a 44 x 44 button passes, and so does a round 52 px one (which holds only a 37 px square).
const MEASURE_TARGETS = async (min) => {
  const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [tabindex]:not([tabindex="-1"])';
  const out = [];
  const visible = el => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.01) return false; } const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const name = el => (el.getAttribute('aria-label') || el.textContent || el.placeholder || el.id || el.className || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  for (const el of document.querySelectorAll(sel)) {
    if (!visible(el) || el.closest('[inert]') || el.closest('details:not([open]) > :not(summary)')) continue;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    await new Promise(r => requestAnimationFrame(r));
    const r = el.getBoundingClientRect();
    const step = 2, pad = 40;
    const x0 = Math.max(0, r.left - pad), y0 = Math.max(0, r.top - pad), x1 = Math.min(innerWidth - 1, r.right + pad), y1 = Math.min(innerHeight - 1, r.bottom + pad);
    const cols = Math.floor((x1 - x0) / step) + 1, rows = Math.floor((y1 - y0) / step) + 1;
    const INF = 1e9, d = new Float64Array(cols * rows);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const hit = document.elementFromPoint(x0 + i * step, y0 + j * step);
      const mine = !!hit && (hit === el || el.contains(hit) || (el.labels && [...el.labels].some(l => l.contains(hit))));
      d[j * cols + i] = mine ? INF : 0;
    }
    const a = step, b = step * Math.SQRT2;
    const at = (i, j) => (i < 0 || j < 0 || i >= cols || j >= rows ? 0 : d[j * cols + i]);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const k = j * cols + i; if (d[k]) d[k] = Math.min(d[k], at(i - 1, j) + a, at(i, j - 1) + a, at(i - 1, j - 1) + b, at(i + 1, j - 1) + b); }
    for (let j = rows - 1; j >= 0; j--) for (let i = cols - 1; i >= 0; i--) { const k = j * cols + i; if (d[k]) d[k] = Math.min(d[k], at(i + 1, j) + a, at(i, j + 1) + a, at(i + 1, j + 1) + b, at(i - 1, j + 1) + b); }
    let best = 0;
    for (const v of d) if (v > best) best = v;
    const diameter = Math.max(0, Math.round(2 * best - step));
    out.push({ name: name(el), tag: el.tagName.toLowerCase(), box: `${Math.round(r.width)}x${Math.round(r.height)}`, diameter, ok: diameter >= min - step });
  }
  window.scrollTo(0, 0);
  return out;
};

// Room tags on a touch screen: text covered by something painted, or off the screen.
const CHECK_TAGS = () => {
  const style = document.createElement('style');
  style.textContent = '#hotspots .hs{pointer-events:none!important}#hotspots .hs .tag,#hotspots .hs .badge,#hotspots .hs .bmark{pointer-events:auto!important}';
  document.head.append(style);
  const out = [];
  for (const tag of document.querySelectorAll('#hotspots .hs .tag')) {
    const range = document.createRange(); range.selectNodeContents(tag);
    const b = range.getBoundingClientRect();
    const by = new Set(); let off = 0, total = 0;
    for (let y = b.top + 2; y < b.bottom - 1; y += 2) for (let x = b.left + 1; x < b.right - 1; x += 2) {
      total++;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) { off++; continue; }
      const el = document.elementFromPoint(x, y);
      if (el && el !== tag && !tag.contains(el) && el.closest('.tag, .badge, .bmark, .wila')) by.add(el.closest('.hs')?.dataset.id || 'Wila');
    }
    out.push({ id: tag.parentElement.dataset.id, text: tag.innerText.trim(), covered: [...by], off, total });
  }
  style.remove();
  return out;
};

// ---------- run ----------
const failures = [];
const report = { contrast: [], targets: [], tags: [], hover: [] };
async function run() {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const w of WIDTHS) for (const view of VIEWS) for (const phase of PHASES) {
      const ctx = await contextFor(browser, w);
      const page = await openView(ctx, view, phase);
      const where = `${view} ${phase} @${w}`;
      const runs = await contrast(page);
      const low = runs.filter(r => r.worst < MIN_RATIO).sort((a, b) => a.worst - b.worst);
      const worst = runs.reduce((m, r) => (r.worst < m.worst ? r : m), { worst: Infinity });
      report.contrast.push({ where, runs: runs.length, worst: worst.worst, worstText: worst.text, worstWhere: worst.where, low: low.map(r => ({ text: r.text, where: r.where, ratio: +r.worst.toFixed(2) })) });
      console.log(`contrast ${where.padEnd(22)} ${String(runs.length).padStart(4)} runs, worst ${worst.worst.toFixed(2)} "${worst.text}" (${worst.where})${low.length ? `  ${low.length} UNDER ${MIN_RATIO}` : ''}`);
      for (const r of low.slice(0, 8)) { console.log(`    ${r.worst.toFixed(2)}  "${r.text}"  ${r.where}`); failures.push(`contrast ${where}: ${r.worst.toFixed(2)} "${r.text}"`); }
      if (phase === PHASES[0]) {
        const t = await page.evaluate(MEASURE_TARGETS, MIN_TARGET);
        const small = t.filter(x => !x.ok);
        report.targets.push({ where: `${view} @${w}`, total: t.length, small });
        console.log(`targets  ${`${view} @${w}`.padEnd(22)} ${t.length} controls, ${small.length} where a ${MIN_TARGET}px finger doesn't fit${small.length ? ': ' + small.map(x => `${x.name} (${x.diameter})`).join(', ') : ''}`);
        for (const x of small) failures.push(`target ${view} @${w}: "${x.name}" fits a ${x.diameter}px circle`);
      }
      if (HOVER && w > 760) {
        const items = await page.evaluate(() => [...document.querySelectorAll('a[href], button, summary')].filter(el => { const r = el.getBoundingClientRect(); return r.width && r.height && el.textContent.trim() && getComputedStyle(el).visibility !== 'hidden'; }).map((el, i) => { el.dataset.auditHover = i; return i; }));
        for (const i of items) {
          const loc = page.locator(`[data-audit-hover="${i}"]`);
          try { await loc.scrollIntoViewIfNeeded({ timeout: 2000 }); await loc.hover({ timeout: 2000 }); } catch { continue; }
          await page.evaluate(() => new Promise(r => requestAnimationFrame(r)));
          const runs = await page.evaluate((idx) => {
            const el = document.querySelector(`[data-audit-hover="${idx}"]`);
            const out = [];
            const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let n = w.nextNode(); n; n = w.nextNode()) {
              if (!n.textContent.trim()) continue;
              const p = n.parentElement, s = getComputedStyle(p);
              if (s.visibility === 'hidden' || s.display === 'none' || p.closest('.sr')) continue;
              const m = s.color.match(/[\d.]+/g).map(Number);
              const range = document.createRange(); range.selectNodeContents(n);
              let { left, top, right, bottom } = range.getBoundingClientRect();
              for (let e = p; e && e !== document.body; e = e.parentElement) { // what an ellipsis or a scroller lets show
                const cs = getComputedStyle(e); if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
                const c = e.getBoundingClientRect();
                if (cs.overflowX !== 'visible') { left = Math.max(left, c.left); right = Math.min(right, c.right); }
                if (cs.overflowY !== 'visible') { top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); }
              }
              const r = { left, top, width: right - left, height: bottom - top };
              if (r.width < 1 || r.height < 1) continue;
              out.push({ text: n.textContent.trim().slice(0, 40), color: [m[0], m[1], m[2], m.length > 3 ? m[3] : 1], box: { x: r.left, y: r.top, w: r.width, h: r.height } });
            }
            return out;
          }, i);
          if (!runs.length) continue;
          const style = await page.addStyleTag({ content: HIDE_TEXT });
          const clip = runs.reduce((a, r) => ({ x: Math.min(a.x, r.box.x), y: Math.min(a.y, r.box.y), r: Math.max(a.r, r.box.x + r.box.w), b: Math.max(a.b, r.box.y + r.box.h) }), { x: Infinity, y: Infinity, r: 0, b: 0 });
          const box = { x: Math.max(0, Math.floor(clip.x)), y: Math.max(0, Math.floor(clip.y)), width: Math.ceil(clip.r - clip.x) + 1, height: Math.ceil(clip.b - clip.y) + 1 };
          let img = null;
          try { img = readPng(await page.screenshot({ clip: box, animations: 'disabled' })); } catch { /* off screen */ }
          await style.evaluate(el => el.remove());
          if (!img) continue;
          for (const r of runs) {
            const res = worstOver(img, { x: r.box.x - box.x, y: r.box.y - box.y, w: r.box.w, h: r.box.h }, r.color, 1);
            if (res.worst < MIN_RATIO) { report.hover.push({ where, text: r.text, ratio: +res.worst.toFixed(2) }); failures.push(`hover ${where}: ${res.worst.toFixed(2)} "${r.text}"`); console.log(`hover    ${where.padEnd(22)} ${res.worst.toFixed(2)} "${r.text}"`); }
          }
        }
        await page.mouse.move(0, 0);
      }
      await ctx.close();
    }
    // Room tags in each state the TV can show on this Desk: as it loads, then with the banner dismissed
    // on the News page, then with the top stories read (each step through the TV and Back, as Snow would).
    if (VIEWS.includes('room')) for (const w of TAG_WIDTHS) {
      const ctx = await contextFor(browser, w, { isMobile: true, hasTouch: true, viewport: { width: w, height: 844 } });
      const page = await openView(ctx, 'room', 'morning');
      const tvState = () => page.evaluate(() => { const b = document.querySelector('.hs.tv'); return b ? `${b.classList.contains('tv-on') ? 'unread' : 'quiet'}${b.classList.contains('tv-breaking') ? '+breaking' : ''}` : 'no TV'; });
      const check = async () => {
        const state = await tvState();
        const tags = await page.evaluate(CHECK_TAGS);
        const bad = tags.filter(t => t.covered.length || t.off);
        report.tags.push({ width: w, state, bad });
        console.log(`tags     room @${w} ${state}`.padEnd(40) + (bad.length ? bad.map(t => `${t.id}${t.covered.length ? ` under ${t.covered.join('+')}` : ''}${t.off ? ` ${t.off}/${t.total} off screen` : ''}`).join('; ') : 'no tag text covered or off screen'));
        for (const t of bad) failures.push(`tags @${w} ${state}: ${t.id}${t.covered.length ? ` under ${t.covered.join('+')}` : ''}${t.off ? ' off screen' : ''}`);
      };
      const viaNews = async (act) => {
        await page.locator('#hotspots .hs.tv').click();
        await page.locator('#newsStories .nstory, #newsStories .empty-state').first().waitFor();
        await act();
        await page.locator('#newsRail .rb.back').click();
        await page.locator('#room').waitFor();
        await page.waitForFunction(() => !document.querySelector('#frame').classList.contains('zoom'));
        await page.evaluate(() => window.scrollTo(0, 0));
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
  } finally {
    await browser.close();
  }
  if (JSON_OUT) await writeFile(path.resolve(JSON_OUT), JSON.stringify(report, null, 2));
  console.log(failures.length ? `\n${failures.length} problem(s).` : '\nAll checks pass.');
  process.exit(failures.length ? 1 : 0);
}
run().catch(e => { console.error(`audit failed: ${e.stack || e}`); process.exit(2); });
