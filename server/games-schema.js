// The Games contract: checks the Games agent's day files (today.json, today-long.json, days/*.json,
// bank/*.json) against data/schema/games.schema.json, with each puzzle's board, solution and hint
// reveals against its format's schema (games-mini-grid, games-nonogram, games-iq-patterns), and
// progress.json against data/schema/progress.schema.json, plus the rules a schema can't say:
//   - the date is a real calendar day and the weekday is its weekday;
//   - long means exactly 3 puzzles, otherwise 1; puzzle ids are unique; the race pace fits the timer;
//   - THE SOLVER RE-RUN: the engine's checkDay runs on every puzzle, so a board with two solutions,
//     a wrong solution, a broken board or hints that give the whole answer are refused whatever
//     `solutions_found` says;
//   - any `url` anywhere in the file is a whole https:// link (Phase 1 files have none);
//   - in progress.json every key equals its line's <date>/<slot>/<round>, dates and times are real,
//     and solved is at most puzzles.
// A far too long list (puzzles, a puzzle's hints, Wila's tips) is refused before ajv runs, so a
// runaway file is cheap to check. A value gets one line where that can be managed: the engine's
// lines are dropped where the schema already spoke, and a puzzle whose board, solution or format
// failed the schema gets no engine lines at all. Like News, only The Desk may mark a file as a
// `spare` (served from the bank) or a `sample` (from the repo): a valid file comes back with both
// keys removed. Used by `npm run validate-games`, `games:make`, `games:bank` and, from G-3, the server.
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './config.js';
import { ID_PATTERN, checkDay } from './games-engine.js';
import {
  DATE_PARTS,
  DATE_TIME_PARTS,
  MAX_ERRORS,
  MAX_FILE_BYTES,
  VISIBLE_CHAR_PATTERN,
  capErrors,
  createAjv,
  describeError,
  isCalendarDate,
  isDateTime,
  linkProblem,
  plain,
  readJsonFile,
  readablePath,
  show,
  tooLongError,
} from './schema-common.js';

const SCHEMA_DIR = path.join(REPO_ROOT, 'data', 'schema');
export const GAMES_SCHEMA_PATH = path.join(SCHEMA_DIR, 'games.schema.json');
export const GAMES_FORMAT_SCHEMA_PATHS = {
  'mini-grid': path.join(SCHEMA_DIR, 'games-mini-grid.schema.json'),
  nonogram: path.join(SCHEMA_DIR, 'games-nonogram.schema.json'),
  'iq-patterns': path.join(SCHEMA_DIR, 'games-iq-patterns.schema.json'),
};
export const PROGRESS_SCHEMA_PATH = path.join(SCHEMA_DIR, 'progress.schema.json');

export const MAX_GAMES_BYTES = MAX_FILE_BYTES;
/** progress.json holds at most this many history lines (the PUT cap in the build note). */
export const MAX_HISTORY_LINES = 20000;
/** A long game (Friday's Tower, the weekend's long game) has exactly this many puzzles. */
export const LONG_PUZZLES = 3;

const readSchema = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// games.schema.json applies a format's schema to each puzzle by `format` (if/then with a $ref),
// so the three format schemas are registered first.
const ajv = createAjv();
for (const file of Object.values(GAMES_FORMAT_SCHEMA_PATHS)) ajv.addSchema(readSchema(file));
const gamesSchema = readSchema(GAMES_SCHEMA_PATH);
const checkGamesSchema = ajv.compile(gamesSchema);
const progressSchema = readSchema(PROGRESS_SCHEMA_PATH);
const checkProgressSchema = ajv.compile(progressSchema);

// The limits, read from the schemas so messages can't drift from them.
const dayProps = gamesSchema.properties;
const puzzleProps = gamesSchema.$defs.puzzle.properties;
const wilaProps = gamesSchema.$defs.wila.properties;
const lineProps = progressSchema.$defs.line.properties;
export const MAX_PUZZLES = dayProps.puzzles.maxItems;
export const MAX_HINTS = puzzleProps.hints.maxItems;
export const MAX_TIPS = wilaProps.teammate_tips.maxItems;
export const WEEKDAYS = dayProps.weekday.enum;
export const KINDS = dayProps.kind.enum;
export const FORMATS = puzzleProps.format.enum;
export const SLOTS = lineProps.slot.enum;
export const MODES = lineProps.mode.enum;
export const RESULTS = lineProps.result.enum;
/** Text lengths (characters) and number ranges from the schemas. */
export const LIMITS = {
  title: dayProps.title.maxLength,
  note: dayProps.note.maxLength,
  rules: puzzleProps.rules.maxLength,
  hint: gamesSchema.$defs.hint.properties.text.maxLength,
  nudge: wilaProps.nudge.maxLength,
  tip: wilaProps.teammate_tips.items.maxLength,
  difficulty: [dayProps.difficulty.minimum, dayProps.difficulty.maximum],
  time_limit_s: [dayProps.time_limit_s.minimum, dayProps.time_limit_s.maximum],
  race_pace_s: [wilaProps.race_pace_s.minimum, wilaProps.race_pace_s.maximum],
  round: [lineProps.round.minimum, lineProps.round.maximum],
};

