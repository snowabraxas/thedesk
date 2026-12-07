// N9 fix: two headlines are one story only when they share a name. A number that names nothing (an
// amount like "$100M", a measure like "100MW" or "18-year", a period like "Q3") is not a name, in
// either match tier, nor is a generic word written like one ("Series", "USD", "CEO", "Pro"), nor
// "AI-powered". On 7 Dec 2026 TechCrunch's "Vibe-coding startup Anything shuts down … $100M
// valuation" and Tech.eu's "Polish AI startup Viktor raises $100M at $2BN valuation" grouped through
// the loose tier, anchored only by "100m".
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  GENERIC_NAMES, LOOSE_MIN_SHARED_TOKENS, LOOSE_MIN_SHARE_OF_LARGER, LOOSE_MIN_SHARE_OF_SMALLER, MIN_SHARE_OF_LARGER, MIN_SHARE_OF_SMALLER,
  groupEntries, isPlainNumber, matchTitles, nameless, pickStories, prepare, rawWords, regionOf, titleTokens, tokensOf,
} from '../agents/news/editor.js';
import { REPO_ROOT } from '../server/config.js';
import { TODAY, msAgo } from './helpers/news-code.js';

let serial = 0;
/** A collected item; outlet and url are unique unless given. */
const item = (over = {}) => {
  serial++;
  const outlet = over.outlet ?? `outlet${serial}.example`;
  return {
    source: `Source ${serial}`, label: over.label ?? `Outlet ${serial}`, outlet, bucket: 'daily', tier: 'B', role: 'story', free: 'free', regionHint: null,
    title: 'A headline', url: `https://${outlet}/p/${serial}`, time: msAgo(2), date: TODAY, excerpt: '', ...over,
  };
};

// The real morning of 7 Dec 2026: the headlines the run grouped (titles, labels, outlets, tiers, and the
// Pangram pair's excerpts, which name Pangram mid-sentence: "CEO" no longer anchors it).
const REAL = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'test', 'fixtures', 'news-code', 'headlines-2026-12-07.json'), 'utf8')).items
  .map((h, i) => ({ ...item({ title: h.title, label: h.label, outlet: h.outlet, tier: h.tier, excerpt: h.excerpt ?? '' }), url: `https://real.example/${i}` }));
const REAL_PREPARED = prepare(REAL);
const findIn = (entries, start) => entries.find((e) => e.item.title.startsWith(start)) ?? assert.fail(`no headline starts ${JSON.stringify(start)}`);
/** Two of the real morning's headlines, matched with that morning's weights. */
const realMatch = (a, b) => matchTitles(findIn(REAL_PREPARED.entries, a), findIn(REAL_PREPARED.entries, b), REAL_PREPARED.idf);

/** Two made-up headlines from two outlets, matched with the 7 Dec morning as the rest of the day. */
function withReal(a, b) {
  const x = item({ title: a });
  const y = item({ title: b });
  const { entries, idf } = prepare([...REAL, x, y]);
  return { x: entries.at(-2), y: entries.at(-1), idf, match: matchTitles(entries.at(-2), entries.at(-1), idf) };
}

/** How much of each title's weight the shared words carry, leaving the name rule aside. */
function shares(a, b, idf) {
  const sum = (tokens) => [...tokens].reduce((total, t) => total + idf.weight(t), 0);
  const shared = [...a.tokens].filter((t) => b.tokens.has(t));
  const [wa, wb, ws] = [sum(a.tokens), sum(b.tokens), sum(shared)];
  return { count: shared.length, ofSmaller: ws / Math.min(wa, wb), ofLarger: ws / Math.max(wa, wb) };
}
const strictOnWeight = (s) => s.ofSmaller >= MIN_SHARE_OF_SMALLER && s.ofLarger >= MIN_SHARE_OF_LARGER;
const looseOnWeight = (s) => s.count >= LOOSE_MIN_SHARED_TOKENS && s.ofSmaller >= LOOSE_MIN_SHARE_OF_SMALLER && s.ofLarger >= LOOSE_MIN_SHARE_OF_LARGER;

/** A text's tokens, in order. */
const tokensIn = (text) => rawWords(text).flatMap(tokensOf);

describe('numbers that name nothing, and names with numbers', () => {
  test('plain amounts: digits, a decimal, and one magnitude letter (k, m, b, t)', () => {
    for (const t of ['100m', '2b', '1.5t', '500k', '27m', '70b', '4k', '3.5', '25', '18', '000', '2026', '950']) assert.equal(isPlainNumber(t), true, t);
  });
  test('measures: digits and a unit (power, energy, data, speed, nm, x, G, D, ordinals, clock times, glued spans)', () => {
    for (const t of [
      '100mw', '15mw', '2.1gw', '5kw', '1tw', '3twh', '40gwh', '9mwh', '192gb', '300tb', '9tb', '2pb', '512mb', '10gbe', '10tbps', '400gbps',
      '2nm', '10x', '1.5x', '5g', '6g', '2d', '3d', '4d', '6d', '1st', '2nd', '3rd', '5th', '12th', '9pm', '4am', '6px', '6dof', '7dof',
      '18year', '3years', '52yearold', '6month', '2week', '11day', '1day', '24hour', '5minute', '30second', '4bit', '1.58bit', '1000qubit', '25percent', '5pct',
    ]) assert.equal(isPlainNumber(t), true, t);
  });
  test('periods: Q1 to Q4, H1 and H2, FY with 2 or 4 digits, and the two together', () => {
    for (const t of ['q1', 'q2', 'q3', 'q4', 'h1', 'h2', 'fy26', 'fy2026', 'q3fy26', 'h1fy2026', 'fy26q3']) assert.equal(isPlainNumber(t), true, t);
    for (const t of ['q5', 'q0', 'h3', 'h20', 'h100', 'h200', 'fy2', 'fy202', 'q326']) assert.equal(isPlainNumber(t), false, `${t} is not a period`);
  });
  test('names with numbers: a letter before the digits, or letters after them that are not a unit', () => {
    for (const t of ['gpt6', 'k3.1', 'm4', 'h20', 'h100', 'b200', 'b200s', 'mi500', 'v4.1', 'ascend950', 'gpt6.2', 'glm5.4', 'x86', 'qwen3max', '18a', '23andme', '3s', '3dgs', '9to5google', 'model0x']) {
      assert.equal(isPlainNumber(t), false, t);
    }
  });
  test('"3M" and "1X" read as numbers: rawWords writes "$3M", "3 million" and the company 3M alike, and "1x" is a multiple', () => {
    for (const title of ['Acme raises $3M', 'Acme raises 3 million dollars', '3M bets on AI factories']) assert.ok(titleTokens(title).tokens.has('3m'), title);
    assert.equal(isPlainNumber('3m'), true);
    assert.equal(isPlainNumber('1x'), true);
  });
});

