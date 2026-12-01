// The Games world page's markup (G-5), from page-lib.js's views. Pure string builders, each value
// through esc(): kinds, labels, Wila's lines and rank names come from agent files and the progress
// file, and only ever land here as text. Numbers that go into styles and SVG attributes are checked
// to be numbers first. Icons are inline strokes (Lotus: 1.8 stroke on 22px), static markup only.
import { esc } from '../../lib.js';
import { TOP_RANK_NAME } from './page-lib.js';

/** A per cent for a style width or position: a finite number clamped to 0..100 with two decimals. */
export function pct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  return String(Math.round(Math.max(0, Math.min(100, n)) * 100) / 100);
}

const icon = (paths) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths}</svg>`;
export const ICON = {
  flame: icon('<path d="M12 3c1 4 5 5 5 10a5 5 0 01-10 0c0-3 2-4 2-6 1 1 2 2 3 2 0-2-1-4 0-6z"/>'),
};

/**
 * The seven stops as buttons on the plate, placed by per cent, each with its dot (✓ ★ ●) and glass
 * label. Today's carries aria-current="step". A stop that isn't today's is still a button: pressing it
 * explains itself (the page toasts), rather than vanishing from the keyboard.
 */
export function stopsHtml(stops) {
  return stops
    .map((s) => {
      const today = s.state === 'today' || s.state === 'today-solved';
      return `<button type="button" class="gstop ${esc(s.state)}${s.big ? ' big' : ''}" data-stop="${esc(s.day)}" style="left:${pct(s.x)}%;top:${pct(s.y)}%" aria-label="${esc(s.aria)}"${today ? ' aria-current="step"' : ''}><span class="gdot" aria-hidden="true">${esc(s.mark)}</span><span class="glabel glass">${esc(s.label)}</span></button>`;
    })
    .join('');
}

/** The dotted path between the stops, in the plate's space (it stretches with the plate). */
export function pathSvg(points) {
  const safe = String(points ?? '').replace(/[^0-9.,\s-]/g, '');
  return `<svg class="gpath" viewBox="0 0 1672 941" preserveAspectRatio="none" aria-hidden="true" focusable="false"><polyline points="${esc(safe)}" fill="none" stroke="currentColor" stroke-width="4" stroke-dasharray="2 14" stroke-linecap="round" opacity=".9"/></svg>`;
}

/** The "This week's path" card's body: the line, the three pills and the big beige button. */
export function weekCardHtml({ mapLine, solved, playLabel }) {
  const n = Number.isInteger(solved) && solved >= 0 ? solved : 0;
  return `<p class="gmapline">${esc(mapLine)}</p>
<div class="gpills"><span class="pill">${n} solved</span><span class="pill">Tower on Friday</span><span class="pill">Weekend island</span></div>
<button type="button" class="gplaybtn" data-games-play>${esc(playLabel)}</button>`;
}

/** The capsule's rank pill: the number, the name and the XP bar (the name says the rest for screen readers). */
export function rankPillHtml(rank) {
  const next = rank.next_name ? `, ${esc(rank.xp_in)} of ${esc(rank.xp_span)} XP to ${esc(rank.next_name)}` : ', top rank';
  return `<span class="gnum" aria-hidden="true">${esc(rank.number)}</span><span class="sr">Rank ${esc(rank.number)}: </span><span class="gname">${esc(rank.name)}</span><span class="sr">${next}</span><span class="gbar" aria-hidden="true"><span style="width:${pct(rank.pct)}%"></span></span>`;
}

/** The capsule's streak pill. */
export const streakPillHtml = (text) => `${ICON.flame}<span class="sr">Streak: </span>${esc(text)}`;

/** The capsule's Play / See the map / Back to today button label. */
export const toggleLabel = (view) => (view === 'play' ? 'See the map' : view === 'progress' ? 'Back to today' : 'Play');

/** The progress panel beside the game: contestant rank, the seven skill bars and the week's dots. */
export function asideHtml(view) {
  const r = view.rank;
  const skills = view.skills
    .map(
      (k) =>
        `<li${k.strongest ? ' class="strong"' : ''}><span class="gsname">${esc(k.name)}</span><span class="gsbar" aria-hidden="true"><span style="width:${pct(k.pct)}%"></span></span><span class="gslv"><span class="sr">level </span><span aria-hidden="true">Lv </span>${esc(k.level)}</span></li>`,
    )
    .join('');
  const week = view.week
    .map((d) => `<li><span class="gday ${esc(d.state)}" aria-hidden="true">${esc(d.mark)}</span><span class="sr">${esc(d.name)}: ${esc(d.state.replace('-', ', '))}</span><span aria-hidden="true">${esc(d.name)}</span></li>`)
    .join('');
  return `<section class="glass gcard" aria-labelledby="gamesRankTitle">
<h2 id="gamesRankTitle">Contestant rank</h2>
<div class="grankrow"><span class="gbig" aria-hidden="true">${esc(r.number)}</span><div><p class="grname"><span class="sr">Rank ${esc(r.number)}: </span>${esc(r.name)}</p><p class="grline">${esc(r.line)}</p></div></div>
<div class="gxp" aria-hidden="true"><div style="width:${pct(r.pct)}%"></div></div>
<p class="gtop">Top rank: ${esc(TOP_RANK_NAME)}</p>
</section>
<section class="glass gcard" aria-labelledby="gamesSkillsTitle">
<h2 id="gamesSkillsTitle">Skill levels</h2>
<ul class="gskills">${skills}</ul>
</section>
<section class="glass gcard" aria-labelledby="gamesDotsTitle">
<h2 id="gamesDotsTitle">This week</h2>
<ul class="gdots">${week}</ul>
</section>`;
}

/**
 * The weekend's switch: the smaller game or the long one (both count). Disabled while a round is
 * playing: aria-disabled, so the keyboard still finds it and the page can say why.
 */
export function weekendSwitchHtml(slot, { disabled = false, dayMinutes = 8, longMinutes = 25 } = {}) {
  const long = slot === 'long';
  const off = disabled ? ' aria-disabled="true"' : '';
  const mins = (m) => (Number.isInteger(m) && m > 0 ? m : 0);
  return `<div class="gswitch glass" role="group" aria-label="Choose today’s game">
<button type="button" data-slot="day" aria-pressed="${!long}"${off}>Smaller game · ${mins(dayMinutes)} min</button>
<button type="button" data-slot="long" aria-pressed="${long}"${off}>Long game · ${mins(longMinutes)} min</button>
</div>`;
}

/** When no game could be served at all (no file, no bank, no sample): never a blank window. */
export const noGameHtml = () =>
  '<div class="gnogame frost"><p><strong>No game has landed yet.</strong> The Games desk is still setting up its bank. Try again in a bit.</p></div>';