const PATTERNS = {
  '^\\d{4}-\\d{2}-\\d{2}$': 'must be a date like YYYY-MM-DD',
  [ID_PATTERN.source]: 'must be 1 to 40 letters, digits, dashes or underscores',
  [VISIBLE_CHAR_PATTERN]: 'must not be empty or only spaces',
  '^[#.]{5,10}$': 'must be 5 to 10 characters, # for a filled square and . for an empty one',
  [DATE_TIME_PARTS.source]: 'must be a date and time with a timezone, like 2026-12-02T13:05:00Z or 2026-12-02T08:05:00-05:00',
};

const NOUNS = {
  puzzles: { one: 'puzzle', many: 'puzzles', overflow: '1, or 3 for a long game' },
  hints: { one: 'hint', many: 'hints', overflow: 'keep the first 12' },
  teammate_tips: { one: 'tip', many: 'tips', overflow: 'keep the 6 best' },
  options: { one: 'option', many: 'options' },
  row_clues: { one: 'clue', many: 'clues' },
  col_clues: { one: 'clue', many: 'clues' },
  givens: { one: 'row', many: 'rows' },
  grid: { one: 'row', many: 'rows' },
};

const GAMES_WORDS = { root: 'games', patterns: PATTERNS, nouns: NOUNS };
const PROGRESS_WORDS = { root: 'progress', patterns: PATTERNS, nouns: NOUNS };

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const unescapePointer = (part) => part.replace(/~1/g, '/').replace(/~0/g, '~');

/**
 * Runs a compiled schema and turns its errors into plain lines, one per value: the first error at
 * a place wins (ajv's if/then can say "<= 4" and "<= 6" about one number), and ajv's own
 * `must match "then" schema` lines are dropped (the lines inside the branch say what's wrong).
 * `claimed` lists the places the lines are about (a missing field counts as its own place), so
 * the engine's lines about the same places can be left out.
 * `where` can rewrite a place (progress.json's history keys are quoted).
 */
function schemaReport(check, data, words, where = (e) => readablePath(e.instancePath, words.root)) {
  if (check(data)) return { lines: [], claimed: [] };
  const lines = new Set();
  const claimed = new Set();
  for (const e of check.errors) {
    if (e.keyword === 'if') continue;
    const at = where(e);
    const claim = e.keyword === 'required' ? (e.instancePath ? `${at}.${e.params.missingProperty}` : e.params.missingProperty) : at;
    if (claimed.has(claim)) continue;
    claimed.add(claim);
    const standard = readablePath(e.instancePath, words.root);
    const line = describeError(e, data, words);
    lines.add(at === standard ? line : `${at}${line.slice(standard.length)}`);
    if (lines.size >= MAX_ERRORS) break;
  }
  return { lines: [...lines], claimed: [...claimed] };
}

const isUnder = (at, place) => at === place || at.startsWith(`${place}.`) || at.startsWith(`${place}[`);

// ---- The day file ------------------------------------------------------------------------

// Far too long lists, found before ajv runs: puzzles first, then (only when it can be walked)
// each puzzle's hints, and Wila's tips.
function tooLongLists(day) {
  const lines = [];
  const puzzles = tooLongError(day.puzzles, 'puzzles', MAX_PUZZLES, 'puzzles', NOUNS.puzzles.overflow);
  if (puzzles) lines.push(puzzles);
  else if (Array.isArray(day.puzzles)) {
    day.puzzles.forEach((puzzle, i) => {
      const hints = isObject(puzzle) && tooLongError(puzzle.hints, `puzzles[${i}].hints`, MAX_HINTS, 'hints', NOUNS.hints.overflow);
      if (hints) lines.push(hints);
    });
  }
  const tips = isObject(day.wila) && tooLongError(day.wila.teammate_tips, 'wila.teammate_tips', MAX_TIPS, 'tips', NOUNS.teammate_tips.overflow);
  if (tips) lines.push(tips);
  return lines;
}