describe('words around numbers', () => {
  test('a dollar\'s country goes: US$, C$, CA$, A$, AU$, HK$, S$, SG$, NZ$ give the bare amount', () => {
    for (const [text, amount] of [
      ['Quantized raises US$5.5 million', '5.5M'], ['Cohere raises C$40M', '40M'], ['CA$12 million for robots', '12M'], ['A$2 billion deal', '2B'],
      ['AU$300M fund', '300M'], ['HK$3.5B listing', '3.5B'], ['S$100M fund', '100M'], ['SG$8M round', '8M'], ['NZ$12M round', '12M'], ['US$ 5M', '5M'],
    ]) {
      const words = rawWords(text);
      assert.ok(words.includes(amount), `${text}: ${words.join(' ')}`);
      assert.ok(!words.some((w) => /^(USA|US|C|CA|A|AU|HK|S|SG|NZ)\d/.test(w)), `${text}: no country glued on (${words.join(' ')})`);
    }
    assert.deepEqual(rawWords('US startup raises $5M'), ['USA', 'startup', 'raises', '5M'], 'the country alone is still USA');
  });

  test('"430-million" is 430M, like "430 million"', () => {
    assert.deepEqual(rawWords('Kepler’s $430-million USD Series D'), ['Kepler’s', '430M', 'USD', 'Series', 'D']);
    assert.deepEqual(rawWords('a 2-billion-dollar fund and a 1–trillion plan'), ['a', '2B-dollar', 'fund', 'and', 'a', '1T', 'plan']);
  });

  test('an amount and a word after a hyphen split; a unit after a hyphen stays on as a measure', () => {
    assert.deepEqual(tokensIn('DoorDash 274M-account data breach'), ['doordash', '274m', 'account', 'data', 'breach']);
    assert.deepEqual(tokensIn('a 2-billion-dollar fund'), ['2b', 'dollar', 'fund']);
    assert.deepEqual(tokensIn('Tracing a 17-Million-Line Lean proof'), ['tracing', '17m', 'line', 'lean', 'proof']);
    assert.deepEqual(tokensIn('backlog through 2027-end'), ['backlog', '2027', 'end']);
    assert.deepEqual(tokensIn('3D-printed insole'), ['3d', 'printed', 'insole']);
    assert.deepEqual(tokensIn('an 18-year lease'), ['18year', 'lease']);
    assert.deepEqual(tokensIn('a 5-minute timer'), ['5minute', 'timer']);
    assert.deepEqual(tokensIn('52-year-old police tech'), ['52yearold', 'police', 'tech']);
    assert.deepEqual(tokensIn('4-bit and 1.58-bit models'), ['4bit', '1.58bit', 'model']);
    assert.deepEqual(tokensIn('6-DoF camera'), ['6dof', 'camera']);
    assert.deepEqual(tokensIn('Q3-results'), ['q3', 'result'], 'a period first splits too');
    for (const t of ['274m', '2b', '17m', '18year', '5minute', '52yearold', '4bit', '6dof']) assert.equal(isPlainNumber(t), true, t);
  });

  test('model names, short prefixes and plain hyphenated words are read as before', () => {
    assert.deepEqual(tokensIn('GPT-6, Llama-3, Qwen3-Max, K2-Thinking and GLM-5.4'), ['gpt6', 'llama3', 'qwen3max', 'k2thinking', 'glm5.4']);
    assert.deepEqual(tokensIn('Phi-3-mini, Gemma-3-1B and Qwen2.5-7B-Instruct'), ['phi3mini', 'gemma31b', 'qwen2.57binstruct']);
    assert.deepEqual(tokensIn('e-commerce India-first 3-D 2-for-1'), ['ecommerce', 'india', '3d', '2for1']);
    assert.deepEqual(tokensIn('3-MW site, 18-month plan'), ['3mw', 'site', '18month', 'plan']);
  });
});

describe('real headlines of 7 Dec 2026', () => {
  test('the wrong pair (Anything shuts down, Viktor raises) does not match: "100m" was its only name', () => {
    const anything = findIn(REAL_PREPARED.entries, 'Vibe-coding startup Anything');
    const viktor = findIn(REAL_PREPARED.entries, 'Polish AI startup Viktor');
    const m = matchTitles(anything, viktor, REAL_PREPARED.idf);
    assert.equal(m.ok, false);
    assert.deepEqual(m.shared, ['100m', 'startup', 'valuation']);
    // On weight alone it passes the loose tier: only the name rule keeps it apart.
    assert.equal(looseOnWeight(shares(anything, viktor, REAL_PREPARED.idf)), true);
    assert.ok(anything.names.has('anything') && viktor.names.has('viktor'), 'their names differ');
  });

  test('the real pairs still match', () => {
    for (const [a, b] of [
      ['SpaceX and Tesla abandon merger', 'Tesla, SpaceX call off merger'],
      ['SpaceX and Tesla abandon merger', 'SpaceX and Tesla terminate merger talks'],
      ['Tesla, SpaceX call off merger', 'SpaceX and Tesla terminate merger talks'],
      ['LG battery biz pulls plug', 'LG’s battery business resumes'],
      ['No evidence Huang, Nvidia committed a crime', 'Attorney General Todd Blanche doesn’t think'],
      ['Pangram\'s own CEO says', 'Pangram CEO says we should'],
    ]) {
      assert.equal(realMatch(a, b).ok, true, `${a} | ${b}`);
    }
  });

  test('the whole real morning groups into the four real stories, and the wrong pair stays apart', () => {
    const groups = groupEntries(REAL_PREPARED.entries, REAL_PREPARED.idf)
      .filter((g) => g.members.length > 1)
      .map((g) => g.members.map((m) => `${m.entry.item.label}: ${m.entry.item.title.split(' ').slice(0, 4).join(' ')}`).sort());
    const expected = [
      ['Ars Technica: SpaceX and Tesla abandon', 'CNBC: SpaceX and Tesla terminate', 'TechCrunch: Tesla, SpaceX call off'],
      ['TechCrunch: LG’s battery business resumes', 'The Register: LG battery biz pulls'],
      ['CNBC: No evidence Huang, Nvidia', 'TechCrunch: Attorney General Todd Blanche'],
      ['TechCrunch: Pangram CEO says we', 'The Decoder: Pangram\'s own CEO says'],
    ].map((g) => g.sort());
    assert.deepEqual(groups.sort(), expected.sort());
  });
});

