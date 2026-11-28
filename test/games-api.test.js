// GET and PUT /api/games/progress on the real server (server/games.js), with raw http requests.
// Every test uses a temp DESK_HOME and a fixed clock: Wednesday 2 December 2026, 3 pm in Toronto.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import { MAX_PROGRESS_BYTES, addDays, progressPath, summarize } from '../server/games-progress.js';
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
    assert.deepEqual(res.json, { desk: 'games', history: {}, summary: summarize({}, { today: WED, now }) });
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
    assert.deepEqual(got.json, { desk: 'games', history: h, summary: res.json.summary }, "the PUT's summary is the GET's");
    assert.deepEqual(onDisk(deskHome), { desk: 'games', history: h, summary: res.json.summary });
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

  test('any other /api/games/* path answers 404 in JSON (the today route comes later)', async () => {
    for (const urlPath of ['/api/games/today', '/api/games/', '/api/games/progress/1', '/api/games/x']) {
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
    assert.deepEqual(got.json, { desk: 'games', history: h, summary: saved.json.summary });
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