const OTHER_DESKS = { news: 'a News file: run npm run validate-news', 'product-feed': 'a Product Feed file: run npm run validate-feed' };

/**
 * The engine's check of the whole day (docs/notes/sprint-3-games-build.md: the solver re-run,
 * the solution against the board, every hint, plus the date's weekday, long ⇔ 3 puzzles, unique
 * ids and the race pace), with the lines the schema already covered left out: a line about a
 * place the schema reported, or anything about a puzzle whose board, solution or format failed
 * the schema (the engine can't say anything useful about those until they are fixed).
 */
function engineLines(day, claimed) {
  const result = checkDay(day);
  if (result.ok) return [];
  const broken = new Set();
  for (const place of claimed) {
    const m = /^puzzles\[(\d+)\](?:$|\.(?:board|solution|format)(?:$|[.[]))/.exec(place);
    if (m) broken.add(m[1]);
  }
  return result.errors.filter((line) => {
    const end = line.indexOf(': ');
    if (end === -1) return true;
    const at = line.slice(0, end);
    const puzzle = /^puzzles\[(\d+)\]/.exec(at);
    if (puzzle && broken.has(puzzle[1])) return false;
    // The engine describes a hint's reveals as one whole ("must be { row, col, value } with ...");
    // when the schema already faulted one of its fields, that line says nothing new.
    if (at.endsWith('.reveals') && claimed.some((place) => place.startsWith(`${at}.`))) return false;
    return !claimed.some((place) => isUnder(at, place));
  });
}

const MAX_DEPTH = 64;

// Every string under a key named `url`, anywhere in the file, must be a whole https:// link
// (the page links only to https://). Nothing deeper than MAX_DEPTH is walked: such a file is refused.
function linkLines(value) {
  const errors = [];
  const walk = (node, at, depth) => {
    if (node === null || typeof node !== 'object') return;
    if (depth > MAX_DEPTH) {
      errors.push(`${at}: nested too deep to check (more than ${MAX_DEPTH} levels)`);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${at}[${i}]`, depth + 1));
      return;
    }
    for (const key of Object.keys(node)) {
      const where = at ? `${at}.${plain(key, 40)}` : plain(key, 40);
      const item = node[key];
      if (key === 'url' && typeof item === 'string') {
        if (!item.startsWith('https://')) errors.push(`${where}: must start with https:// (got ${show(item)})`);
        else {
          const problem = linkProblem(item);
          if (problem) errors.push(`${where}: ${problem}`);
        }
      } else walk(item, where, depth + 1);
    }
  };
  walk(value, '', 0);
  return errors;
}

/**
 * Checks a parsed day file (today.json, today-long.json, a days/ or bank/ file). Never throws.
 * @returns {{ ok: boolean, errors: string[] }} errors are short, readable lines, at most MAX_ERRORS.
 */
export function validateDay(day) {
  if (!isObject(day)) return { ok: false, errors: ['games: must be a JSON object'] };
  const tooLong = tooLongLists(day);
  if (tooLong.length) return { ok: false, errors: tooLong };
  const schema = schemaReport(checkGamesSchema, day, GAMES_WORDS);
  const errors = capErrors([
    // Another desk's file checked here by mistake: say which command to run instead.
    ...(OTHER_DESKS[day.desk] ? [`this looks like ${OTHER_DESKS[day.desk]}`] : []),
    ...schema.lines,
    ...engineLines(day, schema.claimed),
    ...linkLines(day),
  ]);
  return { ok: errors.length === 0, errors };
}

// ---- progress.json -----------------------------------------------------------------------

// "/history/2026-12-02~1day~11/result" -> 'history["2026-12-02/day/1"].result': a key is the file's
// own text, so it is quoted and escaped like any other value.
function progressWhere(error) {
  const parts = error.instancePath.split('/').slice(1).map(unescapePointer);
  if (parts[0] !== 'history' || parts.length < 2) return readablePath(error.instancePath, PROGRESS_WORDS.root);
  const rest = parts.slice(2).reduce((out, part) => (/^\d+$/.test(part) ? `${out}[${part}]` : out ? `${out}.${part}` : part), '');
  return `history[${show(parts[1])}]${rest ? `.${rest}` : ''}`;
}