describe('a shared amount alone is never the same story', () => {
  const FLAT = { weight: () => 1 };
  const flat = (a, b) => {
    const [x, y] = [titleTokens(a), titleTokens(b)];
    return { x, y, idf: FLAT, match: matchTitles(x, y, FLAT) };
  };

  test('two companies raising the same sum are two stories (strict tier), with the 7 Dec weights or with every word weighing the same', () => {
    for (const [a, b] of [
      ['Acme raises $100M for AI agents', 'Zenith raises $100M Series B'],
      ['Acme raises $50M', 'Zenith raises $50M'],
      ['Robotics startup Acme raises $100M at a $1B valuation', 'Fintech startup Zenith hits $1B valuation after $100M round'],
    ]) {
      for (const [weights, run] of [['7 Dec', withReal], ['flat', flat]]) {
        const { x, y, idf, match } = run(a, b);
        assert.equal(match.ok, false, `${weights}: ${a} | ${b}`);
        // With flat weights each pair carries enough weight for the strict tier: only the name rule keeps it apart.
        if (weights === 'flat') assert.equal(strictOnWeight(shares(x, y, idf)), true, `on weight: ${a} | ${b}`);
      }
    }
    // With that morning's weights, the short pair and the startup pair would pass on weight too.
    for (const [a, b] of [['Acme raises $50M', 'Zenith raises $50M'], ['Robotics startup Acme raises $100M at a $1B valuation', 'Fintech startup Zenith hits $1B valuation after $100M round']]) {
      const { x, y, idf } = withReal(a, b);
      assert.equal(strictOnWeight(shares(x, y, idf)), true, `on weight: ${a} | ${b}`);
    }
  });

  test('nor in the loose tier: two startups sharing a sum, "startup" and "valuation", different names', () => {
    const { x, y, idf, match } = withReal('Robotics startup Acme lays off half its staff a year after its $100M valuation', 'Fintech startup Zenith raises $100M at a $1B valuation');
    assert.deepEqual(match.shared, ['100m', 'startup', 'valuation']);
    const s = shares(x, y, idf);
    assert.equal(strictOnWeight(s), false);
    assert.equal(looseOnWeight(s), true, 'on weight, the loose tier would take it');
    assert.equal(match.ok, false);
  });

  test('the same company with the same amount, worded differently, does match', () => {
    for (const [a, b] of [
      ['Acme raises $100M for AI agents', 'AI agent startup Acme lands $100 million in new funding'],
      ['Robotics startup Acme raises $100M at a $1B valuation', 'Acme, the robotics startup, is now worth $1B after a $100M round'],
    ]) {
      assert.equal(withReal(a, b).match.ok, true, `${a} | ${b}`);
    }
  });

  test('a model name with a number still anchors: GPT-6 and K3.1 are names', () => {
    for (const [a, b, name] of [
      ['GPT-6 beats doctors on diagnosis benchmark', 'Doctors lose to GPT-6 on a diagnosis benchmark', 'gpt6'],
      ['K3.1 tops the open-weight model leaderboard', 'The open-weight model leaderboard has a new leader: K3.1', 'k3.1'],
    ]) {
      const { x, y, match } = withReal(a, b);
      assert.equal(match.ok, true, `${a} | ${b}`);
      assert.deepEqual(match.shared.filter((t) => x.names.has(t) || y.names.has(t)), [name], 'the only shared name');
    }
  });

  test('a short title inside a long one: a shared model name waives the larger title\'s share, a shared amount does not', () => {
    const idf = { weight: () => 1 };
    const long = 'Acme raises $50M to build warehouse robot arms for grocery chains across Ohio, Texas and Ontario';
    const amount = matchTitles(titleTokens('Acme raises $50M', { names: new Set(['acme']) }), titleTokens(long, { names: new Set(['acme']) }), idf);
    assert.deepEqual(amount.shared, ['50m', 'acme', 'raise']);
    assert.equal(amount.ok, false, '3 of 13 words: the long title is mostly about more than the short one says');
    const model = matchTitles(
      titleTokens('Introducing GPT-6', { extra: 'OpenAI' }),
      titleTokens('OpenAI ships GPT-6 to developers, schools and hospitals across Ohio, Texas and Ontario with a new reasoning mode'),
      idf,
    );
    assert.deepEqual(model.shared, ['gpt6', 'openai']);
    assert.equal(model.ok, true);
  });

  test('picking: two stories that share only an amount are not near repeats of each other', () => {
    const idf = { weight: () => 1 };
    const e = (title) => titleTokens(title);
    const a = { score: 3, region: 'us', items: [item({ time: msAgo(2) })], entries: [e('AI startup Acme raises $100M at $1B valuation')] };
    const b = { score: 2, region: 'eu', items: [item({ time: msAgo(3) })], entries: [e('Robotics startup Zenith raises $100M at $1B valuation')] };
    assert.deepEqual(pickStories([a, b], idf), [a, b]);
    // While the same story split in two still is one.
    const c = { score: 1, region: 'us', items: [item({ time: msAgo(4) })], entries: [e('Startup Acme raises $100M, now valued at $1B')] };
    assert.deepEqual(pickStories([a, b, c], idf), [a, b]);
  });
});

