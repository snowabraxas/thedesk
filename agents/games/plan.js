// The Games agent's decisions, as pure functions (no files, no clock), so run.js and the tests
// share them: which games a date gets, which format each one uses, what difficulty to ask the
// engine for, the line Wila says, and the check that Claude changed nothing but `wila`.
import path from 'node:path';
import { FORMATS, KINDS, hash32, weekdayOf } from '../../server/games-engine.js';
import { checkDayFile } from '../../server/games-schema.js';
import { plain, readJsonFile } from '../../server/schema-common.js';

/** The format each kind maps to, for avoiding yesterday's kind (a number sequence is an IQ day too). */
export const KIND_FORMAT = { logic: 'mini-grid', spatial: 'nonogram', patterns: 'iq-patterns', numbers: 'iq-patterns' };

/** The bank is topped up when it holds fewer than this many valid spares (the PRD's "at least 7"). */
export const BANK_MIN = { small: 7, long: 2 };

/** The difficulty when progress.json has none yet (games-make's default). */
export const START_DIFFICULTY = 5;

export const isWeekend = (weekday) => weekday === 'sat' || weekday === 'sun';

/**
 * The day's games, from the date's weekday: Monday to Thursday one small game (today.json);
 * Friday the long game, in today.json; Saturday and Sunday a small one (today.json) and a long
 * one (today-long.json). Each slot names its file and its dated copy under days/, relative to
 * the desk folder.
 * @returns {{ date: string, weekday: string, slots: { slot: 'today' | 'long', long: boolean, file: string, copy: string }[] }}
 */
export function planFor(date) {
  const weekday = weekdayOf(date);
  if (!weekday) throw new TypeError(`planFor needs a calendar date like 2026-12-07 (got ${plain(String(date))})`);
  const slots = [{ slot: 'today', long: weekday === 'fri', file: 'today.json', copy: path.join('days', `${date}.json`) }];
  if (isWeekend(weekday)) slots.push({ slot: 'long', long: true, file: 'today-long.json', copy: path.join('days', `${date}-long.json`) });
  return { date, weekday, slots };
}

/** The calendar day before `date`. */
export function previousDay(date) {
  if (!weekdayOf(date)) throw new TypeError(`previousDay needs a calendar date (got ${plain(String(date))})`);
  const [y, m, d] = date.split('-').map(Number);
  const at = new Date(Date.UTC(2000, 0, 1));
  at.setUTCFullYear(y, m - 1, d - 1);
  return at.toISOString().slice(0, 10);
}

/**
 * Yesterday's kind from the desk's own files, for when progress.json has no round on record
 * (no progress yet, or Snow hasn't played): days/<yesterday>.json when it is a valid day file.
 * Null when it is missing or invalid (then nothing is avoided). Never throws.
 * @returns {Promise<{ kind: string, file: string } | null>}
 */
export async function yesterdayKind(gamesDir, date) {
  const file = path.join(gamesDir, 'days', `${previousDay(date)}.json`);
  const r = await checkDayFile(file);
  return r.ok ? { kind: r.day.kind, file } : null;
}

/** The first Friday strictly after `date` (Thursday night prepares the next morning's game). */
export function fridayAfter(date) {
  if (!weekdayOf(date)) throw new TypeError(`fridayAfter needs a calendar date (got ${plain(String(date))})`);
  const [y, m, d] = date.split('-').map(Number);
  const at = new Date(Date.UTC(2000, 0, 1));
  at.setUTCFullYear(y, m - 1, d);
  const ahead = ((5 - at.getUTCDay() + 7) % 7) || 7;
  at.setUTCDate(at.getUTCDate() + ahead);
  return at.toISOString().slice(0, 10);
}

/**
 * The formats to try for a slot, best first: the pool is every format minus the one that
 * `avoidKind` (yesterday's kind) maps to and minus `avoidFormats` (the weekend's other game),
 * unless that leaves nothing, in which case every format stays. The pick inside the pool is
 * hash32("<date>/<slot>") modulo its size, so a rerun on the same day makes the same choice and
 * tomorrow a different one; the rest of the pool follows in order, then the dropped formats, so
 * a day whose first choice fails the engine's own check still gets a game.
 * @param {{ date: string, slot: string, avoidKind?: string | null, avoidFormats?: string[] }} options
 * @returns {string[]} every format, in the order to try
 */
