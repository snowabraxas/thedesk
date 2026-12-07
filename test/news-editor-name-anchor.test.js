// N9 fix: two headlines are one story only when they share a name. A number that names nothing (an
// amount like "$100M", a measure like "100MW" or "18-year", a period like "Q3") is not a name, in
// either match tier, nor is a generic word written like one ("Series", "USD", "CEO", "Pro"). Both
// titles' lead word can stand for the name ("Lovable raises…", "Lovable hits…") when it doesn't look
// generic. On 7 Dec 2026 TechCrunch's "Vibe-coding startup Anything shuts down … $100M
// valuation" and Tech.eu's "Polish AI startup Viktor raises $100M at $2BN valuation" grouped through
// the loose tier, anchored only by "100m".
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  GENERIC_NAMES, LOOSE_MIN_SHARED_TOKENS, LOOSE_MIN_SHARE_OF_LARGER, LOOSE_MIN_SHARE_OF_SMALLER, MIN_SHARE_OF_LARGER, MIN_SHARE_OF_SMALLER,
  groupEntries, isPlainNumber, matchTitles, nameless, pickStories, prepare, properNouns, rawWords, titleTokens, tokensOf, wordCases,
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

// The real morning of 7 Dec 2026: the headlines the run grouped (titles, labels, outlets, tiers).
const REAL = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'test', 'fixtures', 'news-code', 'headlines-2026-12-07.json'), 'utf8')).items
  .map((h, i) => ({ ...item({ title: h.title, label: h.label, outlet: h.outlet, tier: h.tier }), url: `https://real.example/${i}` }));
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

// ---- Round 3 -----------------------------------------------------------------------------

describe('a short title inside a long one: a shared bare number waives the larger title\'s share', () => {
  const FLAT = { weight: () => 1 };
  const LONG = 'to developers, schools and hospitals across Ohio, Texas and Ontario with a new reasoning mode';

  test('"Introducing Llama 5" and "Introducing Sora 3" on the lab\'s blog join a long headline about the launch', () => {
    for (const [short, label, long] of [
      ['Introducing Llama 5', 'Meta', `Meta releases Llama 5 ${LONG}`],
      ['Introducing Sora 3', 'OpenAI', `OpenAI rolls out Sora 3 ${LONG}`],
    ]) {
      const [x, y] = [titleTokens(short, { extra: label }), titleTokens(long)];
      const m = matchTitles(x, y, FLAT);
      assert.equal(m.ok, true, `${short} | ${long}`);
      assert.ok(shares(x, y, FLAT).ofLarger < MIN_SHARE_OF_LARGER, 'on the larger title\'s share alone it would fail');
    }
  });

  test('an amount with a magnitude, a measure, a period or a year does not waive it', () => {
    const names = new Set(['acme', 'rapidus']);
    const longer = `${LONG}, a cheaper plan for small teams and a faster chip next spring`;
    for (const [short, long] of [
      ['Acme raises $50M', `Acme raises $50M ${longer}`],
      ['Rapidus starts 2nm output', `Rapidus starts 2nm output ${longer}`],
      ['Acme beats Q3 estimates', `Acme beats Q3 estimates ${longer}`],
      ['Acme roadmap 2027', `Acme shares its roadmap for 2027 ${longer}`],
    ]) {
      const m = matchTitles(titleTokens(short, { names }), titleTokens(long, { names }), FLAT);
      assert.equal(m.shared.length, titleTokens(short, { names }).tokens.size, `${short}: wholly inside`);
      assert.equal(m.ok, false, `${short} | ${long}`);
    }
  });
});