describe('a shared measure or period alone is never the same story', () => {
  const FLAT = { weight: () => 1 };
  const flat = (a, b) => {
    const [x, y] = [titleTokens(a), titleTokens(b)];
    return { x, y, idf: FLAT, match: matchTitles(x, y, FLAT) };
  };

  test('two stories sharing only a measure or a period, and words around it, do not match', () => {
    for (const [a, b, number] of [
      ['Siemens unveils 100MW data center blueprint', 'Cypherpunk buys 100MW data center for Zcash mining', '100mw'],
      ['Rapidus starts 2nm chip output in Hokkaido', 'TSMC starts 2nm chip output in Arizona', '2nm'],
      ['Hut 8 signs an 18-year lease with an AI lab', 'Oracle signs 18-year lease for its Texas campus', '18year'],
      ['Ericsson tests 5G network at sea', 'Nokia tests 5G network in mines', '5g'],
      ['Nvidia Q3 earnings beat estimates', 'Salesforce Q3 earnings miss estimates', 'q3'],
      ['Infosys raises FY26 revenue guidance', 'Wipro cuts FY26 revenue guidance', 'fy26'],
    ]) {
      for (const [weights, run] of [['7 Dec', withReal], ['flat', flat]]) {
        const { x, y, idf, match } = run(a, b);
        assert.ok(match.shared.includes(number), `${a} | ${b}: shares ${number} (${match.shared})`);
        assert.equal(match.ok, false, `${weights}: ${a} | ${b}`);
        if (weights === 'flat') assert.equal(strictOnWeight(shares(x, y, idf)) || looseOnWeight(shares(x, y, idf)), true, `on weight: ${a} | ${b}`);
      }
    }
  });

  test('the same story with a measure and a shared name still matches; a model name like H100 or B200 still anchors', () => {
    for (const [a, b] of [
      ['Siemens and Nvidia unveil 100MW data center blueprint', 'Nvidia, Siemens team up on 100MW data center design'],
      ['H100 rental prices fall below $1 an hour', 'Rental prices for H100 GPUs fall below $1 an hour'],
      ['B200 shipments slip to next quarter', 'Shipments of B200 slip to the next quarter'],
    ]) {
      assert.equal(withReal(a, b).match.ok, true, `${a} | ${b}`);
    }
  });
});

// ---- Rounds 3 and 4 ----------------------------------------------------------------------

const FLAT = { weight: () => 1 };
/** Two made-up headlines with every word weighing the same. */
const flatPair = (a, b, options = {}) => {
  const [x, y] = [titleTokens(a, options), titleTokens(b, options)];
  return { x, y, match: matchTitles(x, y, FLAT) };
};

describe('a short title inside a long one: a version number in both waives the larger title\'s share', () => {
  const LONG = 'to developers, schools and hospitals across Ohio, Texas and Ontario with a new reasoning mode, a cheaper plan for small teams and a faster chip next spring';

  test('versions: a bare number right after a name, with one space between', () => {
    const versions = (title) => [...titleTokens(title, { names: new Set(['acme', 'hut']) }).versions];
    assert.deepEqual(versions('Introducing Llama 5'), ['5']);
    assert.deepEqual(versions('Meta releases Llama 5.1 to developers'), ['5.1']);
    assert.deepEqual(versions('Apple unveils iPhone 17 with a new chip'), ['17']);
    assert.deepEqual(versions('OpenAI ships Sora 3, its video model'), ['3']);
    assert.deepEqual(versions('Hut 8 shares soar'), ['8'], 'a known name first');
    for (const title of [
      'Acme cuts 25% of staff', 'Acme cuts 25 % of staff', 'Acme cuts 2,000 jobs', 'Acme raises $500 from fans', 'Acme raises €5 from fans',
      'Acme Cuts 500 Jobs In Ohio Plants', 'Acme: 5 things to know', 'Series 2 of the show', 'Acme cuts 500 jobs', 'Acme 2026 roadmap',
      "Acme's 50 percent stake", 'Acme 5 billion deal', 'Acme 25 pct stake', 'Acme sets December 10 launch', "Acme's 50 stores close",
    ]) assert.equal(versions(title).filter((v) => v !== '2026').length, 0, title);
  });

  test('"Introducing Llama 5" and "Introducing Sora 3" on the lab\'s blog join a long headline about the launch', () => {
    for (const [short, label, long] of [
      ['Introducing Llama 5', 'Meta', `Meta releases Llama 5 ${LONG}`],
      ['Introducing Sora 3', 'OpenAI', `OpenAI rolls out Sora 3 ${LONG}`],
    ]) {
      const [x, y] = [titleTokens(short, { extra: label }), titleTokens(long)];
      assert.equal(matchTitles(x, y, FLAT).ok, true, `${short} | ${long}`);
      assert.ok(shares(x, y, FLAT).ofLarger < LOOSE_MIN_SHARE_OF_LARGER, 'on the larger title\'s share alone it would fail');
    }
  });

  test('a share, a count with a comma, an amount, a count after a verb, a measure, a period or a year does not waive it', () => {
    const names = new Set(['acme', 'rapidus']);
    for (const [short, long] of [
      ['Acme cuts 25% of staff', `Acme cuts 25% of staff ${LONG}`],
      ['Acme cuts 2,000 jobs', `Acme cuts 2,000 jobs ${LONG}`],
      ['Acme raises $500', `Acme raises $500 ${LONG}`],
      ['Acme Cuts 500 Jobs', `Acme cuts 500 jobs ${LONG}`],
      ['Acme raises $50M', `Acme raises $50M ${LONG}`],
      ['Rapidus starts 2nm output', `Rapidus starts 2nm output ${LONG}`],
      ['Acme beats Q3 estimates', `Acme beats Q3 estimates ${LONG}`],
      ['Acme roadmap 2027', `Acme shares its roadmap for 2027 ${LONG}`],
    ]) {
      const [x, y] = [titleTokens(short, { names }), titleTokens(long, { names })];
      const m = matchTitles(x, y, FLAT);
      assert.equal(m.shared.length, x.tokens.size, `${short}: wholly inside`);
      assert.equal(m.ok, false, `${short} | ${long}`);
    }
  });

  test('after a tier word ("Pro", "Ultra"), the name is one word further back: "AirPods Pro 3", "Vision Pro 2"', () => {
    const versions = (title) => [...titleTokens(title).versions];
    assert.deepEqual(versions('Introducing AirPods Pro 3'), ['3']);
    assert.deepEqual(versions('Apple unveils Vision Pro 2 for offices'), ['2']);
    assert.deepEqual(versions('Samsung ships Galaxy Ultra 2 to stores'), ['2']);
    assert.deepEqual(versions('Acme cuts pro 3 staff'), [], 'a lowercase word before the tier word names nothing');
    const APPLE = 'with heart-rate sensing, live translation, a new charging case, better battery life and a lower price for runners in Ohio, Texas and Ontario next spring';
    for (const [short, long] of [['Introducing AirPods Pro 3', `Apple launches AirPods Pro 3 ${APPLE}`], ['Introducing Vision Pro 2', `Apple launches Vision Pro 2 ${APPLE}`]]) {
      const [x, y] = [titleTokens(short, { extra: 'Apple' }), titleTokens(long)];
      assert.equal(matchTitles(x, y, FLAT).ok, true, `${short} | ${long}`);
      assert.ok(shares(x, y, FLAT).ofLarger < LOOSE_MIN_SHARE_OF_LARGER, 'on the larger title\'s share alone it would fail');
    }
  });

  test('the number must be a version in both titles', () => {
    const m = matchTitles(titleTokens('Introducing Llama 5', { extra: 'Meta' }), titleTokens(`Meta cuts 5 Llama researchers ${LONG}`), FLAT);
    assert.deepEqual(m.shared, ['5', 'llama', 'meta']);
    assert.equal(m.ok, false);
  });
});

