// Snow's Games progress: $DESK_HOME/desks/games/progress.json (The Desk writes it; the agent reads it).
//   { "desk": "games", "history": { "<date>/<slot>/<round>": {...} }, "summary": {...} }
// One line per round, keyed by its Toronto date, its slot (day: today.json; long: the weekend's
// today-long.json) and its round number (1, then replays). A round is a fact once recorded: a save
// adds lines and never changes one already in the file (mergeHistory), so two tabs and a retried
// PUT can't lose or alter a round. Every write goes through a temp file and a rename (atomic-file.js),
// writes run one at a time, and the read and the merge happen inside the same turn of the queue.
//
// The rules (docs/notes/sprint-3-games-build.md, "The rules") live here as pure functions over the
// history, so the page, the agent and the tests all get the same numbers:
//   only round 1 of each date and slot counts (later rounds are practice); both weekend slots count
//   XP: solved x 40 for a clean round, solved x 20 otherwise, 5 when nothing was solved
//   rank: a 10-step ladder by total XP (RANKS)
//   levels: per kind, difficulty x 10 for a clean solve, x 5 for an assisted one; a level per 100 points, capped at 10
//   streak: consecutive dates with a round, back from today (or from yesterday when today has none yet)
//   best: the smallest time per kind among rounds with every puzzle solved
//   badges: derived from history, never stored (BADGES names them)
//   next: tomorrow's difficulty (5 for the first 7 days, then a walk: one notch up per win, one down otherwise)
// The summary is written into the file on every save (with today's date) so the agent can read
// summary.next from disk, and computed fresh for every GET.
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-file.js';
import { deskDir } from './config.js';
import { torontoDate } from './news.js';
import { isCalendarDate, isDateTime, jsonErrorText, show } from './schema-common.js';
import { CorruptStateError, STALE_TEMP_MS, StateTooLargeError } from './state-store.js';

export const KINDS = ['logic', 'numbers', 'words', 'patterns', 'memory', 'spatial', 'deduction'];
export const FORMATS = ['mini-grid', 'nonogram', 'iq-patterns'];
export const SLOTS = ['day', 'long'];
export const MODES = ['solo', 'team', 'race'];
export const RESULTS = ['clean', 'assisted', 'revealed', 'timed-out', 'gave-up'];

/** Rounds in the file, and in one save. Years of play; the 1 MB cap comes first. */
export const MAX_LINES = 20_000;
export const MAX_PROGRESS_BYTES = 1024 * 1024;
export const MAX_ROUND = 999;
export const MAX_HINTS = 99;
export const MAX_TIME_S = 86_400;

/** XP per counting round: per puzzle solved in a clean round, per puzzle solved otherwise, and for showing up. */
export const XP_CLEAN = 40;
export const XP_SOLVED = 20;
export const XP_SHOWED_UP = 5;

/** The contestant ladder: the rank reached at `xp` total XP. Names are proposals; Snow can rename them in G-6. */
export const RANKS = [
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
];

/** Skill levels per kind: a level per LEVEL_POINTS points, from 1 up to MAX_LEVEL. */
export const LEVEL_POINTS = 100;
export const MAX_LEVEL = 10;
export const MIN_DIFFICULTY = 1;
export const MAX_DIFFICULTY = 10;
export const START_DIFFICULTY = 5;
/** The first week from the first play stays at START_DIFFICULTY. */
export const FIRST_WEEK_DAYS = 7;

/** Every badge, with a name and one line for the page. badgesFor gives the ones earned, as { id: date }. */
export const BADGES = {
  'first-solve': { name: 'First solve', description: "Solved a day's game for the first time." },
  'first-clean': { name: 'Clean start', description: 'A clean solve: first try, no hints, within the timer.' },
  tower: { name: 'The Tower', description: "Cleared Friday's long game, all three puzzles." },
  'clean-10': { name: 'Ten clean', description: '10 clean solves.' },
  'clean-50': { name: 'Fifty clean', description: '50 clean solves.' },
  'streak-7': { name: 'Seven days', description: 'Played 7 days in a row.' },
  'streak-30': { name: 'Thirty days', description: 'Played 30 days in a row.' },
  'weekend-both': { name: 'Weekend double', description: 'Solved both weekend games on one day.' },
  ...Object.fromEntries(RANKS.slice(1).map((r) => [`rank-${r.number}`, { name: r.name, description: `Reached rank ${r.number}, ${r.name}.` }])),
};

