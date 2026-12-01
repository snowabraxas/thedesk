// The progress and milestones page's logic (G-6), pure: no DOM, no network, no timers. The page
// (page.js) feeds it the summary and history from GET /api/games/progress, the rank ladder and the
// badge catalogue the same GET carries, and today's date; progress-html.js draws what comes back in
// either look (A, the climb: the ladder on the world's path; B, the contestant card), escaping every
// string. Nothing here builds markup, and every name (a rank's, a badge's, a kind's) is passed
// through as text.
//
// The numbers are the server's (docs/notes/sprint-3-games-build.md, "The rules"): XP, rank, levels,
// streak, bests, badges and clean solves come from the summary, never recounted here. The history
// is read only for what the summary doesn't say: the first play, the date of a best time, the
// recent rounds. Only round 1 of a date and slot counts (countingRounds), as on the server.
import { DAY_SHORT, KINDS, KIND_LABEL, MAX_LEVEL, isCalendarDate, isSolvedLine, kindLabel, longDate, roundKey, streakText, torontoDate, weekdayOf } from './page-lib.js';
import { xpOf } from './round-lib.js';

/** What the page says, in both looks, while the progress couldn't be read (the server down or answering 500): the climb it shows is blank, not hers. */
export const LOAD_FAILED_LINE = 'Your progress couldn’t be loaded just now, so this shows a blank climb. Try again in a bit.';

/** The two looks Snow can flip between: a, the climb; b, the contestant card. Remembered under LOOK_KEY. */
export const LOOKS = ['a', 'b'];
export const LOOK_KEY = 'games.progress.look';
export const LOOK_LABEL = Object.freeze({ a: 'The climb', b: 'The card' });
export const isLook = (v) => v === 'a' || v === 'b';
/** The look to show: the remembered one when it is one of the two, else the climb. */
export const lookOf = (v) => (isLook(v) ? v : 'a');

/** The world plate's size: every position below is in this space (page-lib's BOARD). */
export const PLATE = Object.freeze({ width: 1672, height: 941 });
/** Where each rank's stop sits on the plate, rank 1 at the lower bridge up to the summit at the Tower (the proposal's coordinates, by rank number minus one). */
export const RANK_XY = Object.freeze([[130, 768], [400, 748], [690, 715], [900, 640], [790, 505], [520, 455], [300, 385], [610, 355], [430, 258], [355, 168]]);
/**
 * Where each achievement badge is pinned on the plate once earned: the proposal's five, plus three
 * along the path for the ones it left out. Every spot is clear of every rank's dot and of its tag in
 * both tag sizes (the lib test keeps it so): clean-10 sits right of rank 8's tag, streak-7 right of
 * rank 3's, on the bridge.
 */
export const PIN_XY = Object.freeze({
  'first-solve': [225, 690], 'first-clean': [545, 690], 'streak-7': [840, 790], 'clean-10': [770, 400], tower: [470, 158], 'clean-50': [660, 600], 'streak-30': [980, 740], 'weekend-both': [1010, 470],
});
/** The eight achievement badges, in the catalogue's order (the rank-ups are the ladder's climbed stops). */
export const ACHIEVEMENTS = ['first-solve', 'first-clean', 'tower', 'clean-10', 'clean-50', 'streak-7', 'streak-30', 'weekend-both'];
/** What a clean weekday solve and a clean Tower pay (server/games-progress.js), for "four clean solves to Strategist, or one Tower". */
export const XP_CLEAN = 40;
export const XP_TOWER = 120;
export const CLEAN_10 = 10;
export const CLEAN_50 = 50;
export const STREAK_7 = 7;
export const STREAK_30 = 30;
/** B's radar: the SVG's box, its centre and its radius, seven axes from the top clockwise. */
export const RADAR = Object.freeze({ width: 316, height: 244, cx: 158, cy: 126, r: 78, rings: [2, 4, 6, 8, 10], label: 20 });

/**
 * The ladder and the eight achievements as the page shows them before the server's lists have
 * loaded (or when they can't be): the same as server/games-progress.js, which owns them (a test keeps
 * the two equal, so a rename on the server is a one-line change here too).
 */
