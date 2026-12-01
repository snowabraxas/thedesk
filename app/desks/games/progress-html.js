// The progress and milestones page's markup (G-6), from progress-lib.js's view, in both looks:
// A, the climb (climbHtml: the rank ladder up the world's path with the badge pins, the skill tiles
// and the milestones aside, the recent rounds) and B, the contestant card (cardHtml: the frosted
// card with the rank ring, the chips, the skill radar and the best times, the milestones timeline,
// the recent rounds). Pure string builders, each value through esc(): rank and badge names come from
// the server's lists, kinds from the progress file, and only ever land here as text. Numbers that go
// into styles and SVG attributes are checked to be numbers first. Icons are inline strokes (Lotus:
// 1.8 stroke on 22px), static markup only. Class names are gp-* so the designer can tune them apart
// from the world page's.
import { esc } from '../../lib.js';
import { pct } from './page-html.js';
import { LOOKS, LOOK_LABEL, RADAR } from './progress-lib.js';

/** A number for an SVG attribute or a custom property: a finite number, else 0. */
export const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '0';
};
/** A points string for a polyline: only digits, dots, commas, dashes and spaces survive. */
const points = (v) => String(v ?? '').replace(/[^0-9.,\s-]/g, '');

const icon = (paths, cls = 'ic') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths}</svg>`;
/** The badge icons, by id; the rank-ups and anything unknown get the rosette. */
const BADGE_PATHS = {
  'first-solve': '<circle cx="12" cy="12" r="8"/><path d="M9 12l2 2 4-4"/>',
  'first-clean': '<path d="M12 3l2.2 5.2L20 9l-4.3 3.7L17 19l-5-3-5 3 1.3-6.3L4 9l5.8-.8z"/>',
  tower: '<path d="M8 21V9l4-5 4 5v12"/><path d="M8 13h8M10 21v-4h4v4"/>',
  'clean-10': '<path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z"/><path d="M9 12l2 2 4-4"/>',
  'clean-50': '<path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z"/><path d="M9 12l2 2 4-4"/>',
  'streak-7': '<path d="M12 3c1 4 5 5 5 10a5 5 0 01-10 0c0-3 2-4 2-6 1 1 2 2 3 2 0-2-1-4 0-6z"/>',
  'streak-30': '<path d="M12 3c1 4 5 5 5 10a5 5 0 01-10 0c0-3 2-4 2-6 1 1 2 2 3 2 0-2-1-4 0-6z"/>',
  'weekend-both': '<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/>',
  rank: '<path d="M5 20V10M12 20V4M19 20v-7"/>',
  rosette: '<circle cx="12" cy="9" r="5"/><path d="M9 13l-2 8 5-3 5 3-2-8"/>',
};
export const ICON = {
  tick: icon('<path d="M5 12l5 5 9-10"/>'),
  flame: icon(BADGE_PATHS['streak-7']),
  star: icon(BADGE_PATHS['first-clean']),
  rosette: icon(BADGE_PATHS.rosette),
  badge: (id) => icon(Object.hasOwn(BADGE_PATHS, id) ? BADGE_PATHS[id] : BADGE_PATHS.rosette),
};

/* ================= shared pieces ================= */

/** The two-button look switch: "The climb" / "The card", the current one pressed. */
export function lookSwitchHtml(look) {
  const on = LOOKS.includes(look) ? look : 'a';
  return `<div class="gp-look glass" role="group" aria-label="How to show your progress">${LOOKS.map((l) => `<button type="button" data-look="${l}" aria-pressed="${l === on}">${esc(LOOK_LABEL[l])}</button>`).join('')}</div>`;
}

/**
 * The line both looks carry while the progress couldn't be read (view.notice): the house's frost note
 * card, announced as a status, at the top of A's aside and of B's card column (never over the ladder);
 * nothing when all is well.
 */
export const noticeHtml = (view) => (view.notice ? `<div class="gnogame frost gp-notice" role="status"><p>${esc(view.notice)}</p></div>` : '');

/** The recent rounds strip, shared by both looks: the last seven counting rounds, newest first. */
export function roundsHtml(view) {
  const items = view.recent
    .map((r) => `<li class="pill"><span class="${r.ok ? 'gp-ok' : 'gp-meh'}" aria-hidden="true"></span><span class="sr">${r.ok ? 'solved' : 'not solved'}: </span><b>${esc(r.day)}</b> ${esc(r.what)} · ${esc(r.result)} · ${esc(r.time)} · ${esc(r.xp)}</li>`)
    .join('');
  return `<section class="gp-rounds glass" aria-labelledby="gpRoundsTitle"><h2 id="gpRoundsTitle" class="gp-h2">Recent rounds</h2>${items ? `<ol>${items}</ol>` : '<p class="gp-empty">No rounds yet. Today’s game is the first.</p>'}</section>`;
}

/* ================= A · the climb ================= */

/** The ladder's lines on the plate: the climbed stretch solid, the current one dotted with the walked part in sky, the rest dotted. */
export function ladderPathSvg(path) {
  const climbed = points(path.climbed);
  const ahead = points(path.ahead);
  const s = path.stretch;
  const stretch = s
    ? `<line x1="${num(s.x1)}" y1="${num(s.y1)}" x2="${num(s.x2)}" y2="${num(s.y2)}" class="gp-dots"/><line x1="${num(s.x1)}" y1="${num(s.y1)}" x2="${num(s.x2)}" y2="${num(s.y2)}" pathLength="100" class="gp-walked" style="stroke-dasharray:${pct(s.pct)} 100"/>`
    : '';
  return `<svg class="gp-path" viewBox="0 0 1672 941" preserveAspectRatio="none" aria-hidden="true" focusable="false"><polyline points="${climbed}" class="gp-done"/>${stretch}<polyline points="${ahead}" class="gp-dots"/></svg>`;
}

/** The ladder's path, a pin per earned badge, the ten rank stops on the plate and "you are here" over the current one. */
export function ladderHtml(view) {
  const stops = view.ladder
    .map((st) => {
      const cls = `gp-stop ${esc(st.state)}${st.summit ? ' summit' : ''}`;
      const dot = st.state === 'climbed' ? ICON.tick : st.summit ? '★' : esc(st.number);
      const tag = st.state === 'now' ? `<b>${esc(st.tag)}</b>${st.sub ? `<small>${esc(st.sub)}</small>` : ''}` : `${esc(st.tag)}${st.sub ? ` <small>${esc(st.sub)}</small>` : ''}`;
      return `<button type="button" class="${cls}" data-rank="${esc(st.number)}" style="--x:${num(st.px)};--y:${num(st.py)}" aria-label="${esc(st.aria)}"${st.state === 'now' ? ' aria-current="step"' : ''}><span class="gp-dot" aria-hidden="true">${dot}</span><span class="gp-tag glass">${tag}</span></button>`;
    })
    .join('');
  const here = view.ladder.find((st) => st.state === 'now');
  const you = here ? `<span class="gp-you" style="--x:${num(here.px)};--y:${num(here.py)}" aria-hidden="true">You are here</span>` : '';
  const pins = view.badges.earned
    .filter((b) => b.pinned)
    .map((b) => `<button type="button" class="gp-pin" data-badge="${esc(b.id)}" style="--x:${num(b.px)};--y:${num(b.py)}" aria-label="${esc(b.aria)}"><i>${ICON.badge(b.id)}</i><span class="gp-tip" aria-hidden="true"><b>${esc(b.name)}</b> · ${esc(b.dateText)}</span></button>`)
    .join('');
  // The pins come after the stops: above them on the map (each has a spot of its own, clear of every
  // tag: PIN_XY) and after the ladder in the Tab order.
  return `${ladderPathSvg(view.path)}${stops}${you}${pins}`;
}

/** The seven skill tiles: level, the bar to level 10, the best time; the strongest marked. */
export function skillTilesHtml(view) {
  const tiles = view.skills
    .map(
      (k) =>
        `<li class="gp-tile pill${k.strongest ? ' best' : ''}"><div class="gp-top"><span class="gp-name">${esc(k.name)}</span><span class="gp-lv"><span class="sr">level </span><span aria-hidden="true">Lv </span>${esc(k.level)}</span></div><div class="gp-bar" role="img" aria-label="${esc(k.pct)}% of the way to level 10"><span style="width:${pct(k.pct)}%"></span></div><span class="gp-cap">${k.best ? `Best ${esc(k.best.text)}` : 'No best time yet'}${k.strongest ? ' · strongest' : ''}</span></li>`,
    )
    .join('');
  return `<section class="gp-panel glass" aria-labelledby="gpSkillsTitle"><div class="gp-head"><h2 id="gpSkillsTitle" class="gp-h2">Skill levels</h2><span class="gp-cap muted">Lv and best time per kind</span></div><ul class="gp-tiles">${tiles}</ul></section>`;
}

/** A's milestones panel (also the "Milestones" rail button's target): the badges earned with their dates, then the ones still to earn with how far. */
export function milestonesHtml(view) {
  const earned = view.badges.earned
    .map((b) => `<li class="gp-badge" title="${esc(b.description)}"><i aria-hidden="true">${ICON.badge(b.id)}</i><span class="gp-name">${esc(b.name)}</span><time datetime="${esc(b.date)}">${esc(b.dateText)}</time><span class="sr">. ${esc(b.description)}</span></li>`)
    .join('');
  const toEarn = view.badges.toEarn
    .map((b) => `<li class="gp-badge next" title="${esc(b.description)}"><i aria-hidden="true">${ICON.badge(b.id)}</i><span class="gp-name">${esc(b.name)}</span><span class="gp-to">${esc(b.how)}</span><span class="sr">. ${esc(b.description)}</span></li>`)
    .join('');
  return `<section class="gp-panel glass" id="gamesMilestones" aria-labelledby="gpMilestonesTitle" tabindex="-1"><div class="gp-head"><h2 id="gpMilestonesTitle" class="gp-h2">Milestones</h2><span class="gp-cap muted">${esc(view.badges.line)}</span></div>${earned ? `<ul class="gp-badges">${earned}</ul>` : '<p class="gp-empty">No badges yet. The first solve earns the first.</p>'}${toEarn ? `<p class="gp-subhead">Still to earn</p><ul class="gp-badges">${toEarn}</ul>` : ''}</section>`;
}

/** Look A: the ladder layer, the recent rounds under it, and the aside with the skill tiles and the milestones. */
export function climbHtml(view) {
  return `<div class="gp-climb">
