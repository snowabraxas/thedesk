// The Games world page's logic (G-5), pure: no DOM, no network, no timers. The page (page.js)
// feeds it GET /api/games/today's answer and the progress (history and summary) and draws what
// comes back through page-html.js, which escapes every string. Nothing here builds markup.
//
// The quest path follows docs/design/games/Chosen.dc.html: one stop per weekday on the world
// plate (coordinates in the plate's 1672 x 941 space), Friday the Tower, Saturday and Sunday on
// the weekend island. A day is solved when any round of that date, in either slot, solved every
// puzzle (result clean or assisted). Weeks are Toronto weeks, Monday to Sunday.
//
// Everything from a day file or the progress file (kinds, Wila's nudge, rank names) is untrusted
// text: it is passed through as strings for page-html.js to escape, never turned into markup here.

export const GAMES_TIME_ZONE = 'America/Toronto';
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const DAY_NAME = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
export const DAY_SHORT = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
/** The PRD's seven kinds, in the order the skill bars show them. */
export const KINDS = ['logic', 'numbers', 'words', 'patterns', 'memory', 'spatial', 'deduction'];
export const KIND_LABEL = Object.freeze({ logic: 'Logic', numbers: 'Numbers', words: 'Words', patterns: 'Patterns', memory: 'Memory', spatial: 'Spatial', deduction: 'Deduction' });
/** The world plate's size: the stops' coordinates are in this space. */
export const BOARD = Object.freeze({ width: 1672, height: 941 });
/** Where each stop sits on the plate (the Chosen board). */
export const STOP_XY = Object.freeze({ mon: [210, 772], tue: [560, 726], wed: [700, 482], thu: [575, 300], fri: [348, 150], sat: [1330, 345], sun: [1440, 245] });
/** The stops drawn bigger: the Tower and the Castle. */
export const BIG_STOPS = ['fri', 'sun'];
export const STATES = ['solved', 'today', 'today-solved', 'ahead', 'missed'];
/** The rank ladder's first step and its top, as the page shows them before the summary has loaded (the server owns the ladder). */
export const FIRST_RANK = Object.freeze({ number: 1, name: 'Newcomer', next_name: 'Puzzle Rookie', xp_in: 0, xp_span: 100 });
export const TOP_RANK_NAME = 'Devil’s Plan contestant';
export const MAX_LEVEL = 10;

const DAY_MS = 86400000;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : '');
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const NUMBER_WORD = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'];
const CALENDAR = /^(\d{4})-(\d{2})-(\d{2})$/;

/* ================= dates ================= */

const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: GAMES_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const longFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

/** Is this a YYYY-MM-DD that exists on the calendar? */
export function isCalendarDate(v) {
  const m = CALENDAR.exec(str(v));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

const utcOf = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * The Toronto calendar date, YYYY-MM-DD, of a moment (a Date or ms), or the date itself when given
 * one. Anything else: today in Toronto.
 */
export function torontoDate(value = Date.now()) {
  if (isCalendarDate(value)) return value;
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.now();
  return dateFormat.format(new Date(Number.isFinite(ms) ? ms : Date.now()));
}

/** The weekday of a date, "mon" to "sun". */
export function weekdayOf(date) {
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(utcOf(torontoDate(date))).getUTCDay()];
}

/** date + n days, YYYY-MM-DD. */
export const addDays = (date, n) => isoOf(utcOf(torontoDate(date)) + n * DAY_MS);

/** The seven dates, Monday to Sunday, of the Toronto week holding `date` (a date, a Date or ms). */
export function weekOf(date) {
  const day = torontoDate(date);
  const t = utcOf(day);
  const monday = t - ((new Date(t).getUTCDay() + 6) % 7) * DAY_MS;
  return Array.from({ length: 7 }, (_, i) => isoOf(monday + i * DAY_MS));
}

/** "Wednesday 2 December". */
export const longDate = (date) => longFormat.format(new Date(utcOf(torontoDate(date))));

/* ================= the progress ================= */

export const blankProgress = () => ({ desk: 'games', history: {}, summary: null, ladder: [], badge_catalog: [] });

/** The server's rank ladder, kept only as [{ number, name, xp }] rows that are whole (the names are text for the markup layer to escape). */
export function normalizeLadder(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((r) => isObj(r) && isInt(r.number, 1, 99) && typeof r.name === 'string' && isInt(r.xp, 0, 1e9)).map((r) => ({ number: r.number, name: r.name, xp: r.xp }));
}

