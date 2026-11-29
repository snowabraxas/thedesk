// The theme map's labels (N6): which themes get one, what each says, and where it goes. Pure: no DOM.
// Imported by app.js in the browser and by test/map-lib.test.js in Node.
//
// Each label sits next to its own node, on the side facing away from the map's centre when there is room,
// else the next side round (or a little sideways, or a little further out). A place is good when the label
// stays inside the map, keeps 3px clear of every node (true circles, the "you" ring too) and of every other
// label. A label that finds no good place first drops its count, then shortens its name with an ellipsis;
// one that still finds none is left out, the least-read theme first. So no label ever touches another or
// leaves the map, whatever the number of themes (the feed allows 50) or the length of their names (40).
// With more themes than fit, only the most-read ones are labelled (maxLabels); every node still shows, and
// the map's accessible name lists every theme.

const DIRECTIONS = 24;
const STEPS = [0, 6, 14, 24, 36, 50];
/** At most this many labels on a map this wide. */
export const maxLabels = (W) => (W < 300 ? 7 : 9);

/**
 * Where each label goes, given its box.
 * @param {{ w: number, h: number, ox: number, oy: number, node: { x: number, y: number, r: number } }[]} labels
 *   each label's box size, the box's top-left relative to the point the label is drawn from (for SVG text
 *   with text-anchor middle: the box centre's x, the baseline's y), and its node
 * @param {{ x: number, y: number, r: number }[]} circles every node and the "you" ring
 * @param {number} W the map's width
 * @param {number} H the map's height
 * @param {{ gap?: number, pad?: number }} [options] gap: clear space kept around labels and nodes (a label's
 *   halo is drawn outside its box); pad: clear space inside the map's edges
 * @returns {{ x: number, y: number, ok: boolean }[]} where to draw each label, in order; ok: it touches nothing
 */
export function placeLabels(labels, circles, W, H, { gap = 3, pad = 2 } = {}) {
  const cx = W / 2;
  const cy = H / 2;
  const hitsCircle = (b) =>
    circles.reduce((sum, c) => {
      const nx = Math.max(b.x, Math.min(c.x, b.x + b.w));
      const ny = Math.max(b.y, Math.min(c.y, b.y + b.h));
      const d = Math.hypot(nx - c.x, ny - c.y);
      return sum + Math.max(0, c.r + gap - d);
    }, 0);
  const overlap = (a, b) =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + gap) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + gap);
  const clamp = (b) => ({
    ...b,
    x: Math.min(Math.max(b.x, pad), Math.max(pad, W - pad - b.w)),
    y: Math.min(Math.max(b.y, pad), Math.max(pad, H - pad - b.h)),
  });
  const inside = (b) => b.x >= pad - 0.01 && b.y >= pad - 0.01 && b.x + b.w <= W - pad + 0.01 && b.y + b.h <= H - pad + 0.01;
  // The best place for a label, given the other labels' boxes.
  const place = (L, others) => {
    const { x: nx, y: ny, r } = L.node;
    const out = Math.atan2(ny - cy, nx - cx);
    const angles = Array.from({ length: DIRECTIONS }, (_, i) => (i * 2 * Math.PI) / DIRECTIONS).sort((a, b) => turn(a, out) - turn(b, out));
    let best = null;
    for (const step of STEPS) {
      for (const a of angles) {
        const ux = Math.cos(a);
        const uy = Math.sin(a);
        // The box's centre this far out: just clear of the node, along this direction.
        const reach = r + gap + step + (Math.abs(ux) * L.w) / 2 + (Math.abs(uy) * L.h) / 2;
        const b = clamp({ x: nx + ux * reach - L.w / 2, y: ny + uy * reach - L.h / 2, w: L.w, h: L.h });
        const bad = hitsCircle(b) * 1000 + others.reduce((s, o) => s + (o ? overlap(b, o) : 0), 0) + (inside(b) ? 0 : 1e6);
        if (!bad) return { b, bad: 0 };
        if (!best || bad < best.bad) best = { b, bad };
      }
    }
    return best;
  };
  // First each label in turn, against those placed before it; then, while any still touches something, each
  // is placed again against all the others as they now are (so an early label can make room for a later one).
  const boxes = [];
  const bad = [];
  labels.forEach((L, i) => {
    const p = place(L, boxes);
    boxes[i] = p.b;
    bad[i] = p.bad;
  });
  for (let round = 0; round < 12 && bad.some(Boolean); round++) {
    labels.forEach((L, i) => {
      const p = place(L, boxes.map((b, j) => (j === i ? null : b)));
      boxes[i] = p.b;
      bad[i] = p.bad;
    });
  }
  // A last check against everything, so ok is true only for a label that really touches nothing.
  return labels.map((L, i) => {
    const b = boxes[i];
    const ok = inside(b) && !hitsCircle(b) && boxes.every((o, j) => j === i || !overlap(b, o));
    return { x: b.x - L.ox, y: b.y - L.oy, ok };
  });
}