<div class="gp-space">
<nav class="gp-ladder" aria-label="The rank ladder: ten ranks up the cliffs">${ladderHtml(view)}</nav>
${roundsHtml(view)}
</div>
<aside class="gp-aside" aria-label="Skill levels and milestones">
${noticeHtml(view)}${skillTilesHtml(view)}
${milestonesHtml(view)}
</aside>
</div>`;
}

/* ================= B · the contestant card ================= */

/** The skill radar as inline SVG: five rings, seven axes, the area, a point and a label per kind. */
export function radarSvg(view) {
  const g = view.radar;
  const label = `Skill levels: ${view.skills.map((k) => `${k.name.toLowerCase()} ${k.level}`).join(', ')}, out of 10`;
  const rings = g.rings.map((p) => `<polygon class="gp-grid" points="${points(p)}"/>`).join('');
  const axes = g.axes.map(([x1, y1, x2, y2]) => `<line class="gp-axis" x1="${num(x1)}" y1="${num(y1)}" x2="${num(x2)}" y2="${num(y2)}"/>`).join('');
  const pts = g.points
    .map((p, i) => {
      const k = view.skills[i];
      const anchor = ['start', 'middle', 'end'].includes(p.anchor) ? p.anchor : 'middle';
      return `<circle class="gp-pt" cx="${num(p.x)}" cy="${num(p.y)}" r="4.5"/><text x="${num(p.lx)}" y="${num(p.ly - 2)}" text-anchor="${anchor}">${esc(k.name)}</text><text class="gp-lvt" x="${num(p.lx)}" y="${num(p.ly + 12)}" text-anchor="${anchor}">Lv ${esc(k.level)}</text>`;
    })
    .join('');
  return `<svg class="gp-radar" viewBox="0 0 ${RADAR.width} ${RADAR.height}" role="img" aria-label="${esc(label)}">${rings}${axes}<polygon class="gp-area" points="${points(g.area)}"/>${pts}</svg>`;
}

/** B's best-times table, strongest first: the kind, its level, the time and the date. */
export function bestsHtml(view) {
  const rows = view.byLevel
    .map(
      (k) =>
        `<li><span class="gp-k">${esc(k.name)}</span><span class="gp-lvc${k.strongest ? ' top' : ''}"><span class="sr">level </span><span aria-hidden="true">Lv </span>${esc(k.level)}</span>${k.best ? `<span class="gp-t">${esc(k.best.text)}</span><span class="gp-d">${esc(k.best.dateText)}</span>` : '<span class="gp-t muted">–</span><span class="gp-d">no time yet</span>'}</li>`,
    )
    .join('');
  return `<ul class="gp-bests">${rows}</ul>`;
}

/** B's milestones timeline: next up (the next rank, then the badges still to earn), then everything earned, newest first. */
export function timelineHtml(view) {
  const node = (t, next) => {
    if (t.kind === 'rank') return next ? `<span class="gp-node next" aria-hidden="true">${ICON.badge('rank')}</span>` : `<span class="gp-node rank" aria-hidden="true">${esc(t.number)}</span>`;
    return `<span class="gp-node${next ? ' next' : ''}" aria-hidden="true">${ICON.badge(t.id)}</span>`;
  };
  const what = (t) => `<span class="gp-what">${esc(t.what)}${t.detail ? ` <small>· ${esc(t.detail)}</small>` : ''}</span>`;
  const next = view.timeline.next.map((t) => `<li class="next"><span class="gp-when">${esc(t.when)}</span>${node(t, true)}${what(t)}</li>`).join('');
  const earned = view.timeline.earned.map((t) => `<li><time datetime="${esc(t.date)}">${esc(t.dateText)}</time>${node(t, false)}${what(t)}</li>`).join('');
  const parts = [];
  if (next) parts.push(`<li class="gp-soonhead">Next up</li>${next}`);
  if (earned) parts.push(`<li class="gp-soonhead">Earned</li>${earned}`);
  return `<section class="gp-timeline glass" id="gamesMilestones" aria-labelledby="gpMilestonesTitle" tabindex="-1"><div class="gp-head"><h2 id="gpMilestonesTitle" class="gp-h2">Milestones</h2><span class="gp-cap muted">${esc(view.badges.line)}</span></div>${parts.length ? `<ol>${parts.join('')}</ol>` : '<p class="gp-empty">The story of your climb starts with today’s game.</p>'}</section>`;
}

/** Look B: the frosted contestant card (ring, name and rank, XP, chips, radar and bests), the recent rounds, and the timeline beside them. */
export function cardHtml(view) {
  const r = view.rank;
  const xpLine = r.next_name ? `${esc(r.xp_in)} of ${esc(r.xp_span)} XP · ${esc(r.to_next)} to ${esc(r.next_name)} · summit: ${esc(r.top)}` : `Top rank: ${esc(r.top)} · ${esc(view.xp)} XP`;
  const chips = [
    `<span>${ICON.flame}${esc(view.streak.chip)}</span>`,
    `<span>${ICON.star}${esc(view.clean_solves)} clean ${view.clean_solves === 1 ? 'solve' : 'solves'}</span>`,
    `<span>${ICON.rosette}${esc(view.badges.count)} ${view.badges.count === 1 ? 'badge' : 'badges'}</span>`,
    view.sinceText ? `<span>Contestant since ${esc(view.sinceText)}</span>` : '<span>Contestant from today</span>',
  ].join('');
  return `<div class="gp-b">