/** The ladder as GET /api/games/progress sends it: [{ number, name, xp }], a fresh copy each time. */
export const ladder = () => RANKS.map(({ number, name, xp }) => ({ number, name, xp }));
/** The badge catalogue as GET /api/games/progress sends it: [{ id, name, description }], in BADGES' order (the eight achievements, then the rank-ups). */
export const badgeCatalog = () => Object.entries(BADGES).map(([id, { name, description }]) => ({ id, name, description }));

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Keys that would reach Object.prototype: never a round's key, in a save or in the file. */
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// ---- Keys and dates -------------------------------------------------------------------------

const KEY = /^(\d{4}-\d{2}-\d{2})\/(day|long)\/([1-9]\d{0,2})$/;

/** "<date>/<slot>/<round>" as { date, slot, round }, or null when it isn't one (a real calendar date, day|long, 1 to 999). */
export function parseKey(key) {
  const m = typeof key === 'string' && KEY.exec(key);
  if (!m || !isCalendarDate(m[1])) return null;
  return { date: m[1], slot: m[2], round: Number(m[3]) };
}

const utcOf = (date) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));

/** The calendar date `n` days after `date` (n may be negative); null when `date` isn't a calendar date. */
export function addDays(date, n) {
  if (!isCalendarDate(date)) return null;
  return new Date(utcOf(date) + n * 864e5).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier); 0 when either isn't a calendar date. */
export function daysBetween(from, to) {
  if (!isCalendarDate(from) || !isCalendarDate(to)) return 0;
  return Math.round((utcOf(to) - utcOf(from)) / 864e5);
}

/** 0 (Sunday) to 6 (Saturday) for a calendar date. */
export const weekdayOf = (date) => new Date(utcOf(date)).getUTCDay();
const FRIDAY = 5;

// ---- Checking a line --------------------------------------------------------------------------

/**
 * What's wrong with one history line under its key, as a plain line in the house style
 * ('history["2026-12-02/day/1"].result: must be one of ...'), or null when it's fine. The key must be
 * "<date>/<slot>/<round>" and match the line's own date, slot and round; every field is checked and
 * ranged; extra keys pass through.
 */
export function checkHistoryLine(key, line) {
  const where = `history[${show(key)}]`;
  if (RESERVED_KEYS.has(key)) return `${where}: can't be ${show(key)}: __proto__, constructor and prototype are names JavaScript reserves`;
  const parsed = parseKey(key);
  if (!parsed) return `${where}: the key must be "<date>/<slot>/<round>", like "2026-12-02/day/1": a real calendar date, a slot of day or long, and a round from 1 to ${MAX_ROUND}`;
  if (!isPlainObject(line)) return `${where}: must be an object`;
  const at = (field) => `${where}.${field}`;
  const got = (field) => `(got ${show(line[field])})`;
  const oneOf = (field, values) => (values.includes(line[field]) ? null : `${at(field)}: must be one of ${values.map((v) => show(v)).join(', ')} ${got(field)}`);
  const whole = (field, min, max) => (Number.isInteger(line[field]) && line[field] >= min && line[field] <= max ? null : `${at(field)}: must be a whole number from ${min} to ${max} ${got(field)}`);
  if (line.date !== parsed.date) return `${at('date')}: must be the key's date, ${show(parsed.date)} ${got('date')}`;
  if (line.slot !== parsed.slot) return `${at('slot')}: must be the key's slot, ${show(parsed.slot)} ${got('slot')}`;
  if (line.round !== parsed.round) return `${at('round')}: must be the key's round, ${parsed.round} ${got('round')}`;
  return (
    oneOf('kind', KINDS) ||
    oneOf('format', FORMATS) ||
    whole('difficulty', MIN_DIFFICULTY, MAX_DIFFICULTY) ||
    oneOf('mode', MODES) ||
    oneOf('result', RESULTS) ||
    whole('hints', 0, MAX_HINTS) ||
    whole('time_s', 0, MAX_TIME_S) ||
    (line.puzzles === 1 || line.puzzles === 3 ? null : `${at('puzzles')}: must be 1 or 3 ${got('puzzles')}`) ||
    whole('solved', 0, line.puzzles) ||
    // Clean and assisted mean every puzzle was solved (the note's definitions), so a line can't say
    // "clean" and pay for 2 of 3 grids, or "assisted" with nothing solved and move the dial up.
    ((line.result === 'clean' || line.result === 'assisted') && line.solved !== line.puzzles ? `${at('solved')}: must equal puzzles (${line.puzzles}) when the result is ${show(line.result)} ${got('solved')}` : null) ||
    (isDateTime(line.at) ? null : `${at('at')}: must be an ISO time with a zone, like "2026-12-02T13:05:00-05:00" ${got('at')}`)
  );
}

