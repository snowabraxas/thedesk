// Static checks on app/ that need no browser. (The look itself is checked with scripts/screens.js.)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { APP_DIR, REPO_ROOT } from '../server/config.js';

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
    const touch = mediaBlock(read('style.css'), '(hover:none)');
    assert.ok(touch, 'there is a (hover:none) block');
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
    assert.match(rulesFor(outside, '.hs.tv .tag .tshort').join(';'), /display:none/);
    assert.equal(rulesFor(outside, '.hs.tv .tag .tfull').length, 0, 'the full label shows by default');
    assert.match(rulesFor(touch, '.hs.tv .tag .tfull').join(';'), /display:none/);
    assert.match(rulesFor(touch, '.hs.tv .tag .tshort').join(';'), /display:inline/);
  });

  test("the mark and the TV's tag keep 6px apart, on a laptop and on a phone", () => {
    const css = read('style.css');
    const touch = mediaBlock(css, '(hover:none)');
    const outside = stripCssComments(css).replace(touch, '');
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
    assert.match(read('app.js'), /<span class="tag" [^`]*<\/span>\$\{o\.id === 'news' \? TV_MARK : ''\}<\/button>/);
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

  test("the section heading's shade is deep enough for strict 4.5:1 while the glow peaks behind it", () => {
    // Measured on real pixels at 1440x900 and 1280x800, night and golden, glow frozen at 250, 300 and 360 ms.
    const shade = rulesFor(read('style.css'), '.nh2::before').join(';');
    const [, a, b] = shade.match(/radial-gradient\(closest-side,rgba\(10,51,35,(\.\d+)\),rgba\(10,51,35,(\.\d+)\) 62%,rgba\(10,51,35,0\)\)/) || [];
    assert.ok(Number(a) >= 0.46 && Number(b) >= 0.37, `shade stops ${a} and ${b}`);
  });

  test('buttons are at least 44px tall', () => {
    const css = read('style.css');
    const px = (body, prop) => { const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*(\\d+)px`)); return m ? Number(m[1]) : 0; };
    for (const s of ['.act', '.ab', '.addbtn', '.rb', '.shelf>button.s', '.shelf .mini', '.shelf.confirm button', '.x', '.toast button', '.notes li button', '.chip', '.notecard .on button', '.nbx', '#newsMoreBtn', '.nitembtn', '.nsrcs a', '.nbreaking a']) {
      const bodies = rulesFor(css, s);
      assert.ok(bodies.length, `${s} has a rule`);
      const tallest = Math.max(...bodies.map((b) => Math.max(px(b, 'min-height'), px(b, 'height'))));
      assert.ok(tallest >= 44, `${s} is ${tallest}px tall`);
    }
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
    assert.match(js, /import \{ createRefresher, readSignals, tvLook \} from '\.\/tv-lib\.js';/);
    assert.match(js, /const tv = tvLook\(readSignals\(news\.signals\)\);/);
    assert.match(js, /b\.classList\.toggle\('tv-on', isTv && tv\.on\);/);
    assert.match(js, /b\.classList\.toggle\('tv-breaking', isTv && tv\.breaking\);/);
    // The laptop's "new" glow breathes; the TV has its own, so it never gets a second pulse.
    assert.match(js, /b\.classList\.toggle\('new', isFeed && unread > 0\);/);
    // Colour never carries the meaning alone: the tag says it, and screen readers hear the same words.
    assert.match(js, /isTv \? tv\.tag :/);
    assert.match(js, /if \(isTv\) \{ tag\.querySelector\('\.tfull'\)\.textContent = tv\.tag; tag\.querySelector\('\.tshort'\)\.textContent = tv\.short; \}\s*else tag\.textContent = label;\s*b\.setAttribute\('aria-label', label\);/);
    // The screen and the mark are pictures; the button's name says what they mean.
    assert.match(js, /const TV_SCREEN = '<span class="screen" aria-hidden="true"><\/span>';/);
    assert.match(js, /const TV_MARK = `<span class="bmark" aria-hidden="true">\$\{ICON\.onAir\}<\/span>`;/);
    assert.match(js, /const TV_TAG = '<span class="tfull"><\/span><span class="tshort"><\/span>';/);
    assert.match(js, /<button class="hs\$\{o\.id === 'news' \? ' tv' : ''\}"/);
  });

  test('the room learns the News state on load, on coming back from a desk, and when the tab comes back', () => {
    const js = read('app.js');
    assert.match(js, /Promise\.all\(\[loadState\(\), loadFeed\(\), news\.load\(\)\]\)\.then\(\(\) => \{ ready = true; renderAll\(\); \}\);/);
    // Back in the room: drawn at once from what is in memory, then a fresh catch-up round.
    assert.match(js, /else \{ requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => \$\('#frame'\)\.classList\.remove\('zoom'\)\)\); renderRoom\(\); if \(ready\) catchUp\(\{ force: true \}\); \}/);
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
    assert.match(read('news.js'), /async function refresh\(\{ xp = true \} = \{\}\) \{/);
  });

  test('overlapping fetches use only the newest answer: the edition, the breaking story and both states', () => {
    const nj = read('news.js');
    assert.match(nj, /import \{ GET_TIMEOUT, createStateClient, newestAnswer, timeoutSignal \} from '\.\/lib\.js';/);
    assert.match(nj, /const take = editionAnswers\.start\(\);\s*try \{\s*const d = await getJson\(NEWS_URL\);\s*if \(take\(\)\) news = /);
    assert.match(nj, /const take = breakingAnswers\.start\(\);\s*try \{\s*const d = await getJson\(BREAKING_URL\);\s*if \(take\(\)\) breaking = /);
    assert.doesNotMatch(nj.replace(/if \(take\(\)\) (news|breaking) = /g, ''), /^\s*(news|breaking) = /m, 'no other place sets them after a fetch');
  });

  test('reading a News story pays through the same award() as the feed, once everything has loaded', () => {
    const js = read('app.js');
    assert.match(js, /const news = createNewsPage\(\{ award, toast, isReady: \(\) => ready, canAward: \(\) => store\.canSave, reloadXpState: reloadState \}\);/);
    assert.match(js, /Promise\.all\(\[loadState\(\), loadFeed\(\), news\.load\(\)\]\)\.then\(\(\) => \{ ready = true; renderAll\(\); \}\);/);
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
    // ... and until Snow's News state has loaded, the TV gets no signals: a quiet TV, never her
    // read stories or dismissed banner shown as new.
    assert.match(nj, /signals: \(\) => \(store\.canSave \? tvSignals\(news, breaking, N\) : null\),/);
  });

  test('every GET gives up after 10 s, so a stuck one cannot keep a catch-up round running', () => {
    assert.match(read('lib.js'), /export const GET_TIMEOUT = 10000;/);
    assert.match(read('lib.js'), /const r = await fetchFn\(url, \{ cache: 'no-store', signal: timeoutSignal\(timeout\) \}\);/);
    assert.match(read('news.js'), /const r = await fetch\(url, \{ cache: 'no-store', signal: timeoutSignal\(GET_TIMEOUT\) \}\);/);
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
    assert.match(nj, /await Promise\.all\(\[freshState\(\), xp \? reloadXpState\(\) : null, loadEdition\(\), loadBreaking\(\)\]\);/);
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
      assert.match(value, /^(show \? breakingHtml\(breakingView\(breaking\)\) : ''|n \? view\.top\.map\(storyCardHtml\)\.join\(''\) : noStoriesHtml\(!!news\)|more\.map\(\(s, i\) => shelfItemHtml\(s, i, openItems\.has\(`m\$\{i\}`\)\)\)\.join\(''\)|g\.(numbers|regions|kinds))$/, value);
    }
    assert.doesNotMatch(nj, /insertAdjacentHTML|outerHTML|document\.write/);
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
    assert.match(pj, /await loading;\s*if \(showing\(\)\) render\(\);/);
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