<div class="gp-bleft">
${noticeHtml(view)}<article class="gp-card frost" aria-labelledby="gpCardTitle">
<div class="gp-strap"><span class="gp-slot" aria-hidden="true"></span><span>The Desk · Games</span><span>Contestant card</span></div>
<div class="gp-body">
<div class="gp-ring" role="img" aria-label="Rank ${esc(r.number)}${r.next_name ? `, ${esc(r.xp_in)} of ${esc(r.xp_span)} XP into the rank` : ', the top rank'}"><svg viewBox="0 0 120 120" aria-hidden="true" focusable="false"><circle class="gp-track" cx="60" cy="60" r="52"/><circle class="gp-fill${Number(r.pct) > 0 ? '' : ' none'}" cx="60" cy="60" r="52" pathLength="100" style="stroke-dasharray:${pct(r.pct)} 100"/></svg><div class="gp-mid" aria-hidden="true"><b>${esc(r.number)}</b><small>Rank</small></div></div>
<div class="gp-ident">
<h2 id="gpCardTitle" class="gp-cname">Snow</h2>
<p class="gp-crank"><span class="sr">Rank ${esc(r.number)}: </span>${esc(r.name)}</p>
<p class="gp-xp">${xpLine}</p>
<div class="gp-xpbar" aria-hidden="true"><span style="width:${pct(r.pct)}%"></span></div>
<div class="gp-chips">${chips}</div>
</div>
<div class="gp-lower">
<div class="gp-radarbox"><h3>Skill levels</h3>${radarSvg(view)}</div>
<div><h3>Best times</h3>${bestsHtml(view)}</div>
</div>
</div>
</article>
${roundsHtml(view)}
</div>
${timelineHtml(view)}
</div>`;
}

/** The page's body for a look: A or B. */
export const progressHtml = (view, look) => (look === 'b' ? cardHtml(view) : climbHtml(view));