/**
 * Checks what a page PUTs: a JSON object whose `history` is an object of lines (each checked), at most
 * MAX_LINES of them. `desk` and `summary` from a page are ignored, not refused. Never throws.
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function checkProgressPut(value) {
  if (!isPlainObject(value)) return { ok: false, error: 'progress must be a JSON object' };
  if (!isPlainObject(value.history)) return { ok: false, error: 'history must be an object of rounds keyed "<date>/<slot>/<round>"' };
  const entries = Object.entries(value.history);
  if (entries.length > MAX_LINES) return { ok: false, error: `history can hold at most ${MAX_LINES} rounds in one save (got ${entries.length})` };
  for (const [key, line] of entries) {
    const error = checkHistoryLine(key, line);
    if (error) return { ok: false, error };
  }
  return { ok: true };
}

// ---- Merging a save into the file -------------------------------------------------------------

// Oldest first, by the key's date, then slot, then round; keys that aren't round keys (a hand edit) first of all.
function byKeyAge(a, b) {
  const ka = parseKey(a);
  const kb = parseKey(b);
  if (!ka || !kb) return (ka ? 1 : 0) - (kb ? 1 : 0);
  return ka.date.localeCompare(kb.date) || ka.slot.localeCompare(kb.slot) || ka.round - kb.round;
}

/**
 * The history to save: a union by key. A key already in the file keeps the file's line untouched (a
 * round is a fact once recorded); new keys are added in the incoming order. Over MAX_LINES, the oldest
 * by date are dropped, and the log says so. Keys that would reach Object.prototype are never kept.
 * @param {{ error: Function }} [options.log]
 */
export function mergeHistory(current, incoming, { log } = {}) {
  const out = new Map();
  if (isPlainObject(current)) for (const [key, line] of Object.entries(current)) if (!RESERVED_KEYS.has(key)) out.set(key, line);
  if (isPlainObject(incoming)) for (const [key, line] of Object.entries(incoming)) if (!RESERVED_KEYS.has(key) && !out.has(key)) out.set(key, line);
  if (out.size > MAX_LINES) {
    const oldest = [...out.keys()].sort(byKeyAge).slice(0, out.size - MAX_LINES);
    for (const key of oldest) out.delete(key);
    log?.error(`The Desk: progress.json would hold more than ${MAX_LINES} rounds, so the oldest ${oldest.length} were dropped.`);
  }
  return Object.fromEntries(out);
}

// ---- The rules --------------------------------------------------------------------------------

const allSolved = (line) => line.solved >= line.puzzles;
/** A clean solve: the result says clean and every puzzle was solved. */
export const isClean = (line) => line.result === 'clean' && allSolved(line);
/** Every puzzle solved, clean or assisted. */
export const isSolved = (line) => (line.result === 'clean' || line.result === 'assisted') && allSolved(line);
// For the difficulty walk: a clean or assisted result is a win (the note's words), anything else a miss.
const isWin = (line) => (line.result === 'clean' || line.result === 'assisted') && allSolved(line);