describe('titles that start with the same word stay apart (no lead-word rule)', () => {
  test('generic openers, labels, demonyms and one word for two companies do not anchor a match', () => {
    for (const [a, b] of [
      ['Startup Acme raises $100M for AI agents', 'Startup Zenith raises $100M for AI agents'],
      ['Exclusive: Acme raises $100M for AI agents', 'Exclusive: Zenith raises $100M for AI agents'],
      ['Why agents keep failing at simple coding tasks', 'Why agents keep failing at simple math tasks'],
      ['Polish startup Nomagic raises $44M for warehouse robots', 'Polish startup Vocalio raises $44M to take on ElevenLabs'],
      ['Regulators probe Microsoft\'s $1.5B stake in G42', 'Regulators Probe Robinhood\'s Prediction Markets Push'],
      ['Layoffs hit Intel\'s foundry unit as it cuts 4,000 more jobs', 'Layoffs Hit Chegg Again As It Cuts 45% Of Staff'],
      ['Swiss startup Lakera acquired by Check Point for $300M', 'Swiss startup Nexthink acquired by Vista Equity for $3B'],
      ['Mercury raises $300M Series C at $3.5B valuation', 'Mercury Systems raises $300M in debt to expand defence electronics plant'],
    ]) {
      const { x, match } = withReal(a, b);
      assert.equal(match.ok, false, `${a} | ${b}`);
      assert.equal('lead' in x, false, 'no lead field');
    }
  });
});

describe('a plain number and a word after a hyphen split, capitalised or not, unless the word is a unit', () => {
  test('"7-Eleven", "10-Point", "50-State" split; "18-Year", "2-Nanometer", "256-Core", "1-Gigawatt" stay one measure', () => {
    assert.deepEqual(tokensIn('7-Eleven Japan'), ['7', 'eleven', 'japan']);
    assert.deepEqual(tokensIn('Trump Unveils 10-Point AI Plan'), ['trump', 'unveil', '10', 'point', 'plan']);
    assert.deepEqual(tokensIn('50-State 1-Click 3-Body'), ['50', 'state', '1', 'click', '3', 'body']);
    assert.deepEqual(tokensIn('WorldScape 2.5-Preview'), ['worldscape', '2.5', 'preview']);
    assert.deepEqual(tokensIn('an 18-Year lease'), ['18year', 'lease']);
    assert.deepEqual(tokensIn('2-Nanometer 256-Core 1-Gigawatt'), ['2nanometer', '256core', '1gigawatt']);
    for (const t of tokensIn('1-gigawatt 5-megawatt 3-megawatt-hour 2-nanometre 10-terabyte 1-petabyte 65-inch 5-mile 256-core 3-gigahertz')) {
      assert.equal(isPlainNumber(t), true, t);
    }
  });

  test('the word after the number is never a name, so it never anchors ("Point", "State", "Eleven")', () => {
    const known = { names: new Set(['point', 'state', 'eleven', 'body', 'click']) };
    for (const [title, word] of [
      ['Trump unveils 10-Point AI security plan', 'point'], ['Senators push 50-State AI law moratorium', 'state'], ['Couche-Tard drops its 7-Eleven bid', 'eleven'],
      ['Netflix renews 3-Body Problem', 'body'], ['Amazon drops 1-Click patent fight', 'click'],
    ]) {
      const { tokens, names } = titleTokens(title, known);
      assert.ok(tokens.has(word), `${title}: ${word} is a token`);
      assert.equal(names.has(word), false, `${title}: ${word} is not a name`);
    }
    for (const [a, b] of [
      ['Trump unveils 10-Point AI security plan', 'Check Point unveils AI security plan'],
      ['Senators push 50-State AI law moratorium', 'Ohio State pushes AI law clinic'],
      ['7-Eleven owner weighs new bid', 'Couche-Tard drops its 7-Eleven bid'],
    ]) assert.equal(withReal(a, b).match.ok, false, `${a} | ${b}`);
  });

  test('spelled-out measures: two stories sharing "1-gigawatt" or "2-nanometer" do not match', () => {
    for (const [a, b] of [
      ['OpenAI plans 1-gigawatt data center in Texas', 'Crusoe breaks ground on 1-gigawatt campus in Texas'],
      ['Microsoft signs 1-gigawatt power deal in Texas', 'Google buys 1-gigawatt of solar in Texas'],
      ['TSMC starts 2-nanometer production in Arizona', 'Intel begins 2-nanometer output in Arizona'],
      ['California passes 50-state AI disclosure law', 'Texas governor signs 50-state privacy law'],
    ]) assert.equal(withReal(a, b).match.ok, false, `${a} | ${b}`);
    // These two still match, through the place or the name they share (a known cost), not through the measure.
    for (const [a, b, measure, anchor] of [
      ['Samsung unveils 256-core server chip for Korea', 'SK Hynix plans 256-core AI chip in Korea', '256core', 'korea'],
      ['Trump signs 10-point AI plan for Pentagon', 'Pentagon unveils 10-point drone plan', '10', 'pentagon'],
    ]) {
      const { x, y, match } = withReal(a, b);
      assert.ok(match.shared.includes(measure) && nameless(measure), `${a}: ${measure} is shared and nameless`);
      assert.deepEqual(match.shared.filter((t) => (x.names.has(t) || y.names.has(t)) && !nameless(t, match.shared)), [anchor], `${a} | ${b}`);
    }
  });

  test('so two Title Case stories sharing "10-Point", "50-State" or "2-Nanometer" do not match', () => {
    for (const [a, b] of [
      ['Trump Unveils 10-Point AI Plan', 'Carney Unveils 10-Point Housing Plan'],
      ['Trump Order Targets 50-State Patchwork Of AI Laws', 'Senate Report Maps 50-State Patchwork Of Privacy Laws'],
      ['TSMC Starts 2-Nanometer Chip Production In Arizona', 'Rapidus Starts 2-Nanometer Chip Production Trial In Hokkaido'],
      ['Samsung Begins 3-Nanometer Exynos Production', 'MediaTek Begins 3-Nanometer Dimensity Production At TSMC'],
    ]) assert.equal(withReal(a, b).match.ok, false, `${a} | ${b}`);
  });
});

