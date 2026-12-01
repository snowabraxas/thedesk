// The `npm run validate-news` command, run as a separate process the way the News agent runs it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { REPO_ROOT } from '../server/config.js';
import { NPM_CLI, runNpm as runNpmScript } from './helpers/npm.js';

const SCRIPT = path.join(REPO_ROOT, 'scripts', 'validate-news.js');
const NEWS_FIXTURE = path.join(REPO_ROOT, 'test', 'fixtures', 'news', 'news.json');
const BREAKING_FIXTURE = path.join(REPO_ROOT, 'test', 'fixtures', 'news', 'breaking.json');

const edition = () => JSON.parse(fs.readFileSync(NEWS_FIXTURE, 'utf8'));
const breaking = () => JSON.parse(fs.readFileSync(BREAKING_FIXTURE, 'utf8'));

// The fixtures are dated 7 December 2026: "today" for the CLI here (an edition may be at most a day ahead).
const TODAY = { DESK_TODAY: '2026-12-07' };

function run(args, env = {}) {
  const cleanEnv = { ...process.env, ...TODAY, ...env };
  delete cleanEnv.npm_lifecycle_event;
  delete cleanEnv.INIT_CWD;
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8' });
}

/** `npm run validate-news -- <args>`, typed in `cwd`, the way the agent runs it. */
const runNpm = (args, options = {}) => runNpmScript('validate-news', args, { ...options, env: { ...TODAY, ...options.env } });