/** The server's badge catalogue, kept only as [{ id, name, description }] rows that are whole. */
export function normalizeCatalog(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((b) => isObj(b) && typeof b.id === 'string' && /^[a-z0-9-]{1,40}$/.test(b.id) && typeof b.name === 'string' && typeof b.description === 'string')
    .map((b) => ({ id: b.id, name: b.name, description: b.description }));
}

/**
 * What GET /api/games/progress answered, made safe to read: history an object of lines, summary an
 * object or null, and the rank ladder and badge catalogue as checked lists (empty until loaded).
 */
export function normalizeProgress(raw) {
  const history = {};
  if (isObj(raw) && isObj(raw.history)) {
    for (const [key, line] of Object.entries(raw.history)) if (isObj(line) && roundKey(line) === key) history[key] = line;
  }
  return {
    desk: 'games',
    history,
    summary: isObj(raw) && isObj(raw.summary) ? raw.summary : null,
    ladder: normalizeLadder(isObj(raw) ? raw.ladder : null),
    badge_catalog: normalizeCatalog(isObj(raw) ? raw.badge_catalog : null),
  };
}

/** "<date>/<slot>/<round>" for a history line, or '' when the line can't be keyed. */
export function roundKey(line) {
  if (!isObj(line) || !isCalendarDate(line.date) || !['day', 'long'].includes(line.slot) || !isInt(line.round, 1, 999)) return '';
  return `${line.date}/${line.slot}/${line.round}`;
}

/** The round solved every puzzle: a clean or assisted result. */
export const isSolvedLine = (line) => isObj(line) && (line.result === 'clean' || line.result === 'assisted');

/** The round number to play next for a date and slot: one past the highest recorded, so a key is never reused. */
export function nextRound(history, date, slot) {
  let last = 0;
  if (isObj(history)) {
    for (const [key, line] of Object.entries(history)) {
      const m = /^(\d{4}-\d{2}-\d{2})\/(day|long)\/(\d{1,3})$/.exec(key);
      if (!m || m[1] !== date || m[2] !== slot) continue;
      const round = Number(m[3]);
      if (isObj(line) && isInt(line.round, 1, 999) && line.round !== round) continue;
      last = Math.max(last, round);
    }
  }
  return last + 1;
}

/** The history lines of a date, oldest round first (slot day before long). */
function linesOf(history, date) {
  if (!isObj(history)) return [];
  return Object.entries(history)
    .filter(([key, line]) => isObj(line) && key.startsWith(`${date}/`) && roundKey(line) === key)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, line]) => line);
}

/**
 * A slot's state on a date, from the history (the chessboard in the room, G-7): 'none' (no round
 * recorded for that date and slot), 'solved' (a recorded round solved every puzzle: clean or
 * assisted) or 'played' (rounds recorded, none of them solved: revealed, timed-out, gave-up). Every
 * round counts, not only round 1: a day given up on and then solved in round 2 is a solved day, as
 * the map shows it (stopsFor). Lines are read the way nextRound reads them: filed under their own key.
 * @returns {'none' | 'solved' | 'played'}
 */
export function slotState(history, date, slot) {
  const lines = linesOf(history, torontoDate(date)).filter((l) => l.slot === slot);
  if (!lines.length) return 'none';
  return lines.some(isSolvedLine) ? 'solved' : 'played';
}

/* ================= the stops ================= */

/** The label's kind part: the PRD's name, or the agent's own kind as text, capitalised. */
export function kindLabel(kind) {
  const k = str(kind).trim();
  if (!k) return '';
  return Object.hasOwn(KIND_LABEL, k) ? KIND_LABEL[k] : cap(k);
}

function stopLabel(day, kind) {
  if (day === 'fri') return 'Fri · The Tower';
  if (day === 'sat') return 'Sat · Weekend island';
  if (day === 'sun') return 'Sun · Castle';
  return `${DAY_SHORT[day]} · ${kindLabel(kind) || '?'}`;
}

const STATE_TEXT = { solved: 'solved', today: 'today’s game', 'today-solved': 'today’s game, solved', ahead: 'opens that day', missed: 'not played' };

/**
 * The seven stops of the week holding `date`, Monday to Sunday:
 * { day, date, label, kind, state, big, px, py, x, y, mark, aria }.
 * - state: solved (a past day with a solved round), today, today-solved, ahead, missed (a past day without one)
 * - px, py: the plate coordinates; x, y: the same in per cent of the plate
 * - kind: the recorded kind of that date (today's from `kind`, the day file's, until a round is recorded)
 * @param {{ date: string | Date | number, history?: object, kind?: string }} options
 */
