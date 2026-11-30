#!/usr/bin/env node
// npm run feed:run -- [--dry-run] [--backup-only] [--date YYYY-MM-DD]
//
// The Product Feed desk's morning, as one command for the 6:00 schedule:
//   1. take the lock (work/run.lock), so two mornings never overlap
//   2. log the start to logs/agent-runs.log (shared by every desk) and logs/product-feed.log (details)
//   3. keep the OpenClaw workspace's AGENTS.md in step with the repo's
//   4. gather the candidates (gather.js); with nothing new, stop here and keep the last edition
//   5. ask the OpenClaw agent (Claude) to read the candidates and write the edition
//   6. when that run isn't good (an outage, the monthly cap, a bad file), write the edition here
//      instead (backup-writer.js): a local Ollama model summarises each candidate's excerpt over
//      Ollama's own HTTP API, with no tools and no web, and this runner builds, checks and writes
//      the edition, marked "Written by the backup model today" in its note
//   7. check what was written (the same check The Desk makes); when neither is good, put
//      feed.json back the way it was so The Desk keeps yesterday's edition
//   8. log the end, with how long it took, and print that one line (OpenClaw keeps it as the summary)
//
// Settings come from the environment, each with a default:
//   PRODUCT_FEED_MODEL           anthropic/claude-sonnet-5-5
//   PRODUCT_FEED_BACKUP_MODEL    ollama/qwen2.5-coder-64k:latest (must be ollama/<name>; the name goes to Ollama)
//   PRODUCT_FEED_TIMEOUT         seconds for Claude's run, 1500
//   PRODUCT_FEED_BACKUP_TIMEOUT  seconds per Ollama call in the backup, 120
//   OLLAMA_URL                   http://127.0.0.1:11434
//   OPENCLAW_BIN                 ~/.openclaw/bin/openclaw when it exists, else openclaw on PATH
//   OPENCLAW_WORKSPACE           ~/.openclaw/workspace-product-feed
//   DESK_HOME                    ~/agent-house
// Exit codes: 0 ok (or nothing new), 1 the run failed, 2 something to set up first, 3 a run is already going.
// --dry-run logs every step, prints the exact openclaw command for Claude and what the backup would
// do, and runs neither (no lock, no snapshot, the brief isn't copied); it still gathers.
// --backup-only skips Claude and writes the edition here with the local model.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileAtomic } from '../../server/atomic-file.js';
import { REPO_ROOT, editionsDir, expandHome, feedPath, productFeedDir, resolveDeskHome } from '../../server/config.js';
import { checkFeedFile } from '../../server/feed-schema.js';
import { localTimestamp, rotateLog } from '../../server/log-file.js';
import { torontoDate } from '../../server/news.js';
import { isCalendarDate, plain, show } from '../../server/schema-common.js';
import { BACKUP_NOTE, DEFAULT_OLLAMA_URL, writeBackupEdition } from './backup-writer.js';
import { cutText } from './feed-parser.js';
import { gather, workDir } from './gather.js';
import { SourcesError } from './sources-yaml.js';

export { BACKUP_NOTE };
export const DEFAULTS = {
  model: 'anthropic/claude-sonnet-5-5',
  backupModel: 'ollama/qwen2.5-coder-64k:latest',
  timeout: 1500,
  backupTimeout: 120,
  ollamaUrl: DEFAULT_OLLAMA_URL,
  bin: '~/.openclaw/bin/openclaw',
  workspace: '~/.openclaw/workspace-product-feed',
};
/** Snow's themes (AGENTS.md), by name: the backup writer's top picks come from these first. */
export const FAVOURED_THEMES = ['Evals', 'Agents', 'The AI PM role', 'How teams operate', 'AI adoption', 'Growth'];
export const LOCK_MAX_AGE_MS = 3 * 60 * 60 * 1000;
const MAX_NOTE = 300; // the schema's limit
const OUTPUT_SHOWN = 2000;
const USAGE_LINE = 'Usage: npm run feed:run -- [--dry-run] [--backup-only] [--date YYYY-MM-DD]';
const USAGE = `${USAGE_LINE}
  Gathers the candidates, asks the OpenClaw agent (Claude) to write the edition, and when that run
  isn't good writes it here from the feed excerpts with the local Ollama model ("Written by the
  backup model today"). Checks the result against the contract; restores feed.json when neither is good.
  --dry-run       gather, print the openclaw command and what the backup would do, run neither
  --backup-only   skip Claude: write the edition here with the local Ollama model
  --date          the edition's day (default: today in Toronto)`;

