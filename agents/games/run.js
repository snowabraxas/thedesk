#!/usr/bin/env node
// npm run games:run -- [--dry-run] [--code-only] [--date YYYY-MM-DD] [--prepare-friday]
//
// The Games desk's morning, as one command for the 5:00 schedule. The engine makes and checks the
// puzzles, so the code does everything mechanical and Claude only writes Wila's lines:
//   1. take the lock (work/run.lock), so two mornings never overlap
//   2. log the start to logs/agent-runs.log (shared by every desk) and logs/games.log (details)
//   3. keep the OpenClaw workspace's AGENTS.md in step with the repo's
//   4. the plan, from the date's Toronto weekday: Monday to Thursday one small game (today.json);
//      Friday the long game (today.json, three puzzles); Saturday and Sunday a small game and a
//      long one (today-long.json). The difficulty is summary.next from progress.json (5 to start),
//      the format a hash of the date over the formats that don't repeat yesterday's kind
//      (summary.next.avoid_kind; with no round on record, the kind in days/<yesterday>.json). Each
//      day is checked against the full contract before it is written, with a copy in days/. A valid
//      file already there for today is kept. On Friday a long game prepared on Thursday night
//      (work/friday-long.json, see --prepare-friday) is promoted instead of making a new one.
//   5. the bank: fewer than 7 small or 2 long valid spares in bank/ and it is filled like games:bank
//   6. Claude's part: the OpenClaw agent rewrites only `wila` (nudge, teammate_tips, race_pace_s)
//      in the day file(s) in Wila's voice. The runner then checks each file against the contract
//      and against its snapshot: anything but `wila` changed, a blank line, a failed check, or a
//      run that failed or timed out without a valid rewrite, and the snapshot comes back (the
//      engine's own lines). A valid wila-only rewrite stands even when the run then failed or
//      timed out (with a warning in the log). The day is never late because of the model.
//   7. brief.txt: one sentence for Wila, from the final file(s)
//   8. log the end, with how long it took, and print that one line (OpenClaw keeps it as the summary)
//
// --prepare-friday (Thursday 21:00) makes the next Friday's long game into work/friday-long.json,
// checked, and stops: today.json is never touched, so Thursday's game stays up until midnight.
// --code-only skips Claude: the engine's lines stand. --dry-run prints the plan, the exact
// openclaw command and what would be written; it makes no day or bank file, no task, no brief.txt
// and no lock, and leaves the workspace brief alone. Like Product Feed's dry run it still logs
// every step, so it creates the logs/ and work/ folders and appends its started and finished
// lines to both logs.
//
// Settings come from the environment, each with a default:
//   GAMES_MODEL         anthropic/claude-sonnet-5-5
//   GAMES_TIMEOUT       seconds for Claude's run, 600
//   OPENCLAW_BIN        ~/.openclaw/bin/openclaw when it exists, else openclaw on PATH
//   OPENCLAW_WORKSPACE  ~/.openclaw/workspace-games
//   DESK_HOME           ~/agent-house
// Exit codes: 0 ok, 1 the run failed (no game could be made), 2 something to set up first,
// 3 a run is already going.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileAtomic } from '../../server/atomic-file.js';
import { REPO_ROOT, deskDir, expandHome, resolveDeskHome } from '../../server/config.js';
import { makeDay } from '../../server/games-engine.js';
import { checkDayFile, validateDay } from '../../server/games-schema.js';
import { bankDir } from '../../server/games-today.js';
import { localTimestamp, rotateLog } from '../../server/log-file.js';
import { torontoDate } from '../../server/news.js';
import { isCalendarDate, plain, show } from '../../server/schema-common.js';
import { DEFAULT_COUNT, LONG_GAMES, countBank, fillBank } from '../../scripts/games-bank.js';
import { BANK_MIN, briefLine, describeDay, formatOrder, fridayAfter, isWeekend, planFor, previousDay, readNext, wilaOnlyChange, yesterdayKind } from './plan.js';

