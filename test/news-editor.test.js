// N9: the News editor (agents/news/editor.js): pure functions, from the collector's items to an edition.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  FRESHNESS_HOURS, LOOSE_ALL_NAMES_MIN_SHARED, LOOSE_MIN_SHARED_TOKENS, LOOSE_MIN_SHARE_OF_LARGER, LOOSE_MIN_SHARE_OF_SMALLER, MIN_SHARE_OF_LARGER, MIN_SHARE_OF_SMALLER, MIN_SHARED_TOKENS, MOSTLY_FREE_EXCERPT_CHARS, buildIdf, edit, editionLinks, freshness,
  groupEntries, headlineOf, isTitleCase, kindOf, matchTitles, noteFor, outletWeight, pickStories, prepare, prepareGroups, properNouns, rawWords,
  regionOf, scoreItems, showability, storyId, storyOf, titleTokens, tokenOf, tokensOf,
} from '../agents/news/editor.js';
import { REPO_ROOT } from '../server/config.js';
import { validateNews } from '../server/news-schema.js';
import { NOW, TODAY, msAgo } from './helpers/news-code.js';

const NOW_MS = NOW.getTime();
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

// Today's other headlines: enough of them that the weights look like a real morning's.
const BACKGROUND = [
  'Nvidia stock falls after earnings miss', 'Nvidia partners with Foxconn on robotics', 'China bans Nvidia H20 sales', 'China launches new AI chip push',
  'OpenAI hires former Apple designer', 'Anthropic raises $10 billion at $350 billion valuation', 'Google launches Gemini 4 Flash', 'Meta cuts AI jobs',
  'Microsoft signs nuclear power deal for data centers', 'Amazon unveils Trainium 4 chip', 'AI model beats doctors on diagnosis benchmark',
  'EU delays AI Act enforcement', 'DeepSeek releases V4.1 Flash', 'Huawei Ascend 950 ships overseas', 'Tesla Optimus robot demo', 'xAI raises $20 billion',
  'Researchers find chatbots flatter users', 'Startup raises $27 million for AI agents', 'Data center power demand surges in Texas',
  'New York passes AI safety bill', 'Intel names new CEO', 'AMD launches MI500 accelerator', 'Qualcomm buys AI chip startup', 'Samsung HBM4 supply deal with Nvidia',
].map((title) => item({ title }));

// The real morning of 1 Dec 2026: the showable headlines the collector kept (titles, labels, outlets, tiers).
const REAL = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'test', 'fixtures', 'news-code', 'headlines-2026-12-01.json'), 'utf8')).items
  .map((h, i) => ({ ...item({ title: h.title, label: h.label, outlet: h.outlet, tier: h.tier }), url: `https://real.example/${i}` }));
const REAL_PREPARED = prepare(REAL);
/** Whether two of the real morning's headlines match, with that morning's weights. */
function realMatch(a, b) {
  const find = (start) => REAL_PREPARED.entries.find((e) => e.item.title.startsWith(start)) ?? assert.fail(`no real headline starts ${JSON.stringify(start)}`);
  return matchTitles(find(a), find(b), REAL_PREPARED.idf);
}

/** Whether two headlines match against the background (b from another outlet). */
function matches(a, b, { tierA = 'B', labelA = '' } = {}) {
  const x = item({ title: a, tier: tierA, label: labelA || 'Outlet A' });
  const y = item({ title: b });
  const { entries, idf } = prepare([...BACKGROUND, x, y]);
  return matchTitles(entries.at(-2), entries.at(-1), idf);
}

describe('showability', () => {
  test('story and corroborate roles, free or mostly-free with a long excerpt; never metered, paywalled or unknown; archive roles never', () => {
    const long = 'x '.repeat(MOSTLY_FREE_EXCERPT_CHARS);
    assert.equal(showability(item({ role: 'story', free: 'free' })), 'yes');
    assert.equal(showability(item({ role: 'corroborate', free: 'free' })), 'yes');
    assert.equal(showability(item({ free: 'mostly-free', excerpt: long })), 'yes');
    assert.equal(showability(item({ free: 'mostly-free', excerpt: 'x'.repeat(MOSTLY_FREE_EXCERPT_CHARS - 1) })), 'page', 'needs the page check');
    assert.equal(showability(item({ free: 'mostly-free', excerpt: 'x'.repeat(MOSTLY_FREE_EXCERPT_CHARS) })), 'yes', '500 characters is enough');
    for (const free of ['metered', 'paywalled', 'unknown']) assert.equal(showability(item({ free, excerpt: long })), 'no', free);
    for (const role of ['signal', 'deals', 'baseline']) assert.equal(showability(item({ role })), 'no', role);
    for (const title of ['All The Best Cyber Monday VR Deals & Bundles', 'The best Black Friday deals Ars could find, updated for Cyber Monday', 'Quest 3S is 25% off today', 'Get $100 off the new headset', 'Best Prime Day laptop deals']) {
      assert.equal(showability(item({ title })), 'no', `a shopping post: ${title}`);
    }
    for (const title of ['Our holiday gift guide for AI nerds', 'Five gadgets worth gifting this year', 'Use this promo code for 20% off', 'Black Friday sale: Kindle for less', 'Cyber Monday deal: AirPods Pro for $169']) {
      assert.equal(showability(item({ title })), 'no', `a shopping post: ${title}`);
    }
    for (const title of [
      'Microsoft signs nuclear power deal for data centers',
      'Apple strikes deals with news publishers to make Siri AI more useful',
      'Qualcomm closes the best quarter in its history',
      // The reviewer's false positives: compute deals, a share price, AI traffic around Black Friday.
      'CoreWeave signs compute deals for Nvidia GPUs with Meta',
      'Nscale lands compute deals for 100,000 GPUs',
      'Nvidia stock trades 12% off record high',
      'AI chatbots drove record traffic around Black Friday',
      'Black Friday online sales hit a record as shoppers lean on AI assistants',
      'Adobe: AI traffic to retail sites jumped 800% over Cyber Monday',
    ]) {
      assert.equal(showability(item({ title })), 'yes', `business news: ${title}`);
    }
  });

  test('sponsored posts are never shown: CNBC\'s sponsored flag, or a title starting "Sponsored:"', () => {
    assert.equal(showability(item({ sponsored: true })), 'no');
    assert.equal(showability(item({ title: 'Sponsored: How Acme scales inference' })), 'no');
    assert.equal(showability(item({ title: '  sponsored : a partner post' })), 'no');
    assert.equal(showability(item({ title: 'Who sponsored the AI safety bill?' })), 'yes');
  });

  test('a count-only source only counts: "count", whatever its free status, but never when it is a deal post or sponsored', () => {
    assert.equal(showability(item({ countOnly: true, role: 'corroborate' })), 'count');
    assert.equal(showability(item({ countOnly: true, free: 'metered' })), 'count');
    assert.equal(showability(item({ countOnly: true, role: 'signal' })), 'no');
    assert.equal(showability(item({ countOnly: true, sponsored: true })), 'no');
    assert.equal(showability(null), 'no');
  });
});