export const FALLBACK_LADDER = Object.freeze([
  { number: 1, name: 'Newcomer', xp: 0 },
  { number: 2, name: 'Puzzle Rookie', xp: 100 },
  { number: 3, name: 'Pattern Spotter', xp: 250 },
  { number: 4, name: 'Grid Walker', xp: 450 },
  { number: 5, name: 'Cliff Climber', xp: 700 },
  { number: 6, name: 'Bridge Crosser', xp: 1000 },
  { number: 7, name: 'Puzzle Apprentice', xp: 1400 },
  { number: 8, name: 'Strategist', xp: 1900 },
  { number: 9, name: 'Mastermind', xp: 2600 },
  { number: 10, name: "Devil's Plan contestant", xp: 3500 },
]);
export const FALLBACK_CATALOG = Object.freeze([
  { id: 'first-solve', name: 'First solve', description: "Solved a day's game for the first time." },
  { id: 'first-clean', name: 'Clean start', description: 'A clean solve: first try, no hints, within the timer.' },
  { id: 'tower', name: 'The Tower', description: "Cleared Friday's long game, all three puzzles." },
  { id: 'clean-10', name: 'Ten clean', description: '10 clean solves.' },
  { id: 'clean-50', name: 'Fifty clean', description: '50 clean solves.' },
  { id: 'streak-7', name: 'Seven days', description: 'Played 7 days in a row.' },
  { id: 'streak-30', name: 'Thirty days', description: 'Played 30 days in a row.' },
  { id: 'weekend-both', name: 'Weekend double', description: 'Solved both weekend games on one day.' },
]);

const DAY_MS = 86400000;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : '');
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const own = (o, k) => (isObj(o) && Object.hasOwn(o, k) ? o[k] : undefined);
const calendar = (v) => (isCalendarDate(v) ? v : null);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const NUMBER_WORD = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const words = (n) => (isInt(n, 0, 12) ? NUMBER_WORD[n] : String(n));
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/* ================= small helpers ================= */

const utcOf = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};

/** Whole days from `from` to `to` (negative when `to` is earlier); 0 unless both are calendar dates. */
export const daysBetween = (from, to) => (isCalendarDate(from) && isCalendarDate(to) ? Math.round((utcOf(to) - utcOf(from)) / DAY_MS) : 0);

/** "14 Sep", or "14 Sep 2025" when the date isn't in today's year; '' when it isn't a date. */
export function shortDate(date, today) {
  if (!isCalendarDate(date)) return '';
  const year = date.slice(0, 4);
  const sameYear = isCalendarDate(today) ? today.slice(0, 4) === year : true;
  return `${Number(date.slice(8, 10))} ${MONTH_SHORT[Number(date.slice(5, 7)) - 1]}${sameYear ? '' : ` ${year}`}`;
}

/** "14 September" (the spoken form); '' when it isn't a date. */
export const dayMonth = (date) => (isCalendarDate(date) ? `${Number(date.slice(8, 10))} ${MONTH_LONG[Number(date.slice(5, 7)) - 1]}` : '');