export { BANK_MIN };
export const DEFAULTS = {
  model: 'anthropic/claude-sonnet-5-5',
  timeout: 600,
  bin: '~/.openclaw/bin/openclaw',
  workspace: '~/.openclaw/workspace-games',
};
export const LOCK_MAX_AGE_MS = 3 * 60 * 60 * 1000;
/** Where Thursday night leaves Friday's long game, under the desk's work/ folder. */
export const FRIDAY_FILE = 'friday-long.json';
const OUTPUT_SHOWN = 2000;
const USAGE_LINE = 'Usage: npm run games:run -- [--dry-run] [--code-only] [--date YYYY-MM-DD] [--prepare-friday]';
const USAGE = `${USAGE_LINE}
  Makes and checks the day's game(s) with the engine (one small game Monday to Thursday, the long
  game on Friday, both on Saturday and Sunday), keeps the bank of spares topped up, asks the
  OpenClaw agent (Claude) to write Wila's lines in the file(s), checks that nothing else changed
  (else the engine's lines stand), and writes brief.txt for Wila.
  --dry-run          print the plan, the openclaw command and what would be written; make nothing (it still logs)
  --code-only        skip Claude: the engine's lines stand
  --date             the day to make (default: today in Toronto)
  --prepare-friday   make the next Friday's long game into work/friday-long.json and stop (Thursday night)`;

export function parseArgs(argv) {
  const opts = { dryRun: false, codeOnly: false, prepareFriday: false, date: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--code-only') opts.codeOnly = true;
    else if (arg === '--prepare-friday') opts.prepareFriday = true;
    else if (arg === '--date' || arg.startsWith('--date=')) {
      const value = arg.includes('=') ? arg.slice('--date='.length) : argv[++i];
      if (!isCalendarDate(value)) return { error: `--date needs a day like 2026-12-07 (got ${show(value)})` };
      opts.date = value;
    } else return { error: `Unknown option: ${plain(arg)}` };
  }
  return opts;
}

function seconds(env, name, fallback) {
  const raw = (env[name] ?? '').trim();
  if (raw === '') return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`${name} must be a whole number of seconds (got ${show(raw)})`);
  return Number(raw);
}

/** The settings, from the environment with the defaults above. Throws with a clear message when one can't work. */
export function settingsFrom(env, home = os.homedir()) {
  const defaultBin = expandHome(DEFAULTS.bin, home);
  return {
    model: (env.GAMES_MODEL ?? '').trim() || DEFAULTS.model,
    timeout: seconds(env, 'GAMES_TIMEOUT', DEFAULTS.timeout),
    bin: (env.OPENCLAW_BIN ?? '').trim() ? expandHome(env.OPENCLAW_BIN.trim(), home) : fs.existsSync(defaultBin) ? defaultBin : 'openclaw',
    workspace: expandHome((env.OPENCLAW_WORKSPACE ?? '').trim() || DEFAULTS.workspace, home),
  };
}