export function stopsFor({ date, history = {}, kind = '' }) {
  const today = torontoDate(date);
  const week = weekOf(today);
  const todayIdx = week.indexOf(today);
  return week.map((d, i) => {
    const day = DAYS[i];
    const lines = linesOf(history, d);
    const solved = lines.some(isSolvedLine);
    const recorded = lines.map((l) => str(l.kind)).find((k) => k);
    const stopKind = recorded || (i === todayIdx ? str(kind) : '');
    const state = i < todayIdx ? (solved ? 'solved' : 'missed') : i === todayIdx ? (solved ? 'today-solved' : 'today') : 'ahead';
    const big = BIG_STOPS.includes(day);
    const [px, py] = STOP_XY[day];
    // A past day that went by without a game shows just its name: no "?" to answer any more.
    const label = state === 'missed' && !stopKind ? DAY_SHORT[day] : stopLabel(day, stopKind);
    const what = label.includes('·') ? label.slice(label.indexOf('·') + 2) : '?';
    return {
      day,
      date: d,
      label,
      kind: stopKind,
      state,
      big,
      px,
      py,
      x: Number(((px / BOARD.width) * 100).toFixed(2)),
      y: Number(((py / BOARD.height) * 100).toFixed(2)),
      mark: solved ? '✓' : big ? '★' : i === todayIdx ? '●' : '',
      aria: `${DAY_NAME[day]}${what === '?' ? '' : `, ${what}`}, ${STATE_TEXT[state]}`,
    };
  });
}

/** The polyline's points in the plate's space: "210,772 560,726 ...". */
export const pathPoints = (stops) => stops.map((s) => `${s.px},${s.py}`).join(' ');

/** How many of the week's stops are solved (today's included). */
export const solvedCount = (stops) => stops.filter((s) => s.state === 'solved' || s.state === 'today-solved').length;

/** The stop that is today's, or null. */
export const todayStop = (stops) => stops.find((s) => s.state === 'today' || s.state === 'today-solved') || null;

/* ================= the lines ================= */

/**
 * The capsule's day line: "Wednesday 2 December · Stop 3 of 7", Friday "· The long game at the
 * Tower", the weekend "· Weekend island" ("· The long game" added for the long slot); then
 * " · Spare" for a spare from the bank and " · Sample" for the repo's sample (from the day file's
 * flags, or the route's `sources` when the file has none).
 */
export function dayLine({ date, slot = 'day', sources = null, day = null }) {
  const d = torontoDate(date);
  const wd = weekdayOf(d);
  let where;
  if (wd === 'fri') where = 'The long game at the Tower';
  else if (wd === 'sat' || wd === 'sun') where = slot === 'long' ? 'Weekend island · The long game' : 'Weekend island';
  else where = `Stop ${DAYS.indexOf(wd) + 1} of 7`;
  const source = str(isObj(sources) ? sources[slot === 'long' ? 'long' : 'today'] : ''); // the route keys them today and long
  const sample = (isObj(day) && day.sample === true) || source.startsWith('sample:');
  const spare = (isObj(day) && day.spare === true) || source.startsWith('spare:');
  return `${longDate(d)} · ${where}${sample ? ' · Sample' : spare ? ' · Spare' : ''}`;
}

const PLACE = {
  mon: 'Today’s stop is the first, at the foot of the cliffs.',
  tue: 'Today’s stop is the second, along the lower path.',
  wed: 'Today’s stop is by the old tree on the high ledge.',
  thu: 'Today’s stop is on the high bridge, one below the Tower.',
  fri: 'Today you climb to the Tower for the long game.',
  sat: 'The weekend island is open: a smaller game, a long one, or both.',
  sun: 'The Castle on the weekend island: a smaller game, a long one, or both. Both count.',
};
const PLACE_DONE = {
  fri: 'The Tower is cleared. The weekend island opens tomorrow.',
  sat: 'Today’s island game is solved. The Castle opens tomorrow, and the other game still counts today.',
  sun: 'The Castle is yours: the week’s path is complete.',
};

/** The week card's line: how many stops are behind you, and where today's is. */
export function mapLine(stops) {
  const today = todayStop(stops);
  if (!today) return 'This week’s path is drawn. Come back on a day with a game.';
  const i = DAYS.indexOf(today.day);
  const behind = stops.slice(0, i).filter((s) => s.state === 'solved').length;
  const count = i === 0 ? '' : behind === 0 ? 'No stops down yet this week. ' : `${NUMBER_WORD[behind]} ${behind === 1 ? 'stop' : 'stops'} behind you. `;
  const place = today.state === 'today-solved' ? PLACE_DONE[today.day] || 'Today’s stop is solved. The next one opens tomorrow; another round today is practice.' : PLACE[today.day];
  return count + place;
}

