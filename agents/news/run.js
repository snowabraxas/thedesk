#!/usr/bin/env node
// npm run news:run -- [--desk-home <dir>] [--dry-run] [--no-link-check]
//
// The News desk's morning edition, made by plain code with no model (docs/proposals/news-code-first.md,
// layers 1 and 2). One command:
//   1. take the lock (desks/news/work/run.lock), so two runs never overlap
//   2. log the start to logs/agent-runs.log (shared by every desk) and logs/news.log (details)
//   3. collect: fetch the approved feeds, keep what's inside each source's window, archive the
//      first sighting of each link (collect.js)
//   4. edit: group the items into stories, keep those with 2 or more independent free outlets,
//      score, drop repeats of the last 7 days, pick the top 3 and up to 7 more (editor.js)
//   5. check every link the edition would show, drop the failures and re-pick (link-check.js)
//   6. write editions/YYYY-MM-DD.json, then brief.txt, then news.json (the file The Desk shows, last),
//      only if the edition passes the News contract (server/news-schema.js); otherwise write nothing
//      and say why. A write that fails names the files already written.
//   7. log the end with how long it took, and print that one line
//
// Options:
//   --desk-home <dir>  the house to read and write (default: DESK_HOME, else ~/agent-house)
//   --dry-run          collect and edit, print the edition and each story's sources, and write
//                      nothing to the house: the collector's files and the logs go to a temp
//                      folder that is removed at the end (the house is only read, for repeats)
//   --no-link-check    skip opening the links (tests; links then aren't checked before showing)
// Exit codes: 0 ok (written, or a quiet day: nothing qualified, the last edition stays, and the last
// line says so), 1 failed, 3 a run is already going. A quiet day is not an error, so the scheduler's
// history doesn't mark it as one (as in Product Feed).
// The lock is taken with an exclusive create (flag 'wx'), so two runs starting together can't both
// hold it while no stale lock is in the way. (Two runs that both find the same stale lock within
// milliseconds could both go ahead; a scheduled job runs once, so this is accepted.) (Product Feed's and Games' runners still check, then write: see docs/notes/news-setup.md.)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileAtomic } from '../../server/atomic-file.js';
import { editionsDir, newsDir, newsPath, resolveDeskHome } from '../../server/config.js';
import { localTimestamp, rotateLog } from '../../server/log-file.js';
import { checkNewsFile, validateNews } from '../../server/news-schema.js';
import { torontoDate } from '../../server/news.js';
import { isHttpsLink, linkKey, plain, readJsonFile } from '../../server/schema-common.js';
import { cutText } from '../product-feed/feed-parser.js';
import { collect, newsWorkDir } from './collect.js';
import { REPEAT_DAYS, edit, editionLinks, prepareGroups } from './editor.js';
import { checkLink, editWithLinkCheck } from './link-check.js';
import { DEFAULT_SOURCES_PATH, NewsSourcesError } from './sources.js';

export const LOCK_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const EDITION_NAME = /^(\d{4}-\d{2}-\d{2})\.json$/;
const USAGE_LINE = 'Usage: npm run news:run -- [--desk-home <dir>] [--dry-run] [--no-link-check]';
const USAGE = `${USAGE_LINE}
  Collects the approved feeds, groups the stories, checks the links and writes the morning edition
  (headlines and links, no summaries yet) to desks/news/news.json, with its copy and Wila's line.
  --desk-home <dir>  the house (default: DESK_HOME, else ~/agent-house)
  --dry-run          print the edition instead of writing it; the house is only read
  --no-link-check    don't open the links before showing them (for tests)
Exit codes: 0 ok (written, or a quiet day: nothing qualified, the last edition stays), 1 failed,
3 a run is already going.`;

export function parseArgs(argv) {
  const opts = { deskHome: null, dryRun: false, linkCheck: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-link-check') opts.linkCheck = false;
    else if (arg === '--desk-home' || arg.startsWith('--desk-home=')) {
      const value = arg.includes('=') ? arg.slice('--desk-home='.length) : argv[++i];
      if (!value || value.startsWith('--')) return { error: '--desk-home needs a folder' };
      opts.deskHome = value;
    } else return { error: `Unknown option: ${plain(arg)}` };
  }
  return opts;
}