/** Runs a command to the end: the default `exec`. Output is text; a timeout or a missing binary shows up in `error`. */
export function defaultExec(file, argv, { cwd, timeoutMs, env }) {
  const r = spawnSync(file, argv, { cwd, env, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error, signal: r.signal };
}

/** "6m 12s". */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

/** An argument as a shell would need it typed, for the log and --dry-run. */
export function shellQuote(arg) {
  return /^[\w./:@=,+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** The task message for Claude, from the template: {{date}}, {{deskDir}}, {{liveDir}} and {{files}} (one line per day file). */
export function fillTask(template, { date, deskDir: dir, liveDir, files }) {
  return template.replaceAll('{{date}}', date).replaceAll('{{deskDir}}', dir).replaceAll('{{liveDir}}', liveDir).replaceAll('{{files}}', files.join('\n'));
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // alive, owned by someone else
  }
}

function readLock(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' ? { pid: value.pid, startedAt: typeof value.startedAt === 'string' ? value.startedAt : '' } : null;
  } catch {
    return null;
  }
}

const readBytes = (file) => {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
};
const sameBytes = (a, b) => (a === null || b === null ? a === b : a.equals(b));
const dayText = (day) => `${JSON.stringify(day, null, 2)}\n`;
const firstError = (result) => result.errors?.[0] ?? 'not valid';

/**
 * @param {object} options
 * @param {string} [options.deskHome] default: DESK_HOME from env, else ~/agent-house
 * @param {string} [options.repoRoot] the checkout whose templates and validator the agent uses
 * @param {() => Date} [options.now]
 * @param {(file: string, argv: string[], opts: { cwd: string, timeoutMs: number, env: object }) => { status: number | null, stdout: string, stderr: string, error?: Error, signal?: string }} [options.exec]
 * @param {object} [options.env]
 * @param {string[]} [options.args] the command line options
 * @param {string} [options.home] for ~ in the settings
 * @param {(pid: number) => boolean} [options.isPidAlive]
 * @param {(text: string) => void} [options.stdout]
 * @param {(text: string) => void} [options.stderr]
 * @returns {Promise<number>} the exit code
 */
export async function run({
  deskHome,
  repoRoot = REPO_ROOT,
  now = () => new Date(),
  exec = defaultExec,
  env = process.env,
  args = [],
  home = os.homedir(),
  isPidAlive = pidAlive,
  stdout = (text) => process.stdout.write(text),
  stderr = (text) => process.stderr.write(text),
} = {}) {
  const opts = parseArgs(args);
  if (opts.help) {
    stdout(`${USAGE}\n`);
    return 0;
  }
  if (opts.error) {
    stderr(`games: ${opts.error}\n${USAGE_LINE}\n`);
    return 2;
  }
  let settings;
  try {
    settings = settingsFrom(env, home);
  } catch (err) {
    stderr(`games: ${err.message}\n`);
    return 2;
  }

  const house = deskHome || resolveDeskHome(env, home);
  const dir = deskDir(house, 'games');
  const work = path.join(dir, 'work');
  const bank = bankDir(house);
  const logsDir = path.join(house, 'logs');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  const runsLog = path.join(logsDir, 'agent-runs.log');
  const detailLog = path.join(logsDir, 'games.log');
  rotateLog(runsLog);
  rotateLog(detailLog);

  const startedAt = now();
  const baseDate = opts.date || torontoDate(startedAt.getTime());
  // The day being made: today, or the next Friday when Thursday night prepares it.
  const date = opts.prepareFriday ? fridayAfter(baseDate) : baseDate;
  const stamp = () => localTimestamp(now());
  const append = (file, text) => {
    try {
      fs.appendFileSync(file, text);
    } catch {
      /* never stop the run over its log */
    }
  };
  const log = (text) => {
    const line = `${stamp()} games: ${text}\n`;
    append(detailLog, line);
    stderr(line);
  };
  const both = (text) => {
    log(text);
    append(runsLog, `${stamp()} games: ${text}\n`);
  };
  // The first OUTPUT_SHOWN characters of a command's output, one log line per line of it.
  const logOutput = (label, text) => {
    const shown = String(text ?? '').slice(0, OUTPUT_SHOWN);
    if (!shown.trim()) return;
    for (const line of shown.split(/\r?\n/)) if (line.trim()) log(`${label} | ${plain(line, OUTPUT_SHOWN)}`);
    if (text.length > OUTPUT_SHOWN) log(`${label} | … (${text.length - OUTPUT_SHOWN} more characters)`);
  };
  const elapsed = () => formatDuration(now() - startedAt);
  // The last line: both logs and stdout, which OpenClaw keeps as the run's summary.
  const end = (code, text) => {
    both(text);
    stdout(`games: ${text}\n`);
    return code;
  };

  // 1. The lock.
  const lockFile = path.join(work, 'run.lock');
  let holdingLock = false;
  const removeLock = () => {
    if (!holdingLock) return;
    holdingLock = false;
    fs.rmSync(lockFile, { force: true });
  };
  const onSignal = (signal) => {
    removeLock();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  if (!opts.dryRun) {
    const lock = fs.existsSync(lockFile) ? readLock(lockFile) : undefined;
    if (lock !== undefined) {
      const age = startedAt.getTime() - Date.parse(lock?.startedAt);
      if (lock && isPidAlive(lock.pid) && Number.isFinite(age) && age < LOCK_MAX_AGE_MS) {
        return end(3, `a run is already going (pid ${lock.pid}, since ${plain(lock.startedAt)})`);
      }
      log(lock ? `removing a stale lock (pid ${plain(String(lock.pid))}, since ${plain(lock.startedAt) || 'unknown'})` : 'removing an unreadable lock');
    }
    fs.writeFileSync(lockFile, `${JSON.stringify({ pid: process.pid, startedAt: localTimestamp(startedAt) })}\n`);
    holdingLock = true;
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  }

  try {
    return await steps();
  } finally {
    removeLock();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }

  async function steps() {
    // 2. The start, in both logs.
    const modes = [opts.dryRun && 'dry run', opts.prepareFriday && 'Friday prep', opts.codeOnly && 'code only'].filter(Boolean);
    both(`started${modes.length ? ` (${modes.join(', ')})` : ''}`);

    // 3. The plan.
    const askClaude = !opts.codeOnly && !opts.prepareFriday;
    const plan = planFor(date);
    const weekend = isWeekend(plan.weekday);
    const fridayFile = path.join(work, FRIDAY_FILE);
    // A slot: what to make, where it goes, and (later) what was made and whose lines it carries.
    const slots = opts.prepareFriday
      ? [{ slot: 'today', long: true, file: fridayFile, copy: null, name: `work/${FRIDAY_FILE}` }]
      : plan.slots.map((s) => ({ ...s, file: path.join(dir, s.file), copy: path.join(dir, s.copy), name: s.file }));
    const planWords = opts.prepareFriday
      ? `Friday ${date}'s long game into work/${FRIDAY_FILE}`
      : plan.weekday === 'fri' ? 'the long game (today.json)' : weekend ? 'a small game (today.json) and a long one (today-long.json)' : 'one small game (today.json)';
    log(`${opts.prepareFriday ? 'preparing' : 'making'} ${plan.weekday} ${date}: ${planWords}; desk folder ${dir}; model ${settings.model}; openclaw ${settings.bin}`);
    const next = await readNext(dir);
    log(next.found ? `progress.json says: difficulty ${next.difficulty}, long ${next.long_difficulty}, avoid ${next.avoid_kind ?? 'nothing'}` : `no next difficulty in progress.json yet: ${next.difficulty} for a small game, ${next.long_difficulty} for a long one`);
    // No round on record (no progress yet, or none played): yesterday's own file says what to avoid.
    let avoidKind = next.avoid_kind;
    if (avoidKind === null) {
      const yesterday = await yesterdayKind(dir, date);
      if (yesterday) {
        avoidKind = yesterday.kind;
        log(`no round on record to avoid: yesterday's game in days/${previousDay(date)}.json was ${yesterday.kind}, so that kind is avoided`);
      } else {
        log(`no round on record and no valid days/${previousDay(date)}.json: no kind to avoid`);
      }
    }

    // 4. The brief in the OpenClaw workspace follows the repo's (only when Claude will be asked).
    let claudeSkipped = null; // why Claude's part can't run, when it can't
    if (askClaude) {
      const repoBrief = path.join(repoRoot, 'agents', 'games', 'AGENTS.md');
      const workspaceBrief = path.join(settings.workspace, 'AGENTS.md');
      let workspaceOk = false;
      try {
        workspaceOk = fs.statSync(settings.workspace).isDirectory();
      } catch {
        workspaceOk = false;
      }
      if (!workspaceOk) {
        claudeSkipped = `no OpenClaw workspace at ${settings.workspace}: run openclaw agents add first (see docs/notes/games-agent-setup.md)`;
        log(`${claudeSkipped}; the engine's lines will stand`);
      } else if (sameBytes(readBytes(repoBrief), readBytes(workspaceBrief))) {
        log(`brief: ${workspaceBrief} matches the repo's`);
      } else if (opts.dryRun) {
        log(`brief: would update ${workspaceBrief} from the repo's`);
      } else {
        fs.copyFileSync(repoBrief, workspaceBrief);
        log(`brief: updated ${workspaceBrief} from the repo's`);
      }
    }

    // 5. The day file(s): keep today's, promote Thursday's, or make one with the engine.
    const write = async (file, day) => {
      if (opts.dryRun) return;
      await writeFileAtomic(file, dayText(day));
    };
    async function fillSlot(slot) {
      const would = opts.dryRun ? 'would keep' : 'kept';
      if (!opts.prepareFriday) {
        const existing = await checkDayFile(slot.file);
        if (existing.ok && existing.day.date === date && existing.day.long === slot.long) {
          log(`${slot.name}: already today's game (${describeDay(existing.day)}), ${would}`);
          slot.day = existing.day;
          slot.kept = true;
          return true;
        }
        if (existing.ok) log(`${slot.name}: holds ${existing.day.date}'s ${existing.day.long ? 'long ' : ''}game, so a new one is made`);
        else if (fs.existsSync(slot.file)) log(`${slot.name}: not a valid game (${firstError(existing).replace(`${slot.file}: `, '')}), so a new one is made`);
        if (plan.weekday === 'fri' && slot.long) {
          const prepared = await checkDayFile(fridayFile);
          if (prepared.ok && prepared.day.date === date && prepared.day.long === true) {
            log(`${slot.name}: ${opts.dryRun ? 'would promote' : 'promoted'} Thursday's work/${FRIDAY_FILE} (${describeDay(prepared.day)})`);
            await write(slot.file, prepared.day);
            slot.day = prepared.day;
            slot.promoted = true;
            return true;
          }
          if (prepared.ok) log(`work/${FRIDAY_FILE} is for ${prepared.day.date}${prepared.day.long ? '' : ' and not a long game'}, not today's; making Friday's game now`);
          else if (fs.existsSync(fridayFile)) log(`work/${FRIDAY_FILE} isn't a valid game (${firstError(prepared).replace(`${fridayFile}: `, '')}); making Friday's game now`);
          else log(`no work/${FRIDAY_FILE} from Thursday night; making Friday's game now`);
        }
      }
      const difficulty = slot.long ? next.long_difficulty : next.difficulty;
      // A small game avoids yesterday's kind; the long game may use any format, but on a weekend
      // not the small game's.
      const small = slots.find((s) => s.slot === 'today' && !s.long && s.day);
      const order = formatOrder({ date, slot: slot.slot, avoidKind: slot.long ? null : avoidKind, avoidFormats: slot.long && small ? [small.day.puzzles[0].format] : [] });
      for (const format of order) {
        const day = makeDay({ format, difficulty, date, long: slot.long });
        const check = validateDay(day);
        if (!check.ok) {
          log(`${slot.name}: the engine's ${format} d${difficulty} day fails its own check (${check.errors[0]}); trying the next format`);
          continue;
        }
        log(`${slot.name}: ${opts.dryRun ? 'would write' : 'wrote'} ${describeDay(day)}, seed ${day.seed}${format !== order[0] ? ` (after ${order.indexOf(format)} that failed)` : ''}`);
        await write(slot.file, day);
        slot.day = day;
        return true;
      }
      log(`${slot.name}: no format gave a valid d${difficulty} ${slot.long ? 'long ' : ''}game`);
      return false;
    }
    for (const slot of slots) {
      if (!(await fillSlot(slot))) return end(1, `failed in ${elapsed()}: ${slot.name}: the engine made no valid game for ${date}`);
    }
    if (opts.prepareFriday) {
      if (opts.dryRun) return end(0, `dry run finished in ${elapsed()} (nothing was made or run)`);
      return end(0, `finished ok in ${elapsed()} (Friday ${date} prepared: ${describeDay(slots[0].day)}, in work/${FRIDAY_FILE})`);
    }

    // 6. The bank.
    const counted = await countBank(bank);
    for (const { name, reason } of counted.invalid) log(`bank: ${plain(name)} isn't a valid game (left alone, not counted): ${reason}`);
    if (counted.small < BANK_MIN.small || counted.long < BANK_MIN.long) {
      if (opts.dryRun) {
        log(`bank: ${counted.small} small and ${counted.long} long valid spares; would fill to ${DEFAULT_COUNT} small and ${LONG_GAMES.length} long`);
      } else {
        const r = await fillBank(bank, { count: DEFAULT_COUNT, date, counted, log: (line) => log(`bank: ${line}`), error: (line) => log(`bank: warning: ${line}`) });
        log(`bank: ${r.small} small and ${r.long} long valid spares (${r.made} made)`);
      }
    } else {
      log(`bank: ${counted.small} small and ${counted.long} long valid spares, enough`);
    }

    // 7. Claude's part: Wila's lines, checked against a snapshot of each file.
    const reasons = [];
    if (askClaude && (!claudeSkipped || opts.dryRun)) await claudeRun();
    if (claudeSkipped) reasons.push(claudeSkipped);
    else if (!askClaude) reasons.push('code only');
    const byClaude = slots.filter((s) => s.lines === 'claude').length;

    async function claudeRun() {
      const taskFile = path.join(work, 'task-main.md');
      const files = slots.map((s) => `- ${s.file} (${s.long ? 'the long game' : 'the small game'}: ${describeDay(s.day)})`);
      const task = fillTask(fs.readFileSync(path.join(repoRoot, 'agents', 'games', 'task.md'), 'utf8'), { date, deskDir: dir, liveDir: repoRoot, files });
      const timeout = settings.timeout;
      const argv = [
        'agent', '--agent', 'games', '--model', settings.model,
        '--message-file', taskFile, '--session-key', `agent:games:day-${date}`,
        '--timeout', String(timeout), '--json',
      ];
      const command = [settings.bin, ...argv].map(shellQuote).join(' ');
      if (opts.dryRun) {
        log(`would write ${taskFile} for ${date} naming ${slots.map((s) => s.name).join(' and ')}`);
        log(`would run claude: ${command}`);
        return;
      }
      await writeFileAtomic(taskFile, task);
      log(`wrote ${taskFile} for ${date}`);
      for (const slot of slots) slot.snapshot = readBytes(slot.file);
      log(`running claude: ${command}`);
      const t0 = now();
      const r = exec(settings.bin, argv, { cwd: repoRoot, timeoutMs: (timeout + 60) * 1000, env });
      const took = formatDuration(now() - t0);
      fs.writeFileSync(path.join(work, 'last-main.json'), String(r.stdout ?? ''));
      let exitText;
      if (r.status === 0) exitText = 'exit 0';
      else if (typeof r.status === 'number') exitText = `exit ${r.status}`;
      else if (r.error?.code === 'ETIMEDOUT') exitText = `timed out after ${timeout + 60} s`;
      else if (r.error) exitText = `could not start (${plain(r.error.code || r.error.message, 80)})`;
      else exitText = `killed (${plain(r.signal || 'no exit code', 40)})`;
      log(`claude: ${exitText} after ${took}`);
      logOutput('claude stderr', r.stderr);
      logOutput('claude stdout', r.stdout);

      let touched = 0;
      for (const slot of slots) {
        const current = readBytes(slot.file);
        if (sameBytes(current, slot.snapshot)) {
          log(`claude: ${slot.name} unchanged; the engine's lines stand`);
          continue;
        }
        touched++;
        const check = await checkDayFile(slot.file);
        let why = check.ok ? null : firstError(check).replace(`${slot.file}: `, '');
        let after = null;
        if (!why) {
          after = JSON.parse(check.bytes.toString('utf8'));
          const before = JSON.parse(slot.snapshot.toString('utf8'));
          why = wilaOnlyChange(before, after);
        }
        if (why) {
          await writeFileAtomic(slot.file, slot.snapshot);
          log(`claude: ${slot.name}: ${why}; restored the engine's lines`);
          reasons.push(`${slot.name}: ${why}`);
          continue;
        }
        slot.day = after;
        slot.lines = 'claude';
        if (r.status !== 0) log(`warning: claude ${exitText}, but ${slot.name} is a valid rewrite of wila, which stands`);
        log(`claude: ${slot.name}: Wila's lines are Claude's (${after.wila.teammate_tips.length} tips, pace ${after.wila.race_pace_s} s)`);
      }
      if (!touched) reasons.push(`claude: ${exitText}${r.status === 0 ? ', wrote nothing' : ''}`);
    }

    // 8. The copies in days/ and brief.txt, from the final files.
    if (opts.dryRun) {
      const line = briefLine(slots.map((s) => s.day));
      log(`would write brief.txt: ${plain(line, 240)}`);
      return end(0, `dry run finished in ${elapsed()} (nothing was made or run)`);
    }
    for (const slot of slots) {
      const bytes = readBytes(slot.file);
      if (bytes && !sameBytes(bytes, readBytes(slot.copy))) await writeFileAtomic(slot.copy, bytes);
    }
    const line = briefLine(slots.map((s) => s.day));
    await writeFileAtomic(path.join(dir, 'brief.txt'), `${line}\n`);
    log(`brief.txt: ${plain(line, 240)}`);

    const games = slots.map((s) => describeDay(s.day)).join(' + ');
    const lines = byClaude === slots.length ? "Claude's lines" : `${byClaude ? `Claude's lines for ${byClaude} of ${slots.length}, ` : ''}engine's lines: ${reasons.join('; ')}`;
    return end(0, `finished ok in ${elapsed()} (${plan.weekday} ${date}: ${games}; ${lines})`);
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
  process.exitCode = await run({ args: process.argv.slice(2) });
}
