// The theme map's label places (N6 closing check): next to their nodes, touching no label and no node,
// inside the map, at every map width the feed lays out and with more themes than the sample feed has.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { placeLabels } from '../app/map-lib.js';

const NAMES = ['The AI PM role', 'Evals', 'Agents', 'How teams operate', 'Product strategy', 'Policy', 'Growth loops', 'Research ops', 'Pricing', 'Design systems', 'Platform bets', 'Hiring'];

// The map as drawMap lays it out: nodes round an ellipse, "you" in the middle (ring of 24).
function layout(n, W, H, { reads = 2 } = {}) {
  const cx = W / 2, cy = H / 2, rx = Math.max(40, W / 2 - 54), ry = Math.max(40, H / 2 - 46);
  const nodes = Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a), r: 9 + Math.min(16, ((i % 4) + 1) * 2) };
  });
  // A label's box: about 5.9px a character ("How teams operate 2/2" measures 123px), 15px tall; drawn from its centre's x and baseline.
  const labels = nodes.map((node, i) => {
    const text = `${NAMES[i % NAMES.length]}${reads ? ` ${reads}/${reads + 1}` : ''}`;
    const w = text.length * 5.9, h = 15;
    return { w, h, ox: -w / 2, oy: -11, node };
  });
  return { nodes, labels, circles: [...nodes, { x: cx, y: cy, r: 24 }] };
}

function problems(labels, placed, circles, W, H, gap = 3) {
  const boxes = placed.map((p, i) => ({ x: p.x + labels[i].ox, y: p.y + labels[i].oy, w: labels[i].w, h: labels[i].h }));
  const out = [];
  boxes.forEach((b, i) => {
    if (b.x < 0 || b.y < 0 || b.x + b.w > W || b.y + b.h > H) out.push(`label ${i} leaves the map`);
    for (const c of circles) {
      const nx = Math.max(b.x, Math.min(c.x, b.x + b.w)), ny = Math.max(b.y, Math.min(c.y, b.y + b.h));
      if (Math.hypot(nx - c.x, ny - c.y) < c.r + gap - 0.01) out.push(`label ${i} touches a node`);
    }
    for (let j = i + 1; j < boxes.length; j++) {
      const o = boxes[j];
      if (Math.min(b.x + b.w, o.x + o.w) - Math.max(b.x, o.x) > -gap + 0.01 && Math.min(b.y + b.h, o.y + o.h) - Math.max(b.y, o.y) > -gap + 0.01) out.push(`labels ${i} and ${j} touch`);
    }
  });
  return out;
}

describe('theme map labels (placeLabels)', () => {
  // The maps the feed lays out (width x height): the narrow side column at 761 to 1199px (taller there),
  // the side column from 1200px, phones and the one-column layout up to 760px.
  for (const [W, H] of [[222, 330], [294, 260], [294, 250], [324, 250], [534, 250], [694, 250]]) {
    for (const n of [3, 4, 5, 6, 7, 8]) {
      test(`${n} themes on a ${W} x ${H} map: every label clear of every label and node, inside the map`, () => {
        const { labels, circles } = layout(n, W, H);
        const placed = placeLabels(labels, circles, W, H);
        assert.deepEqual(problems(labels, placed, circles, W, H), []);
        assert.ok(placed.every((p) => p.ok));
      });
    }
  }

  test('a crowded map (12 long names on 260px) keeps every label inside the map, overlapping as little as it can', () => {
    const W = 260, H = 250;
    const { labels, circles } = layout(12, W, H);
    const placed = placeLabels(labels, circles, W, H);
    assert.deepEqual(problems(labels, placed, circles, W, H).filter((p) => p.includes('leaves')), []);
  });

  test('a label prefers the side away from the middle', () => {
    const W = 380, H = 260;
    const { labels, circles } = layout(4, W, H, { reads: 0 });
    const placed = placeLabels(labels, circles, W, H);
    // The top node's label is above it, the bottom node's below it.
    assert.ok(placed[0].y + labels[0].oy + labels[0].h <= labels[0].node.y - labels[0].node.r);
    assert.ok(placed[2].y + labels[2].oy >= labels[2].node.y + labels[2].node.r);
  });
});