export function formatOrder({ date, slot, avoidKind = null, avoidFormats = [] }) {
  const dropped = new Set(avoidFormats);
  if (avoidKind && KIND_FORMAT[avoidKind]) dropped.add(KIND_FORMAT[avoidKind]);
  let pool = FORMATS.filter((f) => !dropped.has(f));
  if (pool.length === 0) pool = FORMATS.slice();
  const start = hash32(`${date}/${slot}`) % pool.length;
  const ordered = [...pool.slice(start), ...pool.slice(0, start)];
  for (const f of FORMATS) if (!ordered.includes(f)) ordered.push(f);
  return ordered;
}

/** The first choice of formatOrder. */
export const pickFormat = (options) => formatOrder(options)[0];

const isDifficulty = (v) => Number.isInteger(v) && v >= 1 && v <= 10;

/**
 * summary.next from progress.json: the difficulty for a small game, the long game's, and the kind
 * to avoid (yesterday's). Anything missing or odd falls back (5, 5 and null), as games-make does.
 * Never throws.
 * @returns {Promise<{ difficulty: number, long_difficulty: number, avoid_kind: string | null, found: boolean }>}
 */
export async function readNext(gamesDir) {
  const fallback = { difficulty: START_DIFFICULTY, long_difficulty: START_DIFFICULTY, avoid_kind: null, found: false };
  const read = await readJsonFile(path.join(gamesDir, 'progress.json'));
  if (!read.ok || read.value === null || typeof read.value !== 'object') return fallback;
  const next = read.value.summary?.next;
  if (!next || typeof next !== 'object') return fallback;
  return {
    difficulty: isDifficulty(next.difficulty) ? next.difficulty : START_DIFFICULTY,
    long_difficulty: isDifficulty(next.long_difficulty) ? next.long_difficulty : START_DIFFICULTY,
    avoid_kind: KINDS.includes(next.avoid_kind) ? next.avoid_kind : null,
    found: true,
  };
}

/** "about 8 minutes" for a time limit in seconds. */
export const minutesOf = (seconds) => Math.max(1, Math.round(seconds / 60));

/**
 * One sentence for Wila (brief.txt) from the day's final file(s): a single game's own nudge
 * (Claude's when it was kept, else the engine's); on a weekend one sentence covering both games,
 * built from each file's kind and time limit.
 */
export function briefLine(days) {
  if (days.length === 1) return days[0].wila.nudge;
  const small = days.find((d) => !d.long) ?? days[0];
  const long = days.find((d) => d.long) ?? days[1];
  return `Two games today: a small ${small.kind} one, about ${minutesOf(small.time_limit_s)} minutes, and a long ${long.kind} run, about ${minutesOf(long.time_limit_s)}.`;
}

/** The day without its `wila` block: what Claude may not change. */
export function withoutWila(day) {
  const { wila, ...rest } = day;
  return rest;
}

/** JSON with every object's keys sorted, so two files that say the same thing compare equal whatever their order. */
export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/**
 * Whether Claude's rewrite of a day file can stand: the file (already valid by the contract)
 * says the same as the snapshot in everything but `wila`, and the lines it wrote are real text
 * (not blank, no hidden or control characters). Returns null when it can, else why not.
 */
export function wilaOnlyChange(before, after) {
  if (stableJson(withoutWila(before)) !== stableJson(withoutWila(after))) return 'something other than wila changed';
  const { nudge, teammate_tips: tips } = after.wila;
  const bad = (text) => typeof text !== 'string' || text.trim() === '' || plain(text, Infinity) !== text;
  if (bad(nudge)) return 'wila.nudge is blank or has hidden characters';
  if (!Array.isArray(tips)) return 'wila.teammate_tips must be a list';
  const i = tips.findIndex(bad);
  if (i !== -1) return `wila.teammate_tips[${i}] is blank or has hidden characters`;
  return null;
}

/** "logic d5 mini-grid, 8 min" or "long spatial d6 nonogram (3 puzzles), 25 min": one game in a log line. */
export function describeDay(day) {
  const format = day.puzzles[0].format;
  const count = day.puzzles.length;
  return `${day.long ? 'long ' : ''}${day.kind} d${day.difficulty} ${format}${count > 1 ? ` (${count} puzzles)` : ''}, ${minutesOf(day.time_limit_s)} min`;
}