/** The big button: "Climb the Tower" on Friday, "Play again" once today is solved, "Play today’s game" otherwise. */
export function playLabel(dateOrDay, state = 'today') {
  const day = DAYS.includes(dateOrDay) ? dateOrDay : weekdayOf(dateOrDay);
  if (state === 'today-solved') return 'Play again';
  return day === 'fri' ? 'Climb the Tower' : 'Play today’s game';
}

const HOUSE_LINE = {
  today: 'Today’s game is ready. Solo, or shall I join?',
  'today-solved': 'Solved. Another round is practice: no XP, all glory.',
  none: 'Today’s game hasn’t landed yet. I’ll keep a spare warm.',
};

/** Wila's line in the capsule: the day file's nudge when it has one, else a house line for the day's state. */
export function wilaLineFor(day, state = 'today') {
  // Once today is solved, the house's solved line is truer than the morning nudge.
  if (state === 'today-solved' && isObj(day)) return HOUSE_LINE['today-solved'];
  const nudge = isObj(day) && isObj(day.wila) ? str(day.wila.nudge).trim() : '';
  if (nudge) return nudge;
  if (!isObj(day)) return HOUSE_LINE.none;
  return HOUSE_LINE[state] || HOUSE_LINE.today;
}

/** The toast for a stop that isn't today's: the map is a picture of the week, not a way to replay it (Phase 1). */
export function stopToast(stop) {
  const name = DAY_NAME[stop.day] || 'That day';
  if (stop.state === 'solved') return `${name}’s stop is solved. Replaying past days comes in a later sprint.`;
  if (stop.state === 'missed') return `${name} went by without a game. Past days can’t be replayed yet.`;
  if (stop.day === 'fri') return 'The Tower opens on Friday.';
  if (stop.day === 'sat' || stop.day === 'sun') return `The weekend island opens on ${name}.`;
  return `${name}’s stop opens on ${name}.`;
}

/** The streak pill: "6 days", "1 day", or "No streak yet". */
export function streakText(summary) {
  const days = isObj(summary) && isObj(summary.streak) && isInt(summary.streak.days, 0, 100000) ? summary.streak.days : 0;
  return days ? `${days} ${days === 1 ? 'day' : 'days'}` : 'No streak yet';
}

/* ================= the aside ================= */

const pctOf = (part, whole) => (whole > 0 ? Math.max(0, Math.min(100, Math.round((part / whole) * 100))) : 100);

/**
 * The progress panel beside the game, from the summary and the week's stops:
 * - rank: { number, name, next_name, xp_in, xp_span, pct, line } (FIRST_RANK until the summary has loaded)
 * - skills: the seven kinds in order, { kind, name, level, pct, strongest }; pct is the way to level 10
 *   (a level is 10%, with the progress inside it), and the kind with the most points is the strongest
 * - week: { day, name, state, mark } for the seven dots
 */
export function asideView(summary, stops = []) {
  const s = isObj(summary) ? summary : {};
  const r = isObj(s.rank) && isInt(s.rank.number, 1, 99) ? s.rank : FIRST_RANK;
  const xpIn = isInt(r.xp_in, 0, 1e9) ? r.xp_in : 0;
  const xpSpan = isInt(r.xp_span, 0, 1e9) ? r.xp_span : 0;
  const next = str(r.next_name);
  const rank = {
    number: r.number,
    name: str(r.name),
    next_name: next || null,
    xp_in: xpIn,
    xp_span: xpSpan,
    pct: next ? pctOf(xpIn, xpSpan) : 100,
    line: next ? `${xpIn} of ${xpSpan} XP to ${next}` : 'Top rank reached',
  };
  const levels = isObj(s.levels) ? s.levels : {};
  let strongest = '';
  let most = 0;
  const skills = KINDS.map((kind) => {
    const l = isObj(levels[kind]) ? levels[kind] : {};
    const level = isInt(l.level, 1, MAX_LEVEL) ? l.level : 1;
    const inLevel = isInt(l.pct, 0, 100) ? l.pct : 0;
    const points = isInt(l.points, 0, 1e9) ? l.points : 0;
    if (points > most) {
      most = points;
      strongest = kind;
    }
    return { kind, name: KIND_LABEL[kind], level, pct: Math.min(100, level === MAX_LEVEL ? 100 : (level - 1) * 10 + Math.round(inLevel / 10)), strongest: false };
  });
  for (const k of skills) k.strongest = k.kind === strongest;
  const week = stops.map((st) => ({ day: st.day, name: DAY_SHORT[st.day], state: st.state, mark: st.mark }));
  return { rank, skills, week };
}
