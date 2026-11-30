// The backup writer (agents/product-feed/backup-writer.js) with a fake Ollama behind fetchImpl,
// in a temp DESK_HOME each time. Nothing here talks to a real model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { SAMPLE_FEED_PATH, editionsDir, feedPath, productFeedDir } from '../server/config.js';
import { checkFeedFile } from '../server/feed-schema.js';
import {
  BACKUP_NOTE,
  GENERIC_THEMES,
  buildNote,
  buildThemeList,
  checkReply,
  pickTop,
  replySchema,
  slugTheme,
  writeBackupEdition,
} from '../agents/product-feed/backup-writer.js';

const DATE = '2026-11-28';
const URL = 'http://127.0.0.1:11434';
const SAMPLE = JSON.parse(fs.readFileSync(SAMPLE_FEED_PATH, 'utf8'));
const FAVOURED = ['Evals', 'Agents', 'The AI PM role'];
const EXCERPT = 'A team describes how it set up evals for a chat feature: what it measured, what broke first and what it changed. The post ends with a checklist.';

const tmpDirs = [];
after(() => tmpDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function house({ yesterday = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-backup-'));
  tmpDirs.push(home);
  const dir = productFeedDir(home);
  fs.mkdirSync(dir, { recursive: true });
  if (yesterday) {
    const editions = editionsDir(home, 'product-feed');
    fs.mkdirSync(editions, { recursive: true });
    fs.writeFileSync(path.join(editions, '2026-11-27.json'), JSON.stringify({ ...structuredClone(SAMPLE), edition: '2026-11-27' }));
  }
  const lines = [];
  return {
    home,
    dir,
    lines,
    log: (line) => lines.push(line),
    feed: () => JSON.parse(fs.readFileSync(feedPath(home), 'utf8')),
    feedBytes: () => fs.readFileSync(feedPath(home)),
    copyBytes: (date = DATE) => fs.readFileSync(path.join(editionsDir(home, 'product-feed'), `${date}.json`)),
    brief: () => fs.readFileSync(path.join(dir, 'brief.txt'), 'utf8'),
    hasFeed: () => fs.existsSync(feedPath(home)),
    hasCopy: (date = DATE) => fs.existsSync(path.join(editionsDir(home, 'product-feed'), `${date}.json`)),
    hasBrief: () => fs.existsSync(path.join(dir, 'brief.txt')),
  };
}

/** A candidate as gather.js writes it; `extra` overrides fields. */
const candidate = (n, extra = {}) => ({
  id: `c${String(n).padStart(2, '0')}`,
  source: 'Feed A',
  title: `Post ${n}`,
  url: `https://a.example/p/${n}`,
  date: '2026-11-27',
  author: 'Someone',
  excerpt: EXCERPT,
  kind: 'post',
  ...extra,
});

/** A good answer for a request, with the theme asked for (default: the first id the schema allows). */
const answer = (body, extra = {}) => ({
  summary: 'The piece walks through how a small team set up evals for a chat feature and what broke first. It ends with a checklist to copy.',
  why: 'A worked example you could follow for your own product before writing a PRD.',
  themes: [body.format.properties.themes.items.enum[0]],
  ...extra,
});

/**
 * A fetch that plays Ollama: script(body, n) returns an object (sent back as the model's JSON
 * text), a string (sent as the text as it is), a Response, or an Error (thrown).
 */
function fakeOllama(script = (body) => answer(body)) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, opts, body });
    const reply = await script(body, calls.length, opts);
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply;
    const content = typeof reply === 'string' ? reply : JSON.stringify(reply);
    return new Response(JSON.stringify({ model: body.model, message: { role: 'assistant', content }, done: true }), { headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

const down = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });

const run = (h, { candidates, script, ...extra } = {}) => {
  const ollama = fakeOllama(script);
  const promise = writeBackupEdition({ deskHome: h.home, date: DATE, candidates, themesToFavour: FAVOURED, model: 'test-model', fetchImpl: ollama.fetchImpl, log: h.log, ...extra });
  return promise.then((result) => ({ result, calls: ollama.calls }));
};