/**
 * Which themes get a label, what it says and where it goes.
 * @param {{ name: string, count: string, node: { x: number, y: number, r: number }, rank: number }[]} items
 *   every theme in map order: its name, its count ("2/3", or "" for none), its node, and its rank (0 is the
 *   most read; ties keep map order)
 * @param {{ x: number, y: number, r: number }[]} circles every node and the "you" ring
 * @param {number} W the map's width
 * @param {number} H the map's height
 * @param {{ measure: (text: string) => number, h: number, oy: number, gap?: number, pad?: number }} opts
 *   measure: a text's width at the labels' size; h: a label's height; oy: its box's top relative to the baseline
 * @returns {({ name: string, count: string, x: number, y: number } | null)[]} per theme, its label or null
 */
export function layoutLabels(items, circles, W, H, { measure, h, oy, gap = 3, pad = 2 }) {
  const maxW = Math.min(W - 2 * pad, Math.max(90, Math.round(0.62 * W)));
  // Shortened a whole character at a time (an emoji or an accented letter is never split).
  const fit = (name, width) => {
    if (measure(name) <= width) return name;
    const chars = graphemes(name);
    let n = chars.length;
    while (n > 1 && measure(`${chars.slice(0, n).join('').trimEnd()}…`) > width) n--;
    return `${chars.slice(0, n).join('').trimEnd()}…`;
  };
  // Each label's tries, from the full name and count to a short name alone.
  const variants = (it) => {
    const countW = it.count ? measure(` ${it.count}`) : 0;
    const out = [];
    if (it.count) out.push({ name: fit(it.name, maxW - countW), count: it.count });
    out.push({ name: fit(it.name, maxW), count: '' });
    out.push({ name: fit(it.name, maxW * 0.7), count: '' });
    out.push({ name: fit(it.name, maxW * 0.5), count: '' });
    // Last, a short word or two at a small fixed width, the same on every map (so a wide map never labels
    // fewer themes than a narrow one).
    out.push({ name: fit(it.name, Math.min(maxW * 0.5, SHORTEST)), count: '' });
    out.push({ name: fit(it.name, Math.min(maxW * 0.5, SHORTEST * 0.7)), count: '' });
    return out.filter((v, i, all) => i === 0 || v.name !== all[i - 1].name || v.count !== all[i - 1].count);
  };
  const order = items.map((it, i) => ({ it, i })).sort((a, b) => a.it.rank - b.it.rank || a.i - b.i);
  let shown = order.slice(0, maxLabels(W)).map(({ it, i }) => ({ i, it, tries: variants(it), level: 0 }));
  for (let guard = 0; guard < 200 && shown.length; guard++) {
    const labels = shown.map((s) => {
      const v = s.tries[s.level];
      const w = measure(v.name) + (v.count ? measure(` ${v.count}`) : 0);
      return { w, h, ox: -w / 2, oy, node: s.it.node };
    });
    const placed = placeLabels(labels, circles, W, H, { gap, pad });
    const failing = shown.map((s, k) => ({ s, k })).filter(({ k }) => !placed[k].ok);
    if (!failing.length) {
      const out = items.map(() => null);
      shown.forEach((s, k) => {
        out[s.i] = { ...s.tries[s.level], x: placed[k].x, y: placed[k].y };
      });
      return out;
    }
    // Give way: the least-read failing label first shortens, then, when it can't any more, is left out.
    const worst = failing.reduce((a, b) => (b.s.it.rank > a.s.it.rank || (b.s.it.rank === a.s.it.rank && b.s.i > a.s.i) ? b : a));
    if (worst.s.level < worst.s.tries.length - 1) worst.s.level++;
    else shown = shown.filter((s) => s !== worst.s);
  }
  return items.map(() => null);
}

/** The narrowest a label gets before it gives way, in px. */
const SHORTEST = 56;

/** A text's characters as a reader sees them (grapheme clusters; code points where Intl.Segmenter is missing). */
export function graphemes(text) {
  const s = String(text);
  if (typeof Intl !== 'undefined' && Intl.Segmenter) return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].map((g) => g.segment);
  return Array.from(s);
}

/**
 * n points round an ellipse, the same distance apart along it (equal angles bunch up at its narrow ends),
 * the first at the top, going clockwise.
 * @returns {{ x: number, y: number }[]}
 */
export function ellipsePoints(n, cx, cy, rx, ry) {
  const STEPS = 720;
  const at = (k) => { const a = -Math.PI / 2 + (k * 2 * Math.PI) / STEPS; return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) }; };
  const len = [0];
  for (let k = 1; k <= STEPS; k++) { const a = at(k - 1), b = at(k); len.push(len[k - 1] + Math.hypot(b.x - a.x, b.y - a.y)); }
  const total = len[STEPS];
  const out = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const want = (i * total) / n;
    while (k < STEPS && len[k + 1] < want) k++;
    const a = at(k), b = at(k + 1), f = len[k + 1] > len[k] ? (want - len[k]) / (len[k + 1] - len[k]) : 0;
    out.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
  }
  return out;
}

/**
 * The largest radius each node can have without touching its nearest neighbour: half the distance between
 * their centres, less a pixel, and never under 3px.
 * @param {{ x: number, y: number, r: number }[]} nodes
 * @returns {number[]}
 */
export function roomFor(nodes) {
  return nodes.map((a, i) => {
    let near = Infinity;
    nodes.forEach((b, j) => { if (j !== i) near = Math.min(near, Math.hypot(a.x - b.x, a.y - b.y)); });
    return Math.max(3, Math.min(a.r, near / 2 - 1));
  });
}

/** How far apart two angles are, in radians (0 to pi). */
function turn(a, b) {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
}