describe('the lead word', () => {
  test('both titles starting with the same unknown company match, though neither writes it mid-sentence', () => {
    const { x, y, match } = withReal('Lovable raises $330M at a $6.6B valuation', 'Lovable hits $6.6 billion valuation as vibe-coding frenzy continues');
    assert.equal(x.lead, 'lovable');
    assert.equal(y.lead, 'lovable');
    assert.equal(match.ok, true);
    assert.deepEqual(match.shared.filter((t) => (x.names.has(t) || y.names.has(t)) && !nameless(t, match.shared)), [], 'no other shared name');
    assert.equal(x.names.has('lovable') || y.names.has('lovable'), false, 'the lead word is not added to the names');
  });

  test('a digit-led name leads ("7-Eleven", "23andMe", "01.AI"); a plain number does not ("3M", "1X", "11x")', () => {
    const lead = (title) => titleTokens(title, { lowercase: new Set() }).lead;
    assert.equal(lead('7-Eleven deploys AI cameras in 2,000 Japanese stores'), '7eleven');
    assert.equal(lead('23andMe files for bankruptcy'), '23andme');
    assert.equal(lead('01.AI cuts its pretraining team'), '01ai');
    for (const title of ['3M bets on AI factories', '1X opens preorders for its home robot', '11x raises $50M', '2,000 jobs cut at Acme']) assert.equal(lead(title), '', title);
    const { match } = withReal('7-Eleven deploys AI cameras in 2,000 Japanese stores to fight theft', '7-Eleven Japan rolls out AI checkout cameras across 2,000 stores');
    assert.equal(match.ok, true);
  });

  test('after a one-word label and a colon, the next word leads; generic words, stop words, compounds and shouting never do', () => {
    const lead = (title) => titleTokens(title, { lowercase: new Set() }).lead;
    assert.equal(lead('Exclusive: Eve raises $103M to help plaintiff lawyers'), 'eve');
    assert.equal(lead('Report: OpenAI weighs an ad tier'), 'openai');
    assert.equal(lead('Watch: Acme shows its robot'), 'acme');
    for (const title of [
      'Opinion: Why agents fail', 'Exclusive: The startup nobody saw coming', 'Exclusive Acme raises $5M', 'Why agents keep failing', 'How agents learn',
      'The agent era', 'CEO of Acme quits', 'Series B rounds are back', 'Pro tips for agents', 'Vibe-coding startup Anything shuts down', 'ACME RAISES $5M',
    ]) assert.equal(lead(title), '', title);
    assert.equal(titleTokens('Lovable raises $330M').lead, '', 'no lead without the day\'s lowercase words');
  });

  test('a word the day writes lowercase mid-sentence is not a lead ("Startup", "Switch")', () => {
    const titles = ['Switch 2 sales top 20 million in record time', 'Switch 2 passes 20 million units as Nintendo raises forecast'];
    const lead = (corpus) => prepare(titles.map((title) => item({ title })), { corpus: corpus.map((title) => item({ title })) }).entries.map((e) => e.lead);
    assert.deepEqual(lead(titles), ['switch', 'switch']);
    assert.deepEqual(lead([...titles, 'Grid operators get a kill-switch for runaway data centers']), ['', '']);
    const cases = wordCases(['Grid operators get a kill-switch for runaway data centers', 'The startup Acme hires Jane Doe']);
    assert.equal(cases.lows.get('switch'), 1);
    assert.equal(cases.lows.get('startup'), 1);
    assert.equal(cases.caps.get('acme'), 1);
    assert.deepEqual([...properNouns(['The startup Acme hires Jane Doe'])].sort(), ['acme', 'doe', 'jane']);
  });

  test('"Startup X" and "Startup Y", "Exclusive: X" and "Exclusive: Y", "Why…" and "How…" headlines do not match', () => {
    for (const [a, b] of [
      ['Startup Acme raises $100M for AI agents', 'Startup Zenith raises $100M for AI agents'],
      ['Exclusive: Acme raises $100M for AI agents', 'Exclusive: Zenith raises $100M for AI agents'],
      ['Why agents keep failing at simple coding tasks', 'Why agents keep failing at simple math tasks'],
      ['How agents learn to use a computer', 'How agents learn to use a phone'],
    ]) {
      const { match } = withReal(a, b);
      assert.equal(match.ok, false, `${a} | ${b}`);
      // Nor when the day never writes "startup" lowercase: then each title's own name keeps the lead apart.
      const alone = prepare([item({ title: a }), item({ title: b })]);
      assert.equal(matchTitles(alone.entries[0], alone.entries[1], alone.idf).ok, false, `alone: ${a} | ${b}`);
    }
  });

  test('a shared lead with a different name in each title is not the name ("Polish startup Nomagic…", "Polish startup Vocalio…")', () => {
    const { x, y, match } = withReal('Polish startup Nomagic raises $44M for warehouse robots', 'Polish startup Vocalio raises $44M to take on ElevenLabs');
    assert.deepEqual([x.lead, y.lead], ['polish', 'polish']);
    assert.equal(match.ok, false);
    // While a lead with nothing else named on one side still counts.
    const one = withReal('Polish startup Nomagic raises $44M for warehouse robots', 'Polish startup raises $44M for warehouse robots');
    assert.equal(one.match.ok, true);
  });
});