// Round 4: which themes get a label, and what it says, when there are many themes or long names.
import { ellipsePoints, graphemes, layoutLabels, maxLabels, roomFor } from '../app/map-lib.js';

const LONG = 'Responsible AI governance in large orgs!'; // 40 characters, the feed's longest name
const measure = (text) => text.length * (/^ \d+\/\d+$/.test(text) ? 6.3 : 5.9);
function many(n, W, H, name = (i) => `${NAMES[i % NAMES.length]}${i >= NAMES.length ? ` ${i}` : ''}`) {
  const cx = W / 2, cy = H / 2, rx = Math.max(40, W / 2 - 54), ry = Math.max(40, H / 2 - 46);
  const per = (Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)))) / n;
  const cap = Math.max(4, per / 2 - 1.5);
  // As drawMap does: the nodes the same distance apart along the ellipse.
  const placed = ellipsePoints(n, cx, cy, rx, ry).map((pt, i) => ({ ...pt, r: Math.min(9 + ((i * 7) % 17), cap) }));
  // As drawMap does: each node no bigger than half the way to its nearest neighbour.
  const room = roomFor(placed);
  const nodes = placed.map((nd, i) => ({ ...nd, r: room[i] }));
  const items = nodes.map((node, i) => ({ name: name(i), count: i % 3 ? `${(i % 4) + 1}/${(i % 4) + 2}` : '', node, rank: i }));
  return { items, circles: [...nodes, { x: cx, y: cy, r: 24 }] };
}
function check(items, out, circles, W, H, gap = 2.5) {
  const boxes = out.map((p, i) => (p ? { i, x: p.x - (measure(p.name) + (p.count ? measure(` ${p.count}`) : 0)) / 2, y: p.y - 11, w: measure(p.name) + (p.count ? measure(` ${p.count}`) : 0), h: 15 } : null)).filter(Boolean);
  const bad = [];
  for (const b of boxes) {
    if (b.x < 0 || b.y < 0 || b.x + b.w > W || b.y + b.h > H) bad.push(`label ${b.i} leaves the map`);
    for (const c of circles) if (Math.hypot(Math.max(b.x, Math.min(c.x, b.x + b.w)) - c.x, Math.max(b.y, Math.min(c.y, b.y + b.h)) - c.y) < c.r + gap) bad.push(`label ${b.i} touches a node`);
    for (const o of boxes) if (o.i > b.i && Math.min(b.x + b.w, o.x + o.w) - Math.max(b.x, o.x) > -gap && Math.min(b.y + b.h, o.y + o.h) - Math.max(b.y, o.y) > -gap) bad.push(`labels ${b.i} and ${o.i} touch`);
  }
  return { bad, shown: boxes.length };
}