describe('words and names', () => {
  test('headline words: possessives off, U.S. is USA, money written short, hyphens joined only around numbers', () => {
    assert.deepEqual(rawWords("OpenAI's GPT-6 beats the U.S. benchmark, raising $27 million!"), ["OpenAI's", 'GPT-6', 'beats', 'the', 'USA', 'benchmark', 'raising', '27M']);
    assert.deepEqual(tokensOf('GPT-6'), ['gpt6']);
    assert.deepEqual(tokensOf('India-first'), ['india']);
    assert.deepEqual(tokensOf('open-weight'), ['open', 'weight']);
    assert.deepEqual(tokensOf('K3.1'), ['k3.1']);
    assert.equal(tokenOf("OpenAI's"), 'openai');
    assert.equal(tokenOf('chips'), 'chip');
    assert.equal(tokenOf('companies'), 'company');
    assert.equal(tokenOf('launches'), 'launch');
    assert.equal(tokenOf('Texas'), 'texa');
    for (const stop of ['the', 'AI', 'new', 'says', 'Introducing', 'us', 'A.I']) assert.equal(tokenOf(stop), '', stop);
  });

  test('Title Case is told from sentence case', () => {
    assert.equal(isTitleCase(rawWords('Nvidia Unveils New Rack For AI Factories')), true);
    assert.equal(isTitleCase(rawWords('Nvidia unveils Kyber Galaxy rack for AI factories')), false);
  });

  test('names: numbers (not years), inner capitals, all capitals, and mid-sentence capitals in a sentence-case headline', () => {
    const { tokens, names } = titleTokens('Nvidia unveils Kyber Galaxy rack in 2026 with TSMC and OpenAI');
    assert.deepEqual([...tokens].sort(), ['2026', 'galaxy', 'kyber', 'nvidia', 'openai', 'rack', 'tsmc', 'unveil']);
    assert.deepEqual([...names].sort(), ['galaxy', 'kyber', 'openai', 'tsmc'], 'the first word and the year say nothing alone');
    // In Title Case only a known name counts.
    const titled = titleTokens('Nvidia Unveils Kyber Galaxy Rack', { names: new Set(['nvidia']) });
    assert.deepEqual([...titled.names].sort(), ['nvidia']);
    // A company's own post gets its label as plain tokens, never as names.
    const lab = titleTokens('Introducing GPT-6', { extra: 'OpenAI' });
    assert.deepEqual([...lab.tokens].sort(), ['gpt6', 'openai']);
    assert.deepEqual([...lab.names], ['gpt6']);
  });

  test('proper nouns come from how running prose writes a word', () => {
    const names = properNouns([
      'The deal gives Moonshot a valuation of $9 billion, the people said.',
      'Analysts said Moonshot is now the best funded lab. A chip shortage looms.',
      'Every Word Here Is Capitalised So Nothing Counts',
    ]);
    assert.ok(names.has('moonshot'));
    assert.equal(names.has('chip'), false);
    assert.equal(names.has('capitalised'), false);
  });

  test('IDF: rarer tokens weigh more', () => {
    const idf = buildIdf([new Set(['nvidia', 'chip']), new Set(['nvidia']), new Set(['kyber'])]);
    assert.equal(idf.size, 3);
    assert.ok(idf.weight('kyber') > idf.weight('nvidia'));
    assert.equal(idf.weight('kyber'), Math.log(4 / 1.5));
    assert.equal(idf.weight('absent'), Math.log(4 / 0.5));
  });
});

