// Which game GET /api/games/today serves (games.js), from under $DESK_HOME/desks/games.
// Never a blank page: a slot gets the agent's file, else a spare from the bank, else a sample.
//
//   today  today.json when it passes the Games contract (games-schema.js) and its `date` is today
//          in Toronto. Missing, late (another date) or invalid: a spare.
//   long   Saturday and Sunday only: today-long.json by the same rules, and it must say `long: true`
//          (three puzzles). Any other day the slot is null.
//
// A spare is a valid bank/*.json whose `long` fits the slot (false for a weekday or the weekend's
// today slot; true for Friday's Tower and the weekend's long slot), served with `date` and `weekday`
// set to today and `spare: true`. The pick drops the kind Snow played last (summary.next.avoid_kind,
// from progress.json) when something else is left, then takes one by a hash of the date and the slot
// over the names in order, so a day gets the same spare on every request and tomorrow a different
// one. With nothing usable in the bank, the repo's data/samples/games/ is used the same way, marked
// `spare: true, sample: true`. Only The Desk sets those two keys: the validator strips them from
// every file it reads.
//
// Files are stat'ed on every request and read again only when they change (watchedFile from
// edition-loader.js). Each change is logged once: a new live game gets a short line; a missing or
// late file one info line saying what is shown instead; an invalid file (or a bank file that is
// skipped) the reasons. Only the newest MAX_BANK_FILES names in a folder are looked at (noted once).
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './config.js';
import { reasons, watchedFile } from './edition-loader.js';
import { hash32, weekdayOf } from './games-engine.js';
import { gamesDir, nextFor } from './games-progress.js';
import { checkDayFile } from './games-schema.js';
import { torontoDate } from './news.js';
import { plain } from './schema-common.js';

/** The repo's checked bank (made by games:bank with fixed seeds): the last fallback. */
export const SAMPLE_GAMES_DIR = path.join(REPO_ROOT, 'data', 'samples', 'games');

/** At most this many files in bank/ (and in the samples) are looked at, the newest by name. */
export const MAX_BANK_FILES = 60;

/**
 * A bank file's name: letters, digits, dots, dashes and underscores ending in .json, as games:bank
 * names them (<format>-d<difficulty>[-long]-<seed>.json). The name goes into a log line and the
 * X-Desk-Games-Source header, so nothing else is looked at.
 */
export const BANK_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.json$/;

export const todayPath = (deskHome) => path.join(gamesDir(deskHome), 'today.json');
export const todayLongPath = (deskHome) => path.join(gamesDir(deskHome), 'today-long.json');
export const bankDir = (deskHome) => path.join(gamesDir(deskHome), 'bank');

const isWeekend = (weekday) => weekday === 'sat' || weekday === 'sun';
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * The spare for a day and slot among `candidates` ([{ name, value }], already the slot's `long`):
 * the ones whose `kind` isn't `avoidKind` (all of them when that leaves none), in name order, at
 * hash32("<date>/<slot>") modulo the count. The same date and slot always give the same pick. Null
 * with no candidates.
 */
export function pickSpare(candidates, { date, slot, avoidKind = null }) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  let pool = avoidKind ? candidates.filter((c) => c.value.kind !== avoidKind) : candidates;
  if (pool.length === 0) pool = candidates;
  pool = pool.slice().sort(byName);
  return pool[hash32(`${date}/${slot}`) % pool.length];
}

/**
 * @param {string} deskHome
 * @param {object} [options]
 * @param {{ error: Function, info?: Function }} [options.log]
 * @param {() => number} [options.now]        the moment that counts as "today" (Toronto)
 * @param {typeof fs.promises} [options.fsp]
 * @param {string} [options.samplesDir]        the repo's sample bank (tests point it elsewhere)
 * @param {{ read: () => Promise<{ history: object }> }} [options.progress]  the progress store, for avoid_kind
 * @returns {{ load: () => Promise<{ date: string, weekday: string, today: object | null, long: object | null, sources: { today: string, long: string | null } }> }}
 *   a source is "live", "spare:<file>", "sample:<file>" or "none" (nothing usable anywhere); the
 *   long slot's is null outside the weekend. Served days are fresh copies.
 */
