// The one place the reading list (sources.yaml) is read. The gather script reads the live copy in
// ~/agent-house/desks/product-feed/, and story P2 (editing the list from The Desk) reuses this.
//
// A small parser for exactly the shapes the file uses, with no YAML dependency:
//   sources:
//     - { name: "Lenny's Newsletter", url: "https://www.lennysnewsletter.com/feed", type: feed }
//     - name: Reforge blog
//       url: https://www.reforge.com/blog
//       type: site
//   themes_to_favour:
//     - evals
// Scalars may be bare, "double-quoted" or 'single-quoted'. A # outside quotes starts a comment.
// Anything else is an error that names the line and what's wrong, so Snow can fix it.
import { RESERVED_IDS, linkProblem, show } from '../../server/schema-common.js';

export class SourcesError extends Error {
  name = 'SourcesError';
}

export const SOURCE_TYPES = ['feed', 'site'];
export const MAX_NAME_LENGTH = 80; // the edition schema's limit for an article's "source"
export const MAX_SOURCES = 200;
const FIELDS = new Set(['name', 'url', 'type']);

const fail = (lineNo, message) => {
  throw new SourcesError(`sources.yaml line ${lineNo}: ${message}`);
};

// Cuts a comment off a line: a # that is outside quotes and either starts the line or follows a space.
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++; // an escaped character inside double quotes
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

// Reads one scalar from the start of `text`. Returns the value and what follows it.
function readScalar(text, lineNo, stopAt = '') {
  if (text[0] === '"' || text[0] === "'") {
    const quote = text[0];
    let value = '';
    for (let i = 1; i < text.length; i++) {
      const c = text[i];
      if (quote === '"' && c === '\\' && i + 1 < text.length) {
        const next = text[++i];
        value += next === 'n' ? '\n' : next === 't' ? '\t' : next;
      } else if (quote === "'" && c === "'" && text[i + 1] === "'") {
        value += "'";
        i++;
      } else if (c === quote) {
        return { value, rest: text.slice(i + 1) };
      } else {
        value += c;
      }
    }
    fail(lineNo, `a quote isn't closed: ${show(text)}`);
  }
  let end = text.length;
  for (const stop of stopAt) {
    const at = text.indexOf(stop);
    if (at !== -1 && at < end) end = at;
  }
  return { value: text.slice(0, end).trim(), rest: text.slice(end) };
}

// One scalar that must be the whole of `text` (a block value or a theme).
function wholeScalar(text, lineNo) {
  const { value, rest } = readScalar(text.trim(), lineNo);
  if (rest.trim()) fail(lineNo, `unexpected text after the value: ${show(rest.trim())}`);
  return value;
}

// "{ name: x, url: y, type: feed }" on one line.
function parseFlowMap(text, lineNo) {
  if (!text.endsWith('}')) fail(lineNo, 'a { ... } source must end with } on the same line');
  const fields = Object.create(null);
  const lines = Object.create(null);
  let rest = text.slice(1, -1).trim();
  while (rest) {
    const colon = rest.indexOf(':');
    if (colon === -1) fail(lineNo, `expected "name: value" inside { ... } (got ${show(rest)})`);
    const key = rest.slice(0, colon).trim();
    if (!FIELDS.has(key)) fail(lineNo, `unknown field ${show(key)}: a source has name, url and type`);
    if (key in fields) fail(lineNo, `${key} is given twice`);
    const read = readScalar(rest.slice(colon + 1).trim(), lineNo, ',');
    fields[key] = read.value;
    lines[key] = lineNo;
    rest = read.rest.trim();
    if (rest.startsWith(',')) rest = rest.slice(1).trim();
    else if (rest) fail(lineNo, `expected a comma before ${show(rest)}`);
  }
  return { fields, lines, line: lineNo };
}

function addField(item, text, lineNo) {
  const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(text);
  if (!m) fail(lineNo, `expected "name: value" (got ${show(text)})`);
  const key = m[1];
  if (!FIELDS.has(key)) fail(lineNo, `unknown field ${show(key)}: a source has name, url and type`);
  if (key in item.fields) fail(lineNo, `${key} is given twice`);
  item.fields[key] = wholeScalar(m[2], lineNo);
  item.lines[key] = lineNo;
}