describe('writeBackupEdition', () => {
  test('a normal run: one call per candidate with the schema, top picks first, the note, yesterday\'s theme ids, the files', async () => {
    const h = house();
    const byTitle = { 'Post 1': 'strategy', 'Post 2': 'evals', 'Post 3': 'agents', 'Post 4': 'pm-role' };
    const { result, calls } = await run(h, {
      candidates: [1, 2, 3, 4].map((n) => candidate(n)),
      script: (body) => answer(body, { themes: [byTitle[/^Title: (.*)$/m.exec(body.messages[1].content)[1]]] }),
    });
    assert.deepEqual(result, { ok: true, articles: 4, leftOut: 0, skipped: 0 });

    // The requests.
    assert.equal(calls.length, 4);
    for (const call of calls) {
      assert.equal(call.url, `${URL}/api/chat`);
      assert.equal(call.opts.method, 'POST');
      assert.equal(call.opts.headers['Content-Type'], 'application/json');
      assert.ok(call.opts.signal instanceof AbortSignal);
      assert.equal(call.body.model, 'test-model');
      assert.equal(call.body.stream, false);
      assert.deepEqual(call.body.options, { temperature: 0 });
      assert.deepEqual(call.body.messages.map((m) => m.role), ['system', 'user']);
    }
    const { format } = calls[0].body;
    assert.deepEqual(format, replySchema(format.properties.themes.items.enum));
    assert.deepEqual(format.required, ['summary', 'why', 'themes']);
    assert.equal(format.additionalProperties, false);
    assert.deepEqual(format.properties.themes, { type: 'array', items: { type: 'string', enum: format.properties.themes.items.enum }, minItems: 1, maxItems: 3 });
    const ids = format.properties.themes.items.enum;
    // Yesterday's ids first, then Snow's themes (already there, matched by name: pm-role, not the-ai-pm-role), then the generic ones.
    assert.deepEqual(ids, ['evals', 'pm-role', 'operating', 'adoption', 'growth', 'agents', 'product-management', 'ai-tools', 'data-and-ml', 'strategy', 'career']);
    assert.ok(!ids.includes('the-ai-pm-role'));
    const system = calls[0].body.messages[0].content;
    assert.match(system, /backup writer for Snow's Product Feed/);
    assert.match(system, /Never add a fact, a name, a number or a date/);
    assert.match(system, /at most 450 characters/);
    assert.match(system, /at most 180 characters/);
    assert.match(system, /No quotes longer than 15 words/);
    assert.match(system, /- pm-role: The AI PM role\n/);
    const user = calls[0].body.messages[1].content;
    assert.equal(user, `Source: Feed A\nTitle: Post 1\nAuthor: Someone\nDate: 2026-11-27\nKind: post\nExcerpt:\n${EXCERPT}`);

    // The edition: top picks (favoured themes) first, then the rest in order; themes limited to the ones used.
    const feed = h.feed();
    assert.equal(feed.desk, 'product-feed');
    assert.equal(feed.edition, DATE);
    assert.equal(feed.note, `${BACKUP_NOTE}. Top picks: Post 2 and Post 3.`);
    assert.deepEqual(Object.keys(feed), ['desk', 'edition', 'note', 'themes', 'articles']);
    assert.deepEqual(feed.articles.map((a) => [a.id, a.title]), [['a1', 'Post 2'], ['a2', 'Post 3'], ['a3', 'Post 1'], ['a4', 'Post 4']]);
    assert.deepEqual(feed.themes, [{ id: 'evals', name: 'Evals' }, { id: 'pm-role', name: 'The AI PM role' }, { id: 'agents', name: 'Agents' }, { id: 'strategy', name: 'Strategy' }]);
    assert.deepEqual(feed.articles[0], {
      id: 'a1',
      title: 'Post 2',
      source: 'Feed A',
      author: 'Someone',
      date: '2026-11-27',
      url: 'https://a.example/p/2',
      minutes: 4,
      themes: ['evals'],
      summary: 'The piece walks through how a small team set up evals for a chat feature and what broke first. It ends with a checklist to copy.',
      why: 'A worked example you could follow for your own product before writing a PRD.',
    });
    assert.equal((await checkFeedFile(feedPath(h.home))).ok, true);
    assert.ok(h.copyBytes().equals(h.feedBytes()));
    assert.equal(h.feedBytes().toString(), `${JSON.stringify(feed, null, 2)}\n`);
    assert.equal(h.brief(), 'Written by the backup model: 4 new pieces today; start with Post 2.\n');

    // The log: one line per candidate and one at the end.
    assert.ok(h.lines.includes('backup: themes start from editions/2026-11-27.json (6 there)'), h.lines.join('\n'));
    assert.ok(h.lines.includes('backup: 4 of 4 candidates have an excerpt; writing 4'));
    assert.ok(h.lines.includes('backup: 1/4 "Post 1" ok'));
    assert.ok(h.lines.includes('backup: 4/4 "Post 4" ok'));
    assert.match(h.lines.at(-1), /^backup: test-model wrote 4 of 4 summaries in \d+ s; feed\.json, editions\/2026-11-28\.json and brief\.txt written$/);
  });

  test('without a previous edition the list is Snow\'s themes (as slugs) plus the generic ones', async () => {
    const h = house({ yesterday: false });
    const { result, calls } = await run(h, { candidates: [candidate(1)] });
    assert.equal(result.ok, true);
    assert.deepEqual(calls[0].body.format.properties.themes.items.enum, ['evals', 'agents', 'the-ai-pm-role', ...GENERIC_THEMES.map((t) => t.id)]);
    assert.deepEqual(h.feed().themes, [{ id: 'evals', name: 'Evals' }]);
    assert.equal(h.feed().note, `${BACKUP_NOTE}. Top pick: Post 1.`);
    assert.equal(h.brief(), 'Written by the backup model: 1 new piece today; start with Post 1.\n');
  });

  test('candidates without an excerpt (or a title, a source, an https link) are skipped and counted, with no call for them', async () => {
    const h = house();
    const candidates = [
      candidate(1),
      candidate(2, { excerpt: '' }),
      candidate(3, { excerpt: ' \u200b ' }),
      candidate(4, { title: '' }),
      candidate(5, { url: 'http://a.example/p/5' }),
      candidate(6, { url: 'https://localhost/p/6' }),
      candidate(7, { source: '' }),
      'not a candidate',
      candidate(8),
    ];
    const { result, calls } = await run(h, { candidates });
    assert.deepEqual(result, { ok: true, articles: 2, leftOut: 0, skipped: 7 });
    assert.deepEqual(calls.map((c) => /^Title: (.*)$/m.exec(c.body.messages[1].content)[1]), ['Post 1', 'Post 8']);
    assert.equal(h.feed().note, `${BACKUP_NOTE}. Top picks: Post 1 and Post 8. 7 couldn't be summarised.`);
    assert.ok(h.lines.includes('backup: 2 of 9 candidates have an excerpt (7 without, skipped); writing 2'));
  });

  test('more than 12 with excerpts: the newest 12 are written, the rest are left out and the note says so', async () => {
    const h = house();
    const { result, calls } = await run(h, { candidates: Array.from({ length: 15 }, (_, i) => candidate(i + 1)) });
    assert.deepEqual(result, { ok: true, articles: 12, leftOut: 3, skipped: 0 });
    assert.equal(calls.length, 12);
    const feed = h.feed();
    assert.equal(feed.articles.length, 12);
    assert.equal(feed.note, `${BACKUP_NOTE}. Top picks: Post 1, Post 2 and Post 3. 3 more new pieces were left out.`);
    assert.equal((await checkFeedFile(feedPath(h.home))).ok, true);
    assert.ok(h.lines.includes('backup: 15 of 15 candidates have an excerpt; writing 12, 3 left out'));
    assert.equal(h.lines.filter((l) => /^backup: \d+\/12 ".*" ok$/.test(l)).length, 12);

    const h2 = house();
    const r2 = await run(h2, { candidates: Array.from({ length: 3 }, (_, i) => candidate(i + 1)), maxArticles: 2 });
    assert.deepEqual(r2.result, { ok: true, articles: 2, leftOut: 1, skipped: 0 });
    assert.equal(h2.feed().note, `${BACKUP_NOTE}. Top picks: Post 1 and Post 2. 1 more new piece was left out.`);
  });

  test('a bad answer is asked for again once, then the candidate is skipped; a good second answer is kept', async () => {
    const h = house();
    const replies = { 'Post 2': ['not json at all', '{"summary": "x"}'], 'Post 3': ['{"summary": "too short", "why": "why", "themes": []}'] };
    const { result, calls } = await run(h, {
      candidates: [candidate(1), candidate(2), candidate(3), candidate(4)],
      script: (body) => {
        const title = /^Title: (.*)$/m.exec(body.messages[1].content)[1];
        const queue = replies[title];
        return queue?.length ? queue.shift() : answer(body);
      },
    });
    assert.deepEqual(result, { ok: true, articles: 3, leftOut: 0, skipped: 1 });
    assert.deepEqual(calls.map((c) => /^Title: (.*)$/m.exec(c.body.messages[1].content)[1]), ['Post 1', 'Post 2', 'Post 2', 'Post 3', 'Post 3', 'Post 4']);
    assert.deepEqual(h.feed().articles.map((a) => a.title), ['Post 1', 'Post 3', 'Post 4']);
    assert.equal(h.feed().note, `${BACKUP_NOTE}. Top picks: Post 1 and Post 3. 1 couldn't be summarised.`);
    assert.ok(h.lines.includes('backup: 2/4 "Post 2" skipped (the summary was too short (1 characters); retried once)'), h.lines.join('\n'));
    assert.ok(h.lines.includes('backup: 3/4 "Post 3" ok'));
  });

  test('every answer bad means no edition and nothing written', async () => {
    const h = house();
    const { result, calls } = await run(h, { candidates: [candidate(1), candidate(2)], script: () => 'nope' });
    assert.deepEqual(result, { ok: false, reason: 'no summary could be written (2 tried, every answer failed the checks)' });
    assert.equal(calls.length, 4);
    assert.equal(h.hasFeed(), false);
    assert.equal(h.hasCopy(), false);
    assert.equal(h.hasBrief(), false);
  });

  test('unknown theme ids are dropped, repeats too; none left means the first favoured theme (or the first on the list)', async () => {
    const h = house();
    const themesFor = { 'Post 1': ['nope', 'evals', 'evals', 'agents'], 'Post 2': ['nope', 42, null], 'Post 3': 'operating', 'Post 4': ['evals', 'agents', 'growth', 'adoption'] };
    const { result } = await run(h, {
      candidates: [1, 2, 3, 4].map((n) => candidate(n)),
      script: (body) => answer(body, { themes: themesFor[/^Title: (.*)$/m.exec(body.messages[1].content)[1]] }),
    });
    assert.equal(result.ok, true);
    const byTitle = Object.fromEntries(h.feed().articles.map((a) => [a.title, a.themes]));
    assert.deepEqual(byTitle, { 'Post 1': ['evals', 'agents'], 'Post 2': ['evals'], 'Post 3': ['operating'], 'Post 4': ['evals', 'agents', 'growth'] });

    const h2 = house({ yesterday: false });
    const r2 = await run(h2, { candidates: [candidate(1)], themesToFavour: [], script: (body) => answer(body, { themes: ['nope'] }) });
    assert.equal(r2.result.ok, true);
    assert.deepEqual(h2.feed().articles[0].themes, ['product-management']);
  });

  test('over-long summary and why are cut at a word boundary; too short ones are bad answers', async () => {
    const h = house();
    const { result } = await run(h, {
      candidates: [candidate(1)],
      script: (body) => answer(body, { summary: 'word '.repeat(150).trim(), why: 'why '.repeat(80).trim() }),
    });
    assert.equal(result.ok, true);
    const [a] = h.feed().articles;
    assert.ok([...a.summary].length <= 500 && [...a.summary].length > 480, a.summary.length);
    assert.ok(a.summary.endsWith('word…'));
    assert.ok([...a.why].length <= 200 && [...a.why].length > 180, a.why.length);
    assert.ok(a.why.endsWith('why…'));
    assert.equal((await checkFeedFile(feedPath(h.home))).ok, true);

    assert.deepEqual(checkReply('{"summary":"too short","why":"a fine why line","themes":["evals"]}', { ids: ['evals'], fallbackTheme: 'evals' }), { ok: false, reason: 'the summary was too short (9 characters)' });
    assert.deepEqual(checkReply('{"summary":"a summary that is long enough","why":"short","themes":["evals"]}', { ids: ['evals'], fallbackTheme: 'evals' }), { ok: false, reason: 'the why line was too short (5 characters)' });
    assert.deepEqual(checkReply('[1]', { ids: ['evals'], fallbackTheme: 'evals' }), { ok: false, reason: 'the answer was not a JSON object' });
    assert.deepEqual(checkReply('{', { ids: ['evals'], fallbackTheme: 'evals' }), { ok: false, reason: 'the answer was not JSON' });
  });

  test('control and invisible characters in the answer are stripped, newlines become spaces', async () => {
    const h = house();
    const { result } = await run(h, {
      candidates: [candidate(1)],
      script: (body) => answer(body, { summary: 'First line\nsecond\u0000 line\u200b of the\u202e summary, long enough.', why: 'A why\twith\u0007 a tab and a bell in it.' }),
    });
    assert.equal(result.ok, true);
    const [a] = h.feed().articles;
    assert.equal(a.summary, 'First line second line of the summary, long enough.');
    assert.equal(a.why, 'A why with a tab and a bell in it.');
  });

  test('Ollama not answering the first call ends it: { ok: false } and nothing written', async () => {
    const h = house();
    const { result, calls } = await run(h, { candidates: [candidate(1), candidate(2)], script: () => down() });
    assert.deepEqual(result, { ok: false, reason: `Ollama did not answer at ${URL}: ECONNREFUSED` });
    assert.equal(calls.length, 1);
    assert.equal(h.hasFeed(), false);
    assert.equal(h.hasCopy(), false);
    assert.equal(h.hasBrief(), false);
    assert.equal(fs.readdirSync(h.dir).join(','), 'editions');

    // A custom address, with a trailing slash, is used as given (minus the slash).
    const h2 = house();
    const r2 = await run(h2, { candidates: [candidate(1)], ollamaUrl: 'http://ollama.local:11434/', script: () => new TypeError('fetch failed') });
    assert.deepEqual(r2.result, { ok: false, reason: 'Ollama did not answer at http://ollama.local:11434: fetch failed' });
    assert.equal(r2.calls[0].url, 'http://ollama.local:11434/api/chat');
  });

  test('Ollama answering an error on the first call ends it too (a model that is not there)', async () => {
    const h = house();
    const { result } = await run(h, { candidates: [candidate(1)], script: () => new Response('{"error":"model \'test-model\' not found"}', { status: 404 }) });
    assert.deepEqual(result, { ok: false, reason: `Ollama at ${URL} answered HTTP 404 (model 'test-model' not found)` });
    assert.equal(h.hasFeed(), false);
  });

  test('a network error or an error status after the first call counts as a bad answer: retried, then skipped', async () => {
    const h = house();
    const { result, calls } = await run(h, {
      candidates: [candidate(1), candidate(2), candidate(3)],
      script: (body) => {
        const title = /^Title: (.*)$/m.exec(body.messages[1].content)[1];
        if (title === 'Post 2') return down();
        if (title === 'Post 3') return new Response('busy', { status: 503 });
        return answer(body);
      },
    });
    assert.deepEqual(result, { ok: true, articles: 1, leftOut: 0, skipped: 2 });
    assert.equal(calls.length, 5);
    assert.ok(h.lines.includes('backup: 2/3 "Post 2" skipped (ECONNREFUSED; retried once)'), h.lines.join('\n'));
    assert.ok(h.lines.includes('backup: 3/3 "Post 3" skipped (HTTP 503 (busy); retried once)'));
    assert.equal(h.feed().note, `${BACKUP_NOTE}. Top pick: Post 1. 2 couldn't be summarised.`);
  });

  test('a call that takes too long is stopped and counts as a bad answer', async () => {
    const h = house();
    const hang = (body, n, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    const { result, calls } = await run(h, { candidates: [candidate(1)], script: hang, callTimeoutMs: 20 });
    assert.deepEqual(result, { ok: false, reason: 'no summary could be written (1 tried, every answer failed the checks)' });
    assert.equal(calls.length, 2);
    assert.ok(h.lines.includes('backup: 1/1 "Post 1" skipped (timed out after 0 s; retried once)'), h.lines.join('\n'));
    assert.equal(h.hasFeed(), false);
  });

  test('the note is at most 300 characters: titles shrink, the counts go, the first sentence stays whole', async () => {
    const h = house();
    const long = (n) => `${`Post ${n} with a very long title that goes on and on about evals and agents and the AI PM role `.repeat(3)}end`.slice(0, 200);
    const { result } = await run(h, { candidates: [candidate(1, { title: long(1) }), candidate(2, { title: long(2) }), candidate(3, { excerpt: '' })] });
    assert.equal(result.ok, true);
    const { note } = h.feed();
    assert.ok([...note].length <= 300, note);
    assert.ok(note.startsWith(`${BACKUP_NOTE}. Top picks: Post 1 with a very long title`), note);
    assert.match(note, /… and Post 2 with a very long title.*…\. 1 couldn't be summarised\.$/);
    assert.equal((await checkFeedFile(feedPath(h.home))).ok, true);
  });

  test('minutes: an episode keeps its length; a post is 6 with a long excerpt, else 4', async () => {
    const h = house();
    const { result } = await run(h, {
      candidates: [
        candidate(1, { kind: 'episode', minutes: 42 }),
        candidate(2, { kind: 'episode' }),
        candidate(3, { excerpt: `${EXCERPT} `.repeat(8).trim() }),
        candidate(4),
        candidate(5, { minutes: 99 }),
      ],
    });
    assert.equal(result.ok, true);
    const byTitle = Object.fromEntries(h.feed().articles.map((a) => [a.title, a.minutes]));
    assert.deepEqual(byTitle, { 'Post 1': 42, 'Post 2': 4, 'Post 3': 6, 'Post 4': 4, 'Post 5': 4 });
  });

  test('candidate fields are cleaned and cut; a date that is not a calendar day is left empty; no author means no author field', async () => {
    const h = house();
    const { result, calls } = await run(h, {
      candidates: [candidate(1, { title: `T\u0000itle ${'x'.repeat(300)}`, source: 'S'.repeat(100), author: '', date: '2026-02-30', excerpt: `Ex\u200bcerpt\n${EXCERPT}` })],
    });
    assert.equal(result.ok, true);
    const [a] = h.feed().articles;
    assert.ok([...a.title].length <= 200 && a.title.startsWith('Title xxx'));
    assert.equal([...a.source].length, 80);
    assert.equal(a.date, '');
    assert.equal('author' in a, false);
    assert.match(calls[0].body.messages[1].content, /^Source: S+…\nTitle: Title x+…\nKind: post\nExcerpt:\nExcerpt A team/);
    assert.equal((await checkFeedFile(feedPath(h.home))).ok, true);
  });

  test('the edition is checked before anything is written', async () => {
    const h = house();
    const { result } = await run(h, { candidates: Array.from({ length: 13 }, (_, i) => candidate(i + 1)), maxArticles: 13 });
    assert.equal(result.ok, false);
    assert.match(result.reason, /^the edition it built is not valid: articles: /);
    assert.equal(h.hasFeed(), false);
    assert.equal(h.hasCopy(), false);
  });

  test('it never throws: bad inputs and a crash come back as { ok: false }', async () => {
    const h = house();
    assert.deepEqual(await writeBackupEdition({ date: DATE, candidates: [], model: 'm' }), { ok: false, reason: 'the backup writer needs a deskHome' });
    assert.deepEqual(await writeBackupEdition({ deskHome: h.home, date: 'today', candidates: [], model: 'm' }), { ok: false, reason: 'the backup writer needs a date like 2026-11-28 (got today)' });
    assert.deepEqual(await writeBackupEdition({ deskHome: h.home, date: DATE, candidates: [], model: '' }), { ok: false, reason: 'the backup writer needs an Ollama model name' });
    assert.deepEqual(await writeBackupEdition({ deskHome: h.home, date: DATE, candidates: 'x', model: 'm' }), { ok: false, reason: 'the backup writer needs the candidates list' });
    assert.deepEqual(await writeBackupEdition({ deskHome: h.home, date: DATE, candidates: [], model: 'm' }), { ok: false, reason: 'no candidate has an excerpt to write from (0 candidates)' });
    const crash = await writeBackupEdition({ deskHome: h.home, date: DATE, candidates: [candidate(1)], model: 'm', log: h.log, now: () => { throw new Error('clock broke'); } });
    assert.deepEqual(crash, { ok: false, reason: 'the backup writer crashed: clock broke' });
    assert.match(h.lines.at(-1), /^backup: crashed: Error: clock broke/);
    assert.equal(h.hasFeed(), false);
  });
});

describe('the pieces', () => {
  test('slugTheme', () => {
    assert.equal(slugTheme('the AI PM role'), 'the-ai-pm-role');
    assert.equal(slugTheme('  Evals & Agents!  '), 'evals-agents');
    assert.equal(slugTheme('Café résumé'), 'cafe-resume');
    assert.equal(slugTheme('x'.repeat(60)), 'x'.repeat(40));
    assert.equal(slugTheme(`${'x'.repeat(39)} y`), 'x'.repeat(39));
    assert.equal(slugTheme('constructor'), 'constructor-theme');
    assert.equal(slugTheme('!!!'), '');
    assert.equal(slugTheme(undefined), '');
  });

  test('buildThemeList: yesterday first, favoured matched by id or name, generics, capped at 50', () => {
    const { themes, favoured } = buildThemeList({ previous: SAMPLE.themes, themesToFavour: ['Evals', 'the ai pm role', 'Growth', 'Pricing', 'Pricing', '', '!!!'] });
    assert.deepEqual(themes.slice(0, 6), SAMPLE.themes);
    assert.deepEqual(themes.slice(6), [{ id: 'pricing', name: 'Pricing' }, ...GENERIC_THEMES.filter((t) => t.id !== 'growth')]);
    assert.deepEqual(favoured, ['evals', 'pm-role', 'growth', 'pricing']);

    assert.deepEqual(buildThemeList(), { themes: [...GENERIC_THEMES], favoured: [] });
    const bad = buildThemeList({ previous: [{ id: 'Bad Id', name: 'x' }, { id: 'ok', name: '' }, { id: 'fine', name: 'Fine' }, null, 'x'] });
    assert.deepEqual(bad.themes[0], { id: 'fine', name: 'Fine' });
    assert.equal(bad.themes.length, 1 + GENERIC_THEMES.length);

    const many = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, name: `Theme ${i}` }));
    const capped = buildThemeList({ previous: many, themesToFavour: ['New one'] });
    assert.equal(capped.themes.length, 50);
    assert.deepEqual(capped.favoured, []);
  });

  test('pickTop: two (three from six articles) with a favoured theme first, filled with the newest, moved to the front', () => {
    const a = (id, themes) => ({ id, themes });
    const list = [a('1', ['x']), a('2', ['evals']), a('3', ['x']), a('4', ['agents']), a('5', ['x'])];
    const { top, ordered } = pickTop(list, ['evals', 'agents']);
    assert.deepEqual(top.map((t) => t.id), ['2', '4']);
    assert.deepEqual(ordered.map((t) => t.id), ['2', '4', '1', '3', '5']);
    const six = [...list, a('6', ['x'])];
    assert.deepEqual(pickTop(six, ['evals', 'agents']).top.map((t) => t.id), ['2', '4', '1']);
    assert.deepEqual(pickTop(six, []).top.map((t) => t.id), ['1', '2', '3']);
    assert.deepEqual(pickTop([a('1', ['x'])], ['evals']).ordered.map((t) => t.id), ['1']);
    assert.deepEqual(pickTop([], ['evals']), { top: [], ordered: [] });
  });

  test('buildNote: the sentence, the picks, the counts, and the 300 limit', () => {
    assert.equal(buildNote({ titles: ['A', 'B'] }), `${BACKUP_NOTE}. Top picks: A and B.`);
    assert.equal(buildNote({ titles: ['A', 'B', 'C'], leftOut: 2, skipped: 1 }), `${BACKUP_NOTE}. Top picks: A, B and C. 2 more new pieces were left out. 1 couldn't be summarised.`);
    assert.equal(buildNote({ titles: ['A'], leftOut: 1 }), `${BACKUP_NOTE}. Top pick: A. 1 more new piece was left out.`);
    assert.equal(buildNote({ titles: [], skipped: 3 }), `${BACKUP_NOTE}. 3 couldn't be summarised.`);
    assert.equal(buildNote(), `${BACKUP_NOTE}.`);

    const long = 'a long title with many words in it that keeps going '.repeat(5).trim();
    const note = buildNote({ titles: [long, long, long], leftOut: 12, skipped: 3 });
    assert.ok([...note].length <= 300, note);
    assert.ok(note.startsWith(`${BACKUP_NOTE}. Top picks: a long title`));
    assert.ok(note.endsWith(' 12 more new pieces were left out. 3 couldn\'t be summarised.'), note);
    // Only when even short titles don't fit do the counts go; the first sentence never does.
    const tiny = buildNote({ titles: [long, long], max: 60 });
    assert.ok([...tiny].length <= 60, tiny);
    assert.ok(tiny.startsWith(`${BACKUP_NOTE}.`));
    assert.equal(buildNote({ titles: ['x'.repeat(200)], max: 40 }), `${BACKUP_NOTE}. Top…`);
  });
});