describe('npm run validate-news', () => {
  let dir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-desk-news-cli-'));
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const write = (name, value) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    return file;
  };

  test('refuses an edition dated more than a day after today in Toronto, and says why', () => {
    const file = write(path.join('ahead', 'news.json'), { ...edition(), edition: '2026-12-09' });
    const r = run([file]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, `invalid: ${file}\n  - edition: must be the date of the morning it's for, at most a day after today in Toronto (got "2026-12-09"; today is 2026-12-07)\n`);
    assert.equal(run([write(path.join('ahead1', 'news.json'), { ...edition(), edition: '2026-12-08' })]).stdout, 'valid\n', 'a day ahead is fine');
  });

  test('uses the real date in Toronto unless DESK_TODAY says otherwise', () => {
    const file = write(path.join('far', 'news.json'), { ...edition(), edition: '2099-01-01' });
    const r = run([file], { DESK_TODAY: '' });
    assert.equal(r.status, 1);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    assert.match(r.stderr, new RegExp(`got "2099-01-01"; today is (${today}|\\d{4}-\\d{2}-\\d{2})\\)`));
    assert.equal(run([file], { DESK_TODAY: '2098-12-31' }).status, 0);
    assert.equal(run([file], { DESK_TODAY: 'tomorrow' }).status, 1, 'a DESK_TODAY that is not a date is ignored');
  });

  test('DESK_TODAY must be a real calendar date; 2026-02-31 is ignored, so the real date still guards', () => {
    const file = write(path.join('feb31', 'news.json'), { ...edition(), edition: '2099-01-01' });
    const r = run([file], { DESK_TODAY: '2026-02-31' });
    assert.equal(r.status, 1, 'not skipped: the rule still runs, against the real date');
    assert.doesNotMatch(r.stderr, /today is 2026-02-31/);
    assert.match(r.stderr, /got "2099-01-01"; today is \d{4}-\d{2}-\d{2}\)/);
  });

  test('prints "valid" and exits 0 for a good edition', () => {
    const r = run([NEWS_FIXTURE]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'valid\n');
    assert.equal(r.stderr, '');
  });

  test('prints "valid" and exits 0 for a good breaking story', () => {
    const r = run([BREAKING_FIXTURE]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'valid\n');
  });

  test('accepts a path relative to where it is run', () => {
    const r = run(['test/fixtures/news/news.json']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'valid\n');
  });

  test('lists each problem with its place and exits 1 for a broken edition', () => {
    const news = edition();
    news.stories[1].sources = news.stories[1].sources.slice(0, 1);
    news.stories[2].skeptic = '  ';
    news.more[0].sources[0].url = 'http://example.org/wire/test-shelf-one';
    news.more[1].id = 's1';
    const file = write('broken-edition.json', news);

    const r = run([file]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(
      r.stderr,
      `invalid: ${file}\n` +
        '  - stories[1].sources: needs at least 2 sources (has 1)\n' +
        '  - stories[2].skeptic: must not be empty or only spaces (got "  ")\n' +
        '  - more[0].sources[0].url: must start with https:// (got "http://example.org/wire/test-shelf-one")\n' +
        '  - more[1].id: duplicate id "s1" (also used by stories[0])\n',
    );
  });

  test('says a broken breaking story was checked as one, and exits 1', () => {
    const story = breaking();
    story.at = '2026-12-07 noon';
    story.sources[1].url = 'https://user@example.org/wire/test-breaking';
    const file = write('breaking.json', story);

    const r = run([file]);
    assert.equal(r.status, 1);
    assert.equal(
      r.stderr,
      `invalid: ${file} (checked as a breaking story)\n` +
        '  - at: must be a date and time with a timezone, like 2026-12-07T12:04:00-05:00 or 2026-12-07T17:04:00Z (got "2026-12-07 noon")\n' +
        '  - sources[1].url: must not have a user name or password before the site name (got "https://***@example.org/wire/test-breaking")\n',
    );
  });

  // N2 review: breaking.json is breaking; news.json and editions/ are editions; other names are
  // breaking unless they have "stories". An extra "at" no longer turns an edition into a breaking story.
  test('news.json with an extra "at" is a valid edition, as the server will see it', () => {
    const file = write(path.join('live', 'news.json'), { ...edition(), at: '2026-12-07T05:30:00-05:00' });
    const r = run([file]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'valid\n');
  });

  test('a breaking story under another name is checked as one; a draft missing "at" is told so', () => {
    const ok = run([write('found-at-noon.json', breaking())]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, 'valid\n');

    const draft = breaking();
    delete draft.at;
    const file = write('breaking-draft.json', draft);
    const bad = run([file]);
    assert.equal(bad.status, 1);
    assert.equal(bad.stderr, `invalid: ${file} (checked as a breaking story)\n  - breaking: missing required field "at"\n`);
  });

  test('a file in editions/ is checked as an edition', () => {
    const file = write(path.join('editions', '2026-12-07.json'), breaking());
    const r = run([file]);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.startsWith(`invalid: ${file}\n`), r.stderr);
    assert.ok(r.stderr.includes('\n  - news: missing required field "stories"\n'), r.stderr);
  });

  test('a far too long list fails fast with one plain line', () => {
    const news = edition();
    news.more = Array.from({ length: 100_000 }, () => ({}));
    const file = write('runaway.json', news);
    const started = performance.now();
    const r = run([file]);
    assert.ok(performance.now() - started < 3000, 'a separate process, so allow for start-up');
    assert.equal(r.status, 1);
    assert.equal(r.stderr, `invalid: ${file}\n  - more: far too long (100000 stories); at most 7 allowed (leave the weakest out), so nothing else was checked\n`);
  });

  test('when the validator stops at 100 problems, it says "at least"', () => {
    const news = edition();
    news.more = Array.from({ length: 50 }, () => ({}));
    const r = run([write('hundred.json', news)]);
    assert.equal(r.status, 1);
    const lines = r.stderr.trim().split('\n');
    assert.equal(lines.length, 22);
    assert.equal(lines.at(-1), '  …and at least 80 more');
  });

  test('several files: names each one, and exits 1 if any fails', () => {
    const both = run([NEWS_FIXTURE, BREAKING_FIXTURE]);
    assert.equal(both.status, 0, both.stderr);
    assert.equal(both.stdout, `valid: ${NEWS_FIXTURE}\nvalid: ${BREAKING_FIXTURE}\n`);

    const news = edition();
    news.stories.push({ ...news.more[0], id: 's4', rank: 9 });
    const bad = write('four-stories.json', news);
    const mixed = run([NEWS_FIXTURE, bad]);
    assert.equal(mixed.status, 1);
    assert.equal(mixed.stdout, `valid: ${NEWS_FIXTURE}\n`);
    assert.equal(mixed.stderr, `invalid: ${bad}\n  - stories: can have at most 3 stories (has 4); the top 3 go in stories, up to 7 more in more\n`);
  });

  test('exits 1 with a clear message when the file is missing', () => {
    const file = path.join(dir, 'missing.json');
    const r = run([file]);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, `invalid: ${file}\n  - file not found\n`);
  });

  test('exits 1 for broken JSON', () => {
    const r = run([write('broken.json', '{"desk": "news",')]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not valid JSON/);
  });

  test('with no file, checks $DESK_HOME/desks/news/news.json, and breaking.json when it exists', () => {
    const deskHome = path.join(dir, 'agent-house');
    const live = path.join(deskHome, 'desks', 'news', 'news.json');
    const live2 = path.join(deskHome, 'desks', 'news', 'breaking.json');
    fs.mkdirSync(path.dirname(live), { recursive: true });

    const none = run([], { DESK_HOME: deskHome });
    assert.equal(none.status, 1);
    assert.equal(none.stderr, `invalid: ${live}\n  - file not found\n`, 'no breaking.json is fine: only news.json is checked');

    fs.copyFileSync(NEWS_FIXTURE, live);
    const newsOnly = run([], { DESK_HOME: deskHome });
    assert.equal(newsOnly.status, 0, newsOnly.stderr);
    assert.equal(newsOnly.stdout, 'valid\n');

    fs.copyFileSync(BREAKING_FIXTURE, live2);
    const both = run([], { DESK_HOME: deskHome });
    assert.equal(both.status, 0, both.stderr);
    assert.equal(both.stdout, `valid: ${live}\nvalid: ${live2}\n`);

    fs.writeFileSync(live2, JSON.stringify({ ...breaking(), at: undefined }));
    const badBreaking = run([], { DESK_HOME: deskHome });
    assert.equal(badBreaking.status, 1);
    assert.equal(badBreaking.stdout, `valid: ${live}\n`);
    assert.equal(badBreaking.stderr, `invalid: ${live2} (checked as a breaking story)\n  - breaking: missing required field "at"\n`);
  });

  test('caps a long list of problems', () => {
    const news = edition();
    news.more = Array.from({ length: 7 }, (_, i) => ({ id: `x${i}` }));
    const r = run([write('many.json', news)]);
    assert.equal(r.status, 1);
    const lines = r.stderr.trim().split('\n');
    assert.equal(lines.length, 22); // header + 20 problems + "and N more"
    assert.match(lines.at(-1), /^ {2}…and \d+ more$/);
  });

  test('--help prints the usage and exits 0', () => {
    const r = run(['--help']);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^Usage: npm run validate-news /);
    assert.match(r.stdout, /breaking story/);
  });

  test('an unknown option prints the usage and exits 1', () => {
    const r = run(['--fix', NEWS_FIXTURE]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^Usage: npm run validate-news /);
    assert.match(r.stderr, /Unknown option: --fix$/m);

    const sneaky = run([`--x${String.fromCodePoint(0x1b)}[2J${String.fromCodePoint(0x202e)}`]);
    assert.equal(sneaky.status, 1);
    assert.ok(sneaky.stderr.includes('Unknown option: --x\\u001b[2J\\u202e'), sneaky.stderr);
  });

  // N2 review: a file name is untrusted too; and V8's JSON errors quote the file, so the quote is dropped.
  test('prints file names through plain(): a bidi or control character in a path is escaped', () => {
    const rlo = String.fromCodePoint(0x202e);
    const good = write(`good${rlo}nosj.json`, edition());
    const bad = write(`bad${String.fromCodePoint(0x1b)}[31m.json`, { desk: 'news', stories: [] });
    const r = run([good, bad]);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, `valid: ${good.replace(rlo, '\\u202e')}\n`);
    assert.ok(r.stderr.startsWith(`invalid: ${bad.replace(String.fromCodePoint(0x1b), '\\u001b')}\n`), r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /[^\P{Cc}\n]|\p{Cf}/u, 'nothing raw besides newlines');
  });

  test('a JSON syntax error next to a link with a password never prints the password', () => {
    const file = write('broken-secret.json', '{"desk": "news", "stories": [{"sources": [{"url": https://admin:SECRET@example.com/}]}]}');
    const r = run([file]);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, `invalid: ${file}\n  - not valid JSON (Unexpected token 'h')\n`);
  });

  test('quotes untrusted text safely: nothing from the file reaches the terminal raw', () => {
    const news = edition();
    news.stories[0].sources[0].url = 'http://example.com/\u001b]0;pwned\u0007';
    news.stories[0].region = '\u001b[31mred\u009b2J\u202e\u200b';
    news.stories[1].sources[0].url = 'http://user:secret@example.com/';
    const r = run([write('escapes.json', news)]);
    assert.equal(r.status, 1);
    assert.equal(r.stderr.trim().split('\n').length, 4, 'all three values are reported');
    assert.doesNotMatch(r.stderr, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/, 'no controls, bidi or zero-width characters');
    assert.ok(r.stderr.includes('\\u001b]0;pwned\\u0007'));
    assert.ok(r.stderr.includes('red\\u009b2J\\u202e\\u200b'));
    assert.ok(!r.stderr.includes('secret'), 'no password');
  });

  test('through npm: the agent\'s command works, and validate-feed still does too', { skip: !NPM_CLI && 'npm not found' }, () => {
    const deskHome = path.join(dir, 'npm-house');
    const live = path.join(deskHome, 'desks', 'news', 'news.json');
    fs.mkdirSync(path.dirname(live), { recursive: true });
    fs.copyFileSync(NEWS_FIXTURE, live);

    const explicit = runNpm([live]);
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.match(explicit.stdout, /^valid$/m);

    const implicit = runNpm([], { env: { DESK_HOME: deskHome } });
    assert.equal(implicit.status, 0, implicit.stderr);
    assert.match(implicit.stdout, /^valid$/m);

    const news = edition();
    news.stories[0].sources[0].url = 'javascript:alert(1)';
    fs.writeFileSync(live, JSON.stringify(news));
    const bad = runNpm([], { env: { DESK_HOME: deskHome } });
    assert.equal(bad.status, 1);
    assert.ok(bad.stderr.includes(`invalid: ${live}\n  - stories[0].sources[0].url: must start with https:// (got "javascript:alert(1)")`), bad.stderr);

    const fromSubfolder = runNpm(['fixtures/news/breaking.json'], { cwd: path.join(REPO_ROOT, 'test') });
    assert.equal(fromSubfolder.status, 0, fromSubfolder.stderr);
    assert.match(fromSubfolder.stdout, /^valid$/m);

    const feed = runNpmScript('validate-feed', ['prototype/feed.json']);
    assert.equal(feed.status, 0, feed.stderr);
    assert.match(feed.stdout, /^valid$/m);
  });
});