function finishItem(item) {
  const { fields, lines, line } = item;
  for (const key of ['name', 'url', 'type']) {
    if (!(key in fields)) fail(line, `this source has no ${key}`);
    if (fields[key] === '') fail(lines[key], `${key} is empty`);
  }
  const { name, url, type } = fields;
  if ([...name].length > MAX_NAME_LENGTH) fail(lines.name, `name is longer than ${MAX_NAME_LENGTH} characters`);
  if (RESERVED_IDS.has(name)) fail(lines.name, `name can't be ${show(name)}`);
  if (!url.startsWith('https://')) fail(lines.url, `url must start with https:// (got ${show(url)})`);
  const problem = linkProblem(url);
  if (problem) fail(lines.url, `url ${problem}`);
  if (!SOURCE_TYPES.includes(type)) fail(lines.type, `type must be feed or site (got ${show(type)})`);
  return { name, url, type };
}

/**
 * @param {string} text the file's contents
 * @returns {{ sources: { name: string, url: string, type: 'feed' | 'site' }[], themesToFavour: string[] }}
 * @throws {SourcesError} naming the line and the problem
 */
export function parseSources(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const sources = [];
  const sourceLines = []; // the line each source's name is on, for the duplicate check
  const themes = [];
  let section = null;
  let sourcesLine = null;
  let item = null;
  const closeItem = () => {
    if (item) {
      sources.push(finishItem(item));
      sourceLines.push(item.lines.name ?? item.line);
    }
    item = null;
  };

  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    const line = stripComment(raw);
    const body = line.trim();
    if (!body) return;
    const indent = line.length - line.replace(/^[\t ]+/, '').length;

    if (indent === 0) {
      closeItem();
      const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(body);
      if (!m) fail(lineNo, `expected "sources:" or "themes_to_favour:" (got ${show(body)})`);
      if (m[1] === 'sources') {
        if (sourcesLine !== null) fail(lineNo, '"sources:" appears twice');
        section = 'sources';
        sourcesLine = lineNo;
      } else if (m[1] === 'themes_to_favour') {
        section = 'themes';
      } else {
        fail(lineNo, `unknown setting ${show(m[1])}: expected sources or themes_to_favour`);
      }
      if (m[2]) fail(lineNo, `"${m[1]}:" must be followed by a list on the next lines, not ${show(m[2])}`);
      return;
    }
    if (!section) fail(lineNo, 'indented text before "sources:"');

    if (section === 'themes') {
      if (!/^-(\s|$)/.test(body)) fail(lineNo, `expected a theme like "- evals" (got ${show(body)})`);
      const value = wholeScalar(body.slice(1), lineNo);
      if (!value) fail(lineNo, 'empty theme');
      themes.push(value);
      return;
    }

    if (/^-(\s|$)/.test(body)) {
      closeItem();
      const rest = body.slice(1).trim();
      if (rest.startsWith('{')) {
        const flow = parseFlowMap(rest, lineNo);
        sources.push(finishItem(flow));
        sourceLines.push(flow.lines.name ?? lineNo);
        return;
      }
      item = { fields: Object.create(null), lines: Object.create(null), line: lineNo, indent };
      if (rest) addField(item, rest, lineNo);
      return;
    }
    if (!item || indent <= item.indent) fail(lineNo, `expected a source starting with "- " (got ${show(body)})`);
    addField(item, body, lineNo);
  });
  closeItem();

  if (sourcesLine === null) fail(1, 'no "sources:" list');
  if (!sources.length) fail(sourcesLine, 'the sources list is empty');
  if (sources.length > MAX_SOURCES) fail(sourcesLine, `too many sources (${sources.length}); at most ${MAX_SOURCES}`);
  const names = new Map();
  sources.forEach((s, i) => {
    if (names.has(s.name)) fail(sourceLines[i], `two sources are called ${show(s.name)} (sources ${names.get(s.name) + 1} and ${i + 1})`);
    names.set(s.name, i);
  });
  return { sources, themesToFavour: themes };
}