/** Seconds as "m:ss" (a Tower run reads "24:10"); 0 and anything odd read "0:00". */
export function clock(secs) {
  const s = Number.isFinite(secs) && secs > 0 ? Math.floor(secs) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A per cent of the plate, two decimals, for a stop's position. */
const platePct = (v, whole) => Number(((v / whole) * 100).toFixed(2));

/** The part-of-whole per cent the bars use, clamped to 0..100 (100 when there is no whole). */
const pctOf = (part, whole) => (whole > 0 ? Math.max(0, Math.min(100, Math.round((part / whole) * 100))) : 100);

/* ================= the rounds ================= */

const RESULTS = ['clean', 'assisted', 'revealed', 'timed-out', 'gave-up'];
// A line this page can read: filed under its own key, a whole round (a hand edit that isn't is skipped, as the server skips it).
const readable = (key, line) => roundKey(line) === key && RESULTS.includes(line.result) && isInt(line.hints, 0, 99) && isInt(line.time_s, 0, 86400) && (line.puzzles === 1 || line.puzzles === 3) && isInt(line.solved, 0, line.puzzles);
const playedAt = (line) => {
  const t = Date.parse(str(line.at));
  return Number.isFinite(t) ? t : 0;
};
// The server's order: by date, then when the round was played, then slot (day before long).
const byPlay = (a, b) => a.date.localeCompare(b.date) || playedAt(a) - playedAt(b) || a.slot.localeCompare(b.slot);

/** The rounds that count (round 1 of each date and slot), oldest first, as the server counts them. */
export function countingRounds(history) {
  if (!isObj(history)) return [];
  return Object.entries(history)
    .filter(([key, line]) => isObj(line) && line.round === 1 && readable(key, line))
    .map(([, line]) => line)
    .sort(byPlay);
}

/** What a round's result reads as in a list: "clean", "2 hints", "not first try", "answer shown", "time’s up", "gave up", "2 of 3". */
export function resultText(line) {
  if (!isObj(line)) return '';
  if (line.result === 'clean') return 'clean';
  if (line.result === 'assisted') return isInt(line.hints, 1, 99) ? plural(line.hints, 'hint') : 'not first try';
  if (isInt(line.solved, 1, 3) && line.solved < line.puzzles) return `${line.solved} of ${line.puzzles}`;
  if (line.result === 'revealed') return 'answer shown';
  if (line.result === 'timed-out') return 'time’s up';
  return 'gave up';
}

/** What a round was: the kind's name, or "The Tower" / "Long game" for a run of three. */
export function roundWhat(line) {
  if (!isObj(line)) return '';
  if (line.puzzles === 3) return weekdayOf(line.date) === 'fri' ? 'The Tower' : 'Long game';
  return kindLabel(line.kind) || 'Game';
}

/* ================= the lists the server sends ================= */

/** The ladder to draw: the server's rows (by number, whole), else the fallback. Always at least one step. */
export function ladderOf(ladder) {
  const rows = Array.isArray(ladder) ? ladder.filter((r) => isObj(r) && isInt(r.number, 1, 99) && typeof r.name === 'string' && isInt(r.xp, 0, 1e9)) : [];
  const steps = rows.length ? rows.map((r) => ({ number: r.number, name: r.name, xp: r.xp })).sort((a, b) => a.number - b.number) : FALLBACK_LADDER.map((r) => ({ ...r }));
  return steps;
}

/** The achievement badges to list: the server's catalogue without the rank-ups (whole rows only), else the fallback. */
export function achievementsOf(catalog) {
  const rows = Array.isArray(catalog) ? catalog.filter((b) => isObj(b) && typeof b.id === 'string' && b.id && !b.id.startsWith('rank-') && typeof b.name === 'string' && typeof b.description === 'string') : [];
  return (rows.length ? rows : FALLBACK_CATALOG).map((b) => ({ id: b.id, name: b.name, description: b.description }));
}

/* ================= how far to a badge ================= */

/**
 * How far a badge still to earn is, where the rules give a number: { how, when }, `how` the line in
 * A's "Still to earn" ("38 to go", "24 days to go", "both weekend games in one day") and `when` the
 * short column in B's timeline ("38 more", "24 days", "any Sat").
 */
export function howFar(id, { clean = 0, streak = 0 } = {}) {
  const left = (n) => Math.max(1, n);
  if (id === 'clean-10' || id === 'clean-50') {
    const n = left((id === 'clean-10' ? CLEAN_10 : CLEAN_50) - clean);
    return { how: `${n} to go`, when: `${n} more` };
  }
  if (id === 'streak-7' || id === 'streak-30') {
    const n = left((id === 'streak-7' ? STREAK_7 : STREAK_30) - streak);
    return { how: `${plural(n, 'day')} to go`, when: plural(n, 'day') };
  }
  if (id === 'weekend-both') return { how: 'both weekend games in one day', when: 'any Sat' };
  if (id === 'tower') return { how: 'clear the Tower on a Friday', when: 'any Fri' };
  if (id === 'first-solve') return { how: 'solve a day’s game', when: 'today' };
  if (id === 'first-clean') return { how: 'first try, no hints, in time', when: 'any day' };
  return { how: '', when: '' };
}

/** "four clean solves, or one Tower": the quickest ways to `xp` more XP. */
export function waysTo(xp) {
  const n = Math.max(1, Math.ceil(xp / XP_CLEAN));
  return `${words(n)} clean ${n === 1 ? 'solve' : 'solves'}${xp <= XP_TOWER ? ', or one Tower' : ''}`;
}

/* ================= B's radar ================= */

/**
 * The radar's geometry for seven levels (1 to 10), in RADAR's box: the rings (a points string each),
 * the axes ([x1, y1, x2, y2]), the area (a points string) and a point per skill with its label's
 * place and anchor. Numbers only, rounded to a decimal.
 */
export function radarGeometry(levels) {
  const n = Math.max(3, levels.length);
  const { cx, cy, r, label } = RADAR;
  const round = (v) => Math.round(v * 10) / 10;
  const at = (i, radius) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return [round(cx + radius * Math.cos(a)), round(cy + radius * Math.sin(a))];
  };
  const ring = (radius) => Array.from({ length: n }, (_, i) => at(i, radius).join(',')).join(' ');
  const lv = (v) => (isInt(v, 1, MAX_LEVEL) ? v : 1);
  return {
    rings: RADAR.rings.map((k) => ring((r * k) / MAX_LEVEL)),
    axes: Array.from({ length: n }, (_, i) => [cx, cy, ...at(i, r)]),
    area: levels.map((v, i) => at(i, (r * lv(v)) / MAX_LEVEL).join(',')).join(' '),
    points: levels.map((v, i) => {
      const [x, y] = at(i, (r * lv(v)) / MAX_LEVEL);
      const [lx, ly] = at(i, r + label);
      const cos = Math.cos(-Math.PI / 2 + (i * 2 * Math.PI) / n);
      return { x, y, lx, ly, anchor: Math.abs(cos) < 0.2 ? 'middle' : cos > 0 ? 'start' : 'end' };
    }),
  };
}

