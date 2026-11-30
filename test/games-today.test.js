// Which game GET /api/games/today serves (server/games-today.js): the live today.json, the weekend's
// today-long.json, the spare bank and the repo's sample bank. Every test uses a temp DESK_HOME, a
// fixed "now" (3 pm in Toronto on a chosen weekday) and a recorder for the log.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { hash32, makeDay } from '../server/games-engine.js';
import { createProgressStore, progressPath } from '../server/games-progress.js';
import { checkDayFile } from '../server/games-schema.js';
import { BANK_FILE, MAX_BANK_FILES, SAMPLE_GAMES_DIR, bankDir, createTodayLoader, pickSpare, todayLongPath, todayPath } from '../server/games-today.js';

const TUE = '2026-12-01';
const WED = '2026-12-02';
const THU = '2026-12-03';
const FRI = '2026-12-04';
const SAT = '2026-12-05';
const SUN = '2026-12-06';
const at = (date, time = '15:00:00') => Date.parse(`${date}T${time}-05:00`);

const SAMPLE_NAMES = fs.readdirSync(SAMPLE_GAMES_DIR).sort();
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const SAMPLES = Object.fromEntries(SAMPLE_NAMES.map((n) => [n, readJson(path.join(SAMPLE_GAMES_DIR, n))]));
const SMALL = SAMPLE_NAMES.filter((n) => SAMPLES[n].long === false);
const LONG = SAMPLE_NAMES.filter((n) => SAMPLES[n].long === true);
const candidates = (names) => names.map((name) => ({ name, value: SAMPLES[name] }));
// The sample the hash picks for a date and slot, with nothing to avoid.
const expectedPick = (date, slot, names, avoidKind = null) => pickSpare(candidates(names), { date, slot, avoidKind }).name;

/** A small valid day for a date (mini-grid, kind logic). */
const day = (date, over = {}) => ({ ...makeDay({ format: 'mini-grid', difficulty: 3, date }), ...over });
/** A long valid day (three nonograms). */
const longDay = (date, over = {}) => ({ ...makeDay({ format: 'nonogram', difficulty: 3, date, long: true }), ...over });

const tmpDirs = [];
after(() => tmpDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const tempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
};

/** A temp DESK_HOME with helpers to write the Games agent's files. Nothing is created until asked. */
function deskHome() {
  const home = tempDir('the-desk-games-today-');
  const text = (value) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  // A new file renamed into place (a new inode), as games:make writes it.
  const replace = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, text(value));
    fs.renameSync(`${file}.tmp`, file);
  };
  const bank = bankDir(home);
  return {
    home,
    bank,
    writeToday: (value) => replace(todayPath(home), value),
    writeTodayInPlace: (value) => fs.writeFileSync(todayPath(home), text(value)),
    readTodayText: () => fs.readFileSync(todayPath(home), 'utf8'),
    writeLong: (value) => replace(todayLongPath(home), value),
    writeBank: (name, value) => replace(path.join(bank, name), value),
    writeBankInPlace: (name, value) => fs.writeFileSync(path.join(bank, name), text(value)),
    removeBank: (name) => fs.rmSync(path.join(bank, name), { recursive: true, force: true }),
    fillBank: (names = SAMPLE_NAMES) => {
      fs.mkdirSync(bank, { recursive: true });
      for (const n of names) fs.copyFileSync(path.join(SAMPLE_GAMES_DIR, n), path.join(bank, n));
    },
  };
}

function recorder() {
  const errors = [];
  const infos = [];
  return { errors, infos, log: { error: (m) => errors.push(m), info: (m) => infos.push(m) } };
}

/** fs.promises that counts reads and folder listings per name. */
function countingFsp() {
  const reads = {};
  const listings = {};
  const fsp = {
    ...fs.promises,
    readFile: (file, ...rest) => {
      const name = path.basename(String(file));
      reads[name] = (reads[name] || 0) + 1;
      return fs.promises.readFile(file, ...rest);
    },
    readdir: (dir, ...rest) => {
      const name = path.basename(String(dir));
      listings[name] = (listings[name] || 0) + 1;
      return fs.promises.readdir(dir, ...rest);
    },
  };
  return { fsp, reads, listings };
}

