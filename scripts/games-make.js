#!/usr/bin/env node
// npm run games:make -- --format nonogram --difficulty 5 --date 2026-12-02 [--long] [--seed N] [--out file]
// Makes one day of the Games desk with the engine (server/games-engine.js) and writes it in the
// contract's shape (docs/notes/sprint-3-games-build.md).
//   --format      mini-grid, nonogram or iq-patterns (required)
//   --difficulty  1 to 10; default: summary.next.difficulty from $DESK_HOME/desks/games/progress.json
//                 (long_difficulty with --long), else 5
//   --date        YYYY-MM-DD; default: today in Toronto
//   --long        three puzzles (Friday's Tower, or the weekend's long game)
//   --seed        a whole number; default: a hash of date, format and difficulty, so a day is reproducible
//   --out         write here instead (a relative path is taken from where the command was typed)
// Without --out it writes $DESK_HOME/desks/games/today.json (today-long.json with --long on a
// Saturday or Sunday) and a copy in days/<date>.json (days/<date>-long.json). DESK_HOME defaults
// to ~/agent-house. The day is checked against the full Games contract (server/games-schema.js:
// the schemas plus the solver re-run) before anything is written; a failed check exits 1.
import path from 'node:path';
import { writeFileAtomic } from '../server/atomic-file.js';
import { deskDir, resolveDeskHome } from '../server/config.js';
import { ENGINE_VERSION, FORMATS, makeDay } from '../server/games-engine.js';
import { validateDay } from '../server/games-schema.js';
import { torontoDate } from '../server/news.js';
import { isCalendarDate, plain, readJsonFile, show } from '../server/schema-common.js';

const USAGE = 'Usage: npm run games:make -- --format <mini-grid|nonogram|iq-patterns> [--difficulty 1-10] [--date YYYY-MM-DD] [--long] [--seed N] [--out file]';
const OPTIONS = new Set(['format', 'difficulty', 'date', 'seed', 'out']);

function parseArgs(argv) {
  const opts = { long: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg === '--long') {
      opts.long = true;
      continue;
    }
    const m = /^--([a-z]+)(?:=(.*))?$/s.exec(arg);
    if (!m || !OPTIONS.has(m[1])) return { error: `Unknown option: ${plain(arg)}` };
    const value = m[2] !== undefined ? m[2] : argv[++i];
    if (value === undefined) return { error: `--${m[1]} needs a value` };
    opts[m[1]] = value;
  }
  return opts;
}

/** summary.next.difficulty (or long_difficulty) from progress.json when it exists and makes sense, else 5. */
async function defaultDifficulty(gamesDir, long) {
  const read = await readJsonFile(path.join(gamesDir, 'progress.json'));
  if (!read.ok || read.value === null || typeof read.value !== 'object') return 5;
  const next = read.value.summary?.next;
  const value = next && typeof next === 'object' ? next[long ? 'long_difficulty' : 'difficulty'] : undefined;
  return Number.isInteger(value) && value >= 1 && value <= 10 ? value : 5;
}

function fail(message) {
  console.error(`${USAGE}\n${message}`);
  process.exitCode = 1;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  console.log(USAGE);
  console.log('Writes one day of the Games desk, checked, in the contract shape.');
  console.log('Defaults: --date today in Toronto; --difficulty from $DESK_HOME/desks/games/progress.json (summary.next.difficulty, or');
  console.log('long_difficulty with --long), else 5; --seed a hash of date, format and difficulty (the same day again).');
  console.log('Without --out: $DESK_HOME/desks/games/today.json (today-long.json with --long on a Saturday or Sunday) plus a copy in days/.');
  console.log('DESK_HOME defaults to ~/agent-house.');
  process.exit(0);
}
if (opts.error) fail(opts.error);
else await main(opts);

async function main(opts) {
  if (!opts.format) return fail('--format is required');
  if (!FORMATS.includes(opts.format)) return fail(`--format must be one of ${FORMATS.join(', ')} (got ${show(opts.format)})`);
  const date = opts.date ?? torontoDate(Date.now());
  if (!isCalendarDate(date)) return fail(`--date must be a calendar day like 2026-12-02 (got ${show(opts.date)})`);
  const gamesDir = deskDir(resolveDeskHome(), 'games');
  let difficulty = 5;
  if (opts.difficulty !== undefined) {
    if (!/^(?:[1-9]|10)$/.test(opts.difficulty)) return fail(`--difficulty must be a whole number from 1 to 10 (got ${show(opts.difficulty)})`);
    difficulty = Number(opts.difficulty);
  } else difficulty = await defaultDifficulty(gamesDir, opts.long);
  let seed;
  if (opts.seed !== undefined) {
    // createRandom keeps 32 bits of a seed, so a bigger one would make the same puzzle under another name.
    if (!/^\d{1,10}$/.test(opts.seed) || Number(opts.seed) > 4294967295) return fail(`--seed must be a whole number from 0 to 4294967295 (got ${show(opts.seed)})`);
    seed = Number(opts.seed);
  }

  const day = makeDay({ format: opts.format, difficulty, date, long: opts.long, seed });
  const check = validateDay(day);
  if (!check.ok) {
    console.error(`invalid: the engine made a day that fails its own check (nothing written)\n${check.errors.map((e) => `  - ${e}`).join('\n')}`);
    process.exitCode = 1;
    return;
  }

  // `npm run` moves to the repo root; INIT_CWD is where the command was typed.
  const viaNpm = process.env.npm_lifecycle_event === 'games:make' && process.env.INIT_CWD;
  const baseDir = viaNpm ? process.env.INIT_CWD : process.cwd();
  const weekend = day.weekday === 'sat' || day.weekday === 'sun';
  const suffix = opts.long && weekend ? '-long' : '';
  const files = opts.out ? [path.resolve(baseDir, opts.out)] : [path.join(gamesDir, `today${suffix}.json`), path.join(gamesDir, 'days', `${date}${suffix}.json`)];
  const text = `${JSON.stringify(day, null, 2)}\n`;
  for (const file of files) await writeFileAtomic(file, text);

  const board = day.puzzles[0].board;
  const size = board.size ? `${board.size}×${board.size}` : board.rows ? `${board.rows}×${board.cols}` : board.type;
  console.log(plain(files[0], Infinity));
  const copy = files[1] ? `, copy in ${plain(path.relative(gamesDir, files[1]), Infinity)}` : '';
  console.log(`${day.title}: ${opts.format} ${size}, difficulty ${difficulty}, ${day.puzzles.length} ${day.puzzles.length === 1 ? 'puzzle' : 'puzzles'}, ${day.time_limit_s} s, ${day.weekday} ${date}, seed ${day.seed}, engine ${ENGINE_VERSION}${copy}`);
}
