#!/usr/bin/env node
// npm run screens-home -- <dir> [--used] [--state=<state>] [--day=YYYY-MM-DD] [--no-breaking]
//
// Makes a test DESK_HOME for screenshots (scripts/screens.js) and design checks. By default:
//   - no News edition, so the server shows its sample (data/samples/news.sample.json)
//   - desks/news/breaking.json: data/samples/breaking.sample.json with `at` set to 08:30 on the day,
//     Toronto time, so the server serves it as today's breaking story and the banner shows
//   - no Product Feed edition, so the server shows its sample too
//   --used: a Desk that has been lived in: every sample article read (so every theme on the map is
//     lit and linked), two folders (one with a long name), saved articles, a note, the XP and badges
//     those earn, and the News edition's first story read (the sample's; with --state, the seeded
//     edition's, or its first shelf story when it has no top stories). It goes with any --state.
//
// --state=<state> seeds one of the News desk's friendly states (N7) on purpose, with the edition
// dated from --day (default: today in Toronto; at most a day ahead, as the server refuses an edition
// dated later). Every seeded edition passes the News contract. The breaking story is dated --day
// too, so the banner only shows when --day is today.
//   sample       no news.json: the server shows its sample (the default)
//   fresh        news.json dated the day
//   late         news.json dated the day before: from 6:00 the late panel shows ("Yesterday's top 3")
//   early        the same edition, and no breaking story: shot at 5:00 (--now=<day>T05:00, as printed),
//                before the edition lands and before any breaking story, it's the early state (Wila's quiet line)
//   stale        news.json from 3 days before ("Tuesday's top 3" for a Friday)
//   stale-week   news.json from 8 days before ("The 19 November edition")
//   thin-2       the day's news.json with 2 top stories and the desk's note, 3 on the shelf
//   thin-0       the day's news.json with no top stories and the desk's note, 4 on the shelf
//   unreachable  the day's news.json; shoot it with screens.js --news=drops (it loads, then
//                GET /api/news fails) or --news=down (it fails from the start)
// --no-breaking leaves the breaking story out (and removes one an earlier run wrote).
//
// Run it again on the same folder to move the dates to the new day or switch state, then restart the
// server (it keeps the last good edition in memory). It only writes into a folder that is new, empty,
// or one it made before (it leaves a .screens-home marker), and never anywhere in ~/agent-house,
// Snow's real Desk data, however the path is spelled: through a symlink, or in another letter case
// (macOS disks ignore case).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SAMPLE_BREAKING_PATH, SAMPLE_FEED_PATH, SAMPLE_NEWS_PATH, breakingPath, lastGoodPath, newsPath, statePath } from '../server/config.js';
import { validateNews } from '../server/news-schema.js';

const USAGE = 'Usage: node scripts/screens-home.js <dir> [--used] [--state=<sample|fresh|late|early|stale|stale-week|thin-2|thin-0|unreachable>] [--day=YYYY-MM-DD] [--no-breaking]';
const MARKER = '.screens-home';
const STATES = ['sample', 'fresh', 'late', 'early', 'stale', 'stale-week', 'thin-2', 'thin-0', 'unreachable'];

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) { console.log(USAGE); process.exit(0); }
const flags = args.filter((a) => a.startsWith('-'));
const positional = args.filter((a) => !a.startsWith('-'));
const flag = (name) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);
const unknown = flags.filter((f) => !/^--(state|day)=/.test(f) && f !== '--no-breaking' && f !== '--used');
if (positional.length !== 1 || unknown.length) {
  console.error(USAGE);
  if (unknown.length) console.error(`Unknown option: ${unknown.join(' ')}`);
  process.exit(2);
}
const state = flag('state') ?? 'sample';
if (!STATES.includes(state)) { console.error(`screens-home: --state must be one of ${STATES.join(', ')}.`); process.exit(2); }
// The early state is shot at 5:00: a breaking story "at 08:30" would be from the future then.
const withBreaking = !flags.includes('--no-breaking') && state !== 'early';
const used = flags.includes('--used');

// `npm run` moves to the repo root; INIT_CWD is where the command was typed.
const viaNpm = process.env.npm_lifecycle_event === 'screens-home' && process.env.INIT_CWD;
const home = path.resolve(viaNpm ? process.env.INIT_CWD : process.cwd(), positional[0]);

