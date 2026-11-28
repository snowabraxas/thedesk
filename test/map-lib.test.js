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