// Date order: by date, then by when the round was played (`at`), then slot (day before long).
const byPlay = (a, b) => a.date.localeCompare(b.date) || Date.parse(a.at) - Date.parse(b.at) || a.slot.localeCompare(b.slot);

/**
 * The rounds that count toward XP, rank, levels, streak, bests and badges: round 1 of each date and
 * slot (both weekend slots count), in date order. Lines that don't pass checkHistoryLine (a hand
 * edit) are skipped.
 */
export function countingRounds(history) {
  if (!isPlainObject(history)) return [];
  const rounds = [];
  for (const [key, line] of Object.entries(history)) {
    if (checkHistoryLine(key, line) === null && line.round === 1) rounds.push(line);
  }
  return rounds.sort(byPlay);
}

/** XP for one counting round. */
export function xpFor(line) {
  const solved = Number.isInteger(line?.solved) ? line.solved : 0;
  if (solved <= 0) return XP_SHOWED_UP;
  return solved * (line.result === 'clean' ? XP_CLEAN : XP_SOLVED);
}

const xpOf = (rounds) => rounds.reduce((sum, line) => sum + xpFor(line), 0);

export const totalXp = (history) => xpOf(countingRounds(history));

/** The rank at `xp` total XP: { number, name, next_name, xp_in, xp_span }; at the top, next_name null and xp_span 0. */
export function rankFor(xp) {
  const total = Number.isFinite(xp) && xp > 0 ? xp : 0;
  let i = 0;
  while (i + 1 < RANKS.length && total >= RANKS[i + 1].xp) i++;
  const rank = RANKS[i];
  const next = RANKS[i + 1] || null;
  return { number: rank.number, name: rank.name, next_name: next ? next.name : null, xp_in: total - rank.xp, xp_span: next ? next.xp - rank.xp : 0 };
}

function levelsOf(rounds) {
  const points = Object.fromEntries(KINDS.map((kind) => [kind, 0]));
  for (const line of rounds) points[line.kind] += isClean(line) ? line.difficulty * 10 : isSolved(line) ? line.difficulty * 5 : 0;
  return Object.fromEntries(
    KINDS.map((kind) => {
      const p = points[kind];
      const level = Math.min(MAX_LEVEL, 1 + Math.floor(p / LEVEL_POINTS));
      // pct: how far into the level, in percent; the top level reads full.
      return [kind, { level, points: p, pct: level === MAX_LEVEL ? 100 : p % LEVEL_POINTS }];
    }),
  );
}

/** Skill level per kind, all seven: { logic: { level, points, pct }, ... }. */
export const levelsFor = (history) => levelsOf(countingRounds(history));

function streakOf(rounds, today) {
  const dates = new Set(rounds.map((line) => line.date));
  const last = rounds.length ? rounds[rounds.length - 1].date : null;
  let day = dates.has(today) ? today : addDays(today, -1);
  let days = 0;
  while (day !== null && dates.has(day)) {
    days++;
    day = addDays(day, -1);
  }
  return { days, last };
}

/**
 * The streak: consecutive dates with a round, counted back from today, or from yesterday when today
 * has no round yet; 0 when the last round is older. `last` is the latest date with a round, or null.
 */
export const streakFor = (history, today) => streakOf(countingRounds(history), today);

function bestOf(rounds) {
  const best = {};
  for (const line of rounds) {
    if (!isSolved(line)) continue;
    if (!Object.hasOwn(best, line.kind) || line.time_s < best[line.kind]) best[line.kind] = line.time_s;
  }
  return best;
}

/** Best time per kind: the smallest time_s among counting rounds with every puzzle solved; only kinds with one. */
export const bestFor = (history) => bestOf(countingRounds(history));

