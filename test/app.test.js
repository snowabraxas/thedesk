// Static checks on app/ that need no browser. (The look itself is checked with scripts/screens.js.)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { APP_DIR, REPO_ROOT } from '../server/config.js';
import { boardWords } from '../app/desks/games/board-lib.js';

const read = (file) => fs.readFileSync(path.join(APP_DIR, file), 'utf8');
const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Every selector whose rule sets the given declaration (comments removed, media blocks included). */
function selectorsWith(css, declaration) {
  const found = new Set();
  for (const [, selectors, body] of stripCssComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (declaration.test(body)) selectors.split(',').forEach((s) => found.add(s.trim()));
  }
  return found;
}

/** The body of every rule for exactly this selector (media blocks included). */
function rulesFor(css, selector) {
  const out = [];
  for (const [, selectors, body] of stripCssComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selectors.split(',').some((s) => s.trim() === selector)) out.push(body);
  }
  return out;
}

/** The insides of every `@media <query>{...}` block, joined. */
function mediaAll(css, query) {
  let clean = stripCssComments(css), out = '';
  for (let block = mediaBlock(clean, query); block; block = mediaBlock(clean, query)) {
    out += block;
    clean = clean.replace(`@media ${query}{${block}}`, '');
  }
  return out;
}
/** The inside of the first `@media <query>{...}` block (nested braces counted), or ''. */
function mediaBlock(css, query) {
  const clean = stripCssComments(css);
  const start = clean.indexOf(`@media ${query}{`);
  if (start < 0) return '';
  let depth = 0;
  for (let i = clean.indexOf('{', start); i < clean.length; i++) {
    if (clean[i] === '{') depth++;
    else if (clean[i] === '}' && --depth === 0) return clean.slice(clean.indexOf('{', start) + 1, i);
  }
  return '';
}
const pxOf = (body, prop) => { const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*(-?[\\d.]+)px`)); return m ? Number(m[1]) : null; };

const VOID = new Set(['meta', 'link', 'img', 'input', 'br', 'hr', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);
/** The chain of ancestors (outermost first) of the element with this id in index.html, each as its simple selectors. */
function ancestorsOf(html, id) {
  const stack = [];
  const clean = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<!DOCTYPE[^>]*>/i, '');
  for (const [tag, close, name, attrs] of clean.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g).map((m) => [m[0], m[1], m[2].toLowerCase(), m[3]])) {
    if (close) {
      const i = stack.map((e) => e.name).lastIndexOf(name);
      if (i >= 0) stack.length = i;
      continue;
    }
    const idMatch = attrs.match(/\bid="([^"]+)"/);
    const classMatch = attrs.match(/\bclass="([^"]+)"/);
    const el = {
      name,
      selectors: [name, ...(idMatch ? [`#${idMatch[1]}`] : []), ...(classMatch ? classMatch[1].split(/\s+/).filter(Boolean).map((c) => `.${c}`) : [])],
    };
    if (idMatch && idMatch[1] === id) return stack.map((e) => e.selectors);
    if (!VOID.has(name) && !tag.endsWith('/>')) stack.push(el);
  }
  throw new Error(`#${id} is not in index.html`);
}

const hexes = (text) => [...text.matchAll(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g)].map((m) => {
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return { text: m[0], rgb: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) };
});
const rgbs = (text) => [...text.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g)].map((m) => ({ text: m[0], rgb: [m[1], m[2], m[3]].map(Number) }));
/** Amber or yellow: a hue between orange and yellow-green, clearly coloured, not near black. */
function isAmberOrYellow([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max === min) return false;
  const d = max - min;
  let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue = (hue * 60 + 360) % 360;
  return hue >= 30 && hue <= 70 && d / max > 0.35 && max > 80;
}