describe('matching headlines', () => {
  test('the thresholds are named constants', () => {
    assert.equal(MIN_SHARED_TOKENS, 2);
    assert.equal(MIN_SHARE_OF_SMALLER, 0.5);
    assert.equal(MIN_SHARE_OF_LARGER, 0.35);
    assert.equal(LOOSE_MIN_SHARED_TOKENS, 3);
    assert.equal(LOOSE_MIN_SHARE_OF_SMALLER, 0.33);
    assert.equal(LOOSE_MIN_SHARE_OF_LARGER, 0.25);
    assert.equal(LOOSE_ALL_NAMES_MIN_SHARED, 4);
  });

  test('the looser tier needs a shared word that says what happened, or 4 shared words: names alone are not enough', () => {
    assert.equal(matches('Google DeepMind releases Gemini 4 Neon', 'Google DeepMind uses Gemini to crack quantum algorithm').ok, false);
  });

  test('the same story in different words matches', () => {
    for (const [a, b] of [
      ['OpenAI launches GPT-6, its most capable model yet', "GPT-6 is here: OpenAI's new model beats rivals on reasoning"],
      ['Nvidia unveils Kyber Galaxy rack for AI factories', 'Nvidia Kyber Galaxy: the 600kW rack explained'],
      ['Moonshot releases Kimi K3.1 Pro open-weight model', 'Kimi K3.1 Pro from Moonshot AI tops open model leaderboards'],
      ["China's new export rules may block US access to robotics hardware", 'China restricts exports of robotics hardware in response to US chip curbs'],
      ['Meta removes Worlds from Horizon mobile app', 'Meta is pulling Horizon Worlds from its mobile app'],
      ['Huawei says Ascend 950 chips now ship overseas', 'Huawei Ascend 950 AI chip goes global'],
      ['Texas lifts its data center construction freeze', 'Texas ends freeze on new data center hookups'],
    ]) {
      assert.equal(matches(a, b).ok, true, `${a} | ${b}`);
    }
  });

  test("a lab's terse post matches the coverage: its label counts, and a short title inside a long one sharing a number is enough", () => {
    assert.equal(matches('Introducing GPT-6', "OpenAI's GPT-6 model launches with a new reasoning mode", { tierA: 'A', labelA: 'OpenAI' }).ok, true);
    assert.equal(matches('Introducing GPT-6', 'GPT-6 is here', { tierA: 'B' }).ok, false, 'one shared word is never enough');
  });

  test('two different Nvidia stories do NOT match', () => {
    for (const [a, b] of [
      ['Nvidia unveils Kyber Galaxy rack for AI factories', 'Nvidia faces new China export probe over H20 chips'],
      ['Nvidia to invest $5 billion in Intel', 'Nvidia earnings beat estimates on data center demand'],
      // Real headlines from 1 Dec 2026.
      ['America’s Industrial Expansion Accelerates With NVIDIA and Partners, Supporting Chip Production, Jobs and Local Suppliers', 'Nvidia partners with big chip co. Cerebras to boost agentic AI inference'],
      ['Nvidia tightens chip controls with new hires and tracking requirements', 'Three questions facing Nvidia\'s Jensen Huang as he appears before Congress'],
    ]) {
      assert.equal(matches(a, b).ok, false, `${a} | ${b}`);
    }
  });

  test('real headlines of 1 Dec 2026: the same story worded differently matches (mostly through the looser tier)', () => {
    for (const [a, b] of [
      ['Nvidia pressured to release Trump transcript', "Three questions facing Nvidia's Jensen Huang"],
      ['Nvidia strengthens AI chip export controls as Jensen Huang', "Three questions facing Nvidia's Jensen Huang"],
      ['Anthropic pauses frontier model releases', 'Anthropic delays its next AI model'],
      ['China introduces export controls on certain robots', 'China restricts exports of humanoid robots'],
      ['Nvidia tightens chip controls with new hires', 'Nvidia cracks down on Chinese chip smuggling'],
      ['Next-gen CPU startup Nuvacore', 'AI chip startup Nuvacore raises'],
      ['Canada warns some public websites', 'Canada may take some public services offline'],
      ['Tencent launches Chatterfly', 'Tencent Officially Launches Chatterfly'],
      ['Huawei Cloud brings Ascend 950', 'Huawei Cloud Starts Overseas Commercial Service'],
      ['Anthropic says it has found theoretical weaknesses', 'OpenAI warns an AI encryption breakthrough'],
    ]) {
      assert.equal(realMatch(a, b).ok, true, `${a} | ${b}`);
    }
  });

  test('real headlines of 1 Dec 2026: shared names alone (Anthropic, OpenAI, Claude, Nvidia, Canada) are not the same story', () => {
    for (const [a, b] of [
      ['Anthropic releases quantum code-breaking algorithm', 'BREAKING: Employees at OpenAI and Anthropic'],
      ['Anthropic reportedly used Claude to find', 'Anthropic says Claude can get stuck'],
      ['Anthropic found 18,000 security holes', 'Anthropic says it has found theoretical weaknesses'],
      ['Anthropic pauses frontier model releases', 'Anthropic climbs above $100'],
      ['Anthropic delays its next AI model', 'Anthropic climbs above $100'],
      ['Government of Canada to make announcement on AI compute', 'Canada may take some public services offline'],
      ['OpenAI echoes Anthropic', 'BREAKING: Employees at OpenAI and Anthropic'],
      ['America’s Industrial Expansion Accelerates With NVIDIA', 'Nvidia partners with big chip co. Cerebras'],
      ['Nvidia tightens chip controls with new hires', "Three questions facing Nvidia's Jensen Huang"],
      ['Commission proposes Quantum Act', 'Who will fund Canada'],
    ]) {
      assert.equal(realMatch(a, b).ok, false, `${a} | ${b}`);
    }
  });

  test('the whole real morning groups into the stories a person would make, and no wrong ones', () => {
    const groups = groupEntries(REAL_PREPARED.entries, REAL_PREPARED.idf)
      .filter((g) => g.members.length > 1)
      .map((g) => g.members.map((m) => m.entry.item.title.split(' ').slice(0, 4).join(' ')).sort());
    const expected = [
      ['Tencent launches Chatterfly voice', 'Tencent Officially Launches Chatterfly'],
      ['China introduces export controls', 'China restricts exports of'],
      ['Huawei Cloud brings Ascend', 'Huawei Cloud Starts Overseas'],
      ['ByteDance Releases Seed Audio', 'ByteDance launches Seed Audio'],
      ['Nvidia pressured to release', 'Nvidia strengthens AI chip', 'Three questions facing Nvidia\'s'],
      ['Anthropic says it has', 'OpenAI warns an AI'],
      ['Canada may take some', 'Canada warns some public'],
      ['Nvidia cracks down on', 'Nvidia tightens chip controls'],
      ['For their next big', 'Next-gen CPU startup Nuvacore'],
      ['Anthropic delays its next', 'Anthropic pauses frontier model'],
    ].map((g) => g.sort());
    assert.deepEqual(groups.sort(), expected.sort());
  });

  test('two different OpenAI posts do NOT match, even with the label on both', () => {
    for (const [a, b] of [
      ['Introducing ChatGPT Health', 'ChatGPT agent mode is now available to all Plus users'],
      ['Our approach to age prediction in ChatGPT', 'OpenAI signs a compute deal with Oracle in Texas'],
      ['Introducing GPT-6 mini for developers', 'Scaling our safety team for GPT-6'],
    ]) {
      assert.equal(matches(a, b, { tierA: 'A', labelA: 'OpenAI' }).ok, false, `${a} | ${b}`);
    }
    // And other near misses: the same company and product line, different news.
    assert.equal(matches('Google DeepMind releases Gemini 4 Neon', 'Google DeepMind uses Gemini to crack quantum algorithm').ok, false);
    assert.equal(matches('Microsoft signs $10 billion cloud deal with OpenAI', 'Microsoft Copilot gets new memory features').ok, false);
  });

  test('shared words must include a name or a number from a title', () => {
    assert.equal(matches('data center power demand surges', 'power demand from data center growth surges').ok, false);
  });
});