function badgesOf(rounds) {
  const badges = {};
  const award = (id, date) => {
    if (!Object.hasOwn(badges, id)) badges[id] = date;
  };
  const solvedSlots = new Map();
  let cleans = 0;
  let xp = 0;
  let run = 0;
  let prev = null;
  for (const line of rounds) {
    if (isSolved(line)) {
      award('first-solve', line.date);
      if (line.puzzles === 3 && weekdayOf(line.date) === FRIDAY) award('tower', line.date);
      const slots = solvedSlots.get(line.date) || new Set();
      slots.add(line.slot);
      solvedSlots.set(line.date, slots);
      if (slots.has('day') && slots.has('long')) award('weekend-both', line.date);
    }
    if (isClean(line)) {
      cleans++;
      award('first-clean', line.date);
      if (cleans === 10) award('clean-10', line.date);
      if (cleans === 50) award('clean-50', line.date);
    }
    xp += xpFor(line);
    for (const rank of RANKS) if (rank.number >= 2 && xp >= rank.xp) award(`rank-${rank.number}`, line.date);
    if (line.date !== prev) {
      run = prev !== null && addDays(prev, 1) === line.date ? run + 1 : 1;
      prev = line.date;
      if (run === 7) award('streak-7', line.date);
      if (run === 30) award('streak-30', line.date);
    }
  }
  return badges;
}

/** The badges earned, { id: date of the round that earned it }, for the ids in BADGES. */
export const badgesFor = (history) => badgesOf(countingRounds(history));

const clampDifficulty = (d) => Math.min(MAX_DIFFICULTY, Math.max(MIN_DIFFICULTY, d));

function nextOf(rounds, today) {
  const first_play = rounds.length ? rounds[0].date : null;
  let difficulty = START_DIFFICULTY;
  // The first week is a warm-up at START_DIFFICULTY whose results don't move the dial: from the 8th
  // day on, only the rounds played from that day are walked.
  if (first_play !== null && daysBetween(first_play, today) >= FIRST_WEEK_DAYS) {
    const from = addDays(first_play, FIRST_WEEK_DAYS);
    for (const line of rounds) if (line.date >= from) difficulty = clampDifficulty(difficulty + (isWin(line) ? 1 : -1));
  }
  return {
    difficulty,
    long_difficulty: clampDifficulty(difficulty + 1),
    avoid_kind: rounds.length ? rounds[rounds.length - 1].kind : null,
    first_play,
  };
}

/**
 * Tomorrow's difficulty: 5 through the first 7 calendar days from the first play (a warm-up whose
 * results don't count); from the 8th day on, a walk over the counting rounds played from that day on, in date order (a clean or assisted result one notch up, any other one
 * notch down, clamped to 1..10 at every step). long_difficulty is one notch above; avoid_kind is the
 * kind of the latest counting round, so two days running never repeat it.
 */
export const nextFor = (history, today) => nextOf(countingRounds(history), today);

/**
 * The whole summary for a history: { xp, rank, levels, streak, best, badges, clean_solves, next, computed_at }.
 * @param {{ today?: string, now?: () => number }} [options] today: the Toronto date (defaults to now's); now: the clock
 */
export function summarize(history, { today, now = Date.now } = {}) {
  const day = isCalendarDate(today) ? today : torontoDate(now());
  const rounds = countingRounds(history);
  const xp = xpOf(rounds);
  return {
    xp,
    rank: rankFor(xp),
    levels: levelsOf(rounds),
    streak: streakOf(rounds, day),
    best: bestOf(rounds),
    badges: badgesOf(rounds),
    clean_solves: rounds.filter(isClean).length,
    next: nextOf(rounds, day),
    computed_at: new Date(now()).toISOString(),
  };
}

// ---- The store --------------------------------------------------------------------------------

export const gamesDir = (deskHome) => deskDir(deskHome, 'games');
export const progressPath = (deskHome) => path.join(gamesDir(deskHome), 'progress.json');

