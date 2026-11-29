// The reading list parser (agents/product-feed/sources-yaml.js): the shapes sources.yaml uses,
// and the errors Snow sees when a line is wrong.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { REPO_ROOT } from '../server/config.js';
import { MAX_NAME_LENGTH, SourcesError, parseSources } from '../agents/product-feed/sources-yaml.js';

const DEFAULT_LIST = path.join(REPO_ROOT, 'agents', 'product-feed', 'sources.yaml');

const fails = (text, pattern) => assert.throws(() => parseSources(text), (err) => err instanceof SourcesError && pattern.test(err.message) ? true : assert.fail(`got: ${err.message}`));

describe('parseSources', () => {
  test('reads the repo\'s default reading list (so it is always a valid file)', () => {
    const { sources, themesToFavour } = parseSources(fs.readFileSync(DEFAULT_LIST, 'utf8'));
    assert.equal(sources.length, 21);
    assert.deepEqual(sources[0], { name: 'ChatPRD: How I AI', url: 'https://anchor.fm/s/1035b1568/podcast/rss', type: 'feed' });
    assert.ok(sources.every((s) => s.url.startsWith('https://') && ['feed', 'site'].includes(s.type)));
    assert.deepEqual(themesToFavour, ['evals', 'agents', 'the AI PM role', 'how teams operate with AI', 'AI adoption', 'AI growth and pricing']);
  });

  test('flow maps and block maps, quoted and bare scalars, comments and blank lines, CRLF', () => {
    const text = [
      '# The list',
      '',
      'sources:',
      '  # a flow map, with a colon and a # inside the quotes',
      '  - { name: "ChatPRD: How I AI #7", url: "https://anchor.fm/s/1/podcast/rss", type: feed }  # trailing comment',
      "  - { name: 'Single ''quoted''', url: 'https://a.example/feed', type: 'feed' }",
      '  - name: Reforge blog',
      '    url: https://www.reforge.com/blog',
      '    type: site',
      '',
      '  -   name: "Spaced out"',
      '      type: feed',
      '      url: https://b.example/feed#anchor',
      'themes_to_favour:',
      '  - evals',
      '  - "the AI PM role"',
      "  - 'AI growth and pricing' # why",
      '',
    ].join('\r\n');
    const { sources, themesToFavour } = parseSources(text);
    assert.deepEqual(sources, [
      { name: 'ChatPRD: How I AI #7', url: 'https://anchor.fm/s/1/podcast/rss', type: 'feed' },
      { name: "Single 'quoted'", url: 'https://a.example/feed', type: 'feed' },
      { name: 'Reforge blog', url: 'https://www.reforge.com/blog', type: 'site' },
      { name: 'Spaced out', url: 'https://b.example/feed#anchor', type: 'feed' },
    ]);
    assert.deepEqual(themesToFavour, ['evals', 'the AI PM role', 'AI growth and pricing']);
  });

  test('a BOM and a missing themes list are fine', () => {
    const r = parseSources('\uFEFFsources:\n  - { name: A, url: https://a.example/feed, type: feed }\n');
    assert.deepEqual(r, { sources: [{ name: 'A', url: 'https://a.example/feed', type: 'feed' }], themesToFavour: [] });
  });

  test('errors name the line and what is wrong', () => {
    fails('sources:\n  - { name: A, type: feed }\n', /^sources\.yaml line 2: this source has no url$/);
    fails('sources:\n  - name: A\n    url: https://a.example/feed\n', /^sources\.yaml line 2: this source has no type$/);
    fails('sources:\n  - { name: A, url: https://a.example/feed, type: rss }\n', /^sources\.yaml line 2: type must be feed or site \(got "rss"\)$/);
    fails('sources:\n  - name: A\n    url: http://a.example/feed\n    type: feed\n', /^sources\.yaml line 3: url must start with https:\/\/ \(got "http:\/\/a\.example\/feed"\)$/);
    fails('sources:\n  - { name: A, url: https://user:pw@a.example/feed, type: feed }\n', /^sources\.yaml line 2: url must not have a user name or password/);
    assert.throws(() => parseSources('sources:\n  - { name: A, url: https://user:pw@a.example/feed, type: feed }\n'), (err) => !err.message.includes('pw'));
    fails('sources:\n  - { name: A, url: https://localhost/feed, type: feed }\n', /line 2: url must name a public site/);
    fails('sources:\n  - { name: A, url: https://a.example/feed, type: feed, colour: red }\n', /^sources\.yaml line 2: unknown field "colour": a source has name, url and type$/);
    fails('sources:\n  - name: A\n    url: https://a.example/feed\n    url: https://b.example/feed\n    type: feed\n', /^sources\.yaml line 4: url is given twice$/);
    fails('sources:\n  - { name: "A, url: https://a.example/feed, type: feed }\n', /^sources\.yaml line 2: a quote isn't closed/);
    fails('sources:\n  - { name: A, url: https://a.example/feed, type: feed\n', /^sources\.yaml line 2: a \{ \.\.\. \} source must end with \}/);
    fails('sources:\n  - { name: "", url: https://a.example/feed, type: feed }\n', /^sources\.yaml line 2: name is empty$/);
    fails('source:\n  - { name: A, url: https://a.example/feed, type: feed }\n', /^sources\.yaml line 1: unknown setting "source": expected sources or themes_to_favour$/);
    fails('sources: []\n', /^sources\.yaml line 1: "sources:" must be followed by a list/);
    fails('sources:\n  - { name: A, url: https://a.example/feed, type: feed }\n  - { name: A, url: https://b.example/feed, type: feed }\n', /^sources\.yaml line 3: two sources are called "A" \(sources 1 and 2\)$/);
    fails('sources:\n', /^sources\.yaml line 1: the sources list is empty$/);
    fails('themes_to_favour:\n  - evals\n', /^sources\.yaml line 1: no "sources:" list$/);
    fails('  - { name: A, url: https://a.example/feed, type: feed }\n', /^sources\.yaml line 1: indented text before "sources:"$/);
    fails('sources:\n  - { name: A, url: https://a.example/feed, type: feed }\n    oops\n', /^sources\.yaml line 3: expected a source starting with "- " \(got "oops"\)$/);
    fails('sources:\n  - name: A\n    oops\n', /^sources\.yaml line 3: expected "name: value" \(got "oops"\)$/);
    fails('sources:\n  - name: A\n    url: https://a.example/feed\n    type: feed\n  type: site\n', /^sources\.yaml line 5: expected a source starting with "- "/);
    fails('sources:\n  - { name: __proto__, url: https://a.example/feed, type: feed }\n', /line 2: name can't be "__proto__"$/);
    fails(`sources:\n  - { name: "${'n'.repeat(MAX_NAME_LENGTH + 1)}", url: https://a.example/feed, type: feed }\n`, /line 2: name is longer than 80 characters$/);
    fails('sources:\n  - { name: A, url: https://a.example/feed, type: feed }\nthemes_to_favour:\n  evals\n', /^sources\.yaml line 4: expected a theme like "- evals"/);
    fails('sources:\n  - { name: A, url: https://a.example/feed, type: feed }\nthemes_to_favour:\n  - "a" b\n', /^sources\.yaml line 4: unexpected text after the value: "b"$/);
  });

  test('quotes a bad value safely: control and bidi characters in it are escaped', () => {
    assert.throws(() => parseSources('sources:\n  - { name: A, url: https://a.example/feed, type: fe\u202eed }\n'), (err) => {
      assert.match(err.message, /got "fe\\u202eed"/);
      return true;
    });
  });
});