export function parseArgs(argv) {
  const opts = { dryRun: false, backupOnly: false, date: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--backup-only') opts.backupOnly = true;
    else if (arg === '--date' || arg.startsWith('--date=')) {
      const value = arg.includes('=') ? arg.slice('--date='.length) : argv[++i];
      if (!isCalendarDate(value)) return { error: `--date needs a day like 2026-11-28 (got ${show(value)})` };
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
  const backupModel = (env.PRODUCT_FEED_BACKUP_MODEL ?? '').trim() || DEFAULTS.backupModel;
  if (!/^ollama\/\S+$/.test(backupModel)) {
    throw new Error(`PRODUCT_FEED_BACKUP_MODEL must name an Ollama model as ollama/<name>, like ${DEFAULTS.backupModel} (got ${show(backupModel)}): the backup writes through Ollama's own API, not OpenClaw`);
  }
  const ollamaUrl = ((env.OLLAMA_URL ?? '').trim() || DEFAULTS.ollamaUrl).replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+$/.test(ollamaUrl)) throw new Error(`OLLAMA_URL must be an address like ${DEFAULTS.ollamaUrl} (got ${show(ollamaUrl)})`);
  return {
    model: (env.PRODUCT_FEED_MODEL ?? '').trim() || DEFAULTS.model,
    backupModel,
    timeout: seconds(env, 'PRODUCT_FEED_TIMEOUT', DEFAULTS.timeout),
    backupTimeout: seconds(env, 'PRODUCT_FEED_BACKUP_TIMEOUT', DEFAULTS.backupTimeout),
    ollamaUrl,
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

/**
 * @param {object} options
 * @param {string} [options.deskHome] default: DESK_HOME from env, else ~/agent-house
 * @param {string} [options.repoRoot] the checkout whose templates and validator the agent uses
 * @param {() => Date} [options.now]
 * @param {(file: string, argv: string[], opts: { cwd: string, timeoutMs: number, env: object }) => { status: number | null, stdout: string, stderr: string, error?: Error, signal?: string }} [options.exec]
 * @param {object} [options.env]
 * @param {string[]} [options.args] the command line options
 * @param {string} [options.home] for ~ in the settings
 * @param {typeof fetch} [options.fetchImpl] passed to gather (the feeds) and to the backup writer (Ollama)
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
  fetchImpl = fetch,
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
    stderr(`product-feed: ${opts.error}\n${USAGE_LINE}\n`);
    return 2;
  }
  let settings;
  try {
    settings = settingsFrom(env, home);
  } catch (err) {
    stderr(`product-feed: ${err.message}\n`);
    return 2;
  }

  const house = deskHome || resolveDeskHome(env, home);
  const dir = productFeedDir(house);
  const work = workDir(house);
  const logsDir = path.join(house, 'logs');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  const runsLog = path.join(logsDir, 'agent-runs.log');
  const detailLog = path.join(logsDir, 'product-feed.log');
  rotateLog(runsLog);
  rotateLog(detailLog);

  const startedAt = now();
  const date = opts.date || torontoDate(startedAt.getTime());
  const stamp = () => localTimestamp(now());
  const append = (file, text) => {
    try {
      fs.appendFileSync(file, text);
    } catch {
      /* never stop the run over its log */
    }
  };
  const log = (text) => {
    const line = `${stamp()} product-feed: ${text}\n`;
    append(detailLog, line);
    stderr(line);
  };
  const both = (text) => {
    log(text);
    append(runsLog, `${stamp()} product-feed: ${text}\n`);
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
    stdout(`product-feed: ${text}\n`);
    return code;
  };

  // a. The lock.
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
    // b. The start, in both logs.
    both(`started${opts.dryRun ? ' (dry run)' : ''}${opts.backupOnly ? ' (backup only)' : ''}`);
    log(`edition ${date}; desk folder ${dir}; models ${settings.model} then ${settings.backupModel} (Ollama at ${settings.ollamaUrl}); openclaw ${settings.bin}`);

    // c. The brief in the OpenClaw workspace follows the repo's.
    const repoBrief = path.join(repoRoot, 'agents', 'product-feed', 'AGENTS.md');
    const workspaceBrief = path.join(settings.workspace, 'AGENTS.md');
    let workspaceOk = false;
    try {
      workspaceOk = fs.statSync(settings.workspace).isDirectory();
    } catch {
      workspaceOk = false;
    }
    if (!workspaceOk) {
      const message = `no OpenClaw workspace at ${settings.workspace}: run openclaw agents add first (see docs/notes/agent-setup.md)`;
      if (!opts.dryRun) return end(2, `stopped in ${elapsed()}: ${message}`);
      log(message);
    } else if (sameBytes(readBytes(repoBrief), readBytes(workspaceBrief))) {
      log(`brief: ${workspaceBrief} matches the repo's`);
    } else if (opts.dryRun) {
      log(`brief: would update ${workspaceBrief} from the repo's`);
    } else {
      fs.copyFileSync(repoBrief, workspaceBrief);
      log(`brief: updated ${workspaceBrief} from the repo's`);
    }

    // d. Gather.
    let gathered;
    try {
      gathered = await gather({ deskHome: house, repoRoot, now, fetchImpl, log });
    } catch (err) {
      if (err instanceof SourcesError) return end(2, `stopped in ${elapsed()}: ${err.message}`);
      return end(1, `failed in ${elapsed()}: gather failed: ${plain(err?.message || err, 300)}`);
    }
    log(gathered.summary);
    const answered = gathered.sources.filter((s) => s.ok).length;
    if (!answered) {
      const message = `no source answered (${gathered.sources.length} tried)`;
      if (!opts.dryRun) return end(1, `failed in ${elapsed()}: ${message}`);
      log(message);
    }
    if (!gathered.candidates.length) {
      log('nothing new today; The Desk keeps the last edition');
      if (!opts.dryRun) return end(0, `finished ok in ${elapsed()} (nothing new)`);
    }

    // e. What feed.json was before, so a bad morning can be undone.
    const feedFile = feedPath(house);
    const copyFile = path.join(editionsDir(house, 'product-feed'), `${date}.json`);
    const snapshot = opts.dryRun ? null : readBytes(feedFile);
    if (!opts.dryRun) log(`feed.json before the run: ${snapshot ? `${snapshot.length} bytes` : 'absent'}`);

    // f. The message that starts the agent (Claude only; the backup needs none).
    const taskFile = path.join(work, 'task-main.md');
    if (!opts.backupOnly) {
      const task = fs.readFileSync(path.join(repoRoot, 'agents', 'product-feed', 'task.md'), 'utf8').replaceAll('{{date}}', date).replaceAll('{{deskDir}}', dir).replaceAll('{{liveDir}}', repoRoot);
      await writeFileAtomic(taskFile, task);
      log(`wrote ${taskFile} for ${date}`);
    }

    // The run is good when the agent exited 0 and left a valid edition dated today, with its copy.
    async function checkEdition(which) {
      const result = await checkFeedFile(feedFile);
      if (!result.ok) {
        const more = result.errors.length > 1 ? ` (and ${result.errors.length - 1} more)` : '';
        return { ok: false, reason: `feed.json: ${result.errors[0].replace(`${feedFile}: `, '')}${more}` };
      }
      let { feed, bytes } = result;
      if (feed.edition !== date) return { ok: false, reason: `feed.json is the ${show(feed.edition)} edition, not today's (${date})` };
      if (which === 'backup' && !(typeof feed.note === 'string' && feed.note.startsWith(BACKUP_NOTE))) {
        feed = { ...feed, note: cutText(`${BACKUP_NOTE}. ${typeof feed.note === 'string' ? feed.note : ''}`.trim(), MAX_NOTE) };
        bytes = Buffer.from(`${JSON.stringify(feed, null, 2)}\n`);
        await writeFileAtomic(feedFile, bytes);
        await writeFileAtomic(copyFile, bytes);
        const again = await checkFeedFile(feedFile);
        if (!again.ok || again.feed.edition !== date) return { ok: false, reason: `feed.json after adding the backup note: ${again.errors?.[0] || 'not today'}` };
        log(`warning: the backup model's note didn't say so; added "${BACKUP_NOTE}."`);
      }
      const copy = await checkFeedFile(copyFile);
      if (!copy.ok || copy.feed.edition !== date) {
        await writeFileAtomic(copyFile, bytes);
        log(`the agent ${fs.existsSync(copyFile) && !copy.errors?.[0]?.includes('file not found') ? 'left a bad' : 'forgot'} editions/${date}.json; made the copy from feed.json`);
      }
      if (!fs.existsSync(path.join(dir, 'brief.txt'))) log('warning: brief.txt is missing, so Wila gets no line today');
      return { ok: true, articles: feed.articles.length };
    }

    // g. The OpenClaw agent, with Claude: it reads the candidates and writes the edition.
    const reasons = [];
    async function claudeRun() {
      const which = 'claude';
      const timeout = settings.timeout;
      const argv = [
        'agent', '--agent', 'product-feed', '--model', settings.model,
        '--message-file', taskFile, '--session-key', `agent:product-feed:edition-${date}-main`,
        '--timeout', String(timeout), '--json',
      ];
      const command = [settings.bin, ...argv].map(shellQuote).join(' ');
      if (opts.dryRun) {
        log(`would run ${which}: ${command}`);
        return null;
      }
      log(`running ${which}: ${command}`);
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
      log(`${which}: ${exitText} after ${took}`);
      logOutput(`${which} stderr`, r.stderr);
      logOutput(`${which} stdout`, r.stdout);
      if (r.status !== 0 && sameBytes(readBytes(feedFile), snapshot)) {
        // Nothing was written: the exit code is the whole story.
        reasons.push(`${which}: ${exitText}`);
        return false;
      }
      const check = await checkEdition(which);
      if (!check.ok) {
        const reason = r.status === 0 ? check.reason : `${exitText}; ${check.reason}`;
        log(`${which}: ${reason}`);
        reasons.push(`${which}: ${reason}`);
        return false;
      }
      // A timeout or a crash after the writing was done still leaves a good morning; keep it.
      if (r.status !== 0) log(`warning: ${which} ${exitText}, but it left a valid ${date} edition, which stands`);
      log(`${which}: feed.json is a valid ${date} edition with ${check.articles} articles`);
      return { which, articles: check.articles };
    }

    // h. The backup, in this process: the local model summarises the excerpts, the writer makes the files.
    async function backupRun() {
      const withExcerpts = gathered.candidates.filter((c) => c && typeof c.excerpt === 'string' && c.excerpt.trim() !== '').length;
      const where = `${settings.backupModel} at ${settings.ollamaUrl} from ${withExcerpts} candidates with excerpts`;
      if (opts.dryRun) {
        log(`would write the backup edition with ${where}`);
        return null;
      }
      log(`backup: writing the edition here with ${where}`);
      const r = await writeBackupEdition({
        deskHome: house,
        date,
        candidates: gathered.candidates,
        themesToFavour: FAVOURED_THEMES,
        model: settings.backupModel.slice('ollama/'.length),
        ollamaUrl: settings.ollamaUrl,
        fetchImpl,
        log,
        now,
        callTimeoutMs: settings.backupTimeout * 1000,
      });
      if (!r.ok) {
        log(`backup: ${r.reason}`);
        reasons.push(`backup: ${r.reason}`);
        return false;
      }
      const check = await checkEdition('backup');
      if (!check.ok) {
        log(`backup: ${check.reason}`);
        reasons.push(`backup: ${check.reason}`);
        return false;
      }
      log(`backup: wrote a valid ${date} edition with ${check.articles} articles (${r.leftOut} left out, ${r.skipped} skipped)`);
      return { which: 'backup', articles: check.articles };
    }

    let good = null;
    if (!opts.backupOnly) good = await claudeRun();
    if (!good) good = await backupRun();
    if (opts.dryRun) return end(0, `dry run finished in ${elapsed()} (nothing was run)`);

    // i. Neither was good: leave The Desk with the edition it had.
    if (!good) {
      const current = readBytes(feedFile);
      if (!sameBytes(current, snapshot)) {
        const check = await checkFeedFile(feedFile);
        if (check.ok && check.feed.edition === date) {
          log('feed.json changed and is a valid edition for today, so it stays');
        } else if (snapshot) {
          await writeFileAtomic(feedFile, snapshot);
          log('restored feed.json from before the run');
        } else {
          fs.rmSync(feedFile, { force: true });
          log('removed the feed.json the run left; there was none before');
        }
      }
      if (fs.existsSync(copyFile)) {
        const copy = await checkFeedFile(copyFile);
        if (!copy.ok || copy.feed.edition !== date) {
          fs.rmSync(copyFile, { force: true });
          log(`removed editions/${date}.json: not a valid edition for today`);
        }
      }
      return end(1, `failed in ${elapsed()}: ${reasons.join('; ') || 'no run was made'}`);
    }

    // j. Done.
    return end(0, `finished ok in ${elapsed()} (${good.which}, ${good.articles} ${good.articles === 1 ? 'article' : 'articles'})`);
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