describe('generic words written like names', () => {
  test('never anchor a match: funding stages, currency codes, acronyms, labels, product tiers, FY, standards', () => {
    for (const [a, b, word] of [
      ['Acme raises $20M Series B for robots', 'Zenith raises $20M Series B for robots', 'sery'],
      ['Acme raises $2M Pre-Seed round for robots', 'Zenith raises $2M Pre-Seed round for robots', 'preseed'],
      ['Acme raises USD 20M for robots', 'Zenith raises USD 20M for robots', 'usd'],
      ['Acme names Jane Doe CEO after board fight', 'Zenith names John Roe CEO after board fight', 'ceo'],
      ['Acme files S-1 for IPO', 'Zenith files S-1 for IPO', 'ipo'],
      ['Acme rents GPUs to startups', 'Zenith rents GPUs to startups', 'gpus'],
      ['Acme sells SaaS tools to banks', 'Zenith sells SaaS tools to banks', 'saa'],
      ['Acme sponsors H-1Bs for engineers', 'Zenith sponsors H-1Bs for engineers', 'h1bs'],
      ['Acme Pro launches with a new chip', 'Zenith Pro launches with a new chip', 'pro'],
      ['Google cuts Gemini 2.5 Flash prices by half', 'ByteDance cuts Doubao 2.5 Flash prices by half', 'flash'],
      ['Acme beats estimates for FY 2026', 'Zenith beats estimates for FY 2026', 'fy'],
      ['Earnings Preview: Acme expected to post record revenue', 'Earnings Preview: Zenith expected to post record revenue', 'preview'],
      ['Robot maker Acme files for Chapter 11 bankruptcy', 'Robot maker Zenith files for Chapter 11 bankruptcy', 'chapter'],
      ['Acme cuts DRAM prices for laptops', 'Zenith cuts DRAM prices for laptops', 'dram'],
      ['Acme ships AI PCs to schools', 'Zenith ships AI PCs to schools', 'pcs'],
      ['Acme doubles HBM output for phones', 'Zenith doubles HBM output for phones', 'hbm'],
    ]) {
      const { x, y, match } = flatPair(a, b);
      assert.ok(match.shared.includes(word), `${a} | ${b}: shares ${word} (${match.shared})`);
      assert.ok(x.names.has(word) && y.names.has(word), `${word} stays in the names`);
      assert.equal(strictOnWeight(shares(x, y, FLAT)) || looseOnWeight(shares(x, y, FLAT)), true, `on weight: ${a} | ${b}`);
      assert.equal(match.ok, false, `${a} | ${b}`);
      assert.equal(withReal(a, b).match.ok, false, `7 Dec: ${a} | ${b}`);
    }
  });

  test('still count as shared words and for weight next to a real name', () => {
    const m = matchTitles(titleTokens('Acme names a new CEO'), titleTokens('Board fight over, Acme picks a new CEO'), FLAT);
    assert.deepEqual(m.shared, ['acme', 'ceo'], '"ceo" makes the second of the 2 shared words needed');
    assert.equal(m.ok, true);
    assert.equal(m.score, 2 / 3);
  });

  test('every word in the set comes from a real spelling, and none is a stop word', () => {
    const SPELLING = {
      sery: 'Series', preseed: 'Pre-Seed', presery: 'Pre-Series', pre: 'Pre-IPO', prea: 'Pre-A', preb: 'Pre-B',
      usd: 'USD', eur: 'EUR', gbp: 'GBP', jpy: 'JPY', cny: 'CNY', rmb: 'RMB', cad: 'CAD', aud: 'AUD', chf: 'CHF', inr: 'INR', krw: 'KRW', hkd: 'HKD', sgd: 'SGD', sek: 'SEK', nzd: 'NZD', rs: 'Rs',
      ceo: 'CEOs', cfo: 'CFO', cto: 'CTO', coo: 'COO', ipo: 'IPOs', spac: 'SPACs', vc: 'VC', vcs: 'VCs', b2b: 'B2B', b2bs: 'B2Bs', b2c: 'B2C', saa: 'SaaS', api: 'API', apis: 'APIs',
      sdk: 'SDKs', llm: 'LLMs', gpu: 'GPU', gpus: 'GPUs', cpu: 'CPU', cpus: 'CPUs', tpu: 'TPU', tpus: 'TPUs', npu: 'NPU', npus: 'NPUs', agi: 'AGI', agis: 'AGIs', genai: 'GenAI',
      ml: 'ML', rag: 'RAG', ar: 'AR', vr: 'VR', xr: 'XR', ev: 'EV', evs: 'EVs', iot: 'IoT', pdf: 'PDFs', web3: 'Web3', s1: 'S-1', s1s: 'S-1s', h1b: 'H-1B', h1bs: 'H-1Bs',
      'no.1': 'No.1', no1: 'No1', inc: 'Inc', corp: 'Corp.', ltd: 'Ltd', llc: 'LLC', plc: 'PLC', gmbh: 'GmbH',
      breaking: 'Breaking', opinion: 'Opinion', analysis: 'Analysis', analyse: 'Analyses', podcast: 'Podcasts', review: 'Review', interview: 'Interview',
      earning: 'Earnings', preview: 'Preview', chapter: 'Chapter',
      pro: 'Pro', ultra: 'Ultra', plus: 'Plus', mini: 'Mini', minis: 'Minis', lite: 'Lite', flash: 'Flash', fy: 'FY', cy: 'CY',
    };
    assert.deepEqual([...GENERIC_NAMES].sort(), Object.keys(SPELLING).sort(), 'every entry has a spelling, every spelling an entry');
    for (const [token, spelling] of Object.entries(SPELLING)) assert.ok(tokensIn(spelling).includes(token), `${spelling} gives ${token} (${tokensIn(spelling)})`);
  });

  test('names left out of the set: Max, Seed, Watch, Live; standards and a round\'s letter are nameless', () => {
    for (const w of ['max', 'seed', 'watch', 'live', 'openai', 'nvidia', 'tesla', 'llama', 'gpt6', 'texa', 'china']) assert.equal(nameless(w), false, `${w} is a name`);
    assert.deepEqual(tokensIn('ByteDance launches Seed Audio 1.5'), ['bytedance', 'launch', 'seed', 'audio', '1.5']);
    for (const w of ['hbm', 'hbm4', 'hbm3e', 'lpddr5x', 'ddr5', 'pcie6', 'usb4', 'dram', 'nand', 'ssd', 'pc', 'pcs']) assert.equal(nameless(w), true, w);
    assert.equal(nameless('b', ['b', 'sery']), true);
    assert.equal(nameless('b2', ['b2', 'sery']), true);
    assert.equal(nameless('b', ['b', 'acme']), false);
    for (const shared of [['raise', 'seed'], ['round', 'seed'], ['100m', 'seed'], ['1.5b', 'seed'], ['500k', 'seed'], ['funding', 'seed'], ['sery', 'seed']]) assert.equal(nameless('seed', shared), true, `seed with ${shared}`);
    assert.equal(nameless('seed', ['audio', 'seed']), false, 'ByteDance Seed');
    for (const measure of ['2nm', '192gb', '10km', '5g', '100mw']) assert.equal(nameless('seed', [measure, 'seed']), false, `a measure is not an amount: seed with ${measure}`);
  });

  test('two startups\' $100M seed rounds do not match on "Seed"', () => {
    for (const [a, b] of [
      ['Stealth startup from ex-DeepMind researchers raises $100M seed', 'Stealth Startup Periodic Labs Raises $100M Seed Round'],
      ['Robot maker Acme raises $5M Seed for warehouses', 'Robot maker Zenith raises $5M Seed for warehouses'],
    ]) {
      const { x, y, match } = flatPair(a, b, { names: new Set(['seed']) });
      assert.ok(match.shared.includes('seed') && (x.names.has('seed') || y.names.has('seed')), `${a}: "seed" is a name in a title`);
      assert.equal(match.ok, false, `${a} | ${b}`);
    }
  });

  test('"AI-" and a plain word is never a name; "AI-Media" in a sentence-case title still is', () => {
    const names = (title) => [...titleTokens(title).names];
    assert.deepEqual(names('Texas sues over AI-generated images'), []);
    assert.deepEqual(names('Lawmakers question AI-powered hiring tools'), []);
    assert.deepEqual(names('Texas Sues Over AI-Generated Images And Deepfakes'), []);
    assert.deepEqual(names('Captioning firm AI-Media wins BBC deal'), ['aimedia', 'bbc']);
    const { x, y, match } = flatPair('Lawmakers question AI-powered hiring tools', 'Unions question AI-powered hiring tools');
    assert.equal(strictOnWeight(shares(x, y, FLAT)), true);
    assert.equal(match.ok, false);
    assert.equal(withReal('AI-Media wins captioning deal', 'AI-Media Wins Captioning Deal With BBC').match.ok, true, 'AI-Media, a name in the sentence-case title, anchors');
  });

  test('nor a word that says what happened: one company\'s two "AI-powered" stories stay apart', () => {
    for (const [a, b] of [
      ['Meta brings AI-generated video ads to Instagram', 'EU opens probe into AI-generated deepfakes on Instagram, Meta says'],
      ['Microsoft adds AI-powered Recall to Windows in Europe', 'Microsoft fined in Europe over AI-powered hiring tool'],
      ['Amazon rolls out AI-powered shopping assistant in Canada', 'Amazon tests AI-powered returns kiosks in Canada'],
      ['Google launches AI-powered search mode in India', 'Google brings AI-powered flight deals to India'],
      ['Samsung Galaxy S26 gets AI-powered call screening', "Samsung's AI-powered fridge Galaxy tie-in lands"],
    ]) {
      const { x, y, match } = withReal(a, b);
      assert.ok(match.shared.some((t) => x.described.has(t) || y.described.has(t)), `${a}: an AI- word is shared`);
      assert.equal(match.ok, false, `${a} | ${b}`);
    }
    const nsa = withReal('NSA weighing restrictions on AI-powered cryptography work', 'NSA Said to Consider Restrictions on AI-Powered Cryptography Work');
    assert.equal(nsa.match.ok, true, 'the same NSA story, worded twice, still matches');
  });
});