describe('grouping', () => {
  const entriesOf = (items) => prepare([...BACKGROUND, ...items]);
  const groupsOf = (items) => {
    const { entries, idf } = entriesOf(items);
    return groupEntries(entries, idf).filter((g) => g.members.some((m) => items.includes(m.entry.item)));
  };
  const titlesOf = (g) => g.members.map((m) => m.entry.item.title);

  test('seed-based: an item joins only a group whose first item it matches, so chains never form', () => {
    // a ~ b and b ~ c, but a !~ c: c must not join a's group through b.
    const a = item({ title: 'Nvidia unveils Kyber Galaxy rack for AI factories', time: msAgo(10) });
    const b = item({ title: 'Microsoft Azure becomes first cloud with Nvidia Kyber Galaxy racks', time: msAgo(8) });
    const c = item({ title: 'Microsoft Azure becomes first cloud region in Texas', time: msAgo(6) });
    const { entries, idf } = entriesOf([a, b, c]);
    const ea = entries.find((e) => e.item === a);
    const eb = entries.find((e) => e.item === b);
    const ec = entries.find((e) => e.item === c);
    assert.equal(matchTitles(ea, eb, idf).ok, true, 'a ~ b');
    assert.equal(matchTitles(eb, ec, idf).ok, true, 'b ~ c');
    assert.equal(matchTitles(ea, ec, idf).ok, false, 'a !~ c');
    const groups = groupsOf([a, b, c]);
    const withA = groups.find((g) => g.seed.item === a);
    assert.deepEqual(titlesOf(withA), [a.title, b.title]);
    assert.ok(!titlesOf(withA).includes(c.title));
  });

  test('items go in tier-then-time order: the best tier, then the earliest, seeds the group', () => {
    const late = item({ title: 'OpenAI launches GPT-6, its most capable model yet', time: msAgo(1) });
    const early = item({ title: "OpenAI's GPT-6 model launches with a new reasoning mode", time: msAgo(3) });
    const lab = item({ title: 'Introducing GPT-6', tier: 'A', label: 'OpenAI', outlet: 'openai.com', time: msAgo(2) });
    const [group] = groupsOf([late, early, lab]);
    assert.equal(group.seed.item, lab);
    assert.deepEqual(titlesOf(group), [lab.title, early.title, late.title]);
  });

  test('an outlet counts once: two items from one outlet are never in one group', () => {
    const one = item({ title: 'Introducing ChatGPT Health', tier: 'A', outlet: 'openai.com', label: 'OpenAI', time: msAgo(5) });
    const two = item({ title: 'ChatGPT Health now available in Canada', tier: 'A', outlet: 'openai.com', label: 'OpenAI', time: msAgo(4) });
    const press = item({ title: 'OpenAI launches ChatGPT Health for medical questions', time: msAgo(3) });
    const groups = groupsOf([one, two, press]);
    for (const g of groups) assert.equal(new Set(g.members.map((m) => m.entry.item.outlet)).size, g.members.length);
    assert.deepEqual(titlesOf(groups.find((g) => g.seed.item === one)), [one.title, press.title]);
  });

  test('two different OpenAI posts with their coverage make two groups, each with the right post', () => {
    const health = item({ title: 'Introducing ChatGPT Health', tier: 'A', outlet: 'openai.com', label: 'OpenAI', time: msAgo(6) });
    const oracle = item({ title: 'Expanding Stargate with Oracle in Texas', tier: 'A', outlet: 'openai.com', label: 'OpenAI', time: msAgo(5) });
    const healthPress = item({ title: 'OpenAI launches ChatGPT Health, a medical chatbot', time: msAgo(4) });
    const oraclePress = item({ title: 'OpenAI and Oracle expand Stargate with a Texas campus', time: msAgo(3) });
    const groups = groupsOf([health, oracle, healthPress, oraclePress]);
    assert.deepEqual(titlesOf(groups.find((g) => g.seed.item === health)), [health.title, healthPress.title]);
    assert.deepEqual(titlesOf(groups.find((g) => g.seed.item === oracle)), [oracle.title, oraclePress.title]);
  });

  test('two different Nvidia stories stay in two groups', () => {
    const kyber = item({ title: 'Nvidia unveils Kyber Galaxy rack for AI factories', time: msAgo(6) });
    const kyber2 = item({ title: 'Nvidia Kyber Galaxy: the 600kW rack explained', time: msAgo(5) });
    const probe = item({ title: 'Nvidia faces new China export probe over H20 chips', time: msAgo(4) });
    const probe2 = item({ title: 'China opens export probe into Nvidia H20 chips', time: msAgo(3) });
    const groups = groupsOf([kyber, kyber2, probe, probe2]);
    assert.deepEqual(titlesOf(groups.find((g) => g.seed.item === kyber)), [kyber.title, kyber2.title]);
    assert.deepEqual(titlesOf(groups.find((g) => g.seed.item === probe)), [probe.title, probe2.title]);
  });

  test('only showable items are grouped; mostly-free short excerpts only when the links will be checked', () => {
    const items = [
      item({ title: 'Ai2 releases Olmo 4 open model family' }),
      item({ title: "Olmo 4: Ai2's open model family, reviewed", free: 'mostly-free', excerpt: 'short' }),
      item({ title: 'Ai2 Olmo 4 open model family arrives', free: 'metered' }),
      item({ title: 'Olmo 4 open model family from Ai2', role: 'signal' }),
    ];
    const count = (pageCheck) => prepareGroups(items, { pageCheck }).entries.length;
    assert.equal(count(false), 1);
    assert.equal(count(true), 2);
  });
});

