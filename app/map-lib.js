// The theme map's labels (N6): where each one goes. Pure: no DOM. Imported by app.js in the browser and by
// test/map-lib.test.js in Node.
//
// Each label sits next to its own node, on the side facing away from the map's centre when there is room,
// else the next side round (or a little sideways, or a little further out). A place is good when the label
// stays inside the map, touches no node (true circles, the "you" ring too) and no label already placed. When
// no place is good (a crowded map), the one that overlaps least is used, still inside the map.

const DIRECTIONS = 24;
const STEPS = [0, 6, 14, 24, 36];

/**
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
  // The best place for label i, given the other labels' boxes.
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
        const bad = hitsCircle(b) * 1000 + others.reduce((s, o) => s + (o ? overlap(b, o) : 0), 0);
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
    const ok = !hitsCircle(b) && boxes.every((o, j) => j === i || !overlap(b, o));
    return { x: b.x - L.ox, y: b.y - L.oy, ok };
  });
}

/** How far apart two angles are, in radians (0 to pi). */
function turn(a, b) {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
}
