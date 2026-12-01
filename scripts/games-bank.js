#!/usr/bin/env node
// npm run games:bank [-- --count 9 --out dir]
// Fills the Games desk's bank of spare puzzles: $DESK_HOME/desks/games/bank/ (or --out) gets at
// least `count` small day files across the formats (3 per format at difficulties 3, 5 and 7 by
// default, then 4, 6, 8 and the rest when more are asked for) plus 2 long games (difficulties 5
// and 6). Each file is a complete, checked day file, named <format>-d<difficulty>-<seed>.json
// (long ones <format>-d<difficulty>-long-<seed>.json), checked against the full Games contract
// (server/games-schema.js). Seeds come from the file's own name, so a rerun makes the same names
// and skips the files already there. The date is the day it was made; the server rewrites it when
// it serves a spare. DESK_HOME defaults to ~/agent-house.
//
// The Games agent's runner (agents/games/run.js) imports countBank and fillBank to keep the bank
// topped up each morning; the command line below is the same code.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileAtomic } from '../server/atomic-file.js';
import { deskDir, resolveDeskHome } from '../server/config.js';
import { FORMATS, hash32, makeDay } from '../server/games-engine.js';
import { validateDay } from '../server/games-schema.js';
import { torontoDate } from '../server/news.js';
import { plain, readJsonFile, show } from '../server/schema-common.js';

const USAGE = 'Usage: npm run games:bank [-- --count 9] [--out dir]';
export const DEFAULT_COUNT = 9;
const MAX_COUNT = 200;
export const LONG_GAMES = [
  { format: 'nonogram', difficulty: 5 },
  { format: 'mini-grid', difficulty: 6 },
];
// Difficulties per round: the first round gives 3 per format at 3, 5 and 7.
const ROUNDS = [[3, 5, 7], [4, 6, 8], [2, 9], [1, 10]];

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return { help: true };
    const m = /^--(count|out)(?:=(.*))?$/s.exec(arg);
    if (!m) return { error: `Unknown option: ${plain(arg)}` };
    const value = m[2] !== undefined ? m[2] : argv[++i];
    if (value === undefined) return { error: `--${m[1]} needs a value` };
    opts[m[1]] = value;
  }
  return opts;
}

/** The small targets in order: each round covers every format at the round's difficulties; later rounds repeat with a new index. */
export function* smallTargets() {
  for (let round = 0; ; round++) {
    for (const difficulty of ROUNDS[round % ROUNDS.length]) {
      for (const format of FORMATS) yield { format, difficulty, long: false, index: Math.floor(round / ROUNDS.length) };
    }
  }
}

export function* longTargets() {
  for (let index = 0; ; index++) for (const game of LONG_GAMES) yield { ...game, long: true, index };
}

export const seedOf = ({ format, difficulty, long, index }) => hash32(`bank|${format}|d${difficulty}|${long ? 'long' : 'small'}|${index}`);
export const nameOf = (target) => `${target.format}-d${target.difficulty}${target.long ? '-long' : ''}-${seedOf(target)}.json`;

/**
 * What a bank folder holds: how many valid small and long day files, the names of every .json
 * there (valid or not, so a rerun never writes over one), and the invalid ones with a reason.
 * A missing folder counts as empty. Never throws.
 * @returns {Promise<{ small: number, long: number, present: Set<string>, invalid: { name: string, reason: string }[] }>}
 */
export async function countBank(dir) {
  const present = new Set();
  const invalid = [];
  let small = 0;
  let long = 0;
  let names = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    names = [];
  }
  for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
    present.add(name);
    const read = await readJsonFile(path.join(dir, name));
    const check = read.ok ? validateDay(read.value) : read;
    if (!check.ok) {
      invalid.push({ name, reason: check.errors[0] });
      continue;
    }
    if (read.value.long === true) long++;
    else small++;
  }
  return { small, long, present, invalid };
}