/* ================= the view ================= */

/**
 * Everything both looks draw, from the summary and history as loaded, the server's ladder and
 * catalogue (the fallbacks until they land) and today's date (a date, a Date or ms):
 * - xp, rank { number, name, next_name, next_number, xp_in, xp_span, to_next, pct, top, since, sinceText, line }
 * - ladder: every rank { number, name, xp, state (climbed | now | ahead), date, dateText, summit, px, py, x, y, tag, sub, aria }
 * - path: the ladder's lines on the plate { climbed (points), stretch { x1, y1, x2, y2, pct } | null, ahead (points) }
 * - skills: the seven kinds in the PRD's order { kind, name, level, pct (the way to level 10), inLevel, points, best { time_s, text, date, dateText } | null, strongest }
 *   and byLevel, the same sorted strongest first; strongest, the kind with the most points ('' when none)
 * - streak { days, text, chip }, clean_solves, since, sinceText, dayNumber, dayLine, wila, title
 * - badges { earned [{ id, name, description, date, dateText, px, py, x, y, pinned, aria }] newest first, toEarn [{ id, name, description, how, when }], count, total, line }
 * - timeline { next: [{ kind: rank | badge, id, when, what, detail }], earned: [{ kind, id, number?, date, dateText, what, detail }] newest first }
 * - recent: the last seven counting rounds, newest first { key, date, day, what, result, time, xp, ok, text }
 * - radar: radarGeometry of the seven levels
 * - notice: LOAD_FAILED_LINE when `failed` (the progress couldn't be read, so everything above is the blank start), else ''
 */