const loaderFor = (h, date, extra = {}) => {
  const r = recorder();
  const clock = { now: at(date) };
  const loader = createTodayLoader(h.home, { log: r.log, now: () => clock.now, ...extra });
  return { loader, clock, ...r, load: () => loader.load() };
};

describe('createTodayLoader: the today slot', () => {
  test('a valid today.json dated today is served as live, long is null on a weekday, and it is logged once', async () => {
    const h = deskHome();
    h.writeToday(day(WED));
    const t = loaderFor(h, WED);
    const a = await t.load();
    assert.deepEqual(a, { date: WED, weekday: 'wed', today: day(WED), long: null, sources: { today: 'live', long: null } });
    assert.equal(t.infos.length, 1);
    assert.match(t.infos[0], /^The Desk: showing the 2026-12-02 game from .*today\.json\.$/);
    for (let i = 0; i < 3; i++) await t.load();
    assert.equal(t.infos.length, 1, 'not again while the file stays');
    assert.deepEqual(t.errors, []);
  });

  test('every answer is a fresh copy: changing one does not change the next', async () => {
    const h = deskHome();
    h.writeToday(day(WED));
    const t = loaderFor(h, WED);
    const a = await t.load();
    a.today.title = 'changed by the page';
    a.today.puzzles[0].hints.length = 0;
    const b = await t.load();
    assert.notEqual(a.today, b.today);
    assert.deepEqual(b.today, day(WED));
    h.fillBank();
    fs.rmSync(todayPath(h.home));
    const c = await t.load();
    c.today.puzzles[0].board = null;
    const d = await t.load();
    assert.deepEqual(d.today.puzzles[0].board, SAMPLES[d.sources.today.slice('spare:'.length)].puzzles[0].board, 'the cached bank file is never handed out itself');
  });

  test("an agent's file never says spare or sample: the keys are dropped", async () => {
    const h = deskHome();
    h.writeToday(day(WED, { spare: true, sample: true }));
    const { today, sources } = await loaderFor(h, WED).load();
    assert.equal(sources.today, 'live');
    assert.equal('spare' in today, false);
    assert.equal('sample' in today, false);
  });

  test("yesterday's today.json is late: a spare with today's date and weekday, the file untouched, one info line", async () => {
    const h = deskHome();
    h.fillBank();
    h.writeToday(day(TUE));
    const before = h.readTodayText();
    const t = loaderFor(h, WED);
    const a = await t.load();
    const name = expectedPick(WED, 'today', SMALL);
    assert.equal(a.sources.today, `spare:${name}`);
    assert.deepEqual(a.today, { ...SAMPLES[name], date: WED, weekday: 'wed', spare: true });
    assert.equal('sample' in a.today, false);
    assert.equal(a.long, null);
    assert.equal(h.readTodayText(), before, 'the late file is left as it was');
    assert.equal(t.infos.length, 1);
    assert.match(t.infos[0], /today\.json is for 2026-12-01, not today \(2026-12-02\), so it shows a spare from the bank \(mini-grid-d5-5415947\.json\)\.$/);
    for (let i = 0; i < 3; i++) await t.load();
    assert.equal(t.infos.length, 1);
    h.writeToday(day(THU)); // the agent ran early: tomorrow's game is not today's either
    assert.equal((await t.load()).sources.today, `spare:${name}`);
    assert.equal(t.infos.length, 2);
    assert.match(t.infos[1], /is for 2026-12-03, not today \(2026-12-02\)/);
    assert.deepEqual(t.errors, []);
  });

  test('an invalid today.json: a spare, the reasons logged once, and again only when the file changes', async () => {
    const h = deskHome();
    h.fillBank();
    h.writeToday('{"desk": "games",');
    const t = loaderFor(h, WED);
    assert.match((await t.load()).sources.today, /^spare:/);
    assert.equal(t.errors.length, 1);
    assert.match(t.errors[0], /^The Desk: .*today\.json isn't a valid game, so it shows a spare from the bank \(mini-grid-d5-5415947\.json\):\n {2}- not valid JSON/);
    for (let i = 0; i < 3; i++) await t.load();
    assert.equal(t.errors.length, 1, 'not again on the next request');
    h.writeTodayInPlace(day(WED, { difficulty: 11 })); // changed where it is (same inode)
    assert.match((await t.load()).sources.today, /^spare:/);
    assert.equal(t.errors.length, 2, 'once more for the new invalid version');
    assert.match(t.errors[1], /\n {2}- difficulty: /);
    await t.load();
    assert.equal(t.errors.length, 2);
    assert.deepEqual(t.infos, []);
    h.writeToday(day(WED));
    assert.equal((await t.load()).sources.today, 'live', 'a fixed file shows straight away');
  });

  test('a missing today.json: a spare, one info line, and nothing is created on disk', async () => {
    const h = deskHome();
    const t = loaderFor(h, WED);
    const a = await t.load();
    assert.equal(a.sources.today, `sample:${expectedPick(WED, 'today', SMALL)}`);
    assert.equal(a.today.sample, true);
    assert.equal(t.infos.length, 1);
    assert.match(t.infos[0], /^The Desk: no .*today\.json, so it shows a spare from the repo's samples \(mini-grid-d5-5415947\.json\)\.$/);
    for (let i = 0; i < 3; i++) await t.load();
    assert.equal(t.infos.length, 1);
    assert.deepEqual(t.errors, []);
    assert.equal(fs.existsSync(path.join(h.home, 'desks')), false);
  });

  test('at midnight a live file goes late without changing: the spare takes over, said once', async () => {
    const h = deskHome();
    h.fillBank();
    h.writeToday(day(WED));
    const t = loaderFor(h, WED);
    t.clock.now = at(WED, '23:59:00');
    assert.equal((await t.load()).sources.today, 'live');
    t.clock.now = at(THU, '00:01:00');
    const a = await t.load();
    assert.equal(a.sources.today, `spare:${expectedPick(THU, 'today', SMALL)}`);
    assert.equal(a.date, THU);
    assert.equal(a.today.date, THU);
    assert.equal(a.today.weekday, 'thu');
    assert.equal(t.infos.length, 2);
    assert.match(t.infos[1], /today\.json is for 2026-12-02, not today \(2026-12-03\)/);
    await t.load();
    assert.equal(t.infos.length, 2);
  });

  test('overlapping requests after a change log once', async () => {
    const h = deskHome();
    h.writeToday(day(WED));
    const t = loaderFor(h, WED);
    const results = await Promise.all(Array.from({ length: 10 }, () => t.load()));
    assert.ok(results.every((a) => a.sources.today === 'live'));
    assert.equal(t.infos.length, 1);
    h.writeToday('{"broken":');
    await Promise.all(Array.from({ length: 10 }, () => t.load()));
    assert.equal(t.errors.length, 1);
  });
});

describe('the weekend pair', () => {
  test('Saturday and Sunday have both slots: the today spare is small and the long spare is long', async () => {
    for (const [date, weekday] of [[SAT, 'sat'], [SUN, 'sun']]) {
      const h = deskHome();
      h.fillBank();
      const t = loaderFor(h, date);
      const a = await t.load();
      assert.equal(a.weekday, weekday);
      assert.equal(a.sources.today, `spare:${expectedPick(date, 'today', SMALL)}`);
      assert.equal(a.sources.long, `spare:${expectedPick(date, 'long', LONG)}`);
      assert.equal(a.today.long, false);
      assert.equal(a.today.puzzles.length, 1);
      assert.equal(a.long.long, true);
      assert.equal(a.long.puzzles.length, 3);
      for (const slot of [a.today, a.long]) {
        assert.equal(slot.date, date);
        assert.equal(slot.weekday, weekday);
        assert.equal(slot.spare, true);
        assert.equal('sample' in slot, false);
      }
      assert.equal(t.infos.length, 2);
      assert.match(t.infos[0], /no .*today\.json, so it shows a spare from the bank/);
      assert.match(t.infos[1], /no .*today-long\.json, so it shows a spare from the bank/);
    }
  });

  test('a valid today-long.json with long: true is live; with long: false it is not the long game and gets a spare', async () => {
    const h = deskHome();
    h.fillBank();
    h.writeToday(day(SAT));
    h.writeLong(longDay(SAT));
    const t = loaderFor(h, SAT);
    const a = await t.load();
    assert.deepEqual(a.sources, { today: 'live', long: 'live' });
    assert.deepEqual(a.long, longDay(SAT));
    assert.match(t.infos[1], /showing the 2026-12-05 long game from .*today-long\.json/);
    h.writeLong(day(SAT));
    const b = await t.load();
    assert.equal(b.sources.long, `spare:${expectedPick(SAT, 'long', LONG)}`);
    assert.equal(b.long.long, true);
    assert.equal(t.errors.length, 1);
    assert.match(t.errors[0], /today-long\.json isn't the long game, so it shows a spare from the bank \(mini-grid-d6-long-657770045\.json\):\n {2}- long: must be true/);
    await t.load();
    assert.equal(t.errors.length, 1);
  });

  test('a weekday has no long slot, even with a today-long.json there', async () => {
    const h = deskHome();
    h.writeLong(longDay(WED));
    h.writeToday(day(WED));
    const t = loaderFor(h, WED);
    const a = await t.load();
    assert.equal(a.long, null);
    assert.equal(a.sources.long, null);
    assert.equal(t.infos.length, 1, 'nothing said about today-long.json');
  });

  test("Friday's today slot wants a long game: the spare has three puzzles; the agent's own file is served as it is", async () => {
    const h = deskHome();
    h.fillBank();
    const t = loaderFor(h, FRI);
    const a = await t.load();
    assert.equal(a.weekday, 'fri');
    assert.equal(a.sources.today, `spare:${expectedPick(FRI, 'today', LONG)}`);
    assert.equal(a.today.long, true);
    assert.equal(a.today.puzzles.length, 3);
    assert.equal(a.long, null);
    h.writeToday(day(FRI));
    const b = await t.load();
    assert.equal(b.sources.today, 'live');
    assert.equal(b.today.long, false, "a small game the agent chose for Friday is the agent's call");
  });
});

describe('the pick', () => {
  const round = (date, kind, format) => ({
    [`${date}/day/1`]: { date, slot: 'day', round: 1, kind, format, difficulty: 5, mode: 'solo', result: 'clean', hints: 0, time_s: 200, puzzles: 1, solved: 1, at: `${date}T13:05:00-05:00` },
  });

  test('avoids the kind Snow played last when something else is left, and ignores it when nothing would be', async () => {
    const h = deskHome();
    h.fillBank();
    const progress = createProgressStore(h.home, { now: () => at(WED), log: recorder().log });
    await progress.write({ history: round(TUE, 'logic', 'mini-grid') });
    const t = loaderFor(h, WED, { progress });
    const a = await t.load();
    const name = expectedPick(WED, 'today', SMALL, 'logic');
    assert.notEqual(name, expectedPick(WED, 'today', SMALL), 'the plain hash would have picked a logic game today');
    assert.equal(a.sources.today, `spare:${name}`);
    assert.notEqual(a.today.kind, 'logic');

    const h2 = deskHome();
    const logicOnly = SMALL.filter((n) => SAMPLES[n].kind === 'logic');
    h2.fillBank(logicOnly);
    const progress2 = createProgressStore(h2.home, { now: () => at(WED), log: recorder().log });
    await progress2.write({ history: round(TUE, 'logic', 'mini-grid') });
    const b = await loaderFor(h2, WED, { progress: progress2 }).load();
    assert.equal(b.sources.today, `spare:${expectedPick(WED, 'today', logicOnly)}`);
    assert.equal(b.today.kind, 'logic', 'better a repeat than nothing');
  });

  test('the same date gives the same spare on every request; another date gives another', async () => {
    const h = deskHome();
    h.fillBank();
    const t = loaderFor(h, WED);
    const names = new Set();
    for (let i = 0; i < 5; i++) names.add((await t.load()).sources.today);
    assert.deepEqual([...names], ['spare:mini-grid-d5-5415947.json']);
    t.clock.now = at(THU);
    assert.equal((await t.load()).sources.today, 'spare:iq-patterns-d3-824649205.json');
  });

  test('a progress.json that cannot be read does not stop the game: the pick just has nothing to avoid', async () => {
    const h = deskHome();
    h.fillBank();
    fs.writeFileSync(progressPath(h.home), '{"history": {');
    const progress = createProgressStore(h.home, { now: () => at(WED), log: recorder().log });
    const t = loaderFor(h, WED, { progress });
    assert.equal((await t.load()).sources.today, `spare:${expectedPick(WED, 'today', SMALL)}`);
    assert.deepEqual(t.errors, [], 'the progress route reports the file on its own');
  });

  test('pickSpare: name order, the hash of date and slot, avoid_kind, and nothing to pick from', () => {
    const shuffled = [SMALL[4], SMALL[0], SMALL[8], SMALL[2], SMALL[6], SMALL[1], SMALL[3], SMALL[7], SMALL[5]];
    const pick = pickSpare(candidates(shuffled), { date: WED, slot: 'today' });
    assert.equal(pick.name, SMALL[hash32(`${WED}/today`) % SMALL.length]);
    assert.notEqual(pickSpare(candidates(SMALL), { date: WED, slot: 'long' }).name, pick.name, 'the slot is in the hash too');
    const avoided = pickSpare(candidates(SMALL), { date: WED, slot: 'today', avoidKind: pick.value.kind });
    assert.notEqual(avoided.value.kind, pick.value.kind);
    const onlyLogic = SMALL.filter((n) => SAMPLES[n].kind === 'logic');
    assert.equal(pickSpare(candidates(onlyLogic), { date: WED, slot: 'today', avoidKind: 'logic' }).value.kind, 'logic');
    assert.equal(pickSpare([], { date: WED, slot: 'today' }), null);
    assert.equal(pickSpare(undefined, { date: WED, slot: 'today' }), null);
  });
});

describe('the bank', () => {
  test('with no bank folder, an empty one, or only invalid files: the sample, marked spare and sample by the server', async () => {
    const expected = `sample:${expectedPick(WED, 'today', SMALL)}`;
    const none = deskHome();
    const a = await loaderFor(none, WED).load();
    assert.equal(a.sources.today, expected);
    assert.equal(a.today.spare, true);
    assert.equal(a.today.sample, true);
    assert.deepEqual({ ...a.today, spare: undefined, sample: undefined, date: undefined, weekday: undefined }, { ...SAMPLES['mini-grid-d5-5415947.json'], spare: undefined, sample: undefined, date: undefined, weekday: undefined });
    assert.equal('spare' in SAMPLES['mini-grid-d5-5415947.json'], false, 'the sample file never says it');

    const empty = deskHome();
    fs.mkdirSync(empty.bank, { recursive: true });
    assert.equal((await loaderFor(empty, WED).load()).sources.today, expected);

    const broken = deskHome();
    broken.writeBank('one.json', '{"broken":');
    broken.writeBank('two.json', day(WED, { kind: 'chess' }));
    const t = loaderFor(broken, WED);
    for (let i = 0; i < 3; i++) assert.equal((await t.load()).sources.today, expected);
    assert.equal(t.errors.length, 2, 'each skipped file once');
    assert.match(t.errors[0], /^The Desk: skipping .*bank\/two\.json, it isn't a valid game for the bank:\n {2}- kind: must be one of/);
    assert.match(t.errors[1], /skipping .*bank\/one\.json, it isn't a valid game for the bank:\n {2}- not valid JSON/);
    assert.match(t.infos[0], /no .*today\.json, so it shows a spare from the repo's samples/);
  });

  test('only *.json names with plain characters count; other files are ignored, a folder with such a name is skipped once', async () => {
    const h = deskHome();
    h.writeBank('ok-game.json', day(TUE));
    h.writeBank('notes.txt', 'the bank');
    h.writeBank('game.json.bak', day(TUE));
    h.writeBank('.hidden.json', day(TUE));
    h.writeBank('spaced name.json', day(TUE));
    h.writeBank('unicode-é.json', day(TUE));
    fs.mkdirSync(path.join(h.bank, 'folder.json'));
    const t = loaderFor(h, WED);
    for (let i = 0; i < 3; i++) assert.equal((await t.load()).sources.today, 'spare:ok-game.json');
    assert.equal(t.errors.length, 1);
    assert.match(t.errors[0], /skipping .*bank\/folder\.json, it isn't a valid game for the bank:\n {2}- not a file/);
    assert.ok(BANK_FILE.test('mini-grid-d6-long-657770045.json') && BANK_FILE.test('a_b.c.json'));
    for (const name of ['.json', 'x.JSON', 'x.json ', 'x json.json', '../x.json', `${'a'.repeat(121)}.json`]) assert.equal(BANK_FILE.test(name), false, name);
  });

  test('an invalid bank file is skipped and logged once per change; once fixed it is used straight away', async () => {
    const h = deskHome();
    h.writeBank('only.json', '{"broken":');
    const t = loaderFor(h, WED);
    for (let i = 0; i < 3; i++) assert.match((await t.load()).sources.today, /^sample:/);
    assert.equal(t.errors.length, 1);
    h.writeBankInPlace('only.json', day(WED, { difficulty: 0 }));
    for (let i = 0; i < 3; i++) assert.match((await t.load()).sources.today, /^sample:/);
    assert.equal(t.errors.length, 2);
    assert.match(t.errors[1], /\n {2}- difficulty: /);
    h.writeBankInPlace('only.json', day(WED));
    assert.equal((await t.load()).sources.today, 'spare:only.json');
    assert.equal(t.errors.length, 2);
  });

  test('a bank file that says spare or sample itself is served with the marks set by the server, not its own', async () => {
    const h = deskHome();
    h.writeBank('hand.json', day('2026-01-01', { spare: 'yes', sample: true }));
    const a = await loaderFor(h, WED).load();
    assert.equal(a.sources.today, 'spare:hand.json');
    assert.equal(a.today.spare, true);
    assert.equal('sample' in a.today, false);
    assert.equal(a.today.date, WED);
    assert.equal(a.today.weekday, 'wed');
  });

  test('bank files are read again only when they change; the weekend lists the bank once per request', async () => {
    const h = deskHome();
    h.fillBank();
    const c = countingFsp();
    const t = loaderFor(h, SAT, { fsp: c.fsp });
    for (let i = 0; i < 4; i++) await t.load();
    for (const name of SAMPLE_NAMES) assert.equal(c.reads[name], 1, name);
    assert.equal(c.listings.bank, 4, 'one listing per request, shared by the two slots');
    assert.equal(c.listings.games, undefined, 'the samples are not looked at while the bank has what it needs');
    h.writeBankInPlace(SAMPLE_NAMES[0], SAMPLES[SAMPLE_NAMES[0]]);
    await t.load();
    assert.equal(c.reads[SAMPLE_NAMES[0]], 2);
    assert.equal(c.reads[SAMPLE_NAMES[1]], 1);
  });

  test(`only the newest ${MAX_BANK_FILES} names are looked at (noted once); a file out of range is not read`, async () => {
    const h = deskHome();
    h.writeBank('a-good.json', day(TUE));
    for (let i = 0; i < MAX_BANK_FILES; i++) h.writeBank(`z-${String(i).padStart(2, '0')}.json`, '{"broken":');
    const c = countingFsp();
    const t = loaderFor(h, WED, { fsp: c.fsp });
    for (let i = 0; i < 3; i++) assert.match((await t.load()).sources.today, /^sample:/, 'a-good.json sorts oldest, so it is out of range');
    assert.equal(c.reads['a-good.json'], undefined);
    const notes = t.infos.filter((m) => /game files/.test(m));
    assert.equal(notes.length, 1);
    assert.match(notes[0], /bank has 61 game files; it only looks at the newest 60 by name \(z-00\.json onward\) when it needs a spare/);
    assert.equal(t.errors.filter((m) => /skipping/.test(m)).length, MAX_BANK_FILES, 'each looked-at broken file once');
    h.removeBank('z-00.json');
    assert.equal((await t.load()).sources.today, 'spare:a-good.json', 'back in range');
  });

  test('with nothing usable anywhere the slot is null and its source "none", said once', async () => {
    const h = deskHome();
    const samples = tempDir('the-desk-games-no-samples-');
    const t = loaderFor(h, WED, { samplesDir: samples });
    const a = await t.load();
    assert.deepEqual(a, { date: WED, weekday: 'wed', today: null, long: null, sources: { today: 'none', long: null } });
    assert.equal(t.infos.length, 1);
    assert.match(t.infos[0], /no .*today\.json, so it shows nothing \(no usable spare in the bank or the repo's samples\)\.$/);
    for (let i = 0; i < 3; i++) assert.equal((await t.load()).sources.today, 'none');
    assert.equal(t.infos.length, 1);
    assert.deepEqual(t.errors, []);

    h.fillBank([SMALL[0]]);
    assert.equal((await t.load()).sources.today, `spare:${SMALL[0]}`);
    h.removeBank(SMALL[0]);
    for (let i = 0; i < 3; i++) assert.equal((await t.load()).sources.today, 'none');
    assert.equal(t.errors.length, 1, 'the bank emptied while today.json stayed missing: said once');
    assert.match(t.errors[0], /^The Desk: no usable spare game for the today slot in .*bank or .*, so it shows nothing\.$/);

    const weekend = loaderFor(deskHome(), SAT, { samplesDir: samples });
    const b = await weekend.load();
    assert.deepEqual(b.sources, { today: 'none', long: 'none' });
    assert.equal(b.long, null);
  });
});

describe('the sample bank (data/samples/games)', () => {
  test('every file passes the Games contract and is named as games:bank names it, with no spare or sample mark', async () => {
    assert.ok(SAMPLE_NAMES.length >= 7, 'at least 7 checked puzzles');
    for (const name of SAMPLE_NAMES) {
      assert.match(name, /^(mini-grid|nonogram|iq-patterns)-d(10|[1-9])(-long)?-\d+\.json$/, name);
      assert.ok(BANK_FILE.test(name), name);
      const r = await checkDayFile(path.join(SAMPLE_GAMES_DIR, name));
      assert.deepEqual({ ok: r.ok, errors: r.errors }, { ok: true, errors: [] }, name);
      assert.equal('spare' in SAMPLES[name], false, name);
      assert.equal('sample' in SAMPLES[name], false, name);
      assert.equal(SAMPLES[name].long, name.includes('-long-'), name);
    }
  });

  test('three small games per format at difficulties 3, 5 and 7, and two long games', () => {
    const small = SMALL.map((n) => /^(.*)-d(\d+)-/.exec(n).slice(1, 3));
    for (const format of ['mini-grid', 'nonogram', 'iq-patterns']) {
      assert.deepEqual(small.filter(([f]) => f === format).map(([, d]) => d).sort(), ['3', '5', '7'], format);
    }
    assert.equal(LONG.length, 2);
    for (const name of LONG) assert.equal(SAMPLES[name].puzzles.length, 3, name);
    assert.deepEqual([...new Set(SMALL.map((n) => SAMPLES[n].kind))].sort(), ['logic', 'numbers', 'patterns', 'spatial'], 'something to avoid for any kind played');
  });
});