/**
 * Fills `dir` until it holds at least `count` valid small day files and LONG_GAMES.length long
 * ones, the way `npm run games:bank` does: the same names and seeds, files already there kept.
 * `log` gets one line per target ("made: <name>" or "kept: <name>"); `error` one per failure.
 * @param {string} dir
 * @param {{ count?: number, date?: string, log?: (line: string) => void, error?: (line: string) => void, counted?: Awaited<ReturnType<typeof countBank>> }} [options]
 *   counted: a countBank(dir) result already in hand, so the folder isn't read twice
 * @returns {Promise<{ small: number, long: number, made: number, failed: boolean, invalid: { name: string, reason: string }[] }>}
 */
export async function fillBank(dir, { count = DEFAULT_COUNT, date = torontoDate(Date.now()), log = () => {}, error = () => {}, counted } = {}) {
  await fs.promises.mkdir(dir, { recursive: true });
  const { present, invalid, ...have } = counted ?? (await countBank(dir));
  let { small, long } = have;
  let made = 0;
  let failed = false;

  const make = async (target) => {
    const name = nameOf(target);
    if (present.has(name)) return `kept: ${name}`;
    const day = makeDay({ format: target.format, difficulty: target.difficulty, date, long: target.long, seed: seedOf(target) });
    const check = validateDay(day);
    if (!check.ok) return { failed: `invalid: the engine made ${name} but it fails its own check (not written): ${check.errors[0]}` };
    await writeFileAtomic(path.join(dir, name), `${JSON.stringify(day, null, 2)}\n`);
    present.add(name);
    return `made: ${name}`;
  };

  const fill = async (targets, want, have) => {
    let tried = 0;
    for (const target of targets) {
      if (have >= want || tried >= want * 3 + 6) break;
      tried++;
      const name = nameOf(target);
      const wasThere = present.has(name);
      const result = await make(target);
      if (typeof result !== 'string') {
        error(result.failed);
        failed = true;
        continue;
      }
      if (!wasThere) {
        have++;
        made++;
      }
      log(result);
    }
    return have;
  };
  small = await fill(smallTargets(), count, small);
  long = await fill(longTargets(), LONG_GAMES.length, long);
  return { small, long, made, failed, invalid };
}

function fail(message) {
  console.error(`${USAGE}\n${message}`);
  process.exitCode = 1;
}

async function main(opts) {
  let count = DEFAULT_COUNT;
  if (opts.count !== undefined) {
    if (!/^\d{1,3}$/.test(opts.count) || Number(opts.count) < 1 || Number(opts.count) > MAX_COUNT) return fail(`--count must be a whole number from 1 to ${MAX_COUNT} (got ${show(opts.count)})`);
    count = Number(opts.count);
  }
  const viaNpm = process.env.npm_lifecycle_event === 'games:bank' && process.env.INIT_CWD;
  const baseDir = viaNpm ? process.env.INIT_CWD : process.cwd();
  const dir = opts.out ? path.resolve(baseDir, opts.out) : path.join(deskDir(resolveDeskHome(), 'games'), 'bank');
  await fs.promises.mkdir(dir, { recursive: true });

  // What's there already: valid files count, invalid ones are reported and left alone.
  const counted = await countBank(dir);
  for (const { name, reason } of counted.invalid) console.error(`invalid: ${plain(name)} (left alone, not counted): ${reason}`);

  const { small, long, failed } = await fillBank(dir, { count, counted, log: (line) => console.log(line), error: (line) => console.error(line) });

  console.log(`bank: ${small} small and ${long} long valid ${small + long === 1 ? 'file' : 'files'} in ${plain(dir, Infinity)}`);
  if (small < count || long < LONG_GAMES.length || failed) {
    console.error(`bank: wanted at least ${count} small and ${LONG_GAMES.length} long`);
    process.exitCode = 1;
  }
}

function runDirectly() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (runDirectly()) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    console.log('Fills $DESK_HOME/desks/games/bank/ (or --out) with at least <count> small checked day files across the formats');
    console.log('(3 per format at difficulties 3, 5 and 7 by default) plus 2 long games, skipping files already there.');
    console.log('DESK_HOME defaults to ~/agent-house.');
    process.exit(0);
  }
  if (opts.error) fail(opts.error);
  else await main(opts);
}
