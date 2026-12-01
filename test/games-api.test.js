// GET /api/games/today and GET and PUT /api/games/progress on the real server (server/games.js), with raw
// http requests. Every test uses a temp DESK_HOME and a fixed clock: Wednesday 2 December 2026, 3 pm
// in Toronto, unless a test says another day.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import { makeDay } from '../server/games-engine.js';
import { BADGES, MAX_PROGRESS_BYTES, RANKS, addDays, badgeCatalog, ladder, progressPath, summarize } from '../server/games-progress.js';
import { SAMPLE_GAMES_DIR, bankDir, pickSpare, todayLongPath, todayPath } from '../server/games-today.js';
import { createGamesRoutes } from '../server/games.js';
import { createServer } from '../server/index.js';
import { STALE_TEMP_MS } from '../server/state-store.js';

const quiet = { error() {}, info() {} };
const NOW = Date.parse('2026-12-02T15:00:00-05:00');
const now = () => NOW;
const MON = '2026-11-30';
const TUE = '2026-12-01';
const WED = '2026-12-02';
const FRI = '2026-12-04';

const tmpDirs = [];
function tempHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-games-api-'));
  tmpDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

async function start(options) {
  const server = createServer({ log: quiet, now, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port };
}
function stop(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

// Raw http.request so tests can send any Host header and body.
function request(port, { method = 'GET', path: urlPath = '/', host = `localhost:${port}`, headers = {}, body, chunked = false } = {}) {
  return new Promise((resolve, reject) => {
    const h = { host, ...headers };
    if (body !== undefined && !chunked) h['content-length'] = Buffer.byteLength(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: h, setHost: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => {
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode, headers: res.headers, body: text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined && chunked) {
      for (let i = 0; i < body.length; i += 64 * 1024) req.write(body.slice(i, i + 64 * 1024));
      req.end();
    } else {
      req.end(body);
    }
  });
}
const ROUTE = '/api/games/progress';
const get = (port, extra = {}) => request(port, { path: ROUTE, ...extra });
const put = (port, value, extra = {}) =>
  request(port, { method: 'PUT', path: ROUTE, headers: { 'content-type': 'application/json' }, body: typeof value === 'string' ? value : JSON.stringify(value), ...extra });

const line = (date, over = {}) => ({
  date, slot: 'day', round: 1, kind: 'logic', format: 'mini-grid', difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 213, puzzles: 1, solved: 1, at: `${date}T13:05:00-05:00`, ...over,
});
const keyOf = (l) => `${l.date}/${l.slot}/${l.round}`;
const history = (...lines) => Object.fromEntries(lines.map((l) => [keyOf(l), l]));
const onDisk = (deskHome) => JSON.parse(fs.readFileSync(progressPath(deskHome), 'utf8'));
const folderFiles = (deskHome) => fs.readdirSync(path.dirname(progressPath(deskHome))).sort();

describe('GET and PUT /api/games/progress', () => {
  let deskHome;
  let server;
  let port;
  beforeEach(async () => {
    deskHome = tempHome();
    ({ server, port } = await start({ deskHome }));
  });
  afterEach(() => stop(server));

  test('GET on an empty desk: no history, a Newcomer summary for today, nothing created on disk', async () => {
    const res = await get(port);
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^application\/json/);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepEqual(res.json, { desk: 'games', history: {}, summary: summarize({}, { today: WED, now }), ladder: ladder(), badge_catalog: badgeCatalog() });
    assert.equal(res.json.summary.rank.name, 'Newcomer');
    assert.deepEqual(res.json.summary.next, { difficulty: 5, long_difficulty: 6, avoid_kind: null, first_play: null });
    assert.equal(res.json.summary.computed_at, '2026-12-02T20:00:00.000Z');
    assert.equal(fs.existsSync(path.join(deskHome, 'desks')), false);
  });

  test('PUT then GET: the rounds come back with the summary, and land in desks/games/progress.json', async () => {
    const h = history(line(MON), line(TUE, { result: 'assisted', hints: 2, time_s: 300 }));
    const res = await put(port, { desk: 'games', history: h });
    assert.equal(res.status, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.json.ok, true);
    assert.equal(res.json.summary.xp, 60);
    assert.deepEqual(res.json.summary.streak, { days: 2, last: TUE });
    const got = await get(port);
    assert.deepEqual(got.json, { desk: 'games', history: h, summary: res.json.summary, ladder: ladder(), badge_catalog: badgeCatalog() }, "the PUT's summary is the GET's");
    assert.deepEqual(onDisk(deskHome), { desk: 'games', history: h, summary: res.json.summary }, 'the ladder and the catalogue are computed, never in the file');
  });

  test('GET carries the rank ladder and the badge catalogue (names in one place), computed, never written to the file', async () => {
    const res = await get(port);
    assert.deepEqual(res.json.ladder, RANKS.map(({ number, name, xp }) => ({ number, name, xp })));
    assert.equal(res.json.ladder.length, 10);
    assert.deepEqual(res.json.ladder[0], { number: 1, name: 'Newcomer', xp: 0 });
    assert.deepEqual(res.json.ladder[9], { number: 10, name: "Devil's Plan contestant", xp: 3500 });
    assert.deepEqual(res.json.badge_catalog, Object.entries(BADGES).map(([id, { name, description }]) => ({ id, name, description })));
    assert.deepEqual(res.json.badge_catalog.slice(0, 8).map((b) => b.id), ['first-solve', 'first-clean', 'tower', 'clean-10', 'clean-50', 'streak-7', 'streak-30', 'weekend-both']);
    assert.deepEqual(res.json.badge_catalog.slice(8).map((b) => b.id), ['rank-2', 'rank-3', 'rank-4', 'rank-5', 'rank-6', 'rank-7', 'rank-8', 'rank-9', 'rank-10']);
    assert.ok(res.json.badge_catalog.every((b) => typeof b.name === 'string' && b.name && typeof b.description === 'string' && b.description));
    // A PUT's reply is the summary only; the file never holds either list.
    const saved = await put(port, { history: history(line(MON)) });
    assert.deepEqual(Object.keys(saved.json), ['ok', 'summary']);
    assert.deepEqual(Object.keys(onDisk(deskHome)), ['desk', 'history', 'summary']);
    // Fresh copies: a caller can't change the server's ladder through the answer.
    const a = ladder();
    a[0].name = 'changed';
    assert.equal(ladder()[0].name, 'Newcomer');
    assert.equal(progressPath(deskHome), path.join(deskHome, 'desks', 'games', 'progress.json'));
  });

  test("two tabs each PUT their own round at once, then each saves only what it holds: neither tab's round is lost", async () => {
    const [a, b] = await Promise.all([put(port, { history: history(line(MON)) }), put(port, { history: history(line(TUE)) })]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.deepEqual(Object.keys((await get(port)).json.history).sort(), [`${MON}/day/1`, `${TUE}/day/1`]);
    assert.equal((await put(port, { history: history(line(MON), line(WED)) })).status, 200, 'tab A never saw TUE');
    assert.deepEqual(Object.keys((await get(port)).json.history).sort(), [`${MON}/day/1`, `${TUE}/day/1`, `${WED}/day/1`]);
    assert.deepEqual(folderFiles(deskHome), ['progress.json']);
  });

  test('a PUT retried with the same line leaves one line, as it was first saved', async () => {
    assert.equal((await put(port, { history: history(line(MON)) })).status, 200);
    assert.equal((await put(port, { history: history(line(MON)) })).status, 200);
    assert.equal((await put(port, { history: history(line(MON, { time_s: 1, result: 'assisted' })) })).status, 200, 'a round is a fact once recorded');
    const got = await get(port);
    assert.deepEqual(got.json.history, history(line(MON)));
    assert.equal(got.json.summary.xp, 40);
  });

  test('a bad line answers 400 with the plain message, and the file is untouched', async () => {
    assert.equal((await put(port, { history: history(line(MON)) })).status, 200);
    const before = fs.readFileSync(progressPath(deskHome), 'utf8');
    const res = await put(port, { history: { ...history(line(TUE)), [`${WED}/day/1`]: line(WED, { result: 'won' }) } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, `history["${WED}/day/1"].result: must be one of "clean", "assisted", "revealed", "timed-out", "gave-up" (got "won")`);
    assert.equal(fs.readFileSync(progressPath(deskHome), 'utf8'), before, 'TUE was not saved either: the whole PUT failed');
    const key = await put(port, { history: { '2026-12-02/day/2': line(WED) } });
    assert.equal(key.status, 400);
    assert.match(key.json.error, /\.round: must be the key's round, 2/);
    assert.equal((await put(port, { history: { __proto__: line(WED) } })).status, 200, 'an object literal __proto__ is not an own key');
    assert.equal((await put(port, '{"history": {"__proto__": {}}}')).status, 400);
  });

  test('400 for anything that is not a progress object with a history', async () => {
    for (const body of ['', 'not json', '{"history": {', '[]', 'null', '"progress"', '42', '{}', '{"history": []}', '{"history": "x"}']) {
      const res = await put(port, body);
      assert.equal(res.status, 400, body);
      assert.equal(typeof res.json.error, 'string');
    }
    assert.equal(fs.existsSync(progressPath(deskHome)), false);
  });

  test('415 unless the body is sent as application/json; a charset is fine', async () => {
    for (const type of [undefined, 'text/plain', 'application/x-www-form-urlencoded', 'application/jsonx']) {
      const headers = type ? { 'content-type': type } : {};
      const res = await request(port, { method: 'PUT', path: ROUTE, headers, body: JSON.stringify({ history: history(line(MON)) }) });
      assert.equal(res.status, 415, String(type));
    }
    assert.equal(fs.existsSync(progressPath(deskHome)), false);
    assert.equal((await put(port, { history: {} }, { headers: { 'content-type': 'application/json; charset=utf-8' } })).status, 200);
  });

  test('413 for a body over 1 MB, declared or streamed, and for a save that would pass 1 MB once merged; the file stays', async () => {
    assert.equal((await put(port, { history: history(line(MON)) })).status, 200);
    const before = fs.readFileSync(progressPath(deskHome), 'utf8');
    const big = JSON.stringify({ history: history(line(TUE, { pad: 'x'.repeat(MAX_PROGRESS_BYTES) })) });
    assert.equal((await put(port, big)).status, 413);
    assert.equal((await put(port, big, { chunked: true })).status, 413);
    assert.equal((await put(port, { history: history(line(TUE, { pad: 'x'.repeat(600_000) })) })).status, 200, 'under the cap on its own');
    const after = fs.readFileSync(progressPath(deskHome), 'utf8');
    assert.notEqual(after, before);
    const merged = await put(port, { history: history(line(WED, { pad: 'x'.repeat(600_000) })) });
    assert.equal(merged.status, 413, 'over the cap once merged with what is saved');
    assert.match(merged.json.error, /over 1048576 bytes/);
    assert.equal(fs.readFileSync(progressPath(deskHome), 'utf8'), after);
    assert.deepEqual(folderFiles(deskHome), ['progress.json']);
  });

  test('other methods are refused with Allow; HEAD answers with headers only', async () => {
    for (const method of ['POST', 'DELETE', 'PATCH']) {
      const res = await request(port, { method, path: ROUTE, headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(res.status, 405, method);
      assert.equal(res.headers.allow, 'GET, HEAD, PUT');
    }
    const head = await request(port, { method: 'HEAD', path: ROUTE });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.ok(Number(head.headers['content-length']) > 0);
  });

  test('any other /api/games/* path answers 404 in JSON', async () => {
    for (const urlPath of ['/api/games/', '/api/games/progress/1', '/api/games/x', '/api/games/today/1']) {
      const res = await request(port, { path: urlPath });
      assert.equal(res.status, 404, urlPath);
      assert.deepEqual(res.json, { error: 'Not found' });
    }
    assert.equal((await request(port, { path: '/api/games' })).status, 404);
  });

  test('the progress survives a server restart', async () => {
    const h = history(line(MON), line(TUE));
    const saved = await put(port, { history: h });
    assert.equal(saved.status, 200);
    await stop(server);
    ({ server, port } = await start({ deskHome }));
    const got = await get(port);
    assert.equal(got.status, 200);
    assert.deepEqual(got.json, { desk: 'games', history: h, summary: saved.json.summary, ladder: ladder(), badge_catalog: badgeCatalog() });
  });

  test('the summary is written into the file on every save, for the agent: next.difficulty, long_difficulty and avoid_kind', async () => {
    await put(port, { history: history(line(MON)) });
    let file = onDisk(deskHome);
    assert.deepEqual(file.summary.next, { difficulty: 5, long_difficulty: 6, avoid_kind: 'logic', first_play: MON });
    assert.equal(file.summary.xp, 40);
    assert.deepEqual(file.summary.badges, { 'first-solve': MON, 'first-clean': MON });
    await put(port, { history: history(line(TUE, { kind: 'spatial', format: 'nonogram' })) });
    file = onDisk(deskHome);
    assert.equal(file.summary.next.avoid_kind, 'spatial');
    assert.equal(file.summary.xp, 80);
    assert.deepEqual(file.summary.streak, { days: 2, last: TUE });
    // The GET's summary is computed fresh (same clock here, so the same numbers), not read from the file.
    fs.writeFileSync(progressPath(deskHome), JSON.stringify({ ...file, summary: { xp: 9999 } }));
    assert.equal((await get(port)).json.summary.xp, 80);
  });

  test('the Host check applies, and nothing is saved', async () => {
    for (const host of ['evil.example', `evil.example:${port}`, `localhost:${port + 1}`]) {
      assert.equal((await get(port, { host })).status, 403, host);
      assert.equal((await put(port, { history: history(line(MON)) }, { host })).status, 403, host);
    }
    assert.equal(fs.existsSync(progressPath(deskHome)), false);
  });
});

describe("a progress.json that can't be read", () => {
  test('GET and PUT answer 500, log it once each without quoting the file, and leave the file alone', async () => {
    const deskHome = tempHome();
    const logged = [];
    const { server, port } = await start({ deskHome, log: { error: (...a) => logged.push(a.join(' ')) } });
    try {
      fs.mkdirSync(path.dirname(progressPath(deskHome)), { recursive: true });
      const broken = `{"desk": "games", "history": {${String.fromCodePoint(0x1b)}[31m https://admin:SECRET@example.com/`;
      fs.writeFileSync(progressPath(deskHome), broken);
      const got = await get(port);
      assert.equal(got.status, 500);
      assert.match(got.headers['content-type'], /^application\/json/);
      assert.match(got.json.error, /couldn't be read/);
      const saved = await put(port, { history: history(line(MON)) });
      assert.equal(saved.status, 500);
      assert.equal(fs.readFileSync(progressPath(deskHome), 'utf8'), broken);
      assert.equal(logged.length, 2);
      for (const entry of logged) {
        assert.match(entry, /progress\.json is not valid JSON/);
        assert.ok(!entry.includes('SECRET') && !entry.includes(String.fromCodePoint(0x1b)), entry);
      }
      fs.writeFileSync(progressPath(deskHome), '{"desk": "games", "history": [1]}');
      assert.equal((await get(port)).status, 500);
      assert.match(logged[2], /does not hold a history object/);
      assert.deepEqual(folderFiles(deskHome), ['progress.json']);
    } finally {
      await stop(server);
    }
  });
});

describe('a failed write', () => {
  test('answers 500, logs it once, keeps the previous progress.json and leaves no temp file; the next save works', async () => {
    const deskHome = tempHome();
    let { server, port } = await start({ deskHome });
    assert.equal((await put(port, { history: history(line(MON)) })).status, 200);
    const before = fs.readFileSync(progressPath(deskHome), 'utf8');
    await stop(server);
    let fail = true;
    const fsp = {
      ...fs.promises,
      rename: async (...args) => {
        if (fail) {
          fail = false;
          throw Object.assign(new Error('rename failed'), { code: 'EIO' });
        }
        return fs.promises.rename(...args);
      },
    };
    const logged = [];
    ({ server, port } = await start({ deskHome, fsp, log: { error: (m) => logged.push(m) } }));
    try {
      const res = await put(port, { history: history(line(TUE)) });
      assert.equal(res.status, 500);
      assert.match(res.json.error, /previous progress is untouched/);
      assert.equal(fs.readFileSync(progressPath(deskHome), 'utf8'), before);
      assert.deepEqual(folderFiles(deskHome), ['progress.json']);
      assert.equal(logged.length, 1);
      assert.match(logged[0], /couldn't save .*progress\.json \(EIO\)/);
      assert.equal((await put(port, { history: history(line(TUE)) })).status, 200);
      assert.deepEqual(Object.keys((await get(port)).json.history), [`${MON}/day/1`, `${TUE}/day/1`]);
    } finally {
      await stop(server);
    }
  });
});

describe('starting and stopping', () => {
  test('on start, a stale .progress.json.*.tmp file is swept; a fresh one and other files stay', async () => {
    const deskHome = tempHome();
    const dir = path.dirname(progressPath(deskHome));
    fs.mkdirSync(dir, { recursive: true });
    const old = (Date.now() - STALE_TEMP_MS - 5000) / 1000;
    const stale = path.join(dir, '.progress.json.aaaaaaaaaaaa.tmp');
    const fresh = path.join(dir, '.progress.json.bbbbbbbbbbbb.tmp');
    const other = path.join(dir, '.today.json.cccccccccccc.tmp');
    for (const f of [stale, fresh, other]) fs.writeFileSync(f, '{}');
    fs.utimesSync(stale, old, old);
    fs.utimesSync(other, old, old);
    const { server } = await start({ deskHome, now: Date.now });
    try {
      for (let i = 0; i < 100 && fs.existsSync(stale); i++) await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(fs.readdirSync(dir).sort(), [path.basename(fresh), path.basename(other)].sort());
    } finally {
      await stop(server);
    }
  });

  test('server.settled() waits for a queued Games save, so a stop leaves progress.json whole', async () => {
    const deskHome = tempHome();
    let release;
    let opened = false;
    const gate = new Promise((r) => (release = r));
    const fsp = {
      ...fs.promises,
      open: async (...a) => {
        opened = true;
        await gate;
        return fs.promises.open(...a);
      },
    };
    const { server, port } = await start({ deskHome, fsp });
    try {
      const saving = put(port, { history: history(line(FRI, { puzzles: 3, solved: 3 })) });
      while (!opened) await new Promise((r) => setTimeout(r, 5));
      let done = false;
      const settled = server.settled().then(() => { done = true; });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(done, false, 'still writing');
      release();
      await settled;
      assert.equal((await saving).status, 200);
      const file = onDisk(deskHome);
      assert.equal(file.summary.xp, 120);
      assert.equal(file.summary.badges.tower, FRI);
    } finally {
      await stop(server);
    }
  });

  test('a day keyed far in the past is still a round (dates are only checked for being real)', async () => {
    const deskHome = tempHome();
    const { server, port } = await start({ deskHome });
    try {
      const old = addDays(MON, -400);
      assert.equal((await put(port, { history: history(line(old)) })).status, 200);
      assert.deepEqual((await get(port)).json.summary.next, { difficulty: 5, long_difficulty: 6, avoid_kind: 'logic', first_play: old }, 'one round, inside its own warm-up week: still 5');
    } finally {
      await stop(server);
    }
  });
});

// ---- GET /api/games/today -------------------------------------------------------------------

const TODAY_ROUTE = '/api/games/today';
const SAMPLE_NAMES = fs.readdirSync(SAMPLE_GAMES_DIR).sort();
const SAMPLES = Object.fromEntries(SAMPLE_NAMES.map((n) => [n, JSON.parse(fs.readFileSync(path.join(SAMPLE_GAMES_DIR, n), 'utf8'))]));
const samplePick = (date, slot, long, avoidKind = null) =>
  pickSpare(SAMPLE_NAMES.filter((n) => SAMPLES[n].long === long).map((name) => ({ name, value: SAMPLES[name] })), { date, slot, avoidKind }).name;
const SAT = '2026-12-05';
const atThreePm = (date) => Date.parse(`${date}T15:00:00-05:00`);

/** A small valid day for a date (mini-grid, kind logic). */
const gameFor = (date, over = {}) => ({ ...makeDay({ format: 'mini-grid', difficulty: 3, date }), ...over });
const writeGame = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  fs.renameSync(`${file}.tmp`, file);
};
const fillBank = (deskHome, names = SAMPLE_NAMES) => {
  fs.mkdirSync(bankDir(deskHome), { recursive: true });
  for (const n of names) fs.copyFileSync(path.join(SAMPLE_GAMES_DIR, n), path.join(bankDir(deskHome), n));
};
const getToday = (port, extra = {}) => request(port, { path: TODAY_ROUTE, ...extra });
function recorder() {
  const errors = [];
  const infos = [];
  return { errors, infos, log: { error: (m) => errors.push(m), info: (m) => infos.push(m) } };
}

describe('GET /api/games/today', () => {
  let deskHome;
  let server;
  let port;
  let r;
  beforeEach(async () => {
    deskHome = tempHome();
    r = recorder();
    ({ server, port } = await start({ deskHome, log: r.log }));
  });
  afterEach(() => stop(server));

  test("a valid today.json dated today is served as live, with the header; it's a weekday so long is null", async () => {
    fillBank(deskHome);
    writeGame(todayPath(deskHome), gameFor(WED));
    const res = await getToday(port);
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^application\/json/);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-desk-games-source'], 'live');
    assert.deepEqual(res.json, { date: WED, weekday: 'wed', today: gameFor(WED), long: null, sources: { today: 'live', long: null } });
    assert.equal(r.infos.length, 1);
    assert.match(r.infos[0], /showing the 2026-12-02 game from .*today\.json/);
  });

  test("yesterday's today.json is late: a spare with today's date and weekday, marked spare; the file on disk is untouched", async () => {
    fillBank(deskHome);
    writeGame(todayPath(deskHome), gameFor(TUE));
    const before = fs.readFileSync(todayPath(deskHome), 'utf8');
    const res = await getToday(port);
    const name = samplePick(WED, 'today', false);
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-desk-games-source'], `spare:${name}`);
    assert.deepEqual(res.json.today, { ...SAMPLES[name], date: WED, weekday: 'wed', spare: true });
    assert.equal(res.json.sources.today, `spare:${name}`);
    assert.equal(fs.readFileSync(todayPath(deskHome), 'utf8'), before);
    assert.equal(r.infos.length, 1);
    assert.match(r.infos[0], /today\.json is for 2026-12-01, not today \(2026-12-02\), so it shows a spare from the bank/);
  });

  test('an invalid today.json: a spare, the reasons logged once, not on the next request, and again when the file changes', async () => {
    fillBank(deskHome);
    writeGame(todayPath(deskHome), '{"desk": "games",');
    for (let i = 0; i < 3; i++) {
      const res = await getToday(port);
      assert.equal(res.status, 200);
      assert.match(res.headers['x-desk-games-source'], /^spare:/);
      assert.equal(res.json.today.spare, true);
    }
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0], /today\.json isn't a valid game, so it shows a spare from the bank \(.*\):\n {2}- not valid JSON/);
    fs.writeFileSync(todayPath(deskHome), JSON.stringify(gameFor(WED, { title: '' })));
    assert.match((await getToday(port)).headers['x-desk-games-source'], /^spare:/);
    assert.equal(r.errors.length, 2);
    assert.match(r.errors[1], /\n {2}- title: /);
  });

  test('a missing today.json: a spare, one info line, and nothing created on disk', async () => {
    fillBank(deskHome);
    for (let i = 0; i < 3; i++) {
      const res = await getToday(port);
      assert.equal(res.status, 200);
      assert.equal(res.headers['x-desk-games-source'], `spare:${samplePick(WED, 'today', false)}`);
    }
    assert.equal(r.infos.length, 1);
    assert.match(r.infos[0], /no .*today\.json, so it shows a spare from the bank/);
    assert.deepEqual(fs.readdirSync(path.join(deskHome, 'desks', 'games')), ['bank']);
  });

  test('the weekend pair: on Saturday both slots, the long one a long game; on Wednesday long is null', async () => {
    fillBank(deskHome);
    await stop(server);
    ({ server, port } = await start({ deskHome, log: r.log, now: () => atThreePm(SAT) }));
    const res = await getToday(port);
    assert.equal(res.status, 200);
    assert.equal(res.json.date, SAT);
    assert.equal(res.json.weekday, 'sat');
    assert.deepEqual(res.json.sources, { today: `spare:${samplePick(SAT, 'today', false)}`, long: `spare:${samplePick(SAT, 'long', true)}` });
    assert.equal(res.headers['x-desk-games-source'], res.json.sources.today);
    assert.equal(res.json.today.puzzles.length, 1);
    assert.equal(res.json.long.long, true);
    assert.equal(res.json.long.puzzles.length, 3);
    assert.equal(res.json.long.date, SAT);
    assert.equal(res.json.long.spare, true);
    writeGame(todayLongPath(deskHome), makeDay({ format: 'nonogram', difficulty: 3, date: SAT, long: true }));
    assert.equal((await getToday(port)).json.sources.long, 'live');
    await stop(server);
    ({ server, port } = await start({ deskHome, log: r.log }));
    const wed = await getToday(port);
    assert.equal(wed.json.long, null);
    assert.equal(wed.json.sources.long, null);
  });

  test("Friday's spare is a long game: three puzzles", async () => {
    fillBank(deskHome);
    await stop(server);
    ({ server, port } = await start({ deskHome, log: r.log, now: () => atThreePm(FRI) }));
    const res = await getToday(port);
    assert.equal(res.json.weekday, 'fri');
    assert.equal(res.headers['x-desk-games-source'], `spare:${samplePick(FRI, 'today', true)}`);
    assert.equal(res.json.today.long, true);
    assert.equal(res.json.today.puzzles.length, 3);
    assert.equal(res.json.long, null);
  });

  test('the spare avoids the kind of the last round saved when it can, and repeats it when the bank has nothing else', async () => {
    fillBank(deskHome);
    assert.equal((await getToday(port)).json.today.kind, 'logic', 'with no history, the plain hash picks a logic game today');
    assert.equal((await put(port, { history: history(line(TUE, { kind: 'logic' })) })).status, 200);
    const res = await getToday(port);
    assert.equal(res.headers['x-desk-games-source'], `spare:${samplePick(WED, 'today', false, 'logic')}`);
    assert.notEqual(res.json.today.kind, 'logic');
    for (const n of SAMPLE_NAMES) if (SAMPLES[n].kind !== 'logic') fs.rmSync(path.join(bankDir(deskHome), n));
    assert.equal((await getToday(port)).json.today.kind, 'logic', 'better a repeat than nothing');
  });

  test('the same spare on every request today', async () => {
    fillBank(deskHome);
    const sources = new Set();
    for (let i = 0; i < 4; i++) sources.add((await getToday(port)).headers['x-desk-games-source']);
    assert.equal(sources.size, 1);
  });

  test('with no bank, the sample from the repo, marked spare and sample', async () => {
    const res = await getToday(port);
    const name = samplePick(WED, 'today', false);
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-desk-games-source'], `sample:${name}`);
    assert.equal(res.json.today.spare, true);
    assert.equal(res.json.today.sample, true);
    assert.equal(res.json.today.date, WED);
    assert.equal(fs.existsSync(path.join(deskHome, 'desks')), false);
  });

  test('a bank file that says spare or sample itself: the marks come from the server', async () => {
    writeGame(path.join(bankDir(deskHome), 'hand.json'), gameFor('2026-01-01', { spare: 'yes', sample: true }));
    const res = await getToday(port);
    assert.equal(res.headers['x-desk-games-source'], 'spare:hand.json');
    assert.equal(res.json.today.spare, true);
    assert.equal('sample' in res.json.today, false);
    assert.equal(res.json.today.date, WED);
  });

  test('HEAD answers headers only; other methods are refused with Allow: GET, HEAD', async () => {
    fillBank(deskHome);
    const head = await request(port, { method: 'HEAD', path: TODAY_ROUTE });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.ok(Number(head.headers['content-length']) > 0);
    assert.match(head.headers['x-desk-games-source'], /^spare:/);
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const res = await request(port, { method, path: TODAY_ROUTE, headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(res.status, 405, method);
      assert.equal(res.headers.allow, 'GET, HEAD');
    }
  });

  test('the Host check applies', async () => {
    fillBank(deskHome);
    for (const host of ['evil.example', `evil.example:${port}`, `localhost:${port + 1}`]) {
      const res = await getToday(port, { host });
      assert.equal(res.status, 403, host);
      assert.equal(res.headers['x-desk-games-source'], undefined);
    }
    assert.equal(r.infos.length, 0, 'nothing was loaded');
  });

  test('the answer survives a restart: a new server on the same DESK_HOME gives the same game', async () => {
    fillBank(deskHome);
    writeGame(todayPath(deskHome), gameFor(TUE)); // late, so the spare is what must agree
    await put(port, { history: history(line(TUE, { kind: 'logic' })) });
    const first = await getToday(port);
    await stop(server);
    ({ server, port } = await start({ deskHome, log: r.log }));
    const again = await getToday(port);
    assert.equal(again.status, 200);
    assert.equal(again.headers['x-desk-games-source'], first.headers['x-desk-games-source']);
    assert.deepEqual(again.json, first.json);
  });
});

describe('GET /api/games/today with nothing usable anywhere', () => {
  test('still answers 200, with today null and the source "none"', async () => {
    const deskHome = tempHome();
    const samplesDir = tempHome();
    const r = recorder();
    const routes = createGamesRoutes(deskHome, { log: r.log, now, samplesDir });
    const sent = [];
    const http = { sendJson: (res, status, value, headers = {}) => sent.push({ status, value, headers }) };
    for (let i = 0; i < 2; i++) await routes.handle({ method: 'GET', headers: {} }, {}, TODAY_ROUTE, http);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0], { status: 200, value: { date: WED, weekday: 'wed', today: null, long: null, sources: { today: 'none', long: null } }, headers: { 'X-Desk-Games-Source': 'none' } });
    assert.deepEqual(sent[1], sent[0]);
    assert.equal(r.infos.length, 1);
    assert.match(r.infos[0], /no .*today\.json, so it shows nothing \(no usable spare in the bank or the repo's samples\)/);
    await routes.settled();
  });
});