describe('region and kind', () => {
  test('region: Chinese companies, places and labs mean china; EU words mean eu; US government and companies mean us; else global', () => {
    assert.equal(regionOf([item({ title: 'Moonshot AI raises $1.2 billion as Kimi K3.1 tops charts' })]), 'china');
    assert.equal(regionOf([item({ title: 'DeepSeek V4.2 beats OpenAI on coding' })]), 'china', 'a tie goes to china');
    assert.equal(regionOf([item({ title: 'Brussels opens AI Act probe into chatbots' })]), 'eu');
    assert.equal(regionOf([item({ title: 'EU fines Google over AI search results' })]), 'eu', 'a tie between eu and us goes to eu');
    assert.equal(regionOf([item({ title: 'White House orders review of AI chips' })]), 'us');
    assert.equal(regionOf([item({ title: 'Nvidia unveils Kyber Galaxy rack' })]), 'us');
    assert.equal(regionOf([item({ title: 'Researchers find chatbots flatter users' })]), 'global');
    assert.equal(regionOf([item({ title: 'Startup raises seed round', regionHint: 'other' })]), 'other', 'the source\'s hint');
    assert.equal(regionOf([item({ title: 'Canada warns some public websites may go offline after AI cyber threats' })]), 'other', 'another country by name');
    assert.equal(regionOf([item({ title: 'UK and Japan sign AI safety pact' })]), 'other');
    assert.equal(regionOf([item({ title: 'Canada and the US agree on AI chip rules' })]), 'us', 'a tie between us and other goes to us');
    assert.equal(regionOf([item({ title: 'A robot maker posts results', excerpt: 'The Shenzhen company said Huawei is a customer.' })]), 'china', 'excerpts count');
    assert.equal(regionOf([item({ title: 'Tell us what you think about this' })]), 'global', 'the word "us" is not the US');
    assert.equal(regionOf([item({ title: 'U.S. tightens rules on AI chip sales' })]), 'us', '"U.S." is read like the tokens read it');
    assert.equal(regionOf([item({ title: 'Senators grill chip makers over smuggling' })]), 'us');
    assert.equal(regionOf([item({ title: 'Moonshot AI ships Kimi K3.1' })]), 'china', 'Moonshot, capitalised, is the lab');
    assert.equal(regionOf([item({ title: 'A moonshot plan to ascend the AI rankings' })]), 'global', 'moonshot and ascend in lowercase are ordinary words');
    assert.equal(regionOf([item({ title: 'Huawei Ascend 950 ships overseas' })]), 'china');
  });

  test('kind: deal, policy, research, launch, otherwise event', () => {
    const kind = (title) => kindOf([item({ title })]);
    assert.equal(kind('Soket raises $27M to build Indian LLMs'), 'deal');
    assert.equal(kind('Qualcomm acquires AI chip startup'), 'deal');
    assert.equal(kind('CoreWeave files for IPO'), 'deal');
    assert.equal(kind('Startup lands Series B for robot arms'), 'deal');
    assert.equal(kind('New York passes AI safety bill'), 'policy');
    assert.equal(kind('US adds export controls on AI chips'), 'policy');
    assert.equal(kind('Court blocks state AI law'), 'policy');
    assert.equal(kind('Researchers find chatbots flatter users'), 'research');
    assert.equal(kind('New benchmark tests agents on spreadsheets'), 'research');
    assert.equal(kind('Google launches Gemini 4 Flash'), 'launch');
    assert.equal(kind('Nvidia unveils Kyber Galaxy rack'), 'launch');
    assert.equal(kind('Texas lifts its data center construction freeze'), 'event');
    // The lead's vote counts twice.
    assert.equal(kindOf([item({ title: 'Google launches Gemini 4 Flash' }), item({ title: 'Study: Gemini 4 Flash is fast' })]), 'launch');
    assert.equal(kind('Llama 70B runs on a phone'), 'event', 'a model size is not money');
    // The misfires the reviewers found.
    assert.equal(kind('EU fined Meta $1.3 billion'), 'policy');
    assert.equal(kind('Apple fines by regulators keep growing'), 'policy');
    assert.equal(kind('In fine form: chip stocks rally'), 'event', 'the word alone is not a fine');
    assert.equal(kind('Startup hit with fine by Italian regulator'), 'policy');
    assert.equal(kind('Fine-tuning small models beats prompting'), 'event', 'fine-tuning is not policy');
    assert.equal(kind('This looks fine for now, analysts say'), 'event');
    assert.equal(kind('Bill Gates says AI will cure malaria'), 'event', 'Bill Gates is not a bill');
    assert.equal(kind('New York passes AI safety bill'), 'policy');
    assert.equal(kind('Senator introduces bill to ban AI companions for kids'), 'policy');
    assert.equal(kind('California Signs SB 53 Bill Into Law'), 'policy');
    assert.equal(kind('Nvidia beats estimates in a strong round of earnings'), 'event', 'a round is a deal only as a funding or Series round');
    assert.equal(kind('Startup closes funding round led by a16z'), 'deal');
    assert.equal(kind('Lab lands a Series C round'), 'deal');
    assert.equal(kind('Anthropic climbs above $100 for first time since debut as Amodei calls for AI curbs'), 'event', 'a share price "since debut" is not a launch');
    assert.equal(kind('Open source AI without Jensen'), 'event', 'an opinion piece on open source is not a launch');
    assert.equal(kind('Meta open-sources Llama 5'), 'launch');
    assert.equal(kind('Pico debuts its next VR headset'), 'launch');
  });
});