export function progressView({ summary = null, history = {}, ladder = [], catalog = [], today = Date.now(), failed = false } = {}) {
  const s = isObj(summary) ? summary : {};
  const day = torontoDate(today);
  const rounds = countingRounds(history);
  const steps = ladderOf(ladder);
  const top = steps[steps.length - 1];
  const badges = isObj(s.badges) ? s.badges : {};
  const since = rounds.length ? rounds[0].date : calendar(own(s.next, 'first_play'));

  /* the rank */
  const r = isObj(s.rank) && isInt(s.rank.number, 1, 99) ? s.rank : null;
  // The summary's rank on the ladder (the first step when it isn't there), and the step after it.
  const current = (r && steps.find((st) => st.number === r.number)) || steps[0];
  const next = steps.find((st) => st.number === current.number + 1) || null;
  const xpIn = r && isInt(r.xp_in, 0, 1e9) ? r.xp_in : 0;
  const xpSpan = next ? (r && isInt(r.xp_span, 1, 1e9) ? r.xp_span : next.xp - current.xp) : 0;
  const toNext = next ? Math.max(0, xpSpan - xpIn) : 0;
  const xp = isInt(s.xp, 0, 1e9) ? s.xp : current.xp + xpIn;
  const reached = (n) => (n === steps[0].number ? since : calendar(own(badges, `rank-${n}`)));
  const rankSince = reached(current.number);
  const rank = {
    number: current.number,
    name: current.name,
    next_name: next ? next.name : null,
    next_number: next ? next.number : null,
    xp_in: xpIn,
    xp_span: xpSpan,
    to_next: toNext,
    pct: next ? pctOf(xpIn, xpSpan) : 100,
    top: top.name,
    since: rankSince,
    sinceText: shortDate(rankSince, day),
    line: next ? `${xpIn} of ${xpSpan} XP · ${toNext} to ${next.name}` : 'Top rank reached',
  };

  /* the ladder and its path */
  const ladderView = steps.map((st, i) => {
    const state = st.number < current.number ? 'climbed' : st.number === current.number ? 'now' : 'ahead';
    const date = state === 'ahead' ? null : reached(st.number);
    const dateText = shortDate(date, day);
    const summit = st === top;
    const [px, py] = RANK_XY[Math.min(i, RANK_XY.length - 1)];
    const when = date ? ` since ${dayMonth(date)}` : '';
    let sub = '';
    let aria;
    if (state === 'now') {
      sub = next ? `${xpIn} of ${xpSpan} XP · ${toNext} to ${next.name}` : 'Top rank';
      aria = `Rank ${st.number}, ${st.name}, your rank${when}. ${next ? `${xpIn} of ${xpSpan} XP; ${toNext} to ${next.name}` : 'The summit: top rank reached'}`;
    } else if (state === 'climbed') {
      sub = dateText;
      aria = `Rank ${st.number}, ${st.name}${date ? `, reached ${dayMonth(date)}` : ', climbed'}`;
    } else {
      sub = summit ? 'summit' : '';
      aria = `Rank ${st.number}, ${st.name}${summit ? ', the summit' : ''}, at ${st.xp} XP`;
    }
    return { number: st.number, name: st.name, xp: st.xp, state, date, dateText, summit, px, py, x: platePct(px, PLATE.width), y: platePct(py, PLATE.height), tag: state === 'now' ? st.name : `${st.number} · ${st.name}`, sub, aria };
  });
  const pts = (list) => list.map((st) => `${st.px},${st.py}`).join(' ');
  const nowIdx = ladderView.findIndex((st) => st.state === 'now');
  const here = ladderView[nowIdx];
  const after = ladderView[nowIdx + 1] || null;
  const path = {
    climbed: pts(ladderView.slice(0, nowIdx + 1)),
    stretch: after ? { x1: here.px, y1: here.py, x2: after.px, y2: after.py, pct: rank.pct } : null,
    ahead: pts(ladderView.slice(nowIdx + 1)),
  };

  /* the skills */
  const levels = isObj(s.levels) ? s.levels : {};
  const best = isObj(s.best) ? s.best : {};
  let strongest = '';
  let most = 0;
  const skills = KINDS.map((kind) => {
    const l = isObj(own(levels, kind)) ? levels[kind] : {};
    const level = isInt(l.level, 1, MAX_LEVEL) ? l.level : 1;
    const inLevel = isInt(l.pct, 0, 100) ? l.pct : 0;
    const points = isInt(l.points, 0, 1e9) ? l.points : 0;
    if (points > most) {
      most = points;
      strongest = kind;
    }
    const bt = isInt(own(best, kind), 0, 86400) ? best[kind] : null;
    const bestRound = bt === null ? null : rounds.find((line) => line.kind === kind && isSolvedLine(line) && line.time_s === bt) || null;
    const bestDate = bestRound ? bestRound.date : null;
    return {
      kind,
      name: KIND_LABEL[kind],
      level,
      pct: Math.min(100, level === MAX_LEVEL ? 100 : (level - 1) * 10 + Math.round(inLevel / 10)),
      inLevel,
      points,
      best: bt === null ? null : { time_s: bt, text: clock(bt), date: bestDate, dateText: shortDate(bestDate, day) },
      strongest: false,
    };
  });
  for (const k of skills) k.strongest = k.kind === strongest;
  const byLevel = [...skills].sort((a, b) => b.level - a.level || b.points - a.points || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));

  /* the streak and the clean solves */
  const days = isObj(s.streak) && isInt(s.streak.days, 0, 100000) ? s.streak.days : 0;
  const streak = { days, text: streakText(s), chip: days ? `${days}-day streak` : 'No streak yet' };
  const clean = isInt(s.clean_solves, 0, 1e9) ? s.clean_solves : 0;

  /* the badges */
  const earned = [];
  const toEarn = [];
  for (const b of achievementsOf(catalog)) {
    const date = calendar(own(badges, b.id));
    if (date) {
      const xy = own(PIN_XY, b.id) || null;
      earned.push({
        ...b, date, dateText: shortDate(date, day), px: xy ? xy[0] : 0, py: xy ? xy[1] : 0, x: xy ? platePct(xy[0], PLATE.width) : 0, y: xy ? platePct(xy[1], PLATE.height) : 0, pinned: !!xy,
        aria: `Badge: ${b.name}, earned ${dayMonth(date)}. ${b.description}`,
      });
    } else {
      toEarn.push({ ...b, ...howFar(b.id, { clean, streak: days }) });
    }
  }
  earned.sort((a, b) => b.date.localeCompare(a.date));
  const total = earned.length + toEarn.length;
  const badgesView = { earned, toEarn, count: earned.length, total, line: `${earned.length} of ${plural(total, 'badge')} · ${plural(clean, 'clean solve')}` };

  /* the timeline (B): next up, then everything earned, newest first */
  const nextUp = [];
  if (next) nextUp.push({ kind: 'rank', id: `rank-${next.number}`, number: next.number, when: `${toNext} XP`, what: `${next.name}, rank ${next.number}`, detail: waysTo(toNext) });
  for (const b of toEarn) nextUp.push({ kind: 'badge', id: b.id, when: b.when, what: b.name, detail: b.when.startsWith('any') || b.when === 'today' ? b.how : '' });
  const earnedLine = [];
  for (const b of earned) {
    let detail = '';
    if (b.id === 'first-solve') detail = `${steps[0].name}, day one`;
    if (b.id === 'tower') {
      const run = rounds.find((line) => line.date === b.date && line.puzzles === 3 && isSolvedLine(line));
      if (run) detail = `all three, ${clock(run.time_s)}`;
    }
    earnedLine.push({ kind: 'badge', id: b.id, date: b.date, dateText: b.dateText, what: b.name, detail });
  }
  for (const st of ladderView) {
    if (st.state === 'ahead' || st.number === steps[0].number || !st.date) continue;
    earnedLine.push({ kind: 'rank', id: `rank-${st.number}`, number: st.number, date: st.date, dateText: st.dateText, what: st.name, detail: `rank ${st.number}, ${st.xp} XP` });
  }
  earnedLine.sort((a, b) => b.date.localeCompare(a.date));

  /* the recent rounds */
  const recent = rounds
    .slice(-7)
    .reverse()
    .map((line) => {
      const dayName = DAY_SHORT[weekdayOf(line.date)];
      const what = roundWhat(line);
      const result = resultText(line);
      const time = clock(line.time_s);
      const gained = `+${xpOf(line)}`;
      return { key: roundKey(line), date: line.date, day: dayName, what, result, time, xp: gained, ok: isSolvedLine(line), text: `${dayName} · ${what} · ${result} · ${time} · ${gained}` };
    });

  /* the lines */
  const dayNumber = since ? Math.max(1, daysBetween(since, day) + 1) : 0;
  const dayLine = `${longDate(day)} · ${dayNumber ? `Day ${dayNumber}` : 'Before your first game'}`;
  let wila;
  if (!since) wila = 'Your climb starts with today’s game.';
  else if (!next) wila = 'The summit. Every round from here is for the glory.';
  else wila = `${days >= 2 ? `${cap(words(days))} days running. ` : ''}${cap(waysTo(toNext))} to ${next.name}.`;

  return {
    xp,
    rank,
    ladder: ladderView,
    path,
    skills,
    byLevel,
    strongest,
    streak,
    clean_solves: clean,
    since,
    sinceText: shortDate(since, day),
    dayNumber,
    dayLine,
    wila,
    title: 'Your climb so far, Snow',
    badges: badgesView,
    timeline: { next: nextUp, earned: earnedLine },
    recent,
    radar: radarGeometry(skills.map((k) => k.level)),
    notice: failed === true ? LOAD_FAILED_LINE : '',
  };
}