// ~/agent-house, Snow's real Desk data, is compared as the disk sees it: symlinks followed (the real path
// of the nearest part of a path that exists), letter case ignored on macOS and Windows (their disks
// usually ignore it), and the same folder by device and inode too.
const realHome = path.join(os.homedir(), 'agent-house');
const caseless = process.platform === 'darwin' || process.platform === 'win32';
const fold = (p) => (caseless ? p.toLowerCase() : p);
const inside = (child, parent) => { const r = path.relative(fold(parent), fold(child)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
// The path with its existing part resolved through any symlinks; null when a symlink on the way leads nowhere.
function realPath(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    let exists = false;
    try { fs.lstatSync(cur); exists = true; } catch { /* not there */ }
    if (exists) {
      try { return path.join(fs.realpathSync.native(cur), ...rest); } catch { return null; }
    }
    const up = path.dirname(cur);
    if (up === cur) return path.join(cur, ...rest);
    rest.unshift(path.basename(cur));
    cur = up;
  }
}
const statOf = (p) => { try { return fs.statSync(p); } catch { return null; } };
/** True when writing (or deleting) at `target` could reach ~/agent-house, or `target` holds it. */
function reachesAgentHouse(target) {
  const t = realPath(target);
  const h = realPath(realHome) ?? realHome;
  if (t === null) return true;
  if (inside(t, h) || inside(h, t) || inside(path.resolve(target), realHome)) return true;
  const home = statOf(realHome);
  if (!home) return false;
  for (let cur = t; ; cur = path.dirname(cur)) {
    const st = statOf(cur);
    if (st && st.dev === home.dev && st.ino === home.ino) return true;
    if (path.dirname(cur) === cur) return false;
  }
}
// The guard checks, then writes: it is not atomic. A hostile process could swap a folder for a symlink
// between the check and the write; that race isn't defended against (a note, not a fix).
// Each file is written as a new one (removed first, then created with 'wx'), so a hard link in a test Desk
// to a file in agent-house (same inode, so its real path says nothing) is unlinked, never written through.
function writeNew(file, text) {
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, text, { flag: 'wx' });
}
const refuse = (where) => {
  console.error(`screens-home: refusing to write to ${where}: it is in or holds ~/agent-house, Snow's real Desk data (or a link that leads nowhere).`);
  process.exit(2);
};
if (reachesAgentHouse(home)) refuse(home);
if (fs.existsSync(home)) {
  const entries = fs.readdirSync(home);
  if (entries.length && !entries.includes(MARKER)) {
    console.error(`screens-home: ${home} already has files and wasn't made by this script. Pick a new or empty folder.`);
    process.exit(2);
  }
}

// The day (YYYY-MM-DD), today in Toronto unless --day says otherwise, and Toronto's UTC offset that morning.
const torontoDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const day = flag('day') ?? torontoDay(new Date());
const [y, m, d] = day.split('-').map(Number);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || torontoDay(new Date(Date.UTC(y, m - 1, d, 12))) !== day) {
  console.error(`screens-home: --day="${day}" is not a real day (use YYYY-MM-DD).`);
  process.exit(2);
}
const daysBefore = (n) => new Date(Date.UTC(y, m - 1, d - n, 12)).toISOString().slice(0, 10);
const realToday = torontoDay(new Date());
const [ty, tm, td] = realToday.split('-').map(Number);
const daysAhead = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86_400_000);
if (daysAhead > 1) {
  console.error(`screens-home: --day=${day} is more than a day after today in Toronto (${realToday}); the server would refuse an edition dated then (it allows a day ahead at most).`);
  process.exit(2);
}
const zone = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Toronto', timeZoneName: 'longOffset' })
  .formatToParts(new Date(Date.UTC(y, m - 1, d, 13, 30))).find((p) => p.type === 'timeZoneName').value; // "GMT-05:00"
const offset = zone.replace('GMT', '') || '+00:00';

// The edition each state needs, made from the sample (its stories pass the contract), or null for none.
function editionFor(name) {
  const sample = JSON.parse(fs.readFileSync(SAMPLE_NEWS_PATH, 'utf8'));
  const dated = (date, over = {}) => ({ ...sample, edition: date, ...over });
  switch (name) {
    case 'sample': return null;
    case 'fresh': case 'unreachable': return dated(day);
    case 'late': case 'early': return dated(daysBefore(1));
    case 'stale': return dated(daysBefore(3));
    case 'stale-week': return dated(daysBefore(8));
    case 'thin-2': return dated(day, {
      note: 'Only two stories had two independent sources by press time. Three smaller ones are on the shelf.',
      stories: sample.stories.slice(0, 2), more: sample.more.slice(0, 3),
    });
    case 'thin-0': return dated(day, {
      note: 'A quiet night: nothing cleared the bar for a top story. Four smaller ones are on the shelf.',
      stories: [], more: sample.more.slice(0, 4),
    });
    default: throw new Error(`no edition for ${name}`);
  }
}