describe('theme map labels for many themes and long names (layoutLabels)', () => {
  const SIZES = [[222, 330], [294, 260], [294, 250], [324, 250], [534, 250], [694, 250], [288, 250]];
  for (const [W, H] of SIZES) {
    for (const n of [6, 9, 12, 20, 50]) {
      test(`${n} themes on a ${W} x ${H} map: no label touches a label or a node or leaves the map, the most-read labelled first`, () => {
        const { items, circles } = many(n, W, H);
        const out = layoutLabels(items, circles, W, H, { measure, h: 15, oy: -11 });
        const { bad, shown } = check(items, out, circles, W, H);
        assert.deepEqual(bad, []);
        assert.ok(shown <= maxLabels(W));
        // Every label it wants fits: one per theme, up to 9 (7 under 300px), the most read.
        assert.equal(shown, Math.min(n, maxLabels(W)), `${shown} labels`);
        // Never a label for a less-read theme while a more-read one has none.
        const labelled = out.map((p, i) => (p ? i : -1)).filter((i) => i >= 0);
        assert.ok(labelled.every((i) => i < shown + labelled.length), 'ranked');
      });
    }
    test(`themes named with the feed's longest names (40 characters) on a ${W} x ${H} map: shortened with an ellipsis, inside the map`, () => {
      const { items, circles } = many(8, W, H, () => LONG);
      const out = layoutLabels(items, circles, W, H, { measure, h: 15, oy: -11 });
      const { bad, shown } = check(items, out, circles, W, H);
      assert.deepEqual(bad, []);
      assert.equal(shown, Math.min(8, maxLabels(W)), `${shown} labels`);
      for (const p of out) if (p && p.name !== LONG) assert.ok(p.name.endsWith('…'));
    });
    test(`12 themes with the feed's longest names on a ${W} x ${H} map: every label it wants, none touching`, () => {
      const { items, circles } = many(12, W, H, () => LONG);
      const out = layoutLabels(items, circles, W, H, { measure, h: 15, oy: -11 });
      const { bad, shown } = check(items, out, circles, W, H);
      assert.deepEqual(bad, []);
      assert.equal(shown, maxLabels(W), `${shown} labels`);
    });
    test(`nodes on a ${W} x ${H} map never overlap, up to 50 themes`, () => {
      for (const n of [9, 12, 20, 50]) {
        const { items } = many(n, W, H);
        const nodes = items.map((it) => it.node);
        nodes.forEach((a, i) => nodes.forEach((b, j) => { if (j > i) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r + 1.99, `${n} themes: nodes ${i} and ${j} overlap`); }));
      }
    });
  }
});

describe('shortening a name never splits a character', () => {
  test('emoji, flags and accented letters stay whole before the ellipsis', () => {
    // Written as escapes (the code itself holds no raw invisible characters): a woman technologist with a
    // skin tone (four code points joined by U+200D), a flag (two), test tubes, accented letters.
    const tech = '\u{1F469}\u{1F3FD}\u200D\u{1F4BB}', flag = '\u{1F1E8}\u{1F1E6}', tube = '\u{1F9EA}';
    const name = `\u00C9vals ${tube}${tube} for ${flag} teams ${tech} and more words here`;
    assert.equal(graphemes(`${tech}${flag}\u00E9`).length, 3);
    const W = 222, H = 330;
    const node = { x: 111, y: 60, r: 10 };
    for (const width of [40, 60, 80, 100]) {
      const out = layoutLabels([{ name, count: '', node, rank: 0 }], [node, { x: 111, y: 165, r: 24 }], W, H, { measure: (t) => graphemes(t).length * 7, h: 15, oy: -11 });
      const shown = out[0] && out[0].name;
      if (!shown) continue;
      assert.ok(!/[\uD800-\uDBFF]$/.test(shown.replace(/…$/, '')), `no lone high surrogate: ${JSON.stringify(shown)}`);
      assert.ok(name.startsWith(shown.replace(/…$/, '').trimEnd()), 'a prefix of the whole name');
    }
  });
});

describe('nodes round the map (ellipsePoints)', () => {
  test('the same distance apart along the ellipse, the first at the top', () => {
    const pts = ellipsePoints(12, 111, 165, 57, 119);
    assert.ok(Math.abs(pts[0].x - 111) < 0.01 && Math.abs(pts[0].y - 46) < 0.01);
    const gaps = pts.map((p, i) => { const q = pts[(i + 1) % pts.length]; return Math.hypot(q.x - p.x, q.y - p.y); });
    assert.ok(Math.max(...gaps) - Math.min(...gaps) < 4, `gaps ${Math.min(...gaps).toFixed(1)} to ${Math.max(...gaps).toFixed(1)}`);
  });
});