/** "1m 12s". */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** An unreadable lock younger than this may still be being written. */
const FRESH_LOCK_MS = 5000;
function lockAgeMs(file) {
  try {
    return Date.now() - fs.statSync(file).mtimeMs;
  } catch {
    return Infinity;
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

/**
 * Every source link in the editions dated in the REPEAT_DAYS before `today` (today's own copy is
 * left out, so a second run the same morning makes the same edition), as linkKeys.
 */
export async function recentLinks(deskHome, today) {
  const links = new Set();
  const dir = editionsDir(deskHome, 'news');
  const from = torontoDate(Date.parse(`${today}T12:00:00Z`) - REPEAT_DAYS * DAY_MS);
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return links;
  }
  for (const name of names) {
    const m = EDITION_NAME.exec(name);
    if (!m || m[1] < from || m[1] >= today) continue;
    const read = await readJsonFile(path.join(dir, name));
    if (!read.ok) continue;
    for (const url of editionLinks(read.value)) if (isHttpsLink(url)) links.add(linkKey(url));
  }
  return links;
}

/** Wila's one line: Today's news leads with: "<headline>" */
export function briefLine(edition) {
  return `Today's news leads with: "${cutText(edition.stories[0].headline, 200)}"`;
}

/**
 * Writes the edition, only when it passes the News contract: first its copy in editions/, then
 * brief.txt, then news.json, the file The Desk shows, last (each file atomically). Never throws.
 * @param {{ today: string, write?: typeof writeFileAtomic }} options write: tests make a step fail
 * @returns {Promise<{ ok: true, written: string[] } | { ok: false, reason: string, written: string[] }>}
 *   written: the files written, as paths under desks/news/ ("editions/2026-12-01.json", "brief.txt", "news.json")
 */
export async function writeEdition(deskHome, edition, { today, write = writeFileAtomic }) {
  const written = [];
  const check = validateNews(edition, { today });
  if (!check.ok) return { ok: false, written, reason: `the edition doesn't pass the contract: ${check.errors.slice(0, 3).join('; ')}${check.errors.length > 3 ? ` (and ${check.errors.length - 3} more)` : ''}` };
  const bytes = `${JSON.stringify(edition, null, 2)}\n`;
  const steps = [
    [`editions/${edition.edition}.json`, path.join(editionsDir(deskHome, 'news'), `${edition.edition}.json`), bytes],
    ['brief.txt', path.join(newsDir(deskHome), 'brief.txt'), `${briefLine(edition)}\n`],
    ['news.json', newsPath(deskHome), bytes],
  ];
  const so = () => (written.length ? `; written: ${written.join(', ')}` : '; nothing was written');
  for (const [name, file, data] of steps) {
    try {
      await write(file, data);
    } catch (err) {
      return { ok: false, written, reason: `writing ${name} failed (${plain(err?.code || err?.message || err, 120)})${so()}` };
    }
    written.push(name);
  }
  const back = await checkNewsFile(newsPath(deskHome), { today });
  if (!back.ok) return { ok: false, written, reason: `news.json doesn't read back as valid (${back.errors[0]})${so()}` };
  return { ok: true, written };
}

// The groups behind the edition, for reading over later (work/last-edit.json): every group with 2 or more outlets.
// A picked group is found by the group itself, not by its first link: after the link check its lead
// may be another item than the one that started the group.
export function workRecord({ date, result, verdicts, collected }) {
  const pickedBy = new Map(result.picked.map((c, i) => [c.group, { rank: i + 1, lead: c.items[0].url }]));
  const groups = result.groups
    .filter((g) => new Set(g.members.map((m) => m.entry.item.outlet)).size >= 2)
    .map((g) => ({
      rank: pickedBy.get(g)?.rank ?? null,
      lead: pickedBy.get(g)?.lead ?? g.seed.item.url,
      items: g.members.map((m) => ({
        outlet: m.entry.item.outlet,
        label: m.entry.item.label,
        tier: m.entry.item.tier,
        ...(m.entry.item.countOnly ? { countOnly: true } : {}),
        title: m.entry.item.title,
        url: m.entry.item.url,
        date: m.entry.item.date,
        match: Math.round(m.score * 100) / 100,
        check: verdicts?.get(m.entry.item.url) ?? null,
      })),
    }));
  return {
    date,
    collected: { items: collected.items.length, answered: collected.answered, tried: collected.tried },
    picked: result.picked.map((c, i) => ({ rank: i + 1, id: c.id, score: Math.round(c.score * 1000) / 1000, region: c.region, kind: c.kind, headline: c.items[0].title, lead: c.items[0].url, outlets: c.items.map((x) => x.label) })),
    groups,
  };
}

/**
 * @param {object} options
 * @param {string[]} [options.args] the command line options
 * @param {object} [options.env]
 * @param {string} [options.home] for ~ in DESK_HOME
 * @param {() => Date} [options.now]
 * @param {typeof fetch} [options.fetchImpl] the feeds and the link check
 * @param {string} [options.sourcesPath] the source list (default agents/news/sources.json)
 * @param {(pid: number) => boolean} [options.isPidAlive]
 * @param {(text: string) => void} [options.stdout]
 * @param {(text: string) => void} [options.stderr]
 * @returns {Promise<number>} the exit code
 */
export async function run({
  args = [],
  env = process.env,
  home = os.homedir(),
  now = () => new Date(),
  fetchImpl = fetch,
  sourcesPath = DEFAULT_SOURCES_PATH,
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
    stderr(`news: ${opts.error}\n${USAGE_LINE}\n`);
    return 1;
  }
  const house = opts.deskHome ? path.resolve(opts.deskHome) : resolveDeskHome(env, home);
  // A dry run writes only into a temp folder: the collector's archive, seen list and status, and the logs.
  const workHome = opts.dryRun ? fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-news-dry-')) : house;
  const logsDir = path.join(workHome, 'logs');
  fs.mkdirSync(newsWorkDir(workHome), { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  const runsLog = path.join(logsDir, 'agent-runs.log');
  const detailLog = path.join(logsDir, 'news.log');
  rotateLog(runsLog);
  rotateLog(detailLog);

  const startedAt = now();
  const today = torontoDate(startedAt.getTime());
  const stamp = () => localTimestamp(now());
  const append = (file, text) => {
    try {
      fs.appendFileSync(file, text);
    } catch {
      /* never stop the run over its log */
    }
  };
  const log = (text) => {
    const line = `${stamp()} news: ${text}\n`;
    append(detailLog, line);
    stderr(line);
  };
  const both = (text) => {
    log(text);
    append(runsLog, `${stamp()} news: ${text}\n`);
  };
  const elapsed = () => formatDuration(now() - startedAt);
  const end = (code, text) => {
    both(text);
    stdout(`news: ${text}\n`);
    return code;
  };

  // The lock (not for a dry run, which touches nothing of the house's).
  const lockFile = path.join(newsWorkDir(workHome), 'run.lock');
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
    // Created exclusively ('wx'): of two runs starting together, only one gets it. When it's there
    // already, a live run's lock stands; a stale or unreadable one is removed and the create tried once more.
    const mine = `${JSON.stringify({ pid: process.pid, startedAt: localTimestamp(startedAt) })}\n`;
    const take = () => {
      try {
        fs.writeFileSync(lockFile, mine, { flag: 'wx' });
        return true;
      } catch (err) {
        if (err.code === 'EEXIST') return false;
        throw err;
      }
    };
    let busy = null;
    for (let attempt = 0; attempt < 2 && !holdingLock; attempt++) {
      if (take()) {
        holdingLock = true;
        break;
      }
      const lock = readLock(lockFile);
      const age = startedAt.getTime() - Date.parse(lock?.startedAt);
      if (lock && isPidAlive(lock.pid) && Number.isFinite(age) && age < LOCK_MAX_AGE_MS) {
        busy = lock;
        break;
      }
      // An unreadable lock may be one another run is writing this instant: stale only once it's a few seconds old.
      if (!lock && lockAgeMs(lockFile) < FRESH_LOCK_MS) {
        busy = { pid: '?', startedAt: 'just now' };
        break;
      }
      if (attempt === 0) {
        log(lock ? `removing a stale lock (pid ${plain(String(lock.pid))}, since ${plain(lock.startedAt) || 'unknown'})` : 'removing an unreadable lock');
        fs.rmSync(lockFile, { force: true });
      }
    }
    if (!holdingLock) {
      if (busy) return end(3, `a run is already going (pid ${busy.pid}, since ${plain(busy.startedAt)})`);
      return end(3, 'another run took the lock as this one started');
    }
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  }

  try {
    return await steps();
  } finally {
    removeLock();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (opts.dryRun) fs.rmSync(workHome, { recursive: true, force: true });
  }

  async function steps() {
    both(`started${opts.dryRun ? ' (dry run)' : ''}${opts.linkCheck ? '' : ' (no link check)'}`);
    log(`edition ${today}; house ${house}${opts.dryRun ? ` (read only; this run writes to ${workHome})` : ''}`);

    // Collect.
    let collected;
    try {
      collected = await collect({ deskHome: workHome, sourcesPath, now, fetchImpl, log });
    } catch (err) {
      if (err instanceof NewsSourcesError) return end(1, `failed in ${elapsed()}: ${err.message}`);
      return end(1, `failed in ${elapsed()}: collecting failed: ${plain(err?.message || err, 300)}`);
    }
    log(collected.summary);
    if (!collected.answered) return end(1, `failed in ${elapsed()}: no source answered (${collected.tried} tried)`);

    // Edit, with the link check unless it's off.
    const repeats = await recentLinks(house, today);
    const options = { items: collected.items, nowMs: startedAt.getTime(), date: today, recentLinks: repeats, answered: collected.answered, tried: collected.tried };
    let result;
    let verdicts = null;
    if (opts.linkCheck) {
      const prepared = prepareGroups(collected.items, { pageCheck: true });
      const checked = await editWithLinkCheck({
        ...options,
        prepared,
        check: (item) => checkLink(item.url, { fetchImpl, mostlyFree: item.free === 'mostly-free' }),
        log,
      });
      result = checked.result;
      verdicts = checked.verdicts;
      const failed = [...verdicts.values()].filter((v) => !v.ok).length;
      log(`link check: opened ${checked.checked} links, ${failed} failed`);
    } else {
      result = edit({ ...options, prepared: prepareGroups(collected.items) });
    }
    log(`edit: ${result.groups.length} groups, ${result.eligible} eligible, ${result.repeats} repeats of the last ${REPEAT_DAYS} days dropped, ${result.picked.length} picked`);
    result.picked.forEach((c, i) => log(`#${i + 1} ${c.score.toFixed(3)} ${c.region}/${c.kind} ${plain(c.items[0].title, 160)} [${c.items.map((x) => x.label).join(', ')}]`));
    try {
      await writeFileAtomic(path.join(newsWorkDir(workHome), 'last-edit.json'), `${JSON.stringify(workRecord({ date: today, result, verdicts, collected }), null, 1)}\n`);
    } catch (err) {
      log(`couldn't write work/last-edit.json (${plain(err?.message || err, 120)})`);
    }

    const { edition } = result;
    const count = edition.stories.length + edition.more.length;
    if (!edition.stories.length) {
      log('nothing qualified: no story had two independent free sources; The Desk keeps the last edition');
      return end(0, `finished ok in ${elapsed()}: a quiet day, nothing qualified (no story had two independent free sources), so the last edition stays (${collected.items.length} items from ${collected.answered} of ${collected.tried} sources)`);
    }

    if (opts.dryRun) {
      const check = validateNews(edition, { today });
      stdout(`${JSON.stringify(edition, null, 2)}\n`);
      for (const story of [...edition.stories, ...edition.more]) {
        stdout(`#${story.rank} ${story.headline} (${story.region}, ${story.kind})\n${story.sources.map((s) => `    ${s.name}: ${s.url}`).join('\n')}\n`);
      }
      return end(0, `dry run finished in ${elapsed()}: ${count} ${count === 1 ? 'story' : 'stories'}, ${check.ok ? 'valid' : `not valid (${check.errors[0]})`}; nothing written`);
    }

    const written = await writeEdition(house, edition, { today });
    if (!written.ok) return end(1, `failed in ${elapsed()}: ${written.reason}`);
    return end(0, `finished ok in ${elapsed()}: ${count} ${count === 1 ? 'story' : 'stories'} (${edition.stories.length} top) from ${collected.answered} of ${collected.tried} sources; ${written.written.join(', ')} written`);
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