describe('app/style.css', () => {
  test('a very long word in agent or note text wraps instead of widening the page', () => {
    const wraps = selectorsWith(read('style.css'), /overflow-wrap\s*:\s*anywhere/);
    const needed = {
      'article title': '.art h3',
      'summary and why': '.art p',
      'meta line': '.art .meta',
      'tag chips': '.tagchip',
      'drawer title': '.drawer h3',
      'note text in the drawer': '.notes li p',
      'note text in My notes': '.notecard p',
      "Wila's line (holds a theme and a source from the feed)": '.mentor',
      'News headline': '.nstory h3',
      'News summary, why and skeptic': '.nstory p',
      'News shelf headline': '.nitemtitle',
      'News shelf summary, why and skeptic': '.nitem p',
      'News source names': '.nsrcs a',
      'News refused links, shown as text': '.nsrc-plain',
      'News region and kind tags': '.ntag',
      'News kind counts': '.nkinds li',
      'breaking headline': '.nbhead',
      "the News agent's note": '.nnote',
    };
    for (const [what, selector] of Object.entries(needed)) assert.ok(wraps.has(selector), `${what} (${selector})`);
  });

  test('the toast, drawer, scrim and phone bar stay pinned to the screen', () => {
    // An ancestor with transform, filter, backdrop-filter (every glass and frost panel has one),
    // perspective, will-change or contain becomes the containing block of a position:fixed child,
    // which would then sit somewhere on the page instead of on the screen.
    const html = read('index.html');
    const css = read('style.css');
    for (const id of ['toast', 'drawer', 'scrim']) {
      assert.deepEqual(ancestorsOf(html, id).map((s) => s[0]), ['html', 'body'], `#${id} sits directly in <body>`);
    }
    const traps = selectorsWith(css, /(^|;|\s)(transform|filter|backdrop-filter|-webkit-backdrop-filter|perspective|will-change|contain)\s*:/);
    const holdsTransform = selectorsWith(css, /animation\s*:[^;}]*\b(both|forwards)\b/);
    for (const id of ['toast', 'drawer', 'scrim', 'rail', 'newsRail']) {
      for (const selectors of ancestorsOf(html, id)) {
        for (const s of selectors) {
          assert.ok(!traps.has(s), `${s} (around #${id}) must not set transform, filter or backdrop-filter`);
          assert.ok(!holdsTransform.has(s), `${s} (around #${id}) must not hold an animation's end state`);
        }
      }
    }
  });

  test('the Lotus tokens are defined once, at the top, with the names and values from tokens.json', () => {
    const tokens = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/design/lotus/tokens.json'), 'utf8'));
    const root = stripCssComments(read('style.css')).match(/:root\s*\{([^}]*)\}/)[1];
    const defined = new Map([...root.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
    const norm = (v) => v.replace(/\s+/g, '').toLowerCase();
    const groups = [tokens.color.tokens, tokens.spacing.tokens, tokens.radius.tokens, tokens.shadow.tokens, tokens.blur.tokens];
    for (const t of groups.flat()) {
      assert.ok(defined.has(t.name), `--${t.name} is defined in :root`);
      assert.equal(norm(defined.get(t.name)), norm(t.value), `--${t.name}`);
    }
    for (const [name, family] of Object.entries(tokens.type.families)) {
      assert.equal(norm(defined.get(`font-${name}`) || ''), norm(family), `--font-${name}`);
    }
    const all = stripCssComments(read('style.css'));
    assert.equal([...all.matchAll(/:root\s*\{/g)].length, 1, 'one :root block');
  });

  test('no amber or yellow anywhere in the app', () => {
    for (const file of ['style.css', 'app.js', 'news.js', 'news-html.js', 'news-lib.js', 'tv-lib.js', 'index.html', 'favicon.svg', 'desks/games/page.css', 'desks/games/page.js', 'desks/games/page-html.js', 'desks/games/page-lib.js', 'desks/games/progress.css', 'desks/games/progress-html.js', 'desks/games/progress-lib.js']) {
      const text = read(file);
      for (const c of [...hexes(text), ...rgbs(text)]) assert.ok(!isAmberOrYellow(c.rgb), `${file}: ${c.text} is amber or yellow`);
    }
    const css = stripCssComments(read('style.css'));
    assert.doesNotMatch(css, /--amber|--wood|--leaf|--teal\b/, 'old palette tokens are gone');
    assert.doesNotMatch(css, /:\s*[^;{}]*\b(gold|yellow|orange|goldenrod|amber)\b/i, 'no named amber or yellow colours');
  });

  test("Caveat is only for Snow's own notes", () => {
    const hand = selectorsWith(read('style.css'), /font(-family)?\s*:[^;]*(var\(--font-hand\)|Caveat)/);
    assert.deepEqual([...hand].sort(), ['.notecard p', '.notes li p', '.pane textarea'].sort());
    for (const file of ['app.js', 'news.js', 'news-html.js']) assert.doesNotMatch(read(file), /Caveat|font-hand/, `no handwriting set from ${file}`);
  });

  test("the desk's one opening motion is under a second, and reduced motion turns every motion off", () => {
    const css = read('style.css');
    const caret = rulesFor(css, '.caret').join(';');
    const [, seconds] = caret.match(/animation\s*:\s*\w+\s+([\d.]+)s/) || [];
    assert.ok(Number(seconds) > 0 && Number(seconds) < 1, `caret blink takes ${seconds}s`);
    assert.doesNotMatch(caret, /infinite/, 'the cursor settles instead of blinking forever');
    assert.equal(rulesFor(css, '.feed').some((b) => /animation/.test(b)), false, 'the feed has no second opening motion');
    assert.match(stripCssComments(css), /@media \(prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{animation:none!important;transition:none!important/);
  });

  test("the News desk's one opening motion, the TV warm-up, is under a second and invisible at rest", () => {
    const css = read('style.css');
    const glow = rulesFor(css, '.backdrop[data-view=news]::after').join(';');
    const [, name, seconds] = glow.match(/animation\s*:\s*(\w+)\s+([\d.]+)s/) || [];
    assert.equal(name, 'tvwarm');
    assert.ok(Number(seconds) > 0 && Number(seconds) < 1, `the warm-up takes ${seconds}s`);
    assert.doesNotMatch(glow, /infinite/, 'it plays once per opening');
    assert.match(glow, /(^|;)\s*opacity\s*:\s*0\s*(;|$)/, 'without animation (reduced motion) the glow never shows');
    assert.match(glow, /pointer-events\s*:\s*none/);
    const frames = stripCssComments(css).match(/@keyframes tvwarm\{(.*?)\}\}/)[1];
    assert.match(frames, /100%\{opacity:0/, 'it ends invisible');
    assert.equal(rulesFor(css, '.news').some((b) => /animation/.test(b)), false, 'the News page has no second opening motion');
  });

  test("the TV in the room has one gentle ambient motion, its screen's slow hum, and it stays on without motion", () => {
    const css = read('style.css');
    const clean = stripCssComments(css);
    const tvAnimated = [...selectorsWith(css, /animation\s*:/)].filter((s) => s.includes('.tv'));
    assert.deepEqual(tvAnimated, ['.hs.tv.tv-on .screen'], 'only the glowing screen moves');
    const hum = rulesFor(css, '.hs.tv.tv-on .screen').join(';');
    const [, name, seconds] = hum.match(/animation\s*:\s*(\w+)\s+([\d.]+)s/) || [];
    assert.equal(name, 'tvhum');
    assert.ok(Number(seconds) >= 4, `a slow hum, not a blink (${seconds}s)`);
    assert.match(hum, /(^|;)\s*opacity\s*:\s*1\s*(;|$)/, 'with reduced motion (no animation) the screen simply stays on');
    const frames = clean.match(/@keyframes tvhum\{(.*?)\}\}/)[1];
    assert.doesNotMatch(frames, /transform|scale|translate/, 'the hum only dims and brightens');
    for (const [, opacity] of frames.matchAll(/opacity:([\d.]+)/g)) assert.ok(Number(opacity) >= 0.6, `never dims below 0.6 (${opacity})`);
    // The breaking mark is still: one pulse at most on the TV.
    assert.equal(rulesFor(css, '.hs.tv .bmark').some((b) => /animation/.test(b)), false);
    assert.equal(rulesFor(css, '.hs.tv.tv-breaking .bmark').some((b) => /animation/.test(b)), false);
    // Quiet at rest: no glow and no mark until the room says so.
    assert.match(rulesFor(css, '.hs.tv .screen').join(';'), /(^|;)opacity:0(;|$)/);
    assert.match(rulesFor(css, '.hs.tv .bmark').join(';'), /(^|;)opacity:0(;|$)/);
    assert.match(rulesFor(css, '.hs.tv.tv-breaking .bmark').join(';'), /(^|;)opacity:1(;|$)/);
  });

  test('the TV never takes taps from the room: its screen and mark let them through to the button', () => {
    const css = read('style.css');
    for (const s of ['.hs.tv .screen', '.hs.tv .bmark']) assert.match(rulesFor(css, s).join(';'), /pointer-events:none/, s);
  });

  test('no blend modes: even an invisible one changes how the frosted glass renders on a phone', () => {
    assert.deepEqual([...selectorsWith(read('style.css'), /mix-blend-mode/)], []);
  });

  test("on a touch screen, where every tag shows, the TV's tag and Language's grow away from each other", () => {
    // The TV and Language share an edge (71.5% + 9.5% = 81%). The TV's tag is pinned to its right edge
    // and grows left, Language's to its left edge and grows right, so they never meet whatever the words.
    // (scripts/screens.js checks every tag's text with elementFromPoint at 390 in each TV state.)
    const js = read('app.js');
    const at = (id) => js.match(new RegExp(`\\{ id: '${id}', name: '[^']+', l: ([\\d.]+), t: [\\d.]+, w: ([\\d.]+)`)).slice(1).map(Number);
    const [tvL, tvW] = at('news');
    const [langL] = at('lang');
    assert.equal(tvL + tvW, langL, 'the TV and Language share an edge');
    // N6: the placements for a small painting apply on a touch screen and under 980px with any pointer.
    const touch = mediaBlock(read('style.css'), '(hover:none),(max-width:979px)');
    assert.ok(touch, 'there is a placements block');
    const tvTag = rulesFor(touch, '.hs.tv .tag').join(';');
    assert.match(tvTag, /left:auto/);
    assert.ok(pxOf(tvTag, 'right') >= 0, 'pinned to the right edge');
    assert.match(tvTag, /transform:none/);
    const langTag = rulesFor(touch, '.hs[data-id=lang] .tag').join(';');
    assert.ok(pxOf(langTag, 'left') >= 0, 'pinned to the left edge');
    assert.doesNotMatch(langTag, /translate\(-50%/, 'not centred');
  });

  test('the TV shows its short label only on a touch screen, and its full label everywhere else', () => {
    const css = read('style.css');
    const touch = mediaBlock(css, '(hover:none)');
    const outside = stripCssComments(css).replace(touch, '');
    // N6: every room tag has both labels now (the TV's, and the short "Astrology", "Workout", "Books").
    assert.match(rulesFor(outside, '.hs .tag .tshort').join(';'), /display:none/);
    assert.equal(rulesFor(outside, '.hs .tag .tfull').length, 0, 'the full label shows by default');
    assert.match(rulesFor(touch, '.hs .tag .tfull').join(';'), /display:none/);
    assert.match(rulesFor(touch, '.hs .tag .tshort').join(';'), /display:inline/);
  });

  test("the mark and the TV's tag keep 6px apart, on a laptop and on a phone", () => {
    const css = read('style.css');
    const touch = mediaBlock(css, '(hover:none),(max-width:979px)');
    const outside = stripCssComments(css).replace(mediaBlock(css, '(hover:none)'), '').replace(touch, '');
    // Laptop: the tag shows 4px above the TV (hover or focus); the mark starts 2px below the TV's top.
    assert.match(rulesFor(outside, '.hs:hover .tag').join(';'), /transform:translate\(-50%,-4px\)/);
    const mark = rulesFor(outside, '.hs.tv .bmark').join(';');
    assert.match(mark, /translate:-50% 0/, 'centred sideways only, so `top` is its top edge');
    assert.ok(pxOf(mark, 'top') + 4 >= 6, `laptop gap ${pxOf(mark, 'top') + 4}px`);
    // Phone: the tag sits on the TV's top (transform none); the mark starts 6px below it, on the TV's
    // left corner: on the right, Workout Coach's tag overlaps the TV's edge at 390 (screens.js checks
    // the mark's ring touches no tag, badge or Wila's orb).
    const touchMark = rulesFor(touch, '.hs.tv .bmark').join(';');
    assert.ok(pxOf(touchMark, 'top') >= 6);
    const [, left] = touchMark.match(/left:(-?[\d.]+)%/) || [];
    assert.ok(Number(left) <= 0, `on the left corner (left ${left}%)`);
    // The mark is drawn after the tag, so the tag's soft shadow can't dim its icon.
    assert.match(read('app.js'), /<span class="tag[^`]*<\/span>\$\{o\.id === 'news' \? TV_MARK : o\.id === 'games' \? BOARD_MARK : ''\}<\/button>/);
  });

  test("the TV's light spill is measured in the room's size, so a phone's 37px TV doesn't light the next plant", () => {
    const screen = rulesFor(read('style.css'), '.hs.tv .screen').join(';');
    assert.match(screen, /--fu:min\(1vw,1\.777vh\)/, '1% of the painting, which is min(100vw, 177.7vh) wide');
    const shadow = screen.match(/box-shadow:([^;]+)/)[1];
    assert.doesNotMatch(shadow, /\d+px/, `no fixed pixels: ${shadow}`);
    assert.equal((shadow.match(/var\(--fu\)/g) || []).length, 6, 'blur and spread of all three layers');
  });

  test('News focus rings are outline only (a box-shadow ring paints a bar across wrapped lines)', () => {
    const css = read('style.css');
    const ring = rulesFor(css, '#news :focus-visible').join(';');
    assert.match(ring, /outline\s*:\s*3px solid/);
    assert.match(ring, /outline-offset\s*:\s*\dpx/);
    assert.match(ring, /box-shadow\s*:\s*none/);
    assert.match(rulesFor(css, '#news .frost :focus-visible').join(';'), /outline-color\s*:\s*var\(--midnight-green\)/, 'dark ring on frost');
    for (const s of selectorsWith(css, /box-shadow/)) assert.ok(!(s.startsWith('#news') && s.includes(':focus')) || s === '#news :focus-visible', `${s} sets a box-shadow ring`);
  });

  test('opening the page shows the study straight away: the backdrop only fades once it has settled', () => {
    const css = read('style.css');
    assert.equal(rulesFor(css, '.bd').some((b) => /transition/.test(b)), false, '.bd has no transition of its own');
    assert.ok(selectorsWith(css, /transition\s*:\s*opacity/).has('.backdrop.settled .bd'), 'the fade waits for .settled');
    assert.match(read('app.js'), /requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => \$\('#backdrop'\)\.classList\.add\('settled'\)\)\)/);
  });

  test('the toast only animates its fade and slide', () => {
    for (const body of rulesFor(read('style.css'), '.toast')) {
      const t = body.match(/transition\s*:\s*([^;}]*)/);
      if (t) assert.equal(t[1].split(',').map((x) => x.trim().split(/\s+/)[0]).sort().join(','), 'opacity,transform');
    }
  });

  test("Wila's orb is drawn from Lotus tokens only", () => {
    const orb = stripCssComments(read('style.css')).match(/--orb\s*:\s*([^;]+);/)[1];
    assert.doesNotMatch(orb, /#[0-9a-f]{3,6}\b/i, orb);
  });

  test("the note box prompt is app text (Inter); only what Snow types is in Caveat", () => {
    const ph = rulesFor(read('style.css'), '.pane textarea::placeholder').join(';');
    assert.match(ph, /var\(--font-sans\)/);
  });

  test("the top stories heading leaves room for its focus ring when the rail scrolls to it", () => {
    const m = rulesFor(read('style.css'), '#newsTopTitle').join(';').match(/scroll-margin-top\s*:\s*(\d+)px/);
    assert.ok(m && Number(m[1]) >= 16, 'scroll-margin-top of at least 16px (ring: 3px wide, 4px out)');
  });

  test("the TV's warm-up glow stays soft enough for 4.5:1 at night (reviewer's measured stops)", () => {
    const glow = rulesFor(read('style.css'), '.backdrop[data-view=news]::after').join(';');
    assert.match(glow, /rgba\(var\(--tv-glow\),\.3\),rgba\(var\(--tv-glow\),\.06\) 45%,rgba\(var\(--tv-glow\),0\) 80%/);
  });

  test("the section heading's shade is deep and wide enough for strict 4.5:1 while the glow peaks behind it", () => {
    // Measured on real pixels at 1440x900 and 1280x800, night and golden, glow frozen at 250, 300 and 360 ms (N4),
    // and again for the longer N7 headings ("Yesterday's top 3" over the banner at night: 4.77 at worst).
    const shade = rulesFor(read('style.css'), '.nh2::before').join(';');
    const [, a, b, hold] = shade.match(/radial-gradient\(closest-side,rgba\(10,51,35,(\.\d+)\),rgba\(10,51,35,(\.\d+)\) (\d+)%,rgba\(10,51,35,0\)\)/) || [];
    assert.ok(Number(a) >= 0.5 && Number(b) >= 0.42, `shade stops ${a} and ${b}`);
    assert.ok(Number(hold) >= 78, `the deep part reaches ${hold}% (the last letters of a long heading sit inside it)`);
    const [, , side] = shade.match(/inset\s*:\s*(-?\d+)px\s+(-?\d+)px/) || [];
    assert.ok(Number(side) <= -56, `it reaches ${-side}px past the words`);
  });

  test('buttons are at least 44px tall', () => {
    const css = read('style.css');
    const px = (body, prop) => { const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*(\\d+)px`)); return m ? Number(m[1]) : 0; };
    for (const s of ['.act', '.ab', '.addbtn', '.rb', '.shelf>button.s', '.shelf .mini', '.shelf.confirm button', '.x', '.toast button', '.notes li button', '.chip', '.notecard .on button', '.nbx', '#newsMoreBtn', '.nitembtn', '.nsrcs a', '.nbreaking a', '.dl', '.dlsoon .dl']) {
      const bodies = rulesFor(css, s);
      assert.ok(bodies.length, `${s} has a rule`);
      const tallest = Math.max(...bodies.map((b) => Math.max(px(b, 'min-height'), px(b, 'height'))));
      assert.ok(tallest >= 44, `${s} is ${tallest}px tall`);
    }
  });
});

describe('N6: polish at 390 px and contrast', () => {
  const css = () => read('style.css');
  const touch = () => mediaBlock(css(), '(hover:none)');
  const phoneTouch = () => mediaBlock(css(), '(hover:none) and (max-width:720px)');
  const phone = () => mediaAll(css(), '(max-width:720px)');
  // Where tags are placed for a phone-sized painting, with a finger or a mouse.
  const phonePlaced = () => mediaBlock(css(), '(max-width:720px)');

  test('room tags on a touch screen are part of their own button and sit above every hotspot', () => {
    assert.match(rulesFor(touch(), '.hs .tag').join(';'), /pointer-events:auto/, 'a tap on a label opens its own desk');
    // Above every hotspot, badge and mark, whatever the pointer (a hovered tag was under the TV's mark).
    const base = rulesFor(css(), '.hs .tag')[0];
    assert.ok(Number((base.match(/z-index:(\d+)/) || [])[1]) >= 1, 'above the hotspots, so no neighbour takes the tap');
  });

  test("a phone's short labels are the start of the full name, which screen readers still hear", () => {
    const js = read('app.js');
    const objects = [...js.matchAll(/\{ id: '(\w+)', name: '([^']+)'(?:, short: '([^']+)')?/g)].map(([, id, name, short]) => ({ id, name, short }));
    assert.equal(objects.length, 11);
    const shorts = objects.filter((o) => o.short);
    assert.deepEqual(shorts.map((o) => o.id).sort(), ['astro', 'workout']);
    // Whole words: what a voice-control user reads on the tag is the start of the name.
    for (const o of shorts) assert.ok(o.name.startsWith(`${o.short} `), `${o.short} is the first word of ${o.name}`);
    assert.match(js, /const short = isTv \? tv\.short : locked \? `\$\{o\.short \|\| o\.name\} · level \$\{o\.lock\}` : /);
  });

  test('under 1024px every hotspot has an invisible hit area of at least 48 x 48 around its object, and the room stacks', () => {
    const small = () => mediaBlock(css(), '(max-width:1023px)');
    const before = rulesFor(small(), '.hs::before').join(';');
    assert.match(before, /content:""/);
    for (const side of ['left', 'right', 'top', 'bottom']) assert.match(before, new RegExp(`${side}:min\\(0px,calc\\(50% - 24px\\)\\)`), side);
    // The TV and Language share an edge: the TV's box grows left, never up into the board's foot (43% of the
    // painting, 23.1% of the TV above it); the record player's grows only up to the board and down to the mat,
    // never right into the bookcase or left into the TV (data/room-art.json; the audit checks every pixel).
    assert.match(rulesFor(small(), '.hs.tv::before').join(';'), /left:min\(0px,calc\(100% - 48px\)\);right:0;top:max\(-23\.1%,/);
    assert.match(rulesFor(small(), '.hs[data-id=lang]::before').join(';'), /left:0;right:0;top:max\(-36\.4%,min\(0px,calc\(100% - 48px\)\)\);bottom:max\(-15\.2%,/);
    assert.equal(rulesFor(touch(), '.hs::before').length, 0, 'none from 1024px up, where the objects are big enough');
    const wila = rulesFor(small(), '.wila::before').join(';');
    // Under 1024px the HUD and Wila's card sit under the painting, never over an object.
    // The room stacks where the overlay HUD would wrap and hide objects (under 980 x 552), and only there.
    const stacked = stripCssComments(css()).match(/@media \(max-width:979px\),\(max-height:551px\)\{\s*\.room\{[^}]*\}[\s\S]*?\n\}/)[0];
    assert.match(stacked, /\.frame\{width:100%;/, 'never 100vw: a classic scrollbar made the stacked room wider than the window');
    // While the overlay painting is under 1100px wide, the HUD's spacing tightens so it keeps to one row.
    assert.match(css(), /@media \(min-width:980px\) and \(max-width:1099px\) and \(min-height:552px\),\(min-width:980px\) and \(min-height:552px\) and \(max-height:618px\)\{\s*\.frame \.hud\{gap:8px\}/);
    assert.match(read('app.js'), /if \(!d\.hidden && getComputedStyle\(d\)\.position === 'static'\) d\.scrollIntoView\(\{ block: 'nearest',/, "her orb brings her card into view in the stacked room");
    assert.match(rulesFor(stacked, '.hud,.dialogue').join(';') || stacked, /position:static/);
    // 46 px wide from the orb rightward, kept between Astrology's right edge (58% of the painting, -123.5% of
    // the orb) and the Scheduler's left one (72%, -188.2%), whatever the width: the box always holds the orb.
    assert.match(wila, /left:max\(-123\.5%,min\(0px,calc\(288\.2% - 46px\)\)\)/, "never past Astrology");
    assert.match(wila, /right:max\(-188\.2%,min\(0px,calc\(100% - 46px\)\)\)/, "never past the Scheduler");
    for (const w of [320, 360, 390, 430, 768, 900, 1023]) {
      const orb = 0.034 * w, left = Math.max(-1.235 * orb, Math.min(0, 2.882 * orb - 46)), right = Math.max(-1.882 * orb, Math.min(0, orb - 46));
      const box = orb - left - right;
      assert.ok(left <= 0 && right <= 0, `holds the orb at ${w}`);
      assert.ok(box >= Math.min(46, 0.14 * w) - 0.01, `${box.toFixed(1)} px wide at ${w}`);
    }
    // The brand gets its own row: with flex:1 (a zero basis) the chips squeezed it to one word a line at 768.
    assert.match(rulesFor(stacked, '.brand').join(';'), /flex:1 1 100%/);
    assert.ok(parseFloat(wila.match(/height:(\d+)px/)[1]) >= 44, "Wila's orb");
    // Astrology's box: 48 wide, up over the window, its right edge never past Wila's box's left one
    // (max(58%, 72% - 46px) of the painting, from the wheel's left at 52.5%, 5.5% wide).
    const astro = rulesFor(small(), '.hs[data-id=astro]::before').join(';');
    assert.match(astro, /left:calc\(min\(24px,max\(100%,354\.5% - 46px\)\) - 48px\);right:auto;width:48px/);
    for (const w of [320, 360, 375, 390, 430]) {
      const wheel = 0.055 * w, edge = Math.min(24, Math.max(wheel, 3.545 * wheel - 46));
      const wilaLeft = Math.max(0.58 * w, 0.72 * w - 46) - 0.525 * w;
      assert.ok(edge <= wilaLeft + 0.01, `clear of Wila's box at ${w}`);
    }
  });

  test("on a phone every desk is also a 44px+ row under Wila, doing what its object does", () => {
    const html = read('index.html');
    assert.match(html, /<nav class="desklist glass" id="deskList" aria-labelledby="deskListTitle">\s*<h2 id="deskListTitle">Desks in the room<\/h2>\s*<ul class="dlopen" id="deskOpen"><\/ul>/);
    assert.match(html, /<ul class="dlsoon" id="deskSoon"><\/ul>/);
    const outside = stripCssComments(css()).replace(phone(), '');
    assert.match(rulesFor(outside, '.desklist').join(';'), /display:none/, 'hidden on wider screens');
    assert.match(rulesFor(phone(), '.desklist').join(';'), /display:flex/);
    const js = read('app.js');
    // One handler for a hotspot and its row.
    assert.match(js, /\$\('#hotspots'\)\.addEventListener\('click', e => \{ const b = e\.target\.closest\('\.hs'\); if \(b\) pressObject\(b\.dataset\.id\); \}\);/);
    assert.match(js, /\$\('#deskList'\)\.addEventListener\('click', e => \{ const b = e\.target\.closest\('\.dl'\); if \(b\) pressObject\(b\.dataset\.id\); \}\);/);
    assert.match(js, /row\.setAttribute\('aria-label', state \? `\$\{o\.name\} · \$\{state\}` : o\.name\);/, "a row's name says what the object's tag says");
    assert.match(js, /buildHotspots\(\);\s*buildDeskList\(\);/);
  });

  test("each object's boxes follow its art: they cover it, and no box overlaps another object's boxes or art", () => {
    const js = read('app.js');
    const objects = new Function(`return ${js.match(/const OBJECTS = (\[[\s\S]*?\n\]);/)[1]}`)();
    const art = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/room-art.json'), 'utf8'));
    assert.equal(objects.length, 11);
    const rect = ([l, t, w, h], id) => ({ id, l, t, r: l + w, b: t + h });
    const boxes = objects.flatMap((o) => [[o.l, o.t, o.w, o.h], ...(o.more || [])].map((b) => rect(b, o.id)));
    const meets = (a, b, slack = 1e-9) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > slack && Math.min(a.b, b.b) - Math.max(a.t, b.t) > slack;
    for (const a of boxes) for (const b of boxes) if (a.id < b.id) assert.ok(!meets(a, b), `${a.id} and ${b.id} overlap`);
    for (const o of objects) {
      assert.ok(Array.isArray(art[o.id]), `${o.id} has its art measured`);
      const own = boxes.filter((b) => b.id === o.id);
      // Its art is covered (to 0.2% of the painting: the measure is by eye, a few pixels at 1672 wide).
      for (const a of art[o.id].map((r) => rect(r, o.id))) {
        for (let x = a.l + 0.2; x < a.r - 0.2; x += 0.25) for (let y = a.t + 0.2; y < a.b - 0.2; y += 0.25) {
          assert.ok(own.some((b) => x >= b.l && x <= b.r && y >= b.t && y <= b.b), `${o.id}'s art at ${x.toFixed(2)}%, ${y.toFixed(2)}% is outside its boxes`);
        }
      }
      // And none of its boxes reaches into another object's art.
      for (const [id, rs] of Object.entries(art)) if (id !== o.id && Array.isArray(rs)) for (const r of rs) for (const b of own) assert.ok(!meets(b, rect(r, id), 0.2), `${o.id}'s box reaches into ${id}'s art`);
    }
  });

  test("the laptop's badge opens the Product Feed (it is in front of the monitor), and the HUD and Wila's card sit above every tag", () => {
    assert.doesNotMatch(rulesFor(css(), '.hs .badge').join(';'), /pointer-events:none/, 'every pixel of the badge opens the Feed');
    const tagZ = Number(rulesFor(css(), '.hs .tag')[0].match(/z-index:(\d+)/)[1]);
    for (const s of ['.hud', '.dialogue']) {
      const z = Number((rulesFor(css(), s).join(';').match(/z-index:(\d+)/) || [])[1]);
      assert.ok(z > tagZ, `${s} z-index ${z} is above the tags' ${tagZ}`);
    }
    // From 1024px the HUD lies over the painting's top: the tags there show clear of it with any pointer
    // (a mouse or keyboard too, not only touch: the bookshelf's hover tag was under the Preview chip).
    const wide = mediaAll(css(), '(min-width:980px) and (min-height:552px)');
    // And laid over the painting the HUD is one row, always: the date line gives way, never the row.
    assert.match(rulesFor(wide, '.frame .hud').join(';'), /flex-wrap:nowrap/);
    assert.match(rulesFor(wide, '.hud .when').join(';'), /white-space:nowrap;overflow:hidden;text-overflow:ellipsis/);
    // Wila's card is wide enough for her longest line in two lines, so it stays below the typewriter.
    assert.match(rulesFor(css(), '.dialogue').join(';'), /width:min\(440px,max\(40%,430px\)\)/);
    assert.equal(mediaBlock(css(), '(hover:none) and (min-width:1024px)'), '', 'not a touch-only block');
    assert.match(rulesFor(wide, '.hs[data-id=opps] .tag').join(';'), /bottom:auto;top:100%/, 'Opportunities under its box');
    assert.ok(pxOf(rulesFor(wide, '.hs[data-id=sched] .tag').join(';'), 'bottom') >= 8, "the Scheduler's inside the foot of its board");
    assert.ok(pxOf(rulesFor(wide, '.hs[data-id=books] .tag').join(';'), 'top') >= 56, 'the bookshelf tag below the 44px chips');
    // And the laptop's sits under its count badge (24px tall, 6px above the box).
    assert.ok(pxOf(rulesFor(mediaBlock(css(), '(hover:none) and (min-width:721px),(min-width:721px) and (max-width:979px)'), '.hs[data-id=feed] .tag').join(';'), 'top') >= 18);
  });

  test('the bookshelf keeps its full name on a phone, as a spine label down the shelf', () => {
    assert.doesNotMatch(read('app.js'), /id: 'books', name: 'Bookstore', short:/);
    assert.match(rulesFor(phonePlaced(), '.hs[data-id=books] .tag').join(';'), /writing-mode:vertical-rl/);
  });

  test('a desk row says "All read" only when an edition loaded and every story is read', () => {
    const js = read('app.js');
    // The News edition or state that couldn't be fetched (no signals, or signals with no edition) is "Not ready
    // yet": since N7 the News row's words come from newsWords in tv-lib.js (tested there).
    assert.match(js, /const total = isFeed \? feed\.articles\.length : 0;/);
    assert.match(js, /total > 0 \? 'All read' : total < 0 \|\| \(isFeed && !total\) \? 'Not ready yet' : ''/);
    assert.match(js, /const state = o\.go \? \(isTv \? tv\.row : isBoard \? board\.row : fresh \|\| /);
    assert.match(js, /row\.classList\.toggle\('new', !!o\.go && \(isTv \? tv\.on \|\| tv\.breaking : isBoard \? board\.waiting : !!fresh\)\);/, 'coming-soon rows never flip; a stale or not-ready row is never bold');
  });

  test('the News row agrees with the News page (N7): a stale edition is "No new edition", never "3 new" or "All read"', () => {
    const js = read('app.js');
    // The TV's name (label) and its row both come from newsWords (tv-lib.js, tested there).
    assert.match(js, /isTv \? tv\.tag :/);
    assert.match(js, /isTv \? tv\.row :/);
    // The edition's own age decides it (news.js), a failed fetch or not, and the TV doesn't count a stale
    // edition's stories (tv-lib.js).
    assert.match(read('news.js'), /tvSignals\(news, todaysBreaking\(\), N, \{ stale: kept\.state === 'stale', ahead: editionAhead\(news, Date\.now\(\)\) \}\)/);
    // Drawn with each part whole (no-break spaces), read by its normal words.
    assert.match(js, /textContent = o\.go \? \(isTv \? tv\.rowShown : isBoard \? board\.rowShown : state\) :/);
    assert.match(js, /row\.setAttribute\('aria-label', state \? `\$\{o\.name\} · \$\{state\}` : o\.name\);/);
    assert.match(read('news.js'), /const keptEditionState = \(\) => pageState\(\{ news, fetchFailed: false, now: new Date\(\), answeredAt, seenReal: seenRealEdition\(N\) \}\);/);
    assert.match(read('tv-lib.js'), /const unread = s\.stale !== true && /);
  });

  test('the room keeps News\'s timed checks going while it is on screen, and redraws when one has asked (N7)', () => {
    const js = read('app.js');
    // Zooming into a desk counts as leaving the room: a check due then never redraws it mid-zoom.
    assert.match(js, /roomShown: \(\) => !\$\('#room'\)\.hidden && !\$\('#frame'\)\.classList\.contains\('zoom'\), onChecked: \(\) => \{ if \(!\$\('#room'\)\.hidden\) renderRoom\(\); \},/);
    assert.match(js, /\$\('#wilaLine'\)\.textContent = wilaLine\(p, unread, feed\.articles\.length > 0\);[\s\S]{0,200}news\.watch\(\);\n\}/, 'renderRoom ends by keeping the checks going');
    const nj = read('news.js');
    assert.match(nj, /const watching = \(\) => !\$\('#news'\)\.hidden \|\| roomShown\(\);/);
    assert.match(nj, /watch: \(\) => scheduleChecks\(\),/);
  });

  test('the desk list keeps the News name whole at 320: it never shrinks, the state wraps instead', () => {
    assert.ok(rulesFor(css(), '.dl.open .dlname').some((b) => /flex-shrink:0/.test(b)));
  });

  test('the desk list\'s state words wrap rather than clip (the News row can say "No new edition · breaking story")', () => {
    const bodies = [...rulesFor(css(), '.dl .dlstate'), ...rulesFor(css(), '.dl'), ...rulesFor(css(), '.dl.open')];
    assert.ok(bodies.length >= 3, 'the rules are there');
    for (const body of bodies) assert.doesNotMatch(body, /white-space:nowrap|text-overflow:ellipsis|overflow:hidden/);
  });

  test('shelf hovers darken (a white tint took beige text under 4.5:1 over the night lamp); edit buttons are 46px', () => {
    assert.match(rulesFor(css(), '.shelf>button.s:hover').join(';'), /background:var\(--midnight-green\)/);
    assert.match(rulesFor(css(), '.shelf .mini:hover').join(';'), /background:var\(--midnight-green\)/);
    assert.match(rulesFor(css(), '.shelf .mini').join(';'), /width:46px;height:46px/);
  });

  test("veils: the Product Feed's night boost only up to 1365px (1440 keeps its lamp light; deeper card glass from 1700px instead); the News desk's under 1200px", () => {
    // Outside every @media block: no night boost for the Product Feed.
    let top = stripCssComments(css());
    for (let i = top.indexOf('@media'); i >= 0; i = top.indexOf('@media')) {
      let depth = 0, j = top.indexOf('{', i);
      for (; j < top.length; j++) { if (top[j] === '{') depth++; else if (top[j] === '}' && --depth === 0) break; }
      top = top.slice(0, i) + top.slice(j + 1);
    }
    assert.equal(rulesFor(top, '.backdrop[data-view=feed][data-phase=night] .veil').length, 0, 'not at every width');
    assert.match(rulesFor(mediaBlock(css(), '(max-width:1365px)'), '.backdrop[data-view=feed][data-phase=night] .veil').join(';'), /var\(--veil-boost\)/);
    assert.match(rulesFor(mediaBlock(css(), '(min-width:1700px)'), '.backdrop[data-view=feed][data-phase=night] ~ #feed .glass').join(';'), /--glass-tint:rgba\(16,86,102,\.62\)/);
    // News: the same boost and night veil under 1440px ("Today's top 3" on the lamp-lit wall at night: 4.48 at
    // 1366x768), and its glance tiles a top shade; nothing of it at 1440, where News stays as Snow liked it.
    const narrow = mediaBlock(css(), '(max-width:1439px)');
    const reach = (q) => Number((q.match(/max-width:(\d+)px/) || [])[1]);
    assert.ok(reach('(max-width:1439px)') >= 1366, 'covers 1366x768 at night');
    assert.ok(reach('(max-width:1439px)') < 1440, 'never 1440');
    assert.match(rulesFor(narrow, '.backdrop[data-view=news][data-phase=night] .veil').join(';'), /var\(--veil-boost\)/);
    assert.match(rulesFor(narrow, '.backdrop[data-view=news]').join(';'), /--veil-boost:rgba\(16,86,102,\.5\)/);
    assert.match(rulesFor(narrow, '#news .nside .card').join(';'), /background-image:linear-gradient/);
    assert.equal(rulesFor(top, '.backdrop[data-view=news]').length, 0);
  });

  test('theme map labels are drawn after every node and spread apart, and the night halo never touches "you"', () => {
    const js = read('app.js');
    assert.match(js, /mapSvg\.innerHTML = g \+ '<g class="labels"><\/g>';\s*drawLabels\(T, nodes, \{ x: cx, y: cy, r: 24 \}, W, H\);/);
    // Which labels, what they say and where come from map-lib.js (test/map-lib.test.js), against every node
    // and the "you" ring; then what was drawn is checked and anything touching is left out.
    assert.match(js, /import \{ ellipsePoints, layoutLabels, maxLabels, roomFor \} from '\.\/map-lib\.js';/);
    // Round 5: nodes spaced along the ellipse, none touching its neighbour, each named on hover.
    assert.match(js, /const room = roomFor\(/);
    assert.match(js, /<title>\$\{esc\(tip\)\}<\/title>/);
    assert.match(js, /const circles = \[\.\.\.nodes, you\];/, 'labels keep off the nodes too');
    assert.match(js, /layoutLabels\(items, circles, W, H, \{ measure, h: bb\.height, oy: bb\.y \}\)/);
    assert.match(js, /worst\.t\.remove\(\)/);
    // The narrow side column's map is taller, so its labels have room above and below their nodes.
    assert.match(css(), /#mapCard\{container-type:inline-size\}\s*@container \(max-width:280px\)\{\.fig\{height:330px\}\}/);
    assert.match(css(), /\.backdrop\[data-phase=night\] ~ #feed \.map text:not\(\.you-label\)\{stroke:#1A4E4C\}/);
  });

  test("closing check: the phone's TV tag hangs under the TV, the record player has none, small objects get small corners", () => {
    const placed = phonePlaced();
    assert.match(rulesFor(placed, '.hs.tv .tag').join(';'), /top:calc\(100% - 4px\);bottom:auto/);
    assert.match(rulesFor(phoneTouch(), '.hs[data-id=lang] .tag').join(';'), /display:none/, 'only on touch, where every tag shows at once');
    assert.match(rulesFor(placed, '.hs[data-id=workout] .tag').join(';'), /left:auto;right:2px/, 'kept off the bookcase beside the mat');
    assert.match(rulesFor(css(), '.hs').join(';'), /border-radius:min\(14px,12%\)/);
    // The overlay frame is sized by its container, not 100vw (a classic scrollbar).
    assert.match(rulesFor(css(), '.frame').join(';'), /width:min\(100%,177\.7vh\)/);
    assert.match(css(), /html\{scroll-padding-block:12px\}/, "focus scrolled into view keeps its ring on screen");
    assert.match(rulesFor(css(), '.hs[data-id=books]:focus-visible').join(';'), /outline-offset:-5px/, "the bookshelf's ring inside the painting's edge");
    assert.match(rulesFor(css(), '.hs .hx').join(';'), /position:absolute/);
    assert.match(read('app.js'), /\(o\.more \|\| \[\]\)\.map\(m => extraBox\(o, m\)\)/);
    // Round 4: the notes drawer on a phone held sideways scrolls rather than squash the note box; the phone
    // bar's buttons shrink to fit a classic scrollbar; the on-air mark opens News; the record player's box
    // starts at its art.
    assert.match(rulesFor(css(), '.pane>*').join(';'), /flex-shrink:0/);
    assert.ok(pxOf(rulesFor(css(), '.pane textarea').join(';'), 'min-height') >= 88);
    assert.match(rulesFor(mediaBlock(css(), '(max-width:760px)'), '.rail .rb').join(';'), /flex:0 1 52px;min-width:44px/);
    assert.match(rulesFor(css(), '.hs.tv.tv-breaking .bmark').join(';'), /pointer-events:auto/);
    assert.match(read('app.js'), /\{ id: 'lang', name: 'Language', l: 81, t: 47\.8, w: 8\.5, h: 13\.2,/);
    // The toast's Undo is solid midnight (a light tint over the bright study was 4.38).
    assert.match(rulesFor(css(), '.toast button').join(';'), /background:var\(--midnight-green\)/);
  });

  test('focus rings are outline only, house-wide: no :focus rule paints a box-shadow', () => {
    const c = css();
    const ring = rulesFor(c, ':focus-visible').join(';');
    assert.match(ring, /outline:3px solid var\(--beige\)/);
    assert.match(ring, /outline-offset:\d+px/);
    assert.doesNotMatch(ring, /box-shadow:(?!none)/);
    for (const s of selectorsWith(c, /box-shadow\s*:(?!\s*none)/)) assert.ok(!s.includes(':focus'), `${s} paints a box-shadow ring`);
    assert.match(rulesFor(c, '.frost :focus-visible').join(';'), /outline-color:var\(--midnight-green\)/, 'dark ring on frost');
    // On the painting, a beige ring with a midnight band outside it (a pseudo-element, not a shadow).
    assert.match(rulesFor(c, '.hs:focus-visible::after').join(';'), /border:2px solid var\(--midnight-green\)/);
    assert.match(rulesFor(c, '.hud :focus-visible').join(';'), /outline-offset:-\d+px/, 'inside the chips');
  });

  test('article title links are the whole heading, with 10px more to hit above and below and no shift', () => {
    const a = rulesFor(css(), '.art h3 a').join(';');
    assert.match(a, /display:block/);
    assert.match(a, /padding:10px 8px/, 'more to hit above and below, and room for the ring at the sides');
    assert.match(a, /margin:-10px -8px/);
  });

  test('theme map labels have a midnight halo, and "you" sits inside its own circle', () => {
    const t = rulesFor(css(), '.map text').join(';');
    assert.match(t, /paint-order:stroke/);
    assert.match(t, /stroke:var\(--midnight-green\)/);
    assert.match(read('app.js'), /<text class="you-label" x="\$\{f1\(cx\)\}" y="\$\{f1\(cy \+ 4\)\}" text-anchor="middle">you<\/text>/);
    assert.match(rulesFor(css(), '.map text.you-label').join(';'), /fill:var\(--dark-green\)/, 'dark green on the rosy circle');
  });

  test("the folder field never shrinks below its placeholder: it wraps in the shelf column", () => {
    assert.match(rulesFor(css(), '.newfolder .row').join(';'), /flex-wrap:wrap/);
    const basis = Number((rulesFor(css(), '.newfolder input').join(';').match(/flex:1 1 (\d+)px/) || [])[1]);
    assert.ok(basis >= 160, `flex-basis ${basis}px`);
  });

  test("hovers keep text at 4.5:1: the banner link lightens, the shelf pill darkens", () => {
    assert.match(rulesFor(css(), '.nbreaking a:hover').join(';'), /background:rgba\(252,251,243,\.\d+\)/);
    assert.match(rulesFor(css(), '#newsMoreBtn:hover .nmorelabel').join(';'), /background:var\(--midnight-green\)/);
  });

  test("the Product Feed's corner gets the deeper veil at every width, and its tiles (not News's) a shade under their headings", () => {
    assert.match(rulesFor(css(), '.backdrop[data-view=feed]').join(';'), /--veil-boost:rgba\(16,86,102,\.5\)/);
    assert.match(rulesFor(css(), '#feed .card').join(';'), /background-image:linear-gradient/);
    assert.equal(rulesFor(css(), '.card').some((b) => /background-image/.test(b)), false, "News's glance tiles (also .card) stay as N4 made them");
  });
});

describe('app/index.html', () => {
  test('the notes drawer is a modal dialog', () => {
    assert.match(read('index.html'), /<aside class="drawer frost" id="drawer" hidden role="dialog" aria-modal="true" aria-label="Article notes">/);
  });

  test('the News desk is its own hidden section, with its h1, a way back to the room, and a closed shelf', () => {
    const html = read('index.html');
    assert.match(html, /<section id="news" class="view news" hidden aria-labelledby="newsTitle">/);
    assert.match(html, /<h1 id="newsTitle">/);
    assert.match(html, /<nav class="rail glass" id="newsRail" aria-label="News sections">\s*<a class="rb back" href="#" aria-label="Back to the room"/);
    assert.match(html, /<button type="button" id="newsMoreBtn" aria-expanded="false" aria-controls="newsMoreList">/);
    assert.match(html, /<ul class="nmore" id="newsMoreList" hidden><\/ul>/);
    assert.match(html, /<h2 id="newsLensesTitle">Lenses arrive in Phase 2<\/h2>/);
    // Lenses on the rail is a promise, not a control: an image with a name, never a link or button.
    assert.match(html, /<span class="rb soon" role="img" aria-label="Lenses, coming in Phase 2"/);
  });

  test('the News page has one h1, then h2 for each section (h3 is for headlines, drawn from the edition)', () => {
    const news = read('index.html').match(/<section id="news"[\s\S]*?\n<\/section>/)[0];
    assert.equal((news.match(/<h1\b/g) || []).length, 1);
    assert.equal((news.match(/<h3\b/g) || []).length, 0);
    assert.deepEqual([...news.matchAll(/<h2\b[^>]*id="(\w+)"/g)].map((m) => m[1]), ['newsTopTitle', 'newsMoreTitle', 'newsGlanceTitle', 'newsRegionsTitle', 'newsKindsTitle', 'newsLensesTitle']);
  });
});

describe('app/app.js', () => {
  test('pressing Enter to finish a rename does not press the rename button again', () => {
    // finishRename moves focus to the pencil during the key press; the default action must be cancelled.
    assert.match(read('app.js'), /if \(e\.key === 'Enter'\) \{ e\.preventDefault\(\); finishRename\(inp, true\); \}/);
  });

  test('while the drawer is open, focus stays inside it and the page behind is inert', () => {
    const js = read('app.js');
    assert.match(js, /function setBehindDrawer\(off\) \{ \$\('#feed'\)\.inert = off; \$\('#room'\)\.inert = off; \}/);
    assert.match(js, /setBehindDrawer\(true\);[\s\S]*renderNotes\(\);[\s\S]*\$\('#noteText'\)\.focus/);
    assert.match(js, /\$\('#drawer'\)\.hidden = true; \$\('#scrim'\)\.hidden = true; setBehindDrawer\(false\); renderFeed\(\);/);
    assert.match(js, /if \(e\.key !== 'Tab' \|\| \$\('#drawer'\)\.hidden\) return;/);
  });

  test('XP and badge toasts say "not saved" while saving is paused', () => {
    assert.match(read('app.js'), /toast\(awardText\(\{[^}]*saved: store\.canSave \}\)\)/);
  });

  test("Wila's line on the feed is set as plain text", () => {
    assert.match(read('app.js'), /\$\('#mentorLine'\)\.textContent = mentorLine\(feed, S\);/);
  });

  test('the TV opens the News desk with the same zoom as the laptop, and #news is routed like #feed', () => {
    const js = read('app.js');
    assert.match(js, /\{ id: 'news', name: 'News', [^}]*go: 'news' \}/);
    assert.match(js, /\{ id: 'feed', name: 'Product Feed', [^}]*go: 'feed' \}/);
    assert.match(js, /if \(o\.go\) return openDesk\(o\.go\);/);
    assert.match(js, /function openDesk\(desk\) \{ \$\('#frame'\)\.dataset\.zoom = desk; \$\('#frame'\)\.classList\.add\('zoom'\); setTimeout\(\(\) => \{ location\.hash = desk; \}, 750\); \}/);
    assert.match(js, /const DESK_VIEWS = \{ '#feed': 'feed', '#news': 'news', '#games': 'games' \};/);
    assert.match(js, /\$\('#feed'\)\.hidden = view !== 'feed'; \$\('#news'\)\.hidden = view !== 'news'; \$\('#room'\)\.hidden = view !== 'room'; \$\('#games'\)\.hidden = view !== 'games';/);
    assert.ok(selectorsWith(read('style.css'), /transform-origin/).has('.frame[data-zoom=news] .stage'), 'the zoom goes into the TV');
  });

  test('the TV shows the News state: glow, mark and a tag that is also its name', () => {
    const js = read('app.js');
    assert.match(js, /import \{ createRefresher, newsWords, readSignals \} from '\.\/tv-lib\.js';/);
    // newsWords is tvLook's glow, mark and short tag, plus the name and row that say the page's state (N7).
    assert.match(js, /const signals = readSignals\(news\.signals\);\s*const tv = newsWords\(signals\);/);
    assert.match(js, /b\.classList\.toggle\('tv-on', isTv && tv\.on\);/);
    assert.match(js, /b\.classList\.toggle\('tv-breaking', isTv && tv\.breaking\);/);
    // The laptop's "new" glow breathes; the TV has its own, so it never gets a second pulse.
    assert.match(js, /b\.classList\.toggle\('new', isFeed && unread > 0\);/);
    // Colour never carries the meaning alone: the tag says it, and screen readers hear the same words.
    assert.match(js, /isTv \? tv\.tag :/);
    assert.match(js, /const short = isTv \? tv\.short : /);
    assert.match(js, /tag\.querySelector\('\.tfull'\)\.textContent = label;\s*tag\.querySelector\('\.tshort'\)\.textContent = short;\s*b\.setAttribute\('aria-label', label\);/);
    // The screen and the mark are pictures; the button's name says what they mean.
    assert.match(js, /const TV_SCREEN = '<span class="screen" aria-hidden="true"><\/span>';/);
    assert.match(js, /const TV_MARK = `<span class="bmark" aria-hidden="true">\$\{ICON\.onAir\}<\/span>`;/);
    assert.match(js, /const TAG_PARTS = '<span class="tfull"><\/span><span class="tshort"><\/span>';/);
    assert.match(js, /<button class="hs\$\{o\.id === 'news' \? ' tv' : o\.id === 'games' \? ' board' : ''\}"/);
  });

  test('the room learns the News state on load, on coming back from a desk, and when the tab comes back', () => {
    const js = read('app.js');
    assert.match(js, /Promise\.all\(\[loadState\(\), loadFeed\(\), news\.load\(\), games\.load\(\)\]\)\.then\(\(\) => \{ ready = true; renderAll\(\); \}\);/);
    // Back in the room: drawn at once from what is in memory, then a fresh catch-up round.
    // (N7: News's timed checks start again once the zoom has gone.)
    assert.match(js, /else \{ requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => \{ \$\('#frame'\)\.classList\.remove\('zoom'\); news\.watch\(\); \}\)\); renderRoom\(\); if \(ready\) catchUp\(\{ force: true \}\); \}/);
    // The tab coming back goes through the same round (syncTab), and the room redraws once after it,
    // whether the round worked or failed (never an error in the room).
    assert.match(js, /const catchUp = createRefresher\(catchUpRound, drawCaughtUp\);/);
    assert.match(js, /function syncTab\(\) \{ if \(ready\) catchUp\(\); \}/);
    assert.match(js, /function drawCaughtUp\(feedChanged\) \{\s*if \(!\$\('#feed'\)\.hidden\) \{ if \(feedChanged && !busy\(\)\) keepFocus\(renderFeed\); \}\s*else if \(!\$\('#room'\)\.hidden\) renderRoom\(\);\s*\}/);
  });

  test('one tab-return path: one listener each for visibilitychange and focus, both through syncTab', () => {
    const js = read('app.js');
    assert.equal((js.match(/addEventListener\('visibilitychange'/g) || []).length, 1, 'one visibilitychange listener');
    assert.equal((js.match(/addEventListener\('focus'/g) || []).length, 1, 'one focus listener');
    assert.doesNotMatch(js, /refreshTv/, 'no separate room refresh');
    assert.doesNotMatch(js, /let syncing/, 'the in-flight guard is createRefresher, not a flag that drops the second event');
    // One round: Product Feed's state (unless busy), and News's state with (outside the feed) the
    // edition and breaking story, without reloading Product Feed's state a second time.
    assert.match(js, /const \[feedChanged, , gotFeed\] = await Promise\.all\(\[\s*busy\(\) \? false : reloadState\(\),\s*\$\('#feed'\)\.hidden \? news\.refresh\(\{ xp: false \}\) : news\.sync\(\),\s*feed\.articles\.length \? false : loadFeed\(\),\s*\$\('#games'\)\.hidden \? games\.sync\(\) : games\.refresh\(\),\s*\]\);/);
    // One refresh at a time inside news.js too (N7): a round's refresh joins one the News page's own
    // opening or its 5:30 timer already has out, with that run's options.
    assert.match(read('news.js'), /const refresh = singleFlight\(async \(\{ xp = true \} = \{\}\) => \{/);
  });

  test('overlapping fetches use only the newest answer: the edition, the breaking story and both states', () => {
    const nj = read('news.js');
    assert.match(nj, /import \{ GET_TIMEOUT, createStateClient, newestAnswer, timeoutSignal \} from '\.\/lib\.js';/);
    // The edition (N7 reads its header and keeps a real edition over the sample): numbered as it goes
    // out, and nothing is set unless take() says it is the newest answer.
    const load = nj.match(/async function loadEdition\(\) \{([\s\S]*?)\n {2}\}/)[1];
    assert.match(load, /^\s*const take = editionAnswers\.start\(\);/);
    assert.match(load, /if \(!take\(\)\) return;[^\n]*\n\s*answeredAt = Date\.now\(\);\s*fetchFailed = !answer;\s*if \(answer && keepEdition\(news, answer\) === answer\) \{\s*news = answer;/);
    assert.match(nj, /const take = breakingAnswers\.start\(\);[\s\S]*?if \(take\(\)\) breaking = /);
    const outside = nj.replace(load, '').replace(/if \(take\(\)\) breaking = /g, '');
    assert.doesNotMatch(outside, /^\s*(news|breaking|fetchFailed) = /m, 'no other place sets them after a fetch');
  });

  test('reading a News story pays through the same award() as the feed, once everything has loaded', () => {
    const js = read('app.js');
    assert.match(js, /const news = createNewsPage\(\{\s*award, toast, isReady: \(\) => ready, canAward: \(\) => store\.canSave, reloadXpState: reloadState,/);
    assert.match(js, /Promise\.all\(\[loadState\(\), loadFeed\(\), news\.load\(\), games\.load\(\)\]\)\.then\(\(\) => \{ ready = true; renderAll\(\); \}\);/);
    const nj = read('news.js');
    assert.match(nj, /const wasRead = Object\.hasOwn\(N\.read, key\);\s*const r = await readStory\(\(\) => N, key, \{ canPay, peek: \(\) => store\.peek\(\), also: reloadXpState \}\);(?:\s*\/\/[^\n]*)*\s*if \(r\.read !== wasRead\) store\[r\.read \? 'added' : 'removed'\]\('read', key\);\s*store\.save\(\);\s*if \(r\.award\) award\(READ_XP, 'story read'\);\s*else if \(r\.read && sample\) toast\('Sample story: marked read, no XP\.'\);/);
    assert.match(nj, /const canPay = !sample && store\.canSave && canAward\(\);/, 'no XP for the sample, or when a state cannot be saved');
    assert.match(nj, /url: STATE_URL,\s*normalize: normalizeNewsState,\s*empty: blankNewsState,\s*getState: \(\) => N,/);
    assert.doesNotMatch(nj, /merge:/, 'saves are merged on the server, not with a GET before each PUT');
    assert.match(nj, /const STATE_URL = '\/api\/news\/state';/);
  });

  test('a page opened while the server was down recovers on the next catch-up, and its TV stays quiet until then', () => {
    const js = read('app.js');
    const nj = read('news.js');
    // Both states go through catchUp (reload, or load again after a failed first load) ...
    assert.match(js, /await store\.catchUp\(\(fresh\) => \{ S = fresh; \}\);/);
    assert.match(nj, /const freshState = \(\) => store\.catchUp\(applyState\);/);
    assert.match(nj, /async function sync\(\) \{[\s\S]*?await freshState\(\);/);
    assert.doesNotMatch(nj, /store\.reload\(/, 'the News page never reloads without the load fallback');
    // ... an empty Product Feed edition is fetched again, and finding articles counts as a change ...
    assert.match(js, /feed\.articles\.length \? false : loadFeed\(\)/);
    assert.match(js, /return feedChanged \|\| gotFeed;/);
    assert.match(js, /return feed\.articles\.length > 0;\s*\}/);
    // ... and until Snow's News state has loaded (or when it couldn't), no story counts as unread: never
    // her read stories shown as new. Since N7 the room still knows whether an edition loaded and a known
    // breaking story, as the page shows them (tvSignalsWithoutState), so it says "News", not "Not ready yet".
    // (N7: and a breaking story counts only on its own Toronto day, as on the banner.)
    assert.match(nj, /if \(!store\.canSave\) return tvSignalsWithoutState\(news, todaysBreaking\(\)\);/);
    assert.match(nj, /const kept = keptEditionState\(\);\s*return tvSignals\(news, todaysBreaking\(\), N, \{ stale: kept\.state === 'stale', ahead: editionAhead\(news, Date\.now\(\)\) \}\);/);
  });

  test('every GET gives up after 10 s, so a stuck one cannot keep a catch-up round running', () => {
    assert.match(read('lib.js'), /export const GET_TIMEOUT = 10000;/);
    assert.match(read('lib.js'), /const r = await fetchFn\(url, \{ cache: 'no-store', signal: timeoutSignal\(timeout\) \}\);/);
    assert.match(read('news.js'), /const getResponse = async \(url\) => fetch\(url, \{ cache: 'no-store', signal: timeoutSignal\(GET_TIMEOUT\) \}\);/);
    assert.equal((read('news.js').match(/\bfetch\(/g) || []).length, 1, 'news.js fetches only through getResponse');
    assert.match(read('app.js'), /const r = await fetch\(FEED_URL, \{ cache: 'no-store', signal: timeoutSignal\(GET_TIMEOUT\) \}\);/);
    for (const file of ['app.js', 'news.js']) {
      assert.doesNotMatch(read(file), /fetch\([^)]*\{ cache: 'no-store' \}\)/, `${file}: no GET without a timeout`);
    }
  });

  test('a catch-up redraw never resets a folder rename or the feed behind the notes drawer', () => {
    const js = read('app.js');
    assert.match(js, /const busy = \(\) => editing !== null \|\| !\$\('#drawer'\)\.hidden;/);
    assert.match(js, /if \(feedChanged && !busy\(\)\) keepFocus\(renderFeed\);/, 'busy is checked again when drawing');
    // Skipping is enough: finishing a rename and closing the drawer both redraw the feed.
    assert.match(js, /function finishRename\(inp, keep\) \{[\s\S]*?editing = null; renderFeed\(\);/);
    assert.match(js, /function closeDrawer\(\) \{\s*\$\('#drawer'\)\.hidden = true; \$\('#scrim'\)\.hidden = true; setBehindDrawer\(false\); renderFeed\(\);/);
  });

  test('a reload skipped or dropped because of a change here gets one more round once both states are idle', () => {
    const js = read('app.js');
    assert.match(js, /if \(store\.missed \|\| news\.missed\(\) \|\| games\.missed\(\)\) retryWhenIdle\(\);/);
    // A fresh round (force): asked from inside the round that is finishing, a plain catchUp() would
    // only hand back that same round (see createRefresher's test: a call during a run shares it).
    assert.match(js, /function retryWhenIdle\(\) \{\s*if \(retryQueued\) return;\s*retryQueued = true;\s*Promise\.all\(\[store\.whenIdle\(\), news\.whenIdle\(\), games\.whenIdle\(\)\]\)\.then\(\(\) => \{ retryQueued = false; if \(ready\) catchUp\(\{ force: true \}\); \}\);\s*\}/);
    assert.match(read('news.js'), /missed: \(\) => store\.missed,\s*\/\*\*[^*]*\*\/\s*whenIdle: \(\) => store\.whenIdle\(\),/);
  });

  test('two tabs: opening #news reloads both states, applied only if nothing changed while the reload was out', () => {
    const nj = read('news.js');
    assert.match(nj, /await Promise\.all\(\[freshState\(\), xp \? reloadXpState\(\) : null, askServer\(\)\]\);/);
    assert.match(nj, /const askServer = singleFlight\(\(\) => Promise\.all\(\[loadEdition\(\), loadBreaking\(\)\]\)\);/);
    // freshState: reload, or load if the first load failed (store.catchUp hands the state to applyState either way).
    assert.match(nj, /const freshState = \(\) => store\.catchUp\(applyState\);/);
    assert.match(nj, /function applyState\(fresh\) \{\s*N = fresh;\s*\}/);
    assert.doesNotMatch(nj, /N = state\.state/, 'never replaced after the await, only inside reload');
    assert.match(read('app.js'), /async function reloadState\(\) \{\s*if \(!ready\) return false;\s*const before = JSON\.stringify\(S\);\s*await store\.catchUp\(\(fresh\) => \{ S = fresh; \}\);/);
  });

  test('leaving a tab sends what is waiting at once (hidden or blur), so the tab switched to reads it', () => {
    const js = read('app.js');
    assert.match(js, /function sendNow\(\) \{ if \(!ready\) return; store\.flush\(\); news\.flush\(\); games\.flush\(\); \}/);
    assert.match(js, /document\.addEventListener\('visibilitychange', \(\) => \{ if \(document\.visibilityState === 'visible'\) syncTab\(\); else sendNow\(\); \}\);/);
    assert.match(js, /window\.addEventListener\('blur', sendNow\);/);
    assert.match(read('news.js'), /flush: \(\) => store\.flush\(\),/);
  });

  test('a tab catches up before it can act: on becoming visible, on focus, and when the feed opens', () => {
    const js = read('app.js');
    assert.match(js, /window\.addEventListener\('focus', syncTab\);/);
    assert.match(js, /const \[feedChanged, , gotFeed\] = await Promise\.all\(\[\s*busy\(\) \? false : reloadState\(\),\s*\$\('#feed'\)\.hidden \? news\.refresh\(\{ xp: false \}\) : news\.sync\(\),\s*feed\.articles\.length \? false : loadFeed\(\),\s*\$\('#games'\)\.hidden \? games\.sync\(\) : games\.refresh\(\),\s*\]\);/);
    assert.match(js, /if \(ready\) \{ renderFeed\(\); reloadState\(\)\.then\(changed => \{ if \(changed && !\$\('#feed'\)\.hidden\) keepFocus\(renderFeed\); \}\); \}/);
  });

  test('the Product Feed pays once per article, across tabs too: XP is a counter the server adds up, and it checks the server before paying', () => {
    const js = read('app.js');
    assert.match(js, /const store = createStateClient\(\{\s*getState: \(\) => S,\s*counters: \['xp'\],/);
    assert.match(js, /const wasRead = !!own\(S\.read, id\);\s*const r = await readArticle\(\(\) => S, id, \{ canPay: store\.canSave, peek: \(\) => store\.peek\(\), also: reloadState \}\);\s*feedOps\.read\(store, id, r\.read, wasRead\);\s*if \(r\.award\) award\(10, 'article read'\); else save\(\);/);
    assert.doesNotMatch(js, /S\.read\[id\] = Date\.now\(\)/);
  });

  test('every change to notes, folders, saved items and reads goes through feedOps, which lists it for the server', () => {
    const js = read('app.js');
    assert.match(js, /feedOps\.deleteFolder\(S, store, t\.dataset\.delYes\)/);
    assert.match(js, /feedOps\.restoreFolder\(S, store, undo\)/);
    assert.match(js, /feedOps\.renameFolder\(S, store, id, v\)/);
    assert.match(js, /feedOps\.addFolder\(S, store, \{ id: uid\(\), name: v \}\)/);
    assert.match(js, /feedOps\.setSaved\(S, store, a, f, on\)/);
    assert.match(js, /feedOps\.addNote\(S, store, \{ id: uid\(\), a: openArticle/);
    assert.match(js, /feedOps\.deleteNote\(S, store, b\.dataset\.dn\)/);
    assert.match(js, /feedOps\.restoreNote\(S, store, gone\)/);
    // No direct change to these lists is left in app.js.
    assert.doesNotMatch(js, /S\.notes\.push|S\.folders\.push|S\.notes = S\.notes\.filter|S\.folders = S\.folders\.filter|S\.saved = |delete S\.saved/);
  });

  test('closing check: caps with a friendly toast, a 413 message, own-key lookups, and a catch-up before paying for a folder save', () => {
    const js = read('app.js');
    assert.match(js, /if \(!feedOps\.addFolder\(S, store, \{ id: uid\(\), name: v \}\)\) return toast\(`You've reached \$\{MAX_FOLDERS\} folders\. Delete one to make room\.`\);/);
    assert.match(js, /if \(!feedOps\.addNote\(S, store, \{ id: uid\(\), a: openArticle, [^\n]*\}\)\) return toast\(`You've reached \$\{MAX_NOTES\} notes\. Delete one to make room\.`\);/);
    assert.match(js, /onTooLarge: \(\) => toast\(/);
    assert.match(read('news.js'), /onTooLarge: \(\) => toast\(/);
    assert.doesNotMatch(js, /S\.read\[a\.id\]|S\.saved\[a\.id\]|S\.saved\[a\] \|\|/, 'agent ids are looked up with own()');
    assert.match(js, /if \(on && !\(own\(S\.saved, a\) \|\| \[\]\)\.length\) await reloadState\(\);\s*if \(on && !S\.folders\.some\(x => x\.id === f\)\) \{ renderFeed\(\); return toast\('That folder was deleted in another tab\.'\); \}/);
  });

  test('Undo of a note delete: focus to the note box with the drawer open, else back where it was, and the feed redrawn', () => {
    const js = read('app.js');
    assert.match(js, /toast\('Note deleted\.', 'Undo', \(\) => undoNoteDelete\(gone\)\);/);
    assert.match(js, /document\.addEventListener\('focusin', e => \{ if \(!\(e\.target\.closest && e\.target\.closest\('#toast'\)\)\) focusBeforeToast = e\.target; \}\);/);
    const fn = js.match(/function undoNoteDelete\(gone\) \{[\s\S]*?\n\}/)[0];
    assert.match(fn, /feedOps\.restoreNote\(S, store, gone\); save\(\);/);
    assert.match(fn, /if \(!\$\('#drawer'\)\.hidden\) \{ renderNotes\(\); \$\('#noteText'\)\.focus\(\{ preventScroll: true \}\); return; \}/);
    assert.match(fn, /renderFeed\(\);/, 'with the drawer closed, Notes (n) and My notes are drawn again');
    assert.doesNotMatch(fn, /#toast/, 'never back to the fading toast button');
  });

  test('Mark read clicks made while a pay check is out are queued, not dropped (both desks)', () => {
    assert.match(read('app.js'), /reads = reads\.then\(\(\) => readOne\(id\)\)\.catch\(\(\) => \{\}\);/);
    assert.match(read('news.js'), /reads = reads\.then\(\(\) => markRead\(ref\)\)\.catch\(\(\) => \{\}\);/);
    assert.match(read('news.js'), /if \(b\.dataset\.read\) queueRead\(b\.dataset\.read\);/);
    assert.doesNotMatch(read('app.js') + read('news.js'), /let paying|if \(paying\)/, 'no guard that drops clicks');
  });

  test('the "where it happened" hint hides when there are no stories', () => {
    assert.match(read('index.html'), /<p class="hint" id="newsRegionsHint">US and China weighted highest; others by relevance\.<\/p>/);
    assert.match(read('news.js'), /\$\('#newsRegionsHint'\)\.hidden = !view\.glance\.regions\.length;/);
  });

  test('news.js puts agent text in the page only through textContent or news-html.js', () => {
    const nj = read('news.js');
    for (const [, value] of nj.matchAll(/\.innerHTML = ([^;]+);/g)) {
      assert.match(value, /^(show \? breakingHtml\(breakingView\(b\)\) : ''|news \? topStoriesHtml\(view, \{ shelfOpen: N\.shelfOpen \}\) : ''|html|more\.map\(\(s, i\) => shelfItemHtml\(s, i, openItems\.has\(`m\$\{i\}`\)\)\)\.join\(''\)|g\.(numbers|regions|kinds))$/, value);
    }
    assert.doesNotMatch(nj, /insertAdjacentHTML|outerHTML|document\.write/);
    assert.equal((nj.match(/\bhtml = /g) || []).length, 1, 'the one html variable');
    assert.match(nj, /const html = statusHtml\(es\);/);
  });

  test('friendly states: news.js reads X-Desk-News-Source, and a failed or junk fetch keeps the edition and never shows the error', () => {
    const nj = read('news.js');
    const load = nj.match(/async function loadEdition\(\) \{([\s\S]*?)\n {2}\}/)[1];
    assert.match(load, /if \(!r\.ok\) throw/, 'an error status counts as failed');
    assert.match(load, /if \(!looksLikeEdition\(d\)\) throw/, 'junk counts as failed');
    assert.match(load, /from = newsSource\(r\.headers\.get\('X-Desk-News-Source'\)\);/);
    assert.match(load, /if \(!take\(\)\) return;/, 'an older answer is dropped (lib.js newestAnswer)');
    assert.match(load, /fetchFailed = !answer;/);
    assert.match(load, /if \(answer && keepEdition\(news, answer\) === answer\) \{\s*news = answer;\s*source = from;/, 'only a good answer replaces the edition, and never with the sample');
    const caught = load.match(/catch \{([\s\S]*?)\}/)[1];
    assert.doesNotMatch(caught, /news =|source =/, 'the edition that was showing stays');
    assert.doesNotMatch(nj, /\.message|String\(e\)|textContent = e\b/, 'no error text reaches the page');
    assert.match(nj, /const currentState = \(\) => pageState\(\{ news, fetchFailed, now: new Date\(\), answeredAt, seenReal: seenRealEdition\(N\) \}\);/);
    assert.doesNotMatch(nj, /\bshownState\b/, 'no unused state left behind');
    assert.match(nj, /\$\('#newsTopTitle'\)\.textContent = es\.label;/, 'the heading names the edition (Yesterday’s top 3, ...)');
    assert.match(nj, /\$\('#newsTop'\)\.hidden = !news;/, 'no empty heading when there is no edition at all');
    assert.match(nj, /\$\('#news'\)\.dataset\.state = es\.state;/);
    // Coming back to the tab goes through app.js's one catch-up round (N5): news.js listens for neither.
    assert.doesNotMatch(nj, /addEventListener\('(visibilitychange|focus)'/);
    assert.doesNotMatch(nj, /setInterval/, 'its only timer is the 5:30 to 6:30 and midnight check (setTimeout)');
  });

  test('friendly states: the status panel is a polite live region that is always in the page, after the capsule and before the banner', () => {
    const news = read('index.html').match(/<section id="news"[\s\S]*?\n<\/section>/)[0];
    assert.match(news, /<\/header>\s*<p class="nnote glass" id="newsNote" hidden><\/p>\s*<!--[\s\S]*?-->\s*<div class="nstatus" id="newsStatus" role="status" tabindex="-1"><\/div>\s*<section class="nbreaking"/);
    assert.doesNotMatch(news, /role="alert"|aria-live="assertive"/, 'calm, not an alert');
    assert.doesNotMatch(news, /<div class="nstatus"[^>]*hidden/, 'never hidden, so a change is heard');
    const css = read('style.css');
    assert.deepEqual(rulesFor(css, '.nstatus:empty'), ['position:absolute'], 'empty: out of the layout, still in the page');
    for (const s of selectorsWith(css, /display\s*:\s*none|visibility\s*:\s*hidden/)) assert.ok(!/(\.nstatus|#newsStatus)(:[\w-]+)?$/.test(s), `${s} hides the live region itself`);
    // Only the panel inside it waits, for a moment, the first time it shows (news.js).
    assert.deepEqual(rulesFor(css, '.nstatus.nhold .nstate'), ['visibility:hidden']);
    assert.ok(rulesFor(css, '.ab').some((b) => /min-height:44px/.test(b)), 'the shelf invitation is an .ab button, 44px');
    assert.equal(rulesFor(css, '.ab.nshelfgo').some((b) => /height/.test(b)), false, 'and keeps that height');
  });

  test('friendly states: frost panel text keeps 4.5:1 even over the darkest plate', () => {
    const css = stripCssComments(read('style.css'));
    const token = (name) => css.match(new RegExp(`--${name}:([^;]+);`))[1].trim();
    const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const [r, g, b, a] = token('frost-tint').match(/[\d.]+/g).map(Number);
    const lum = (rgb) => {
      const [R, G, B] = rgb.map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * R + 0.7152 * G + 0.0722 * B;
    };
    const ratio = (x, y) => { const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };
    const frostOnBlack = [r, g, b].map((c) => c * a); // the worst case: frost over pure black
    for (const ink of ['dark-green', 'ink-muted', 'midnight-green']) {
      const c = ratio(hex(token(ink)), frostOnBlack);
      assert.ok(c >= 4.5, `--${ink} on frost: ${c.toFixed(2)}`);
    }
    for (const s of ['.nstate p', '.ndesknote', '.nemptymore p', '.ab.nshelfgo']) {
      for (const body of rulesFor(css, s)) {
        const m = body.match(/(?:^|;)color:var\(--([\w-]+)\)/);
        if (m) assert.ok(['dark-green', 'ink-muted', 'midnight-green'].includes(m[1]), `${s} uses --${m[1]}`);
      }
    }
  });

  test('hover never lowers contrast: the banner link lightens (dark text), the shelf pill darkens (beige text)', () => {
    const css = stripCssComments(read('style.css'));
    const token = (name) => css.match(new RegExp(`--${name}:([^;]+);`))[1].trim();
    const rgba = (v) => v.match(/[\d.]+/g).map(Number);
    const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const over = ([r, g, b, a], under) => [r, g, b].map((c, i) => c * a + under[i] * (1 - a));
    const lum = (rgb) => {
      const [R, G, B] = rgb.map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * R + 0.7152 * G + 0.0722 * B;
    };
    const ratio = (x, y) => { const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };
    // The banner over black (the darkest the plate can be behind its .94 tint), with and without the hover tint.
    const banner = over(rgba(token('breaking-tint')), [0, 0, 0]);
    const hoverTint = rgba(rulesFor(css, '.nbreaking a:hover')[0].match(/background:(rgba\([^)]+\))/)[1]);
    const ink = hex(token('dark-green'));
    const atRest = ratio(ink, banner);
    const hovered = ratio(ink, over(hoverTint, banner));
    assert.ok(atRest >= 4.5, `banner link at rest: ${atRest.toFixed(2)}`);
    assert.ok(hovered >= atRest, `banner link on hover: ${hovered.toFixed(2)} (was 4.27 with the dark tint)`);
    // The shelf pill: beige on glass. Its hover is midnight (N6's solid midnight green, or a dark green tint),
    // so it can only add contrast to what was measured at rest: beige on solid midnight is 7.9:1.
    assert.match(rulesFor(css, '#newsMoreBtn:hover .nmorelabel').join(';'), /background:(var\(--midnight-green\)|rgba\(10,51,35,\.\d+\))/);
    assert.ok(ratio(hex(token('beige')), hex(token('midnight-green'))) >= 4.5, 'beige on midnight');
  });

  test('the rail says "Top stories" (it opens yesterday’s top stories too), and the status focus ring follows its corners', () => {
    const news = read('index.html').match(/<section id="news"[\s\S]*?\n<\/section>/)[0];
    assert.match(news, /<button class="rb" type="button" data-news-go="top" aria-current="true" aria-label="Top stories" title="Top stories">/);
    assert.doesNotMatch(news, /Today’s edition/);
    const css = read('style.css');
    assert.ok(rulesFor(css, '#news .nstatus:focus-visible').some((b) => /border-radius:24px/.test(b)), 'the panel’s 24px on a laptop');
    assert.ok(rulesFor(css, '#news .nstatus:focus-visible').some((b) => /border-radius:var\(--radius-md\)/.test(b)), 'and its phone radius');
  });

  test('the "Sample picks" label shows only when the server marks the feed as a sample', () => {
    assert.match(read('app.js'), /feed\.sample === true \? '<span>Sample picks from real articles<\/span>' : ''/);
  });
});

describe('the Games desk in the house (G-5)', () => {
  test('the Games desk is its own hidden section: its world, the quest path, the rail, the capsule, the play layer and the week card', () => {
    const html = read('index.html');
    assert.match(html, /<link rel="stylesheet" href="desks\/games\/games\.css">\s*<link rel="stylesheet" href="desks\/games\/page\.css">\s*<link rel="stylesheet" href="desks\/games\/progress\.css">/);
    assert.match(html, /<section id="games" class="view games" hidden aria-labelledby="gamesTitle" data-games-view="map">/);
    const games = html.match(/<section id="games"[\s\S]*?\n<\/section>/)[0];
    // Its own world: the three plates, lit by app.js's renderScene like the study's (class plate, data-phase).
    for (const [phase, file] of [['morning', 'games-day'], ['golden', 'games-golden'], ['night', 'games-night']]) {
      assert.match(games, new RegExp(`<img class="plate" data-phase="${phase}" src="assets/games/${file}\\.webp"`));
    }
    assert.match(games, /<div class="gworld">\s*<div class="gstage">/);
    assert.match(games, /<div id="gamesPath" aria-hidden="true"><\/div>\s*<nav class="gstops" id="gamesStops" aria-label="This week’s quest path"><\/nav>/);
    assert.match(games, /<nav class="rail glass" id="gamesRail" aria-label="Games sections">\s*<a class="rb back" href="#" aria-label="Back to the room"/);
    assert.match(games, /<button class="rb" type="button" data-games-go="today" aria-current="true" aria-label="Today’s game"/);
    // Your progress and Milestones open the progress page (G-6); Opponents is Phase 2: a promise, not a control.
    assert.match(games, /<button class="rb" type="button" data-games-go="progress" aria-label="Your progress: rank, skill levels, best times" title="Your progress">/);
    assert.match(games, /<button class="rb" type="button" data-games-go="milestones" aria-label="Milestones" title="Milestones">/);
    assert.match(games, /<span class="rb soon" role="img" aria-label="Opponents, coming in Phase 2"/);
    assert.equal((games.match(/class="rb soon"/g) || []).length, 1, 'only Opponents is still a promise');
    assert.match(games, /<h1 id="gamesTitle"><span class="sr">Games: <\/span><span id="gamesTitleText">Ready to play, Snow\?<\/span><\/h1>/);
    assert.match(games, /<button type="button" class="pill gtoggle" id="gamesToggle">Play<\/button>/);
    assert.match(games, /<div class="gplay" id="gamesPlay" hidden>/);
    assert.match(games, /<h2 id="gamesPlayTitle" class="sr" tabindex="-1">Today’s game<\/h2>\s*<div id="gamesSwitch"><\/div>\s*<div id="gamesWindow"><\/div>/);
    assert.match(games, /<aside class="gaside" id="gamesAside" aria-label="Your progress"><\/aside>/);
    // The progress page (G-6): a hidden section in the main column with its own title, the look switch and the body, all drawn.
    assert.match(games, /<section class="gp-view" id="gamesProgress" hidden aria-labelledby="gamesProgressTitle">\s*<h2 id="gamesProgressTitle" class="sr" tabindex="-1">Your progress and milestones<\/h2>\s*<div class="gp-tools" id="gamesLook"><\/div>\s*<div id="gamesProgressBody"><\/div>\s*<\/section>/);
    assert.match(games, /<section class="glass gweek" id="gamesWeek" aria-labelledby="gamesWeekTitle">\s*<h2 id="gamesWeekTitle">This week’s path<\/h2>/);
    // One h1; the h2s in the skeleton (the aside's, the window's and the progress page's are drawn).
    assert.equal((games.match(/<h1\b/g) || []).length, 1);
    assert.deepEqual([...games.matchAll(/<h2\b[^>]*id="(\w+)"/g)].map((m) => m[1]), ['gamesPlayTitle', 'gamesProgressTitle', 'gamesWeekTitle']);
  });

  test('the chessboard opens Games, #games is routed like #news, and the room zooms into the chessboard', () => {
    const js = read('app.js');
    assert.match(js, /import \{ createGamesPage \} from '\.\/desks\/games\/page\.js';/);
    assert.match(js, /\{ id: 'games', name: 'Games', [^}]*go: 'games' \}/);
    assert.match(js, /const games = createGamesPage\(\{ toast, isReady: \(\) => ready, phase \}\);/);
    assert.match(js, /else if \(view === 'games'\) \{ renderScene\(\); games\.open\(\); window\.scrollTo\(0, 0\); \}/);
    assert.match(js, /if \(view !== 'games'\) games\.close\(\);/);
    assert.ok(selectorsWith(read('style.css'), /transform-origin/).has('.frame[data-zoom=games] .stage'), 'the zoom goes into the chessboard');
    // The study's backdrop stays out of sight behind the Games world.
    assert.ok(rulesFor(read('style.css'), '.backdrop[data-view=games]').some((b) => /display\s*:\s*none/.test(b)));
    assert.ok(rulesFor(read('style.css'), '.view.games').some((b) => /min-height\s*:\s*100vh/.test(b)));
  });

  test('page.js: the progress through the state client with this tab’s own lines, the summary read back after a save', () => {
    const pj = read('desks/games/page.js');
    assert.match(pj, /import \{ GET_TIMEOUT, createStateClient, newestAnswer, timeoutSignal \} from '\.\.\/\.\.\/lib\.js';/);
    assert.match(pj, /url: PROGRESS_URL,\s*normalize: normalizeProgress,\s*empty: blankProgress,\s*getState: \(\) => \(\{ desk: 'games', history: ownLines \}\),/);
    assert.match(pj, /const PROGRESS_URL = '\/api\/games\/progress';/);
    assert.match(pj, /const TODAY_URL = '\/api\/games\/today';/);
    assert.match(pj, /const r = await fetch\(url, \{ cache: 'no-store', signal: timeoutSignal\(GET_TIMEOUT\) \}\);/);
    assert.doesNotMatch(pj, /fetch\([^)]*\{ cache: 'no-store' \}\)/, 'no GET without a timeout');
    assert.match(pj, /const take = todayAnswers\.start\(\);\s*try \{\s*const d = await getJson\(TODAY_URL\);\s*if \(take\(\)\) today = /);
    assert.match(pj, /function onRound\(line\) \{\s*const key = roundKey\(line\);\s*if \(!key\) return;\s*ownLines\[key\] = line;\s*store\.save\(\);\s*toast\(rewardText\(line\)\);/);
    assert.match(pj, /store\s*\.whenIdle\(\)\s*\.then\(freshProgress\)/, 'the summary comes back from the server once the save has landed');
    assert.match(pj, /const freshProgress = |async function freshProgress\(\) \{\s*const r = await store\.catchUp\(applyProgress\);/);
    assert.doesNotMatch(pj, /store\.reload\(/, 'never reloads without the load fallback');
    assert.match(pj, /onTooLarge: \(\) => toast\(/);
    assert.match(pj, /missed: \(\) => store\.missed,/);
    assert.match(pj, /whenIdle: \(\) => store\.whenIdle\(\),/);
    assert.match(pj, /flush: \(\) => store\.flush\(\),/);
  });

  test('page.js: the window is mounted with the day, slot, mode and round, and finished before it is left (map, close, pagehide)', () => {
    const pj = read('desks/games/page.js');
    assert.match(pj, /const round = nextRound\(history\(\), day\.date, slot\);\s*win = createGameWindow\(box, \{ day, slot, mode, round, now, onRound, onMode: \(m\) => \{ mode = m; \} \}\);/);
    assert.match(pj, /function leaveWindow\(\) \{\s*if \(!win\) return;\s*const w = win;\s*win = null;\s*w\.finish\(\);\s*w\.unmount\(\);/);
    assert.match(pj, /function showMap\(\) \{\s*leaveWindow\(\);/);
    assert.match(pj, /function close\(\) \{\s*leaveWindow\(\);\s*view = 'map';/);
    assert.match(pj, /window\.addEventListener\('pagehide', \(\) => \{\s*if \(win\) win\.finish\(\);\s*store\.flushOnExit\(\);\s*\}\);/);
    // The weekend switch waits while a round is playing; a stop that isn't today's only explains itself.
    assert.match(pj, /if \(playing\(\)\) return toast\(/);
    assert.match(pj, /if \(s\.state === 'today' \|\| s\.state === 'today-solved'\) showPlay\(\);\s*else toast\(stopToast\(s\)\);/);
    // window.js takes the round number the page counted.
    assert.match(read('desks/games/window.js'), /round = 1, now = Date\.now, onRound, onMode \} = \{\}\) \{\s*let state = startRound\(day, \{ mode, slot, round, now: now\(\) \}\);/);
  });

  test('page.js puts agent text in the page only through textContent or page-html.js', () => {
    const pj = read('desks/games/page.js');
    for (const [, value] of pj.matchAll(/\.innerHTML = ([^;]+);/g)) {
      assert.match(value, /^(rankPillHtml\(aside\.rank\)|streakPillHtml\(streakText\(P\.summary\)\)|pathSvg\(pathPoints\(st\)\)|stopsHtml\(st\)|weekCardHtml\(\{[^;]*\}\)|asideHtml\(asideView\(P\.summary, st\)\)|weekend\(\) \? weekendSwitchHtml\([^;]*\) : ''|noGameHtml\(\)|lookSwitchHtml\(look\)|progressHtml\(progress\(\), look\)|'')$/, value);
    }
    assert.doesNotMatch(pj, /insertAdjacentHTML|outerHTML|document\.write/);
    assert.match(pj, /\$\('#gamesWila'\)\.textContent = wilaLineFor\(/);
    assert.match(pj, /\$\('#gamesDay'\)\.textContent = /);
    // The progress page's capsule lines and title are text too (the view's strings, never markup); a stop or pin toasts its own label.
    assert.match(pj, /\$\('#gamesTitleText'\)\.textContent = TITLE\[view\] \|\| TITLE\.map;/);
    assert.match(pj, /\$\('#gamesDay'\)\.textContent = pv\.dayLine;\s*\$\('#gamesWila'\)\.textContent = pv\.wila;/);
    assert.match(pj, /toast\(b\.getAttribute\('aria-label'\) \|\| ''\)/);
  });

  test('page.js: Play pressed while today is still loading gets its window once the day lands, on the redraw after the load', () => {
    const pj = read('desks/games/page.js');
    assert.match(pj, /function mountIfWaiting\(\) \{\s*if \(view === 'play' && !win && currentDay\(\)\) mountWindow\(\);\s*\}/);
    // Every full redraw runs it, before the switch is drawn, so open()'s render after the first load and refresh()'s after a late file both mount.
    assert.match(pj, /renderAside\(st\);\s*if \(view === 'progress'\) renderProgress\(\);\s*mountIfWaiting\(\);\s*renderSwitch\(\);/);
    assert.match(pj, /await load\(\);\s*if \(showing\(\)\) render\(\);/);
    assert.match(pj, /await Promise\.all\(\[loadToday\(\), freshProgress\(\)\]\);\s*if \(showing\(\)\) render\(\);/);
    // Games strings are curly, the save and load toasts included.
    for (const [, , msg] of pj.matchAll(/toast\((['"`])((?:(?!\1).)*)\1/g)) assert.doesNotMatch(msg, /'/, `straight apostrophe in: ${msg}`);
  });

  test('the Games page has no motion but the today stop’s soft glow, and reduced motion turns it off', () => {
    const css = stripCssComments(read('desks/games/page.css'));
    const animated = selectorsWith(css, /animation\s*:/);
    assert.deepEqual([...animated].filter((s) => !s.startsWith('.gstop.today .gdot')).length, 0, [...animated].join(', '));
    assert.match(mediaBlock(css, '(prefers-reduced-motion:reduce)'), /\.gstop\.today \.gdot\{animation:none\}/);
    assert.doesNotMatch(css, /mix-blend-mode/);
  });
});

describe('the progress and milestones page in the house (G-6)', () => {
  test('page.js: a third view, progress, opened by the rail; the look remembered under games.progress.look, read and written inside try/catch', () => {
    const pj = read('desks/games/page.js');
    assert.match(pj, /import \{ LOOK_KEY, lookOf, progressView \} from '\.\/progress-lib\.js';\s*import \{ lookSwitchHtml, progressHtml \} from '\.\/progress-html\.js';/);
    assert.match(pj, /let view = 'map'; \/\/ 'map' \| 'play' \| 'progress'/);
    assert.match(pj, /let look = readLook\(\);/);
    assert.match(pj, /function readLook\(\) \{\s*try \{\s*return lookOf\(localStorage\.getItem\(LOOK_KEY\)\);\s*\} catch \{\s*return 'a';\s*\}\s*\}/);
    assert.match(pj, /function keepLook\(look\) \{\s*try \{\s*localStorage\.setItem\(LOOK_KEY, look\);\s*\} catch \{/);
    assert.equal(read('desks/games/progress-lib.js').match(/export const LOOK_KEY = '([^']+)';/)[1], 'games.progress.look');
    // The view's containers follow the view; the look rides on the section for the CSS.
    assert.match(pj, /s\.dataset\.gamesView = view;\s*s\.dataset\.gamesLook = look;\s*\$\('#gamesPlay'\)\.hidden = view !== 'play';\s*\$\('#gamesWeek'\)\.hidden = view !== 'map';\s*\$\('#gamesProgress'\)\.hidden = view !== 'progress';/);
    // Opening the page leaves a playing window first (as "See the map" does), then draws and moves the focus; Milestones scrolls to the section.
    assert.match(pj, /function showProgress\(\{ milestones = false \} = \{\}\) \{\s*leaveWindow\(\);\s*view = 'progress';\s*render\(\);/);
    assert.match(pj, /const target = milestones \? \$\('#gamesMilestones'\) : null;/);
    assert.match(pj, /\$\('#gamesProgressTitle'\)\.focus\(\{ preventScroll: true \}\);/);
    assert.match(pj, /else if \(b\.dataset\.look\) pickLook\(b\.dataset\.look\);/);
    assert.match(pj, /else if \(b\.dataset\.gamesGo === 'progress'\) showProgress\(\);\s*else if \(b\.dataset\.gamesGo === 'milestones'\) showProgress\(\{ milestones: true \}\);/);
    assert.match(pj, /else if \(view === 'progress'\) showMap\(\);/, 'Today’s game returns to the map from the progress page');
    // The rail's current item follows the view; the focus goes back to the same switch button, stop or pin after a redraw.
    assert.match(pj, /const on = b\.dataset\.gamesGo === 'today' \? view !== 'progress' : view === 'progress';/);
    assert.match(pj, /else if \(a\.dataset\.look\) again = `\[data-look="\$\{CSS\.escape\(a\.dataset\.look\)\}"\]`;/);
    // Entering always shows the map; the capsule's button reads "Back to today" on the progress page.
    assert.match(pj, /async function open\(\) \{\s*view = 'map';/);
    // A progress that couldn't be read is said on the page itself (the toast fades): the flag follows the first load, clears on any later read that works, and reaches the view.
    assert.match(pj, /let progressFailed = false;/);
    assert.match(pj, /const r = await store\.load\(\);\s*P = r\.state;\s*progressFailed = !r\.ok;/);
    assert.match(pj, /const r = await store\.catchUp\(applyProgress\);\s*if \(r\.ok\) progressFailed = false;/);
    assert.match(pj, /progressView\(\{ summary: P\.summary, history: history\(\), ladder: P\.ladder, catalog: P\.badge_catalog, today: [^}]*, failed: progressFailed \}\)/);
    assert.match(read('desks/games/page-html.js'), /view === 'progress' \? 'Back to today' : 'Play'/);
  });

  test('progress.css: one entrance motion per look (A: the pin lands, B: the ring draws), off under reduced motion; B softens the world, A keeps it sharp', () => {
    const css = stripCssComments(read('desks/games/progress.css'));
    const animated = [...selectorsWith(css, /animation\s*:\s*(?!none)/)];
    assert.deepEqual(animated.sort(), ['.gp-ring .gp-fill', '.gp-stop.now .gp-dot']);
    const reduced = mediaBlock(css, '(prefers-reduced-motion:reduce)');
    assert.match(reduced, /\.gp-stop\.now \.gp-dot\{animation:none\}/);
    assert.match(reduced, /\.gp-ring \.gp-fill\{animation:none\}/);
    assert.doesNotMatch(css, /mix-blend-mode/);
    assert.ok(rulesFor(css, '[data-games-view=progress][data-games-look=b] .gstage .plate').some((b) => /filter:blur\(var\(--blur-room\)\)/.test(b)), 'B blurs the plate');
    assert.equal(rulesFor(css, '[data-games-view=progress][data-games-look=a] .gstage .plate').length, 0, 'A leaves the plate sharp');
    assert.ok(rulesFor(css, '[data-games-view=progress] .gpath,[data-games-view=progress] .gstops').some((b) => /display:none/.test(b)) || rulesFor(css, '[data-games-view=progress] .gstops').some((b) => /display:none/.test(b)), 'the quest path is the Today page’s');
    // The ladder layer is the plate's own size and place (page.css's .gstage), so the stops land on the painted path.
    assert.ok(rulesFor(css, '.gp-ladder').some((b) => /position:fixed;left:0;top:0;width:max\(100vw,calc\(100vh \* 1672 \/ 941\)\);height:max\(100vh,calc\(100vw \* 941 \/ 1672\)\)/.test(b)));
    assert.ok(mediaBlock(css, '(max-width:760px)').includes('.gp-ladder{position:relative'), 'on a phone the ladder is a list');
  });
});

describe('the chessboard in the room (G-7)', () => {
  test('the room reads the Games state through boardWords, in the TV’s shape: classes for the designer, words for everyone', () => {
    const js = read('app.js');
    assert.match(js, /import \{ boardWords \} from '\.\/desks\/games\/board-lib\.js';/);
    assert.match(js, /const board = boardWords\(readSignals\(games\.signals\)\);/);
    assert.match(js, /const isBoard = o\.id === 'games';/);
    // waiting while a game of the day is still to be played; done once every one is (style.css's hooks).
    assert.match(js, /b\.classList\.toggle\('game-waiting', isBoard && board\.waiting\);\s*b\.classList\.toggle\('game-done', isBoard && board\.done\);/);
    // The tag is the button's name: "Games · today’s game is waiting", "Games · solved today"; on a phone just "Games".
    assert.match(js, /isTv \? tv\.tag : isBoard \? board\.tag :/);
    assert.match(js, /: isBoard \? board\.short : o\.short \|\| o\.name;/);
    assert.match(js, /tag\.querySelector\('\.tfull'\)\.textContent = label;\s*tag\.querySelector\('\.tshort'\)\.textContent = short;\s*b\.setAttribute\('aria-label', label\);/);
    // The laptop's breathing glow stays the laptop's; the board has its own classes.
    assert.match(js, /b\.classList\.toggle\('new', isFeed && unread > 0\);/);
  });

  test('the chessboard has the board class and a mark after its tag, like the TV', () => {
    const js = read('app.js');
    assert.match(js, /const BOARD_MARK = `<span class="gmark" aria-hidden="true">\$\{ICON\.check\}<\/span>`;/);
    assert.match(js, /<button class="hs\$\{o\.id === 'news' \? ' tv' : o\.id === 'games' \? ' board' : ''\}"/);
    // After the tag, so the tag's soft shadow can't dim it (as the TV's mark is placed).
    assert.match(js, /<\/span>\$\{o\.id === 'news' \? TV_MARK : o\.id === 'games' \? BOARD_MARK : ''\}<\/button>/);
    // The mark is a picture; the name says what it means. Until the designer styles it, it is out of sight and never a tap target.
    const css = read('style.css');
    assert.ok(rulesFor(css, '.hs.board .gmark').some((b) => /opacity:0/.test(b) && /pointer-events:none/.test(b)), 'hidden until done');
    assert.ok(rulesFor(css, '.hs.board.game-done .gmark').some((b) => /opacity:1/.test(b)), 'shown once done');
    assert.match(js, /\{ id: 'games', name: 'Games', l: 69\.5, t: 75, w: 14\.5, h: 9, go: 'games' \}/);
  });

  test('its row in the desk list says the same state, whole, and is bold while a game waits', () => {
    const js = read('app.js');
    assert.match(js, /const state = o\.go \? \(isTv \? tv\.row : isBoard \? board\.row : fresh \|\| /);
    assert.match(js, /textContent = o\.go \? \(isTv \? tv\.rowShown : isBoard \? board\.rowShown : state\) :/);
    assert.match(js, /row\.setAttribute\('aria-label', state \? `\$\{o\.name\} · \$\{state\}` : o\.name\);/);
    assert.match(js, /row\.classList\.toggle\('new', !!o\.go && \(isTv \? tv\.on \|\| tv\.breaking : isBoard \? board\.waiting : !!fresh\)\);/);
  });

  test('the room learns the Games state as the house loads, and again on every catch-up round while Games is hidden', () => {
    const js = read('app.js');
    assert.match(js, /Promise\.all\(\[loadState\(\), loadFeed\(\), news\.load\(\), games\.load\(\)\]\)\.then\(\(\) => \{ ready = true; renderAll\(\); \}\);/);
    assert.match(js, /\$\('#games'\)\.hidden \? games\.sync\(\) : games\.refresh\(\),/);
    // Every round ends with one redraw of the room when it shows (drawCaughtUp), so the board follows.
    assert.match(js, /else if \(!\$\('#room'\)\.hidden\) renderRoom\(\);/);
  });

  test('the chessboard’s words come from boardWords only: nothing a day file says reaches the room', () => {
    const js = read('app.js');
    const room = js.match(/function renderRoom\(\) \{[\s\S]*?\n\}/)[0];
    // The room asks the page for its signals and nothing else; it reads only boardWords' fields.
    assert.deepEqual([...new Set([...room.matchAll(/games\.(\w+)/g)].map((m) => m[1]))], ['signals']);
    for (const [, prop] of room.matchAll(/board\.(\w+)/g)) assert.ok(['waiting', 'done', 'tag', 'short', 'row', 'rowShown'].includes(prop), prop);
    // board-lib.js is pure, and its only interpolations are the name and the row it chose itself.
    const lib = read('desks/games/board-lib.js').replace(/^\s*(\/\/|\*).*$/gm, ''); // the code, not its comments
    assert.doesNotMatch(lib, /document|window|fetch|innerHTML|import /);
    assert.deepEqual([...new Set([...lib.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1]))].sort(), ['lowerFirst(row)', 'name']);
    // The page's signals carry booleans and slot states (from slotState), never a day file's strings.
    const pj = read('desks/games/page.js');
    assert.match(pj, /signals: \(\) => \(\{\s*loaded: loaded && isObj\(today\) && !progressFailed,\s*game: isObj\(today\) && isObj\(today\.today\),\s*weekend: weekend\(\),\s*day: slotState\(history\(\), todayDate\(\), 'day'\),\s*long: slotState\(history\(\), todayDate\(\), 'long'\),\s*\}\),/);
  });

  test('page.js: a first load the room can share, a sync that fetches today’s game again, and signals in the returned object', () => {
    const pj = read('desks/games/page.js');
    assert.match(pj, /import \{[^}]*\bisCalendarDate\b[^}]*\bslotState\b[^}]*\} from '\.\/page-lib\.js';/);
    // Once: the room's start and open() share the same promise; once loaded it answers at once.
    assert.match(pj, /function load\(\) \{\s*if \(loaded\) return Promise\.resolve\(\);\s*loading \?\?= Promise\.all\(\[loadToday\(\), loadProgress\(\)\]\)\.then\(\(\) => \{\s*loaded = true;\s*loading = null;\s*\}\);\s*return loading;\s*\}/);
    assert.match(pj, /if \(loaded\) return refresh\(\);\s*await load\(\);\s*if \(showing\(\)\) render\(\);/);
    assert.match(pj, /^\s*load,\n\s*open,/m, 'load is in the returned object');
    // A hidden page's catch-up fetches today's game too (a new day, a late file turned live), and "changed" includes it.
    assert.match(pj, /async function sync\(\) \{\s*if \(!loaded \|\| !isReady\(\)\) return false;\s*const before = JSON\.stringify\(\[today, P\]\);\s*await Promise\.all\(\[loadToday\(\), freshProgress\(\)\]\);\s*const changed = JSON\.stringify\(\[today, P\]\) !== before;/);
    // Today's date is the server's (the day the game is for), else Toronto's now.
    assert.match(pj, /const todayDate = \(\) => \(isObj\(today\) && isCalendarDate\(today\.date\) \? today\.date : torontoDate\(now\(\)\)\);/);
    // A failed first load never throws into the room: loadToday keeps what it had, loadProgress says so.
    assert.match(pj, /async function loadToday\(\) \{[\s\S]*?\} catch \{\s*\/\* keep what we had \*\/\s*\}/);
    assert.doesNotMatch(pj, /signals: \(\) => \{\s*try/, 'the room reads it through readSignals');
  });
});

describe("G-7 look: the chessboard's states", () => {
  const css = () => read('style.css');
  // Where the mark sits with a mouse (a laptop): the room's rules outside every small-painting block.
  const laptop = () => stripCssComments(css()).replace(mediaBlock(css(), '(hover:none)'), '').replace(mediaBlock(css(), '(hover:none),(max-width:979px)'), '').replace(mediaAll(css(), '(max-width:720px)'), '');
  const BOARD = { w: 14.5, h: 9 }; // the chessboard's box, % of the painting (OBJECTS in app.js)
  const boxAt = (w) => ({ w: (w * BOARD.w) / 100, h: (((w * 941) / 1672) * BOARD.h) / 100 });

  test("while a game waits the board's light is its one motion, a slow breath, and it stays lit without motion; the mark is still", () => {
    const c = css();
    const clean = stripCssComments(c);
    const animated = [...selectorsWith(c, /animation\s*:/)].filter((s) => s.includes('.board'));
    assert.deepEqual(animated, ['.hs.board.game-waiting .glow'], 'only the waiting light moves');
    const lit = rulesFor(c, '.hs.board.game-waiting .glow').join(';');
    const [, name, seconds] = lit.match(/animation\s*:\s*(\w+)\s+([\d.]+)s/) || [];
    assert.equal(name, 'boardlit');
    assert.ok(Number(seconds) >= 4, `a slow breath, not a blink (${seconds}s)`);
    const frames = clean.match(/@keyframes boardlit\{(.*?)\}\}/)[1];
    assert.doesNotMatch(frames, /transform|scale|translate/, 'the breath only dims and brightens');
    const ops = [...frames.matchAll(/opacity:([\d.]+)/g)].map((m) => Number(m[1]));
    assert.ok(ops.length >= 2 && Math.min(...ops) >= 0.4, `never dims below 0.4 (${ops})`);
    // With reduced motion (no animation) the rule's own opacity shows: lit, inside the breath's range.
    const rest = Number((lit.match(/(^|;)opacity:([\d.]+)(;|$)/) || [])[2]);
    assert.ok(rest >= Math.min(...ops) && rest <= Math.max(...ops), `lit at rest (${rest})`);
    // The light fades in under a second; quiet until the room says so.
    const glow = rulesFor(c, '.hs.board .glow').join(';');
    const [, fade] = glow.match(/transition:opacity ([\d.]+)s/) || [];
    assert.ok(Number(fade) > 0 && Number(fade) < 1, `fades in over ${fade}s`);
    assert.match(rulesFor(c, '.hs .glow').join(';'), /(^|;)opacity:0(;|$)/);
    assert.match(rulesFor(c, '.hs .glow').join(';'), /pointer-events:none/);
    // The light sits on the squares, the lower half of the box, not above the pieces.
    const [, top, , bottom] = glow.match(/inset:(-?[\d.]+)% (-?[\d.]+)% (-?[\d.]+)% (-?[\d.]+)%/);
    assert.ok(Number(top) >= 0 && Number(bottom) <= 0, `centred below the box's middle (inset ${top}% .. ${bottom}%)`);
    // The mark is still: it fades and scales in once, under a second, and never moves on its own.
    for (const s of ['.hs.board .gmark', '.hs.board.game-done .gmark']) assert.equal(rulesFor(c, s).some((b) => /animation/.test(b)), false, `${s} has no animation`);
    const mark = rulesFor(c, '.hs.board .gmark').join(';');
    for (const [, t] of mark.match(/transition:([^;]+)/)[1].matchAll(/([\d.]+)s/g)) assert.ok(Number(t) < 1, `entrance ${t}s`);
    assert.match(mark, /(^|;)opacity:0(;|$)/);
    assert.match(rulesFor(c, '.hs.board.game-done .gmark').join(';'), /(^|;)opacity:1(;|$)/);
    // And reduced motion turns every animation and transition off, house-wide (the state shows at rest).
    assert.match(clean, /@media \(prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{animation:none!important;transition:none!important/);
  });

  test("the mark and the board's tag keep 6px apart on a laptop, a tablet or sideways phone, and a phone; its ring clears the mat", () => {
    const c = css();
    // Laptop: the tag shows 4px above the board (hover or focus); the mark starts 2px below the board's top.
    assert.match(rulesFor(laptop(), '.hs:hover .tag').join(';'), /transform:translate\(-50%,-4px\)/);
    const mark = rulesFor(laptop(), '.hs.board .gmark').join(';');
    assert.match(mark, /translate:-50% 0/, 'centred sideways only, so `top` is its top edge');
    assert.ok(pxOf(mark, 'top') + 4 >= 6, `laptop gap ${pxOf(mark, 'top') + 4}px`);
    assert.match(mark, /width:clamp\(16px,1\.7vw,24px\)/, "the TV's size");
    // A tablet or a phone held sideways (721 to 979px, touch): the tag still shows above the board; the mark is 14px.
    const touch = mediaBlock(c, '(hover:none),(max-width:979px)');
    const touchMark = rulesFor(touch, '.hs.board .gmark').join(';');
    assert.ok(pxOf(touchMark, 'top') + 4 >= 6, `tablet gap ${pxOf(touchMark, 'top') + 4}px`);
    assert.equal(pxOf(touchMark, 'width'), 14, "the TV's phone size");
    // A phone (to 720px): the tag hangs 4px under the board, so the mark rides the board's top edge and
    // keeps 6px from the tag even at 320, where the board is 16px tall.
    const phone = mediaBlock(c, '(max-width:720px)');
    const phoneTag = rulesFor(phone, '.hs[data-id=games] .tag').join(';');
    assert.match(phoneTag, /bottom:auto;top:100%;transform:translate\(-50%,4px\)/);
    const phoneMark = rulesFor(phone, '.hs.board .gmark').join(';');
    const phoneTop = pxOf(phoneMark, 'top');
    for (const w of [320, 360, 390, 430]) {
      const gap = boxAt(w).h + 4 - (phoneTop + 14);
      assert.ok(gap >= 6, `phone gap ${gap.toFixed(1)}px at ${w}`);
    }
    // And at the board's left end: Workout's tag sits in the top of its mat, which starts 0.5% of the painting
    // past the board's right edge, and at 320 and 360 it reaches down to the board's top, so a mark on the
    // right corner touched it. On the left there is only the TV's tag, 12px up at 320. The mark and its 2px
    // ring stay inside the board's own box (so a tap on it never lands on another object's art).
    const [, phoneLeft] = phoneMark.match(/left:([\d.]+)%/) || [];
    assert.ok(Number(phoneLeft) <= 40, `on the board's left end (${phoneLeft}%)`);
    for (const w of [320, 360, 390, 430]) {
      const box = boxAt(w).w, centre = (box * Number(phoneLeft)) / 100;
      assert.ok(centre - 7 - 2 >= 0 && centre + 7 + 2 <= box, `inside the box at ${w}`);
    }
    // A tablet or sideways phone (721 to 979): the laptop's 82%, the 14px mark and ring inside the box.
    const [, left] = mark.match(/left:([\d.]+)%/) || [];
    for (const w of [721, 768, 844, 979]) {
      const box = boxAt(w).w, centre = (box * Number(left)) / 100;
      assert.ok(centre + 7 + 2 <= box, `inside the box at ${w}`);
    }
    for (const w of [1024, 1280, 1440]) {
      const box = boxAt(w).w, size = Math.min(24, Math.max(16, 0.017 * w)), centre = (box * Number(left)) / 100;
      assert.ok(centre + size / 2 + 2 <= box, `inside the box at ${w}`);
    }
  });

  test('the mark lets taps through until it shows; then every pixel of it opens Games. No blend mode.', () => {
    const c = css();
    assert.match(rulesFor(c, '.hs.board .gmark').join(';'), /pointer-events:none/);
    assert.match(rulesFor(c, '.hs.board.game-done .gmark').join(';'), /pointer-events:auto/);
    assert.equal([...selectorsWith(c, /mix-blend-mode/)].filter((s) => s.includes('.board')).length, 0);
  });

  test("the board signals in the Games desk's own sky, the light and the mark alike; no amber or yellow", () => {
    const c = css();
    const board = rulesFor(c, '.hs.board').join(';');
    assert.match(board, /--games-sky:#9FD0DA;--games-glow:159,208,218/);
    // One name, one colour: the Games page uses the same tokens (desks/games/page.css).
    assert.match(read('desks/games/page.css'), /--games-sky:#9FD0DA;--games-glow:159,208,218/);
    assert.match(rulesFor(c, '.hs.board .gmark').join(';'), /background:var\(--games-sky\);color:var\(--dark-green\)/);
    assert.match(rulesFor(c, '.hs.board .glow').join(';'), /rgba\(var\(--games-glow\)/);
    const block = stripCssComments(c).match(/\.hs\.board\{[\s\S]*?\.hs\.board \.gmark svg\.ic\{[^}]*\}/)[0];
    for (const { text, rgb } of [...hexes(block), ...rgbs(block)]) assert.ok(!isAmberOrYellow(rgb), `${text} is amber or yellow`);
  });

  test('a failed progress read leaves the board quiet, not waiting: without her progress the house can’t claim she hasn’t played', () => {
    const pj = read('desks/games/page.js');
    // Today's game fetched but GET /api/games/progress failing (a 500, the file unreadable): the history is blank, so
    // the slots would read none; loaded must say no until a progress read has worked.
    assert.match(pj, /loaded: loaded && isObj\(today\) && !progressFailed,/);
    // Set by the first load (with its one toast), cleared by the next read that works: a tab return's catch-up
    // (sync, freshProgress) or the page opening; the catch-up itself never toasts again.
    assert.match(pj, /const r = await store\.load\(\);\s*P = r\.state;\s*progressFailed = !r\.ok;\s*if \(!r\.ok\) toast\(/);
    assert.match(pj, /const r = await store\.catchUp\(applyProgress\);\s*if \(r\.ok\) progressFailed = false;/);
    assert.doesNotMatch(pj.match(/async function freshProgress\(\) \{[\s\S]*?\n {2}\}/)[0], /toast\(/, 'no second toast on the catch-up');
    assert.match(pj, /await Promise\.all\(\[loadToday\(\), freshProgress\(\)\]\);/, 'sync reads the progress again');
    // And loaded false is a quiet board whatever the slots say: no class, the name alone, no row.
    assert.deepEqual(boardWords({ loaded: false, game: true, weekend: false, day: 'none', long: 'none' }), { waiting: false, done: false, solved: false, tag: 'Games', short: 'Games', row: '', rowShown: '' });
  });
});