describe('more spellings of amounts, periods, decades and units', () => {
  test('amounts: mn, trn, a country or code glued to "$", a code glued to an amount, a code after it', () => {
    for (const [text, words] of [
      ['$100mn', ['100M']], ['$1trn', ['1T']], ['$2bln', ['2B']], ['U.S.$5M', ['5M']], ['USD$5M', ['5M']], ['CAD$5M', ['5M']], ['US$ 5M', ['5M']],
      ['USD100M', ['100M']], ['EUR50', ['50']], ['RMB1.5B', ['1.5B']], ['USD2 billion', ['2B']], ['USD 100M', ['USD', '100M']], ['$100 million USD', ['100M', 'USD']],
    ]) assert.deepEqual(rawWords(text), words, text);
  });

  test('a code glued to any amount goes; only "USD1" on its own (a stablecoin) stays a word', () => {
    for (const [text, words] of [
      ['EUR5', ['5']], ['CHF1', ['1']], ['USD5', ['5']], ['USD1.5 per share', ['1.5', 'per', 'share']], ['USD1,000 fee', ['1', '000', 'fee']], ['USD1 million', ['1M']], ['USD1bn', ['1B']],
      ['USD1 stablecoin grows', ['USD1', 'stablecoin', 'grows']], ['USD1, a stablecoin', ['USD1', 'a', 'stablecoin']],
    ]) assert.deepEqual(rawWords(text), words, text);
  });

  test('a country before "$" with a space stays a word, so the region is still the US', () => {
    assert.deepEqual(rawWords('Acme raises US $5M'), ['Acme', 'raises', 'USA', '5M']);
    assert.deepEqual(rawWords('Acme raises U.S. $5 million'), ['Acme', 'raises', 'USA', '5M']);
    for (const title of ['Acme raises US $5M to build robots', 'Acme raises U.S. $5 million to build robots']) {
      assert.equal(regionOf([item({ title })]), 'us', title);
    }
  });

  test('glued to "$", the country is a currency, not a mention: "US$500,000" and "US$ 2 million" do not make a story US', () => {
    for (const title of ['Acme raises US$500,000 from angels', 'Acme raises US$ 2 million from angels']) {
      assert.equal(regionOf([item({ title })]), 'global', title);
    }
  });

  test('periods: Q3\'26, 3Q26, 1H26, H1\'26, Q3-2026, FY2025-26, FY2026-27, CY2026, CY26, 1HFY26; decades: 2030s', () => {
    for (const [text, tokens] of [
      ["Q3'26", ['q3', '26']], ['Q3’26', ['q3', '26']], ['3Q26', ['3q26']], ['1H26', ['1h26']], ["H1'26", ['h1', '26']], ['Q3-2026', ['q3', '2026']],
      ['FY2025-26', ['fy202526']], ['FY2026-27', ['fy202627']], ['CY2026', ['cy2026']], ['CY26', ['cy26']], ['1HFY26', ['1hfy26']], ['2030s', ['2030s']],
    ]) {
      assert.deepEqual(tokensIn(text), tokens, text);
      for (const t of tokens) assert.equal(isPlainNumber(t), true, t);
    }
  });

  test('units: ms, ns, Hz to GHz, W, V and kV, km, kg, mAh, bps, bp, pc, and mm, cm, h, fps', () => {
    for (const t of ['100ms', '5ns', '120hz', '5khz', '900mhz', '3ghz', '500w', '800v', '11kv', '50km', '20kg', '5000mah', '10gbps', '25bp', '25bps', '5pc', '35mm', '2cm', '24h', '120fps']) {
      assert.equal(isPlainNumber(t), true, t);
    }
  });

  test('Quest 3S and letter-first tokens stay names', () => {
    for (const t of ['3s', 'v4', 'mi300', 'h20']) assert.equal(isPlainNumber(t), false, t);
    assert.deepEqual(tokensIn('Meta Quest 3S'), ['meta', 'quest', '3s']);
  });

  test('two stories sharing only an amount or a period in these spellings do not match', () => {
    for (const [a, b] of [
      ['Robot maker Acme raises U.S.$100M', 'Robot maker Zenith raises U.S.$100M'],
      ['Robot maker Acme raises USD100M', 'Robot maker Zenith raises USD100M'],
      ['Robot maker Acme raises $100mn', 'Robot maker Zenith raises $100mn'],
      ["Chip maker Acme beats estimates in Q3'26", "Chip maker Zenith beats estimates in Q3'26"],
      ['Chip maker Acme beats estimates in 1HFY26', 'Chip maker Zenith beats estimates in 1HFY26'],
      ['Chip maker Acme raises FY2025-26 revenue guidance', 'Chip maker Zenith raises FY2025-26 revenue guidance'],
      ['Analysts say Acme spending will hit $500B in CY2026', 'Analysts say Zenith spending will hit $500B in CY2026'],
      ['Energy firm Acme bets on 2030s fusion power', 'Energy firm Zenith bets on 2030s fusion power'],
      ['Phone maker Acme ships 120Hz 5000mAh phones', 'Phone maker Zenith ships 120Hz 5000mAh phones'],
    ]) {
      const { x, y, match } = flatPair(a, b);
      assert.ok(x.names.has('acme') && y.names.has('zenith'), `${a}: the names differ`);
      assert.equal(strictOnWeight(shares(x, y, FLAT)), true, `on weight: ${a} | ${b}`);
      assert.equal(match.ok, false, `${a} | ${b}`);
    }
  });
});