/**
 * The progress file, read and written like a desk's state (state-store.js): writes queued one at a
 * time with the read and the merge inside the same turn, atomic writes, a file that can't be read is
 * never written over (CorruptStateError), the 1 MB cap on { desk, history } as a page would send it
 * (StateTooLargeError, file untouched), and a sweep of `.progress.json.*.tmp` files a crash left behind.
 * @param {string} deskHome
 * @param {{ fsp?: typeof fs.promises, now?: () => number, log?: { error: Function }, sweepAgainAfter?: number }} [options]
 * @returns {{ desk: string, filePath: string, read: () => Promise<{ desk: string, history: object }>, write: (value: object) => Promise<object>, settled: () => Promise<void>, swept: Promise<number>, sweptAgain: Promise<number>, check: typeof checkProgressPut }}
 *   read waits for the saves already queued; write merges the value's history and resolves to the summary it wrote.
 */
export function createProgressStore(deskHome, { fsp = fs.promises, now = Date.now, log = console, sweepAgainAfter = STALE_TEMP_MS + 5000 } = {}) {
  const filePath = progressPath(deskHome);
  let queue = Promise.resolve();

  /** Removes `.progress.json.<random>.tmp` files older than STALE_TEMP_MS. Resolves to how many went. Never throws. */
  async function sweep() {
    const dir = path.dirname(filePath);
    const prefix = `.${path.basename(filePath)}.`;
    let removed = 0;
    try {
      for (const name of await fsp.readdir(dir)) {
        if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
        const file = path.join(dir, name);
        try {
          const st = await fsp.lstat(file);
          if (st.isFile() && now() - st.mtimeMs > STALE_TEMP_MS) {
            await fsp.rm(file, { force: true });
            removed++;
          }
        } catch {
          /* gone already */
        }
      }
    } catch {
      /* no folder yet */
    }
    return removed;
  }
  const swept = sweep();
  // Once more a minute later: a temp file from a crash just before this start is too new the first time.
  const sweptAgain = new Promise((resolve) => {
    const t = setTimeout(() => sweep().then(resolve), sweepAgainAfter);
    t.unref?.();
  });

  /** The file as { desk, history } ({} history when there is none). Throws CorruptStateError if it can't be used. */
  async function load() {
    let text;
    try {
      text = await fsp.readFile(filePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return { desk: 'games', history: {} };
      throw err;
    }
    let value;
    try {
      value = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (err) {
      // No quoted snippet of the file in the message (it goes to the-desk.log): see jsonErrorText.
      throw new CorruptStateError(`${filePath} is not valid JSON (${jsonErrorText(err)})`);
    }
    if (!isPlainObject(value)) throw new CorruptStateError(`${filePath} does not hold a JSON object`);
    if (value.history !== undefined && !isPlainObject(value.history)) throw new CorruptStateError(`${filePath} does not hold a history object`);
    return { desk: 'games', history: isPlainObject(value.history) ? value.history : {} };
  }

  /** For GET: waits for the saves already queued, so a tab switching in reads the round that just went out. */
  async function read() {
    await queue;
    return load();
  }

  /**
   * Saves a page's history, merged into the file as it is now (mergeHistory), with the summary for
   * today's Toronto date. Queued, so two saves never interleave and nothing lands between the read
   * and the write. Resolves to the summary written.
   */
  function write(value) {
    const run = queue.then(async () => {
      const { history: current } = await load();
      const history = mergeHistory(current, isPlainObject(value) ? value.history : undefined, { log });
      // The cap is on what a page sends (desk and history), not on the summary or the file's indentation.
      if (Buffer.byteLength(JSON.stringify({ desk: 'games', history })) > MAX_PROGRESS_BYTES) throw new StateTooLargeError(`${filePath} would pass ${MAX_PROGRESS_BYTES} bytes`);
      const summary = summarize(history, { today: torontoDate(now()), now });
      await writeFileAtomic(filePath, `${JSON.stringify({ desk: 'games', history, summary }, null, 2)}\n`, { fsp });
      return summary;
    });
    queue = run.catch(() => {});
    return run;
  }

  /** Resolves once every save queued so far has finished (for a clean stop). */
  const settled = () => queue;

  return { desk: 'games', filePath, read, write, settled, swept, sweptAgain, check: checkProgressPut };
}
