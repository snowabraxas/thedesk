#!/usr/bin/env node
// npm run screens-home -- <dir> [--used]
//
// Makes a test DESK_HOME for screenshots (scripts/screens.js) and design checks:
//   - no News edition, so the server shows its sample (data/samples/news.sample.json)
//   - desks/news/breaking.json: data/samples/breaking.sample.json with `at` set to 08:30 today,
//     Toronto time, so the server serves it as today's breaking story and the banner shows
//   - no Product Feed edition, so the server shows its sample too
//   --used: a Desk that has been lived in: every sample article read (so every theme on the map is
//     lit and linked), two folders (one with a long name), saved articles, a note, the XP and badges
//     those earn, and the News sample's first story read
//
// Run it again on the same folder to move the breaking story to the new day. It only writes into a
// folder that is new, empty, or one it made before (it leaves a .screens-home marker), and never
// anywhere in ~/agent-house, Snow's real Desk data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SAMPLE_BREAKING_PATH, SAMPLE_FEED_PATH, SAMPLE_NEWS_PATH, breakingPath, newsPath, statePath } from '../server/config.js';

const USAGE = 'Usage: node scripts/screens-home.js <dir> [--used]';
const MARKER = '.screens-home';

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) { console.log(USAGE); process.exit(0); }
const used = args.includes('--used');
const rest = args.filter((a) => a !== '--used');
if (rest.length !== 1 || rest[0].startsWith('-')) { console.error(USAGE); process.exit(2); }

// `npm run` moves to the repo root; INIT_CWD is where the command was typed.
const viaNpm = process.env.npm_lifecycle_event === 'screens-home' && process.env.INIT_CWD;
const home = path.resolve(viaNpm ? process.env.INIT_CWD : process.cwd(), rest[0]);

const realHome = path.join(os.homedir(), 'agent-house');
const inside = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
if (inside(home, realHome) || inside(realHome, home)) {
  console.error(`screens-home: refusing to write to ${home}: it is or holds ~/agent-house, Snow's real Desk data.`);
  process.exit(2);
}
if (fs.existsSync(home)) {
  const entries = fs.readdirSync(home);
  if (entries.length && !entries.includes(MARKER)) {
    console.error(`screens-home: ${home} already has files and wasn't made by this script. Pick a new or empty folder.`);
    process.exit(2);
  }
}

// Today's date and UTC offset in Toronto, e.g. 2026-11-27 and -05:00.
const now = new Date();
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
const morning = new Date(`${day}T08:30:00Z`);
const zone = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Toronto', timeZoneName: 'longOffset' })
  .formatToParts(morning).find((p) => p.type === 'timeZoneName').value; // "GMT-05:00"
const offset = zone.replace('GMT', '') || '+00:00';

const breaking = JSON.parse(fs.readFileSync(SAMPLE_BREAKING_PATH, 'utf8'));
breaking.at = `${day}T08:30:00${offset}`;

fs.mkdirSync(path.dirname(breakingPath(home)), { recursive: true });
fs.writeFileSync(path.join(home, MARKER), 'Made by scripts/screens-home.js for screenshots. Safe to delete.\n');
fs.writeFileSync(breakingPath(home), `${JSON.stringify(breaking, null, 2)}\n`);
if (fs.existsSync(newsPath(home))) console.warn(`  (warning) ${newsPath(home)} exists, so the server shows it instead of the sample edition.`);

if (used) {
  // Times on the morning of today, a minute apart, as the page writes them (numbers).
  let t = morning.getTime();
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
  const news = JSON.parse(fs.readFileSync(SAMPLE_NEWS_PATH, 'utf8'));
  const first = news.stories[0].id;
  const newsState = { read: { [`${news.edition}/sample-${first}`]: tick() }, dismissed: {}, shelfOpen: false, awarded: {} };
  fs.mkdirSync(path.dirname(statePath(home, 'product-feed')), { recursive: true });
  fs.writeFileSync(statePath(home, 'product-feed'), `${JSON.stringify(product, null, 2)}\n`);
  fs.writeFileSync(statePath(home, 'news'), `${JSON.stringify(newsState, null, 2)}\n`);
}

console.log(`Test Desk ready in ${home}`);
console.log(`  breaking story at ${breaking.at} (today in Toronto)`);
if (used) console.log('  lived in: every article read, two folders, saved articles, a note, XP and badges; News story 1 read');
console.log(`  start it with: DESK_HOME="${home}" PORT=4423 node server/index.js`);