const news = editionFor(state);
if (news) {
  const check = validateNews(news);
  if (!check.ok) { console.error(`screens-home: the ${state} edition doesn't pass the contract:\n  ${check.errors.join('\n  ')}`); process.exit(1); }
}

// Every file this writes or removes, checked again (a folder made earlier could hold a symlink by now).
for (const target of [path.join(home, MARKER), breakingPath(home), newsPath(home), lastGoodPath(home, 'news'), statePath(home, 'product-feed'), statePath(home, 'news')]) {
  if (reachesAgentHouse(target)) refuse(target);
}
fs.mkdirSync(path.dirname(breakingPath(home)), { recursive: true });
writeNew(path.join(home, MARKER), 'Made by scripts/screens-home.js for screenshots. Safe to delete.\n');
// A state from an earlier run must not shadow this one: the server would show its last good copy.
for (const old of [newsPath(home), lastGoodPath(home, 'news')]) fs.rmSync(old, { force: true });
if (news) writeNew(newsPath(home), `${JSON.stringify(news, null, 2)}\n`);

let breakingAt = '';
if (withBreaking) {
  const breaking = JSON.parse(fs.readFileSync(SAMPLE_BREAKING_PATH, 'utf8'));
  breaking.at = `${day}T08:30:00${offset}`;
  breakingAt = breaking.at;
  writeNew(breakingPath(home), `${JSON.stringify(breaking, null, 2)}\n`);
} else {
  fs.rmSync(breakingPath(home), { force: true });
}

if (used) {
  // Times on the morning of the day, a minute apart, as the page writes them (numbers).
  let t = new Date(`${day}T08:30:00Z`).getTime();
  const tick = () => (t += 60e3);
  const feed = JSON.parse(fs.readFileSync(SAMPLE_FEED_PATH, 'utf8'));
  const ids = feed.articles.map((a) => a.id);
  const read = Object.fromEntries(ids.map((id) => [id, tick()]));
  const folders = [{ id: 'f-evals', name: 'Evals' }, { id: 'f-offsite', name: 'Reading for the offsite with the platform team' }];
  const notes = [{ id: 'n-1', a: ids[0], text: 'Graders need their own evals. Start with ten hand-labelled cases.', ts: tick() }];
  const product = {
    read,
    awarded: { ...read },
    saved: { [ids[0]]: ['f-evals'], [ids[4]]: ['f-evals', 'f-offsite'] },
    folders,
    notes,
    xp: ids.length * 10 + 5 + 15, // reads, the first folder, the first note
    days: [day],
    badges: Object.fromEntries(['first-read', 'five-reads', 'first-note', 'curator', 'connector'].map((b) => [b, tick()])),
  };
  // The News edition's first story read: the sample's ("<edition>/sample-<id>", which pays no XP and
  // isn't a real edition seen) or, with --state, the seeded edition's ("<edition>/<id>").
  const shown = news ?? JSON.parse(fs.readFileSync(SAMPLE_NEWS_PATH, 'utf8'));
  const first = (shown.stories[0] ?? shown.more[0]).id;
  const newsState = { read: { [`${shown.edition}/${news ? '' : 'sample-'}${first}`]: tick() }, dismissed: {}, shelfOpen: false, awarded: {} };
  fs.mkdirSync(path.dirname(statePath(home, 'product-feed')), { recursive: true });
  writeNew(statePath(home, 'product-feed'), `${JSON.stringify(product, null, 2)}\n`);
  writeNew(statePath(home, 'news'), `${JSON.stringify(newsState, null, 2)}\n`);
}

const nowFlag = `--now=${day}T${state === 'early' ? '05' : '10'}:00:00${offset}`;
const shootFlags = state === 'unreachable' ? ' --news=drops' : '';
console.log(`Test Desk ready in ${home}`);
console.log(`  News: ${news ? `${state}, edition ${news.edition}, ${news.stories.length} top stories, ${news.more.length} on the shelf` : 'the sample edition'}`);
console.log(`  breaking story: ${breakingAt ? `${breakingAt} (the banner shows only on ${day} in Toronto${day === realToday ? ', today' : `, not today (${realToday})`})` : state === 'early' ? 'none (the early state is shot at 5:00, before any breaking story)' : 'none'}`);
if (used) console.log(`  lived in: every article read, two folders, saved articles, a note, XP and badges; News ${news?.stories.length === 0 ? 'shelf story' : 'story'} 1 read`);
console.log(`  start it with: DESK_HOME="${home}" PORT=4423 node server/index.js`);
console.log(`  shoot it with: node scripts/screens.js http://127.0.0.1:4423 docs/screens/n7 ${state} --news-only ${nowFlag}${shootFlags}`);