describe('generic words written like names', () => {
  const FLAT = { weight: () => 1 };
  const flat = (a, b) => {
    const [x, y] = [titleTokens(a), titleTokens(b)];
    return { x, y, match: matchTitles(x, y, FLAT) };
  };

  test('never anchor a match: funding stages, currency codes, acronyms, labels, product tiers, FY', () => {
    for (const [a, b, word] of [
      ['Acme raises $20M Series B for robots', 'Zenith raises $20M Series B for robots', 'sery'],
      ['Acme raises USD 20M for robots', 'Zenith raises USD 20M for robots', 'usd'],
      ['Acme names Jane Doe CEO after board fight', 'Zenith names John Roe CEO after board fight', 'ceo'],
      ['Acme files S-1 for IPO', 'Zenith files S-1 for IPO', 'ipo'],
      ['Acme rents GPUs to startups', 'Zenith rents GPUs to startups', 'gpus'],
      ['Acme sells SaaS tools to banks', 'Zenith sells SaaS tools to banks', 'saa'],
      ['Acme Pro launches with a new chip', 'Zenith Pro launches with a new chip', 'pro'],
      ['Google cuts Gemini 2.5 Flash prices by half', 'ByteDance cuts Doubao 2.5 Flash prices by half', 'flash'],
      ['Acme beats estimates for FY 2026', 'Zenith beats estimates for FY 2026', 'fy'],
    ]) {
      const { x, y, match } = flat(a, b);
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

  test('the set and nameless(): generic words, standards, and a round\'s letter only next to "Series"', () => {
    for (const w of ['sery', 'seed', 'usd', 'rmb', 'ceo', 'ipo', 'saas', 'saa', 'gpu', 'gpus', 'api', 'apis', 'inc', 'exclusive', 'report', 'pro', 'max', 'flash', 'fy', 'cy']) {
      assert.ok(GENERIC_NAMES.has(w), w);
      assert.equal(nameless(w), true, w);
    }
    for (const w of ['openai', 'nvidia', 'tesla', 'llama', 'gpt6', 'texa', 'china']) assert.equal(nameless(w), false, `${w} is a name`);
    for (const w of ['hbm4', 'hbm3e', 'lpddr5x', 'ddr5', 'pcie6', 'usb4']) assert.equal(nameless(w), true, w);
    assert.equal(nameless('b', ['b', 'sery']), true);
    assert.equal(nameless('b2', ['b2', 'sery']), true);
    assert.equal(nameless('b', ['b', 'acme']), false);
  });
});

describe('more spellings of amounts, periods, decades and units', () => {
  test('amounts: mn, trn, U.S.$, US $, USD$, CAD$, a code glued on, a code after', () => {
    for (const [text, words] of [
      ['$100mn', ['100M']], ['$1trn', ['1T']], ['$2bln', ['2B']], ['U.S.$5M', ['5M']], ['US $5M', ['5M']], ['USD$5M', ['5M']], ['CAD$5M', ['5M']],
      ['USD100M', ['100M']], ['USD 100M', ['USD', '100M']], ['$100 million USD', ['100M', 'USD']],
    ]) assert.deepEqual(rawWords(text), words, text);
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
    const FLAT = { weight: () => 1 };
    for (const [a, b] of [
      ['Robot maker Acme raises US $100M', 'Robot maker Zenith raises US $100M'],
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
      const [x, y] = [titleTokens(a), titleTokens(b)];
      assert.ok(x.names.has('acme') && y.names.has('zenith'), `${a}: the names differ`);
      assert.equal(strictOnWeight(shares(x, y, FLAT)), true, `on weight: ${a} | ${b}`);
      assert.equal(matchTitles(x, y, FLAT).ok, false, `${a} | ${b}`);
    }
  });
});

describe('a bare number and a capitalised word after a hyphen is a name', () => {
  test('"7-Eleven", "3-Body" and "1-Click" stay one token; "274M-account", "2027-end", "7-eleven" and "2.5-Preview" split', () => {
    assert.deepEqual(tokensIn('7-Eleven Japan'), ['7eleven', 'japan']);
    assert.deepEqual(tokensIn('The 3-Body Problem'), ['3body', 'problem']);
    assert.deepEqual(tokensIn('1-Click checkout'), ['1click', 'checkout']);
    assert.deepEqual(tokensIn('a 274M-account breach'), ['274m', 'account', 'breach']);
    assert.deepEqual(tokensIn('through 2027-end'), ['2027', 'end']);
    assert.deepEqual(tokensIn('7-eleven'), ['7', 'eleven']);
    assert.deepEqual(tokensIn('WorldScape 2.5-Preview'), ['worldscape', '2.5', 'preview'], 'a decimal is a version, not part of a name');
    assert.deepEqual(tokensIn('an 18-Year lease'), ['18year', 'lease'], 'a unit stays a measure, capitalised or not');
    assert.equal(isPlainNumber('7eleven'), false);
  });
});