describe('score', () => {
  test('tier weights per distinct outlet (A 2, B 2, C 1.5, D 0.5) x freshness from the newest item x region weight', () => {
    const items = [
      item({ tier: 'A', outlet: 'lab.example', time: msAgo(10) }),
      item({ tier: 'B', outlet: 'wire.example', time: msAgo(4) }),
      item({ tier: 'C', outlet: 'letter.example', time: msAgo(30) }),
      item({ tier: 'D', outlet: 'rewrites.example', time: msAgo(20) }),
    ];
    assert.equal(outletWeight(items), 6);
    assert.equal(outletWeight([item({ tier: 'B', outlet: 'x' }), item({ tier: 'D', outlet: 'x' })]), 2, 'an outlet counts once, at its best tier');
    assert.equal(freshness(items, NOW_MS), Math.exp(-4 / FRESHNESS_HOURS));
    assert.equal(freshness([item({ time: NOW_MS + 30 * 60_000 })], NOW_MS), 1, 'a little ahead counts as now');
    assert.equal(scoreItems(items, 'us', NOW_MS), 6 * Math.exp(-4 / 36) * 1.25);
    assert.equal(scoreItems(items, 'china', NOW_MS), 6 * Math.exp(-4 / 36) * 1.25);
    assert.equal(scoreItems(items, 'eu', NOW_MS), 6 * Math.exp(-4 / 36));
    assert.equal(scoreItems(items, 'global', NOW_MS), 6 * Math.exp(-4 / 36));
  });
});

