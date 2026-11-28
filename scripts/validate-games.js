#!/usr/bin/env node
// npm run validate-games [file ...]
// Checks Games desk files against the Games contract in server/games-schema.js: the same check the
// server makes before it serves them. A file named progress.json is checked as progress
// (data/schema/progress.schema.json); any other file as a day of games (data/schema/games.schema.json
// plus the format schemas), with the engine's solver re-run on every puzzle.
// With no file it checks $DESK_HOME/desks/games/today.json (DESK_HOME defaults to ~/agent-house),
// plus today-long.json and progress.json there when they exist.
// A relative path is taken from where the command was typed, even through `npm run`.
// One file: prints "valid" and exits 0, or prints the problems and exits 1.
// More than one: prints "valid: <file>" or the problems for each, and exits 1 if any failed.
import fs from 'node:fs';
import path from 'node:path';
import { checkGamesFile } from '../server/games-schema.js';
import { MAX_ERRORS, plain } from '../server/schema-common.js';
import { deskDir, resolveDeskHome } from '../server/config.js';

const MAX_SHOWN = 20;
const USAGE = 'Usage: npm run validate-games [path/to/today.json, today-long.json, a bank file or progress.json ...]';

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  console.log(USAGE);
  console.log('Default: $DESK_HOME/desks/games/today.json, plus today-long.json and progress.json there if they exist (DESK_HOME defaults to ~/agent-house)');
  console.log('A file named progress.json is checked as progress; any other file as a day of games (today.json, today-long.json,');
  console.log("a days/ or bank/ file), with the engine's solver re-run on every puzzle.");
  process.exit(0);
}
const unknown = args.find((a) => a.startsWith('-'));
if (unknown) {
  console.error(`${USAGE}\nUnknown option: ${plain(unknown)}`);
  process.exit(1);
}

// `npm run` moves to the repo root; INIT_CWD is where the user actually typed the command,
// so a relative path means what they expect.
const viaNpm = process.env.npm_lifecycle_event === 'validate-games' && process.env.INIT_CWD;
const baseDir = viaNpm ? process.env.INIT_CWD : process.cwd();

function defaultFiles() {
  const gamesDir = deskDir(resolveDeskHome(), 'games');
  const files = [path.join(gamesDir, 'today.json')];
  for (const name of ['today-long.json', 'progress.json']) if (fs.existsSync(path.join(gamesDir, name))) files.push(path.join(gamesDir, name));
  return files;
}

const files = args.length ? args.map((a) => path.resolve(baseDir, a)) : defaultFiles();
const named = files.length > 1;
let failed = false;

for (const file of files) {
  const { ok, errors, kind } = await checkGamesFile(file);
  if (ok) {
    console.log(named ? `valid: ${plain(file, Infinity)}` : 'valid');
    continue;
  }
  failed = true;
  // File-level problems start with the path; the header already names it.
  // The path is printed through plain(), so a file name can't carry control or bidi characters to the terminal.
  const lines = [`invalid: ${plain(file, Infinity)}${kind === 'progress' ? ' (checked as progress)' : ''}`];
  for (const e of errors.slice(0, MAX_SHOWN)) lines.push(`  - ${e.startsWith(`${file}: `) ? e.slice(file.length + 2) : e}`);
  // The validator lists at most MAX_ERRORS problems; a full list means there may be more.
  if (errors.length > MAX_SHOWN) lines.push(`  …and ${errors.length >= MAX_ERRORS ? 'at least ' : ''}${errors.length - MAX_SHOWN} more`);
  console.error(lines.join('\n'));
}

// exitCode, not exit(): lets a long report finish writing to a pipe first.
process.exitCode = failed ? 1 : 0;