export function createTodayLoader(deskHome, { log = console, now = Date.now, fsp = fs.promises, samplesDir = SAMPLE_GAMES_DIR, progress = null } = {}) {
  const info = typeof log.info === 'function' ? (msg) => log.info(msg) : () => {};
  const bank = bankDir(deskHome);

  /** Reads and checks a day file. Never throws; a valid one comes back without "spare" and "sample". */
  const checkGame = async (file) => {
    const r = await checkDayFile(file, { fsp });
    return r.ok ? { ok: true, errors: [], value: r.day } : r;
  };

  // ---- the two slots ---------------------------------------------------------------------

  const slots = {
    today: { name: 'today', file: todayPath(deskHome), check: watchedFile(todayPath(deskHome), checkGame, fsp), noted: null, starved: false },
    long: { name: 'long', file: todayLongPath(deskHome), check: watchedFile(todayLongPath(deskHome), checkGame, fsp), noted: null, starved: false },
  };

  // ---- the bank and the samples ---------------------------------------------------------

  /**
   * Scans one folder of day files: the valid ones as [{ name, value }], newest MAX_BANK_FILES names
   * first (noted once while there are more). Each file is checked again only when its stat changes;
   * an invalid one is logged once per change and skipped.
   */
  function scanner(dir, what) {
    const checks = new Map(); // file name -> checkIfChanged()
    let ignoringOlder = false;
    return async function scan() {
      let names;
      try {
        names = await fsp.readdir(dir);
      } catch {
        return []; // no folder yet
      }
      names = names.filter((n) => BANK_FILE.test(n)).sort().reverse();
      if (names.length > MAX_BANK_FILES) {
        if (!ignoringOlder) info(`The Desk: ${dir} has ${names.length} game files; it only looks at the newest ${MAX_BANK_FILES} by name (${names[MAX_BANK_FILES - 1]} onward) when it needs a spare.`);
        ignoringOlder = true;
        names = names.slice(0, MAX_BANK_FILES);
      } else {
        ignoringOlder = false;
      }
      const current = new Set(names);
      for (const name of checks.keys()) if (!current.has(name)) checks.delete(name);
      const found = [];
      for (const name of names) {
        const file = path.join(dir, name);
        if (!checks.has(name)) checks.set(name, watchedFile(file, checkGame, fsp));
        const { result, changed, missing } = await checks.get(name)();
        if (result.ok) found.push({ name, value: result.value });
        else if (changed && !missing) log.error(`The Desk: skipping ${file}, it isn't a valid ${what}:\n${reasons(file, result.errors)}`);
      }
      return found;
    };
  }
  const scanBank = scanner(bank, 'game for the bank');
  const scanSamples = scanner(samplesDir, 'sample game');

  /** summary.next.avoid_kind from Snow's progress, or null (no progress, or a file the progress route reports on its own). */
  async function avoidKind(date) {
    if (!progress) return null;
    try {
      const { history } = await progress.read();
      return nextFor(history, date).avoid_kind;
    } catch {
      return null;
    }
  }

  /**
   * The spare for a slot, or null. `day` lazily scans the bank, then the samples, and reads the
   * progress once per request, so the weekend's two slots share the work.
   */
  async function spare(day, slot, wantLong) {
    day.bank ??= scanBank();
    let pool = (await day.bank).filter((c) => c.value.long === wantLong);
    let sample = false;
    if (pool.length === 0) {
      day.samples ??= scanSamples();
      pool = (await day.samples).filter((c) => c.value.long === wantLong);
      sample = true;
    }
    if (pool.length === 0) return null;
    day.avoid ??= avoidKind(day.date);
    const pick = pickSpare(pool, { date: day.date, slot: slot.name, avoidKind: await day.avoid });
    const served = { ...structuredClone(pick.value), date: day.date, weekday: day.weekday, spare: true };
    if (sample) served.sample = true;
    return { day: served, source: `${sample ? 'sample' : 'spare'}:${pick.name}` };
  }

  const describe = (shown) => {
    if (!shown) return 'nothing (no usable spare in the bank or the repo\'s samples)';
    const [where, name] = shown.source.split(':');
    return where === 'sample' ? `a spare from the repo's samples (${name})` : `a spare from the bank (${name})`;
  };

  /**
   * One slot's answer: the live file when it is today's valid game (and the long game, for the long
   * slot), else a spare. Logged once per change of the file (and once more when the day turns, so
   * a file that went late at midnight is explained).
   */
  async function fill(slot, day, { wantLong, mustBeLong }) {
    const { result, changed, missing } = await slot.check();
    let status;
    let why = '';
    let errors = [];
    if (!result.ok) {
      status = missing ? 'missing' : 'invalid';
      why = 'a valid game';
      errors = result.errors;
    } else if (result.value.date !== day.date) {
      status = 'late';
    } else if (mustBeLong && result.value.long !== true) {
      status = 'invalid';
      why = 'the long game';
      errors = ['long: must be true, three puzzles, for the weekend\'s long game (got false)'];
    } else {
      status = 'live';
    }
    // Decided before anything else is awaited, so overlapping requests log once.
    const note = `${status}:${day.date}`;
    const shouldLog = changed || note !== slot.noted;
    slot.noted = note;

    if (status === 'live') {
      if (shouldLog) info(`The Desk: showing the ${plain(result.value.date)} ${slot.name === 'long' ? 'long game' : 'game'} from ${slot.file}.`);
      return { day: structuredClone(result.value), source: 'live' };
    }
    const shown = await spare(day, slot, wantLong);
    if (shouldLog) {
      const instead = describe(shown);
      if (status === 'missing') info(`The Desk: no ${slot.file}, so it shows ${instead}.`);
      else if (status === 'late') info(`The Desk: ${slot.file} is for ${plain(result.value.date)}, not today (${day.date}), so it shows ${instead}.`);
      else log.error(`The Desk: ${slot.file} isn't ${why}, so it shows ${instead}:\n${reasons(slot.file, errors)}`);
    }
    if (shown) {
      slot.starved = false;
      return shown;
    }
    // Nothing usable anywhere (the samples are in the repo, so only a test gets here): said once.
    if (!slot.starved && !shouldLog) log.error(`The Desk: no usable spare game for the ${slot.name} slot in ${bank} or ${samplesDir}, so it shows nothing.`);
    slot.starved = true;
    return { day: null, source: 'none' };
  }

  async function load() {
    const date = torontoDate(now());
    const weekday = weekdayOf(date);
    const day = { date, weekday, bank: null, samples: null, avoid: null };
    const today = await fill(slots.today, day, { wantLong: weekday === 'fri', mustBeLong: false });
    const long = isWeekend(weekday) ? await fill(slots.long, day, { wantLong: true, mustBeLong: true }) : { day: null, source: null };
    return { date, weekday, today: today.day, long: long.day, sources: { today: today.source, long: long.source } };
  }

  return { load };
}