// The rules on a history line the schema can't say, on values that already passed its patterns.
function historyLines(history) {
  if (!isObject(history)) return [];
  const errors = [];
  for (const key of Object.keys(history)) {
    const line = history[key];
    if (!isObject(line)) continue;
    const at = (field) => `history[${show(key)}]${field ? `.${field}` : ''}`;
    if (typeof line.date === 'string' && DATE_PARTS.test(line.date) && !isCalendarDate(line.date)) errors.push(`${at('date')}: must be a real calendar date like YYYY-MM-DD (got ${show(line.date)})`);
    if (typeof line.at === 'string' && DATE_TIME_PARTS.test(line.at) && !isDateTime(line.at)) errors.push(`${at('at')}: must be a real date and time, like 2026-12-02T13:05:00Z (got ${show(line.at)})`);
    if (isInt(line.solved, lineProps.solved.minimum, lineProps.solved.maximum) && (line.puzzles === 1 || line.puzzles === LONG_PUZZLES) && line.solved > line.puzzles) errors.push(`${at('solved')}: must be at most puzzles, ${line.puzzles} (got ${line.solved})`);
    if (isCalendarDate(line.date) && SLOTS.includes(line.slot) && isInt(line.round, LIMITS.round[0], LIMITS.round[1])) {
      const want = `${line.date}/${line.slot}/${line.round}`;
      if (key !== want) errors.push(`${at()}: its key must be ${show(want)}, the line's <date>/<slot>/<round>`);
    }
  }
  return errors;
}

/**
 * Checks a parsed progress.json. Never throws.
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateProgress(progress) {
  if (!isObject(progress)) return { ok: false, errors: ['progress: must be a JSON object'] };
  if (isObject(progress.history)) {
    const count = Object.keys(progress.history).length;
    if (count > MAX_HISTORY_LINES) return { ok: false, errors: [`history: far too long (${count} lines); at most ${MAX_HISTORY_LINES} allowed, so nothing else was checked`] };
  }
  const schema = schemaReport(checkProgressSchema, progress, PROGRESS_WORDS, progressWhere);
  const errors = capErrors([
    ...(Object.hasOwn(progress, 'puzzles') && !Object.hasOwn(progress, 'history') ? ['this looks like a day of games, not progress.json'] : []),
    ...schema.lines,
    ...historyLines(progress.history),
  ]);
  return { ok: errors.length === 0, errors };
}

// ---- Files -------------------------------------------------------------------------------

/** Only The Desk may say a day is a spare (from the bank) or a sample (from the repo): an agent's file never can, so both keys are dropped. */
export function withoutDeskMarks(value) {
  const { sample, spare, ...rest } = value;
  return rest;
}

/** True for a file the CLI checks as progress.json: the name decides. Anything else is a day file. */
export function isProgressFile(filePath) {
  return path.basename(String(filePath)).toLowerCase() === 'progress.json';
}

const readGamesFile = (filePath, options) => readJsonFile(filePath, { maxBytes: MAX_GAMES_BYTES, ...options });

function checkValue(value, kind) {
  if (kind === 'progress') {
    const result = validateProgress(value);
    return result.ok ? { ...result, progress: value } : result;
  }
  const result = validateDay(value);
  return result.ok ? { ...result, day: withoutDeskMarks(value) } : result;
}

// A valid file also comes back with its bytes exactly as read (the server keeps a copy of them).
async function checkFile(filePath, kind, options) {
  const read = await readGamesFile(filePath, options);
  if (!read.ok) return read;
  const result = checkValue(read.value, kind);
  return result.ok ? { ...result, bytes: read.bytes } : result;
}

/**
 * Reads, parses and checks a day file. Never throws.
 * @param {string} filePath
 * @param {{ maxBytes?: number, fsp?: typeof fs.promises }} [options]
 * @returns {Promise<{ ok: boolean, errors: string[], day?: object, bytes?: Buffer }>} day has any "spare" and
 *   "sample" keys removed; bytes is the file exactly as read.
 */
export function checkDayFile(filePath, options = {}) {
  return checkFile(filePath, 'day', options);
}

/**
 * Reads, parses and checks a progress.json. Never throws.
 * @returns {Promise<{ ok: boolean, errors: string[], progress?: object, bytes?: Buffer }>}
 */
export function checkProgressFile(filePath, options = {}) {
  return checkFile(filePath, 'progress', options);
}

/**
 * For the CLI: checks a Games desk file as progress.json or as a day file, by its name.
 * @returns {Promise<{ ok: boolean, errors: string[], kind: 'day' | 'progress', day?: object, progress?: object }>}
 */
export async function checkGamesFile(filePath, options = {}) {
  const kind = isProgressFile(filePath) ? 'progress' : 'day';
  return { ...(await checkFile(filePath, kind, options)), kind };
}