describe('the edition', () => {
  test('story fields: a stable id from the lead link, the lead\'s own title and date, sources one per outlet with the lead first', () => {
    const lead = item({ title: 'Introducing GPT-6', label: 'OpenAI', url: 'https://openai.example/index/gpt-6', date: '2026-11-30' });
    const other = item({ title: 'OpenAI launches GPT-6', label: 'TechCrunch', url: 'https://tc.example/gpt-6' });
    const story = storyOf({ items: [lead, other], region: 'us', kind: 'launch' }, 1);
    assert.deepEqual(story, {
      id: `n${crypto.createHash('sha1').update('https://openai.example/index/gpt-6').digest('hex').slice(0, 10)}`,
      rank: 1,
      headline: 'Introducing GPT-6',
      date: '2026-11-30',
      region: 'us',
      kind: 'launch',
      sources: [{ name: 'OpenAI', url: 'https://openai.example/index/gpt-6' }, { name: 'TechCrunch', url: 'https://tc.example/gpt-6' }],
    });
    assert.equal(story.id, storyId('https://openai.example/index/gpt-6'));
    assert.match(story.id, /^n[0-9a-f]{10}$/);
    assert.equal('summary' in story || 'why' in story || 'skeptic' in story, false);
    assert.equal(storyOf({ items: [{ ...lead, date: '' }, other], region: 'us', kind: 'launch' }, 2).date, '');
    const many = Array.from({ length: 10 }, (_, i) => item({ label: `Outlet ${i}` }));
    assert.equal(storyOf({ items: many, region: 'global', kind: 'event' }, 3).sources.length, 8);
  });

  test('a long headline is cut at a word to 160 characters with "…"', () => {
    const title = `${'Nvidia announces '.repeat(12)}the end`;
    const h = headlineOf(title);
    assert.ok([...h].length <= 160);
    assert.ok(h.endsWith('…'));
    assert.match(h, /announces…$|Nvidia…$/);
    assert.equal(headlineOf('Short and sweet'), 'Short and sweet');
  });

  test('the note says how it was made, and plainly when there are fewer than 3 stories; never over 300 characters', () => {
    const made = 'Picked by code from 70 of 77 sources today: headlines and links only for now. Summaries and analysis come once the News agent is set up.';
    assert.equal(noteFor({ stories: 3, answered: 70, tried: 77 }), made);
    assert.equal(noteFor({ stories: 2, answered: 70, tried: 77 }), `Only 2 stories had two independent free sources today. ${made}`);
    assert.equal(noteFor({ stories: 1, answered: 70, tried: 77 }), `Only 1 story had two independent free sources today. ${made}`);
    for (const stories of [0, 1, 2, 3]) assert.ok([...noteFor({ stories, answered: 77, tried: 77 })].length <= 300);
  });

  // A morning of n two-outlet stories, each its own clear story (its own company, product and thing), in the given region.
  const THINGS = ['robot arm', 'battery cell', 'satellite modem', 'drug screen', 'wind turbine', 'cargo drone', 'water filter', 'solar roof', 'tractor brain', 'hearing aid', 'chess engine', 'ferry engine', 'baby monitor'];
  function morning(specs) {
    const items = [];
    specs.forEach(([name, region, hours], i) => {
      const place = region === 'china' ? 'Shenzhen' : region === 'eu' ? 'Brussels' : 'Washington';
      items.push(item({ title: `${place} startup ${name} shows its Model${i}X ${THINGS[i]}`, time: msAgo(hours), outlet: `a${i}.example`, label: `A${i}` }));
      items.push(item({ title: `${name} Model${i}X ${THINGS[i]} makes its debut`, time: msAgo(hours + 1), outlet: `b${i}.example`, label: `B${i}` }));
    });
    return items;
  }
  const names = ['Acme', 'Bolt', 'Cobalt', 'Dyno', 'Ember', 'Flux', 'Garnet', 'Helio', 'Iris', 'Jolt', 'Krill', 'Lumen'];

  test('picks the top 3 and up to 7 more by score; the edition passes the contract', () => {
    const items = morning(names.map((n, i) => [n, 'us', i]));
    const { edition, picked } = edit({ items, nowMs: NOW_MS, date: TODAY, answered: 70, tried: 77 });
    assert.equal(edition.stories.length, 3);
    assert.equal(edition.more.length, 7);
    assert.deepEqual([...edition.stories, ...edition.more].map((s) => s.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.ok(picked.every((c, i) => i === 0 || picked[i - 1].score >= c.score));
    assert.match(edition.stories[0].headline, /Acme/, 'the freshest');
    assert.deepEqual(validateNews(edition, { today: TODAY }), { ok: true, errors: [] });
  });

  test('when a China story is eligible and none made the top 10, the best one takes the 10th place', () => {
    const items = morning([...names.slice(0, 11).map((n, i) => [n, 'us', i]), ['Zhong', 'china', 60]]);
    const { edition } = edit({ items, nowMs: NOW_MS, date: TODAY, answered: 70, tried: 77 });
    const all = [...edition.stories, ...edition.more];
    assert.equal(all.length, 10);
    assert.equal(all.filter((s) => s.region === 'china').length, 1);
    assert.equal(all[9].region, 'china');
    assert.match(all[9].headline, /Zhong/);
    assert.ok(!all.some((s) => /Krill/.test(s.headline)), 'the 10th by score made room');
    // Without a China story eligible, nothing is forced.
    const usOnly = edit({ items: morning(names.slice(0, 11).map((n, i) => [n, 'us', i])), nowMs: NOW_MS, date: TODAY, answered: 70, tried: 77 }).edition;
    assert.equal([...usOnly.stories, ...usOnly.more].filter((s) => s.region === 'china').length, 0);
  });

  test('a China story already in the 10 is not moved', () => {
    const items = morning([['Zhong', 'china', 0], ...names.slice(0, 11).map((n, i) => [n, 'us', i + 1])]);
    const all = (({ edition }) => [...edition.stories, ...edition.more])(edit({ items, nowMs: NOW_MS, date: TODAY, answered: 70, tried: 77 }));
    assert.equal(all[0].region, 'china');
    assert.equal(all.filter((s) => s.region === 'china').length, 1);
  });

  test('eligible means 2 or more outlets: one outlet alone, or the same outlet twice, never is', () => {
    const items = [
      item({ title: 'Petwise raises $3M for dog bowl chatbots', outlet: 'tc.example' }),
      item({ title: 'Nvidia unveils Kyber Galaxy rack for AI factories', outlet: 'tc.example' }),
      item({ title: 'Nvidia Kyber Galaxy rack explained', outlet: 'tc.example' }),
    ];
    const { edition, eligible } = edit({ items, nowMs: NOW_MS, date: TODAY, answered: 2, tried: 2 });
    assert.equal(eligible, 0);
    assert.equal(edition.stories.length, 0);
    assert.match(edition.note, /^No story had two independent free sources today\./);
  });

  test('repeats: a story sharing any link with the last 7 days\' editions is dropped', () => {
    const items = morning([['Acme', 'us', 1], ['Bolt', 'us', 2]]);
    const recent = new Set([items[3].url]);
    const { edition, repeats } = edit({ items, nowMs: NOW_MS, date: TODAY, answered: 2, tried: 2, recentLinks: recent });
    assert.equal(repeats, 1);
    assert.equal(edition.stories.length, 1);
    assert.match(edition.stories[0].headline, /Acme/);
    assert.match(edition.note, /^Only 1 story had two independent free sources/);
    assert.deepEqual(validateNews(edition, { today: TODAY }), { ok: true, errors: [] });
  });

  test('ids are the same on a second run over the same items', () => {
    const items = morning(names.slice(0, 5).map((n, i) => [n, 'us', i]));
    const ids = () => edit({ items, nowMs: NOW_MS, date: TODAY, answered: 5, tried: 5 }).edition.stories.map((s) => s.id);
    assert.deepEqual(ids(), ids());
  });

  test('linkOk drops a failed link; the story is re-checked for 2 outlets and the lead moves on', () => {
    const lab = item({ title: 'Introducing GPT-6', tier: 'A', label: 'OpenAI', outlet: 'openai.com', time: msAgo(5) });
    const wire = item({ title: 'OpenAI launches GPT-6, its most capable model yet', time: msAgo(3) });
    const paper = item({ title: "OpenAI's GPT-6 model launches with a new reasoning mode", time: msAgo(2) });
    const opts = { items: [lab, wire, paper], nowMs: NOW_MS, date: TODAY, answered: 3, tried: 3 };
    assert.equal(edit(opts).edition.stories[0].sources.length, 3);
    const noLab = edit({ ...opts, linkOk: (i) => i !== lab }).edition.stories[0];
    assert.equal(noLab.sources.length, 2);
    assert.equal(noLab.headline, wire.title, 'the earliest standing item leads');
    assert.equal(noLab.id, storyId(wire.url));
    assert.equal(edit({ ...opts, linkOk: (i) => i === lab }).edition.stories.length, 0, 'one outlet left: not a story');
  });

  test('a count-only source adds to the score but is never shown and never one of the 2 outlets', () => {
    const wire = item({ title: 'Huawei Cloud brings Ascend 950 AI computing service to overseas markets', outlet: 'technode.example', label: 'TechNode', time: msAgo(3) });
    const rewrite = item({ title: 'Huawei Cloud Starts Overseas Commercial Service for Lingqu Ascend 950', outlet: 'pandaily.example', label: 'Pandaily', tier: 'D', role: 'corroborate', countOnly: true, time: msAgo(2) });
    const opts = { nowMs: NOW_MS, date: TODAY, answered: 3, tried: 3 };
    const others = BACKGROUND.filter((i) => !/Huawei/.test(i.title));
    const alone = edit({ ...opts, items: [...others, wire, rewrite] });
    const together = alone.groups.find((g) => g.seed.item === wire);
    assert.deepEqual(together.members.map((m) => m.entry.item.label), ['TechNode', 'Pandaily'], 'the rewrite is in the story\'s group');
    assert.equal(alone.eligible, 0, 'but TechNode plus a count-only rewrite is one outlet');
    assert.equal(alone.edition.stories.length, 0);
    const press = item({ title: 'Huawei Ascend 950 AI computing service goes overseas through Huawei Cloud', outlet: 'cnbc.example', label: 'CNBC', time: msAgo(1) });
    const { edition, picked } = edit({ ...opts, items: [...others, wire, rewrite, press] });
    assert.equal(edition.stories.length, 1);
    assert.deepEqual(edition.stories[0].sources.map((x) => x.name), ['TechNode', 'CNBC'], 'never shown');
    assert.equal(picked[0].score, (2 + 0.5 + 2) * Math.exp(-1 / 36) * 1.25, 'but it adds its tier weight');
    // Never checked either, so the link check's "only checked links show" can't drop it from the score.
    assert.equal(edit({ ...opts, items: [...others, wire, rewrite, press], linkOk: (i) => i !== rewrite }).picked[0].score, picked[0].score);
  });

  test('a near repeat (the same story split in two groups) is picked once', () => {
    const idf = { weight: () => 1 };
    const e = (title) => ({ ...titleTokens(title, { names: new Set(['nvidia']) }) });
    const a = { score: 3, region: 'us', items: [item({ time: msAgo(2) })], entries: [e('Nvidia Kyber Galaxy rack ships'), e('Kyber Galaxy rack from Nvidia ships')] };
    const b = { score: 2, region: 'us', items: [item({ time: msAgo(3) })], entries: [e('Nvidia ships Kyber Galaxy rack')] };
    const c = { score: 1, region: 'us', items: [item({ time: msAgo(4) })], entries: [e('Petwise raises money for Pets')] };
    assert.deepEqual(pickStories([a, b, c], idf), [a, c]);
  });

  test('editionLinks lists every source link of an edition, for the repeats rule', () => {
    const items = morning([['Acme', 'us', 1]]);
    const { edition } = edit({ items, nowMs: NOW_MS, date: TODAY, answered: 1, tried: 1 });
    assert.deepEqual(editionLinks(edition).sort(), items.map((i) => i.url).sort());
    for (const junk of [null, 'x', { stories: 'x' }, { stories: [{ sources: 'x' }, null] }]) assert.deepEqual(editionLinks(junk), []);
  });
});
