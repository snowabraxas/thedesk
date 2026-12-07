// The News editor (layer 2 of docs/proposals/news-code-first.md): plain code, no model, and pure
// functions only (no files, no network), so every rule here is unit tested. It takes the items the
// collector kept and makes the morning edition: headlines and links, no summary, why or skeptic
// (the News agent adds those later).
//
//   1. Showable links: role story or corroborate; free, or mostly-free with a check (a feed excerpt
//      of 500+ plain-text characters, or the page check in link-check.js). Metered, paywalled and
//      unknown are never shown; signal, deals and baseline roles are archive only.
//   2. Grouping: items about the same story, matched on their titles. Greedy and seed-based (an item
//      joins a group only if it matches that group's first item, so A~B~C chains can't form), with
//      at most one item per outlet in a group (an outlet counts once).
//   3. Eligible: 2 or more outlets. Score: tier weights over the outlets x freshness x region weight.
//   4. Repeats: a group that shares a link with an edition from the last 7 days is dropped.
//   5. Pick: the top 3 and up to 7 more, with at least one China story among the 10 when one is eligible.
//
// The match rule, in words: two titles match when they share at least 2 significant words
// (lowercased, punctuation gone, stop words gone, plurals folded), at least one of them a name as
// written in a title (a company, person, product, model or place: "OpenAI", "Huang", "GPT-6",
// "K3.1", "Texas"; a place can join two different stories, the "USA" of "US $40M" included: a known
// cost), and the shared words carry enough of each title's weight, where a word's weight is how rare
// it is among today's candidates (IDF): half the smaller title's, and a third of the
// larger's unless the smaller title is wholly inside the larger and they share a name with a number
// in it ("GPT-6") or a version number in both ("Llama 5", "Sora 3": a bare number right after a name;
// see titleTokens). Or, looser, when they share 3 or more words: a third of the smaller's weight and a
// quarter of the larger's, with a shared word that says what happened, not only who (any word but a
// name or a number, though a bare year counts), or 4+ shared words. Some tokens are never the name, in
// either tier (see nameless): a number that names nothing (see isPlainNumber: an amount "$100M",
// "2,000", "25%", "1.5T"; a measure "100MW", "2nm", "10x", "5G", "18-year"; a period "Q3", "FY26"; a
// decade "2030s"), a generic word written like a name (see GENERIC_NAMES: "Series", "USD", "CEO",
// "Pro"), a memory, storage or port standard ("HBM4", "DRAM", "SSD"), a round's letter after
// "Series", and "Seed" next to a funding word. "AI-" and a plain word ("AI-powered") is neither a
// name nor a word that says what happened. Two startups that each raised $100M are two stories. Such
// tokens still count as shared words and for weight. A company whose name is a plain number or starts
// with one ("3M", "1X", "11x", "7-Eleven", "1-Click") can't anchor a match: the number names nothing
// and the word split off after it never anchors. A known cost. The thresholds are the named constants
// below, tuned on real headlines of 1 Dec 2026 and checked on 7 Dec 2026.
import crypto from 'node:crypto';
import { cleanText, cutText } from '../product-feed/feed-parser.js';

export const SHOWABLE_ROLES = Object.freeze(['story', 'corroborate']);
/** A mostly-free item counts as free when its feed excerpt has at least this many plain-text characters. */
export const MOSTLY_FREE_EXCERPT_CHARS = 500;

/** Two titles must share at least this many significant words. */
export const MIN_SHARED_TOKENS = 2;
/** The shared words' weight over the weight of the smaller title. */
export const MIN_SHARE_OF_SMALLER = 0.5;
/** The shared words' weight over the weight of the larger title: a short title can't swallow a long one. */
export const MIN_SHARE_OF_LARGER = 0.35;
/**
 * A looser tier for headlines that share more words (real coverage of one event is often worded
 * very differently): at least 3 shared words, a third of the smaller title's weight and a quarter of
 * the larger's, and either a shared word that says what happened, not only who (any word but a name or
 * a number, though a bare year counts), or 4+ shared words. A shared name is still needed, as in the strict tier.
 */
export const LOOSE_MIN_SHARED_TOKENS = 3;
export const LOOSE_MIN_SHARE_OF_SMALLER = 0.33;
export const LOOSE_MIN_SHARE_OF_LARGER = 0.25;
export const LOOSE_ALL_NAMES_MIN_SHARED = 4;
// Things a deal post puts on sale (for "25% off" or "$100 off" next to one).
const PRODUCTS = '(?:headsets?|laptops?|notebooks?|phones?|smartphones?|tablets?|TVs?|monitors?|GPUs?|graphics cards?|SSDs?|earbuds|headphones|' +
  'smartwatch(?:es)?|watch(?:es)?|consoles?|speakers?|routers?|cameras?|drones?|VPNs?|subscriptions?|keyboards?|mice|mouse|chargers?|' +
  'robot vacuums?|glasses|Quest(?: \\d\\w*)?|iPads?|iPhones?|MacBooks?|AirPods(?: Pro)?|Pixel(?: \\d\\w*)?|Kindles?|PS5|Xbox|Steam Deck|Vision Pro)';
const DISCOUNT = '(?:\\b\\d{1,3}% off\\b|[$£€]\\d[\\d,.]*\\s?off\\b)';
const SALE_DAYS = '(?:Black Friday|Cyber Monday|Cyber Week|Prime Day|Boxing Day)';
/**
 * Deal posts are never stories (they stay in the archive). Only deal-post shapes: "best … deals";
 * "25% off" or "$100 off" next to a product; a coupon or promo code; Black Friday, Cyber Monday or
 * Prime Day with "deal(s)" or "sale"; a gift guide, or things "worth gifting". So "compute deals",
 * a stock "12% off record" and AI traffic around Black Friday stay news.
 */
export const SHOPPING = new RegExp([
  '\\bbest\\b[^.:]{0,80}\\bdeals\\b',
  `\\b${PRODUCTS}\\b[^.:]{0,40}?${DISCOUNT}`,
  `${DISCOUNT}[^.:]{0,40}?\\b${PRODUCTS}\\b`,
  '\\bcoupons?\\b',
  '\\bpromo codes?\\b',
  `\\b${SALE_DAYS}\\b[^.]{0,80}?\\b(?:deals?|sale|discounts?)\\b`,
  `\\b(?:deals?|sale|discounts?)\\b[^.]{0,80}?\\b${SALE_DAYS}\\b`,
  '\\b(?:get|save|take) (?:up to )?(?:\\d{1,3}%|[$£€]\\d[\\d,.]*) off\\b',
  '\\bgift guide\\b',
  '\\bworth gifting\\b',
].join('|'), 'i');
/** A title that says it is paid for. */
export const SPONSORED_TITLE = /^\s*Sponsored\s*:/i;

export const TIER_ORDER = Object.freeze({ A: 0, B: 1, C: 2, D: 3 });
/** Points per outlet. A company's own post is the claim being reported, not a boost, so A is no higher than B. */
export const TIER_WEIGHT = Object.freeze({ A: 2, B: 2, C: 1.5, D: 0.5 });
/** Freshness is exp(-ageHours / FRESHNESS_HOURS), from the group's newest item. */
export const FRESHNESS_HOURS = 36;
export const REGION_WEIGHT = Object.freeze({ us: 1.25, china: 1.25, eu: 1, global: 1, other: 1 });
export const MIN_OUTLETS = 2;
export const TOP_STORIES = 3;
export const MAX_PICKED = 10;
export const MAX_SOURCES = 8;
export const REPEAT_DAYS = 7;
export const MAX_HEADLINE = 160;
export const MAX_NOTE = 300;
const MAX_LABEL = 80;

// ---- Showable ---------------------------------------------------------------------------

const plainLength = (text) => [...cleanText(text)].length;

/**
 * Whether an item's link may be shown on the page:
 *   'yes'   role story or corroborate, and free (or mostly-free with an excerpt of 500+ characters)
 *   'page'  the same, but mostly-free with a short excerpt: shown only if the page check passes
 *   'count' a count_only source's item: adds to its story's score, never shown, never one of the 2 outlets
 *   'no'    anything else (metered, paywalled, unknown, an archive-only role, sponsored, or a deal post)
 */
export function showability(item) {
  if (!item || !SHOWABLE_ROLES.includes(item.role)) return 'no';
  if (item.sponsored === true || SPONSORED_TITLE.test(String(item.title)) || SHOPPING.test(String(item.title))) return 'no';
  if (item.countOnly === true) return 'count';
  if (item.free === 'free') return 'yes';
  if (item.free === 'mostly-free') return plainLength(item.excerpt) >= MOSTLY_FREE_EXCERPT_CHARS ? 'yes' : 'page';
  return 'no';
}

// ---- Words ------------------------------------------------------------------------------

/** Words that carry no story: English glue, headline filler, and words in nearly every AI headline. */
export const STOP_WORDS = new Set(`
a an the and or but nor of to in on for with at by from as is are was were be been being am it its this that these those
into onto over under after before about above below than then so such too very via amid among against between through during
new says say said tells told how why what when where who whom which whose will can could would should may might must shall
has have had do does did done not no yes now just more most less least up down out off all any some each every both either
our your their his her we you they i me my mine us them him she he one ones own also still yet ever even here there get gets
got make makes made use uses used using via per vs versus etc report reports reportedly according exclusive update updated
week weeks today tonight day days year years month months time first big biggest top best way ways thing things lot
ai a.i artificial intelligence introducing introduces announcing announces meet inside behind look looks like just
`.split(/\s+/).filter(Boolean));

const YEAR = /^(19|20)\d\d$/;
/** Digits, maybe with a decimal part, and nothing else ("5" in "Llama 5", "3.5"). */
const BARE_NUMBER = /^\d+(?:\.\d+)?$/;
// What may follow a number in a token that names nothing: a magnitude (thousand, million, billion,
// trillion: rawWords writes "$100 million" as "100M", "$2BN" as "2B"), a unit (power, energy, data,
// speed, length, mass, time, frequency, voltage, battery charge, frame rate, basis points, "pc" for
// per cent), a multiple, a generation or dimension ("5G", "3D"), an ordinal, a clock time, or a span or
// measure glued on by a hyphen, short or spelled out ("18-year", "52-year-old", "4-bit", "6-DoF",
// "25-percent", "1-gigawatt", "2-nanometer", "10-terabyte", "65-inch", "256-core").
const UNIT = '(?:[kmbt]|[kmgt]w|[kmgt]wh|[kmgtpe]b|[kmgt]?bps|bp|gbe|nm|mm|cm|km|kg|mah|ms|ns|[kmgt]?hz|k?v|w|h|fps|' +
  'x|g|d|th|st|nd|rd|am|pm|pc|px|dof|bits?|qubits?|percent|pct|(?:year|month|week|day|hour|minute|second)s?|yearold|' +
  '(?:kilo|mega|giga|tera)watts?(?:hours?)?|(?:kilo|mega|giga)hertz|(?:nano|micro|milli|centi|kilo)?met(?:er|re)s?|' +
  '(?:kilo|mega|giga|tera|peta)bytes?|inch(?:es)?|miles?|cores?)';
const PLAIN_NUMBER = new RegExp(`^\\d+(?:\\.\\d+)?${UNIT}?$`);
// A reporting period: a quarter or a half, written either way round ("Q3", "H1", "3Q", "1H"), maybe
// with its year ("3Q26", "1H2026") or fiscal or calendar year ("Q3FY26", "1HFY26"); or a fiscal or
// calendar year ("FY26", "FY2026", "FY2025-26", "CY2026"), maybe with its quarter ("FY26Q3"). "H1"
// and "H2" take no bare year after them, so "H20", "H100" and "H200" stay chip names.
const PERIOD = /^(?:(?:q[1-4]|h[12])(?:[fc]y(?:\d{2}|\d{4}))?|(?:[1-4]q|[12]h)(?:[fc]y)?(?:\d{2}|\d{4})?|[fc]y(?:\d{2}|\d{4}){1,2}(?:q[1-4]|h[12])?)$/;
/** A decade ("2030s", "90s"); "3s" (Quest 3S) is not one. */
const DECADE = /^\d+0s$/;

/**
 * Whether a token is a number that names nothing, so never makes two titles one story on its own:
 *   - an amount: digits ("2026", "25" from "25%", "18" and "000" from "18,000"), digits with a
 *     decimal ("3.5"), or with one magnitude letter, k, m, b or t ("500k", "100m", "2b", "1.5t", a
 *     model size "70b", and "4k");
 *   - a measure: digits and a unit ("100mw", "2.1gw", "192gb", "10tbps", "2nm", "10x", "5g", "3d",
 *     "12th", "9pm", "18year", "52yearold", "5minute", "1.58bit", "6dof", "6px", "25percent", "120hz",
 *     "800v", "5000mah", "100ms", "25bp", "5pc", "24h", "35mm", "120fps");
 *   - a period: "q1" to "q4", "h1", "h2", "3q", "1h", "3q26", "1hfy26", "q3fy26", "fy26", "fy2026",
 *     "fy202526" ("FY2025-26"), "cy2026";
 *   - a decade: "2030s".
 * A token with a letter before its digits is a name ("gpt6", "k3.1", "m4", "v4", "h20", "h100",
 * "b200", "mi300", "v4.1", "ascend950"), and so is one with other letters after them ("18a",
 * "23andme", "3s", "9to5google"). "3m" is an amount: rawWords writes "$3M", "3 million" and the
 * company 3M alike, and in these headlines a number with m, b, k or t is nearly always money, a count
 * or a model size. Likewise "1x" is a multiple, not the robot maker 1X, and "7-Eleven" splits into
 * "7" and "eleven" (see tokensOf).
 * @param {string} token a token (tokensOf)
 */
export const isPlainNumber = (token) => PLAIN_NUMBER.test(token) || PERIOD.test(token) || DECADE.test(token);

/**
 * Words that are written like names but name nothing, so, like plain numbers, never make two titles
 * one story on their own. They still count as shared words and for weight, and stay in a title's
 * `names` (so they never count as a word that says what happened):
 *   - funding stages: Series ("sery"), Pre-Seed and Pre-Series (rawWords writes them "PreSeed",
 *     "PreSeries"), Pre-A, Pre-B, and the "Pre" of "Pre-IPO";
 *   - currency codes: USD, EUR, GBP, JPY, CNY, RMB, CAD, AUD, CHF, INR, KRW, HKD, SGD, SEK, NZD, Rs;
 *   - business and tech acronyms, with the plurals the word fold leaves alone (it folds "CEOs" to
 *     "ceo", but not "VCs", "GPUs", "APIs" or "H-1Bs"): CEO, CFO, CTO, COO, IPO, SPAC, VC, B2B, B2C,
 *     SaaS ("saa" once folded), API, SDK, LLM, GPU, CPU, TPU, NPU, AGI, GenAI, ML, RAG, AR, VR, XR, EV,
 *     IoT, PDF, Web3, S-1, H-1B, No.1, and company suffixes (Inc, Corp, Ltd, LLC, PLC, GmbH);
 *   - headline labels: Breaking, Opinion, Analysis ("Analyses"), Podcast, Review, Interview, and
 *     "Earnings Preview" ("Exclusive", "Report" and "Update" are stop words already); and the
 *     "Chapter" of "Chapter 11";
 *   - product tiers on their own: Pro, Ultra, Plus, Mini, Lite, and Flash (a model tier after its
 *     family's name: "Gemini 2.5 Flash", "Doubao 1.6 Flash"; the family is the name). "Max", "Seed",
 *     "Watch" and "Live" are left out: Max (the streaming service), ByteDance Seed and Apple Watch are
 *     names ("Seed" next to a funding word is nameless all the same: see nameless());
 *   - periods spelled as words: FY, CY.
 * See also nameless(): memory, storage and port standards ("HBM4", "DDR5", "DRAM", "SSD", "PC"), a
 * round's letter after "Series" ("Series B2"), and "Seed" next to a funding word.
 */
export const GENERIC_NAMES = new Set([
  'sery', 'preseed', 'presery', 'pre', 'prea', 'preb',
  'usd', 'eur', 'gbp', 'jpy', 'cny', 'rmb', 'cad', 'aud', 'chf', 'inr', 'krw', 'hkd', 'sgd', 'sek', 'nzd', 'rs',
  'ceo', 'cfo', 'cto', 'coo', 'ipo', 'spac', 'vc', 'vcs', 'b2b', 'b2bs', 'b2c', 'saa', 'api', 'apis', 'sdk', 'llm', 'gpu', 'gpus', 'cpu', 'cpus',
  'tpu', 'tpus', 'npu', 'npus', 'agi', 'agis', 'genai', 'ml', 'rag', 'ar', 'vr', 'xr', 'ev', 'evs', 'iot', 'pdf', 'web3', 's1', 's1s', 'h1b', 'h1bs',
  'no.1', 'no1', 'inc', 'corp', 'ltd', 'llc', 'plc', 'gmbh',
  'breaking', 'opinion', 'analysis', 'analyse', 'podcast', 'review', 'interview', 'earning', 'preview', 'chapter',
  'pro', 'ultra', 'plus', 'mini', 'minis', 'lite', 'flash',
  'fy', 'cy',
]);
// A memory, storage or port standard, bare or with its generation ("HBM", "HBM4", "HBM3E", "LPDDR5X",
// "PCIe6", "USB4", "DRAM", "NAND", "SSD", "PC", "PCs").
const STANDARD = /^(?:(?:hbm|lpddr|ddr|gddr|pcie|usb)\d+[a-z]?|hbm|dram|nand|ssd|pcs?)$/;
// A funding round's letter, maybe with a number ("Series B2"): nameless when the titles share "Series".
const ROUND = /^[a-h]\d?$/;
// Words that say a story is about a funding round: next to one of them (or an amount), "Seed" is the round.
const FUNDING = new Set(['raise', 'round', 'funding', 'sery']);
// An amount with its magnitude ("100m", "2b", "1.5t", "500k"); not a measure ("2nm", "192gb").
const AMOUNT = /^\d+(?:\.\d+)?[kmbt]$/;

/**
 * Whether a shared token names nothing (and so can't make two titles one story): a plain number
 * (isPlainNumber), a generic word (GENERIC_NAMES), a memory, storage or port standard, a round's
 * letter when the two titles share "Series", or "Seed" when they share a funding word ("raise",
 * "round", "funding", "Series") or an amount ("$100M"): the round, not ByteDance Seed.
 * @param {string} token
 * @param {string[]} [shared] the two titles' shared tokens
 */
export function nameless(token, shared = []) {
  return isPlainNumber(token) || GENERIC_NAMES.has(token) || STANDARD.test(token) || (ROUND.test(token) && shared.includes('sery')) ||
    (token === 'seed' && shared.some((t) => FUNDING.has(t) || AMOUNT.test(t)));
}

// One headline word, lowercased and folded: possessives off, simple plurals singular.
function foldWord(word) {
  let w = word.toLowerCase().replace(/['’]s$/, '').replace(/['’]/g, '');
  if (w.length > 3 && !/\d/.test(w)) {
    if (w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
    else if (/(ches|shes|xes|zes|sses)$/.test(w)) w = w.slice(0, -2);
    else if (w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  }
  return w;
}

const CURRENCY_CODE = 'USD|EUR|GBP|JPY|CNY|RMB|CAD|AUD|CHF|INR|KRW|HKD|SGD|SEK|NZD';
// A dollar's country or code glued to its sign: "US$", "U.S.$", "USD$", "CAD$", "C$", "A$", "HK$", "S$",
// "NZ$" and the like. With a space between ("US $5M", "U.S. $5 million") the country stays a word, so
// the region rules still see it. Glued, it is a currency, not a mention of the country: "US$500,000"
// and "US$ 2 million" don't count toward the US region.
const DOLLAR_PREFIX = /(?:\bU\.S\.|\b(?:US|USD|CAD|AUD|HKD|SGD|NZD|CA|AU|HK|SG|NZ|NT|MX|C|A|S|R))\$(?=\s?\d)/g;
// A currency code glued to an amount ("USD100M", "EUR5", "CHF1", "RMB1.5B", "USD1.5 per share"), but
// not "USD1" on its own, a stablecoin's name ("USD1 million" is an amount again).
const MAGNITUDE = '(?:[kmbtKMBT][nN]?|[mbMB]ln|[tT]rl?n|[mM]illion|[bB]illion|[tT]rillion)';
const GLUED_CODE = new RegExp(`\\b(?:${CURRENCY_CODE})(?=\\d)(?!(?<=USD)1(?!\\d|[.,]\\d|\\s?${MAGNITUDE}\\b))`, 'g');

/**
 * The words of a text as written, in order: hyphens and dots inside a word kept ("GPT-6",
 * "K3.1"), "$27 million", "$27mn" and "430-million" written "27M" and "430M" ("bn" and "trn" alike),
 * every other piece of punctuation a break. A dollar's country or code glued to its sign goes
 * ("US$5.5 million", "U.S.$5M", "USD$5M", "C$40M", "HK$2B" are "5.5M", "5M", "40M", "2B"), and so does
 * a currency code glued to its amount ("USD100M" is "100M"; "USD 100M" keeps the code as a word, which
 * never anchors: GENERIC_NAMES). "U.S." and "US" become "USA" (so the country isn't the stop word
 * "us"), "US $5M" included. A quarter or half and its year written with an apostrophe or a hyphen are
 * two words ("Q3'26", "H1-2026" are "Q3 26", "H1 2026"). "Pre-Seed" and "Pre-Series" are one word
 * ("PreSeed", "PreSeries"), so "Seed" alone stays a name (ByteDance Seed).
 */
export function rawWords(text) {
  return cleanText(text)
    .replace(DOLLAR_PREFIX, '$$')
    .replace(GLUED_CODE, '')
    .replace(/\b(Q[1-4]|H[12])['’\-–](\d{2}(?:\d{2})?)\b/gi, '$1 $2')
    .replace(/\b(Pre)[-–\s]?(Seed|Series)\b/gi, '$1$2')
    .replace(/\bU\.S\.(?=\s|$|[^\w])/g, 'USA')
    .replace(/\bUS\b/g, 'USA')
    .replace(/\bE\.U\.(?=\s|$|[^\w])/g, 'EU')
    .replace(/\$?(\d+(?:\.\d+)?)(?:\s*|[-–])(million|mln|mn|m)\b/gi, '$1M')
    .replace(/\$?(\d+(?:\.\d+)?)(?:\s*|[-–])(billion|bln|bn|b)\b/gi, '$1B')
    .replace(/\$?(\d+(?:\.\d+)?)(?:\s*|[-–])(trillion|trln|trn|tn)\b/gi, '$1T')
    .split(/[^\p{L}\p{N}'’.\-–]+/u)
    .map((w) => w.replace(/^[.\-–'’]+|[.\-–'’]+$/g, ''))
    .filter(Boolean);
}

/**
 * A text the way the region rules read it: the same words the tokens come from ("U.S." and "US $5M"
 * keep the country as "USA"; "US$5M" is "5M"), one space apart.
 */
export const normalText = (text) => rawWords(text).join(' ');

/**
 * A headline word as its tokens. A hyphenated word stays one token when a part has a digit or is
 * at most 2 letters ("GPT-6" -> "gpt6", "Qwen3-Max" -> "qwen3max", "e-commerce"), and splits
 * otherwise ("Vibe-coding" -> "vibe", "coding"). But a plain number first (isPlainNumber) and then a
 * word of 3+ letters split ("274M-account" -> "274m", "account"; "2027-end"; "7-Eleven" -> "7",
 * "eleven"), unless the word is a unit, which stays on as a measure ("18-year" -> "18year",
 * "52-year-old" -> "52yearold", "4-bit"). Dots not followed by a digit go ("A.I" -> "ai", "K3.1"
 * stays). Each token is folded; stop words and single letters are dropped.
 */
export function tokensOf(word) {
  const parts = word.split(/[-–]/).filter(Boolean);
  if (parts.length > 1) {
    const first = singleToken(parts[0]);
    const rest = parts.slice(1);
    const letters = rest.every((p) => /^\p{L}+$/u.test(p)) ? rest.join('').length : 0;
    if (first && isPlainNumber(first) && letters >= 3 && !isPlainNumber(first + rest.join('').toLowerCase())) {
      return [first, ...tokensOf(rest.join('-'))];
    }
  }
  const join = parts.length > 1 && parts.some((p) => /\d/.test(p) || p.length <= 2);
  return (join || parts.length <= 1 ? [parts.join('')] : parts).map(singleToken).filter(Boolean);
}

/** The first token of a word, or '' (see tokensOf). */
export const tokenOf = (word) => tokensOf(word)[0] || '';

function singleToken(word) {
  const folded = foldWord(word.replace(/\.(?!\d)/g, ''));
  if (!folded || STOP_WORDS.has(folded) || STOP_WORDS.has(word.toLowerCase())) return '';
  if (folded.length < 2 && !/\d/.test(folded)) return '';
  return folded;
}

const hasUpper = (w) => /\p{Lu}/u.test(w);
const startsUpper = (w) => /^\p{Lu}/u.test(w);
const innerUpper = (w) => /^.+\p{Lu}/u.test(w) && /\p{Ll}/u.test(w); // OpenAI, DeepSeek, iPhone
const allUpper = (w) => /^[\p{Lu}\p{N}]+$/u.test(w) && /\p{Lu}/u.test(w) && w.length >= 2; // TSMC, GPT, AMD

/**
 * True for a headline in Title Case (most longer words after the first capitalised, leaving out words
 * that are names by their shape, like OpenAI or TSMC), where a capital letter says nothing about names.
 */
export function isTitleCase(words) {
  const long = words.slice(1).filter((w) => w.length >= 4 && /^\p{L}/u.test(w) && !innerUpper(w) && !allUpper(w));
  if (long.length < 2) return false;
  return long.filter(startsUpper).length / long.length >= 0.6;
}

/**
 * Which lowercased words are proper names, from how today's texts write them in running prose:
 * capitalised in the middle of a sentence (not first, not after a colon) at least twice as often
 * as not. Title Case headlines are left out, since they capitalise everything.
 * @param {string[]} texts headlines and excerpts
 * @returns {Set<string>} tokens
 */
export function properNouns(texts) {
  const caps = new Map();
  const lows = new Map();
  for (const text of texts) {
    for (const sentence of cleanText(text).split(/[.!?:;|]\s+|\s[-–—]\s/)) {
      const words = rawWords(sentence);
      if (isTitleCase(words)) continue;
      words.slice(1).forEach((word) => {
        const tally = startsUpper(word) ? caps : /^\p{Ll}/u.test(word) ? lows : null;
        if (!tally) return;
        for (const token of tokensOf(word)) if (!/\d/.test(token)) tally.set(token, (tally.get(token) || 0) + 1);
      });
    }
  }
  const names = new Set();
  for (const [token, n] of caps) if (n >= 2 * (lows.get(token) || 0)) names.add(token);
  return names;
}

// "AI-" and a plain word ("AI-powered", "AI-generated"; "AI-Powered" in a Title Case headline): a
// description, not a name, though its inner capital makes it look like one.
const AI_COMPOUND = /^A\.?I\.?[-–]\p{Ll}+$/u;
const AI_COMPOUND_TITLE_CASE = /^A\.?I\.?[-–]\p{Lu}\p{Ll}+$/u;
// A bare number and what may come right after it in a version ("Llama 5", "Gemini 3.5's", "(Sora 3)"):
// the end, a space or closing punctuation, but not a share ("25%", "50 percent"), a magnitude ("5
// billion"), nor a comma or dot and more digits ("2,000").
const VERSION = /(\S+)\s(\d+(?:\.\d+)?)(?![\d%]|[.,]\d|\s*(?:%|percent\b|per\s?cent\b|pct\b|[mb]illion\b|trillion\b|[mb]n\b|trn\b))(?=$|[\s)\]:;!?'"’”.,])/giu;
// A product tier between a name and its version ("AirPods Pro 3", "Vision Pro 2").
const TIER_WORDS = new Set(['pro', 'ultra', 'plus', 'mini', 'max']);
// A month before a number is a date ("December 10"), not a version.
const MONTHS = new Set(['january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec']);

/**
 * A headline's significant words and which of them are names or numbers as written in it:
 * a number (not a bare year), an inner capital (OpenAI), an all-capitals word (TSMC) in a headline
 * that isn't all capitals, or a capitalised word that is a name (properNouns) or that sits mid-
 * sentence in a headline that isn't Title Case. Never a name: the word after a plain number in a split
 * hyphenated word ("point" in "10-Point", "eleven" in "7-Eleven"), which goes in `afterNumber`, and
 * "AI-" and a plain word ("AI-powered"), which goes in `described`. (matchTitles takes the numbers in
 * `names` as names only when they name something: "gpt6" does, "100m", "2nm" and "q3" don't, and nor
 * do generic words like "ceo" or "pro"; see nameless.)
 * Its versions are the bare numbers ("5", "3.5") that come right after a name in the title, with one
 * space between ("Llama 5", "Sora 3", "Gemini 3.5", "iPhone 17"), or with a tier word between
 * ("AirPods Pro 3", "Vision Pro 2"): not an amount ("$500", "€5", "5 billion"), a share ("25%", "50
 * percent") or a count with a comma ("2,000"), nor a number after a word that isn't a name ("cuts 500
 * jobs", or "Cuts 500 Jobs" in Title Case), after a possessive ("Acme's 50 stores") or after a month
 * ("December 10").
 * @param {string} title
 * @param {{ names?: Set<string>, extra?: string }} [options] extra: words added as plain tokens (a
 *   company's own post, which rarely names the company: its label)
 * @returns {{ tokens: Set<string>, names: Set<string>, versions: Set<string>, described: Set<string>, afterNumber: Set<string> }}
 *   described: the "AI-powered" tokens, never a name in this title and never the word that says what
 *   happened in matchTitles; afterNumber: the words split off after a plain number, which never anchor
 *   a match, even against a title that names them ("10-Point" and "Check Point")
 */
export function titleTokens(title, { names = new Set(), extra = '' } = {}) {
  const words = rawWords(title);
  const titleCase = isTitleCase(words);
  const letters = words.join('').replace(/[^\p{L}]/gu, '');
  const shouting = letters.length > 0 && letters.replace(/[^\p{Lu}]/gu, '').length / letters.length > 0.6;
  const tokens = new Set();
  const nameTokens = new Set();
  const describedTokens = new Set();
  const afterNumberTokens = new Set();
  words.forEach((word, i) => {
    const parts = tokensOf(word);
    const whole = parts.length === 1;
    // "10-Point", "7-Eleven": split after a plain number, the word after it is never a name.
    const afterNumber = !whole && /^\d/.test(word) && isPlainNumber(parts[0]);
    parts.forEach((token, j) => {
      tokens.add(token);
      const number = /\d/.test(token) && !YEAR.test(token);
      const capital = whole ? word : word.split(/[-–]/).find((p) => tokensOf(p)[0] === token) || '';
      const described = AI_COMPOUND.test(capital) || (titleCase && AI_COMPOUND_TITLE_CASE.test(capital));
      if (described) describedTokens.add(token);
      if (afterNumber && j > 0) afterNumberTokens.add(token);
      const named = !shouting && !described && !(afterNumber && j > 0) &&
        (innerUpper(capital) || allUpper(capital) || (startsUpper(capital) && (names.has(token) || (!titleCase && i > 0))));
      if (number || named) nameTokens.add(token);
    });
  });
  const text = cleanText(title);
  const versions = new Set();
  const nameBefore = (chunk) => {
    if (!chunk || !/[\p{L}\p{N}]$/u.test(chunk) || /['’]s$/u.test(chunk)) return ''; // "Acme: 5", "US$ 5", "Acme's 50 stores"
    const word = rawWords(chunk).at(-1) || '';
    const name = tokensOf(word).at(-1) || '';
    return hasUpper(word) ? name : '';
  };
  for (const match of text.matchAll(VERSION)) {
    let name = nameBefore(match[1]);
    // A tier word between the name and the number ("AirPods Pro 3", "Vision Pro 2"): the name is one word further back.
    if (TIER_WORDS.has(name)) name = nameBefore(text.slice(0, match.index).match(/(\S+)\s$/)?.[1]);
    if (name && nameTokens.has(name) && !/\d/.test(name) && !nameless(name) && !MONTHS.has(name)) versions.add(singleToken(match[2]));
  }
  for (const word of rawWords(extra)) for (const token of tokensOf(word)) tokens.add(token);
  return { tokens, names: nameTokens, versions, described: describedTokens, afterNumber: afterNumberTokens };
}

/**
 * Each token's weight: how rare it is among today's candidates, ln((N + 1) / (df + 0.5)), where df
 * is how many of them have the token. A token no candidate has gets the weight of df 0.
 * @param {Iterable<Set<string>>} tokenSets
 */
export function buildIdf(tokenSets) {
  const df = new Map();
  let n = 0;
  for (const set of tokenSets) {
    n++;
    for (const t of set) df.set(t, (df.get(t) || 0) + 1);
  }
  const weight = (t) => Math.log((n + 1) / ((df.get(t) || 0) + 0.5));
  return { weight, size: n };
}

const sumWeights = (set, weight) => {
  let total = 0;
  for (const t of set) total += weight(t);
  return total;
};

/**
 * Whether two headlines are about the same story (see the rule at the top). Both tiers need a shared
 * name: a shared token that is a name in either title and isn't nameless (a plain number, a generic
 * word, a standard, a round's letter: see nameless). Nameless tokens still count as shared words and
 * for weight. An "AI-powered" word (`described` in either title) is never the looser tier's word that
 * says what happened (it is a name only where a sentence-case title spells it like one, "AI-Media").
 * A word split off after a number (`afterNumber` in either title: "point" from "10-Point") is never
 * the name, even where the other title names it ("Check Point"). Both still count as shared words and
 * for weight.
 * @param {{ tokens: Set<string>, names: Set<string>, versions?: Set<string>, described?: Set<string>, afterNumber?: Set<string> }} a
 * @param {{ tokens: Set<string>, names: Set<string>, versions?: Set<string>, described?: Set<string>, afterNumber?: Set<string> }} b
 * @param {{ weight: (t: string) => number }} idf
 * @returns {{ ok: boolean, score: number, shared: string[] }} score: the shared weight over the smaller
 *   title's (0 when they share fewer than 2 words or no name)
 */
export function matchTitles(a, b, idf) {
  const shared = [...a.tokens].filter((t) => b.tokens.has(t)).sort();
  const no = { ok: false, score: 0, shared };
  if (shared.length < MIN_SHARED_TOKENS) return no;
  const afterNumber = (t) => Boolean(a.afterNumber?.has(t) || b.afterNumber?.has(t));
  if (!shared.some((t) => (a.names.has(t) || b.names.has(t)) && !nameless(t, shared) && !afterNumber(t))) return no;
  const sharedWeight = shared.reduce((sum, t) => sum + idf.weight(t), 0);
  const wa = sumWeights(a.tokens, idf.weight);
  const wb = sumWeights(b.tokens, idf.weight);
  const smaller = Math.min(wa, wb);
  const larger = Math.max(wa, wb);
  if (smaller <= 0) return no;
  const score = sharedWeight / smaller;
  // A short title wholly inside a longer one, sharing a number ("Introducing GPT-6" or "Introducing
  // Llama 5" on the lab's own blog, "OpenAI's GPT-6 model launches with a new reasoning mode") is the
  // same story however long the other title runs (it shares a name too, checked above). The number is
  // a name with a number in it ("gpt6"), or a bare number that is a version in both titles ("Llama 5":
  // see titleTokens), not a year. An amount, a measure or a period isn't enough ("Acme raises $50M",
  // "Acme cuts 2,000 jobs" or "Acme cuts 25% of staff" inside a long headline about the same): such a
  // pair still needs the larger title's share.
  const contained = shared.length === Math.min(a.tokens.size, b.tokens.size);
  const version = (t) => Boolean(a.versions?.has(t) && b.versions?.has(t));
  const numbered = shared.some((t) => /\d/.test(t) && !YEAR.test(t) && (BARE_NUMBER.test(t) ? version(t) : !nameless(t, shared)));
  const strict = score >= MIN_SHARE_OF_SMALLER && (sharedWeight / larger >= MIN_SHARE_OF_LARGER || (contained && numbered));
  const described = (t) => Boolean(a.described?.has(t) || b.described?.has(t));
  const what = shared.some((t) => !a.names.has(t) && !b.names.has(t) && !described(t));
  const loose = shared.length >= LOOSE_MIN_SHARED_TOKENS && score >= LOOSE_MIN_SHARE_OF_SMALLER && sharedWeight / larger >= LOOSE_MIN_SHARE_OF_LARGER && (what || shared.length >= LOOSE_ALL_NAMES_MIN_SHARED);
  return { ok: strict || loose, score, shared };
}

// ---- Groups -----------------------------------------------------------------------------

/** Best tier first, then the earliest, then by link: the order items seed groups in, and the lead's rule. */
export function byTierThenTime(a, b) {
  return TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || (a.time ?? Infinity) - (b.time ?? Infinity) || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);
}

/**
 * Gives each candidate its title's tokens, with today's proper names and weights. Tier A posts (a
 * company's or a lab's own) also get their source's label as tokens, since "Introducing GPT-6" on
 * openai.com is about OpenAI without saying so.
 * @param {object[]} items the candidates (the showable items)
 * @param {{ corpus?: object[] }} [options] every item collected today (the candidates by default):
 *   their headlines and excerpts show which words are names, and their sources' labels are names too
 * @returns {{ entries: { item: object, tokens: Set<string>, names: Set<string>, versions: Set<string>, described: Set<string>, afterNumber: Set<string> }[], idf: { weight: Function, size: number } }}
 */
export function prepare(items, { corpus = items } = {}) {
  const names = properNouns(corpus.flatMap((item) => [item.title, item.excerpt || '']));
  for (const name of KNOWN_NAMES) names.add(name);
  // A source's label is a name when it is one word ("Pandaily") or written like one ("OpenAI", "NVIDIA").
  for (const item of corpus) {
    const words = rawWords(item.label || '');
    for (const word of words) if (words.length === 1 || innerUpper(word) || allUpper(word)) for (const token of tokensOf(word)) names.add(token);
  }
  const entries = items.map((item) => ({ item, ...titleTokens(item.title, { names, extra: item.tier === 'A' ? item.label : '' }) }));
  const idf = buildIdf(entries.map((e) => e.tokens));
  return { entries, idf };
}

/**
 * Greedy, seed-based grouping. Items go in tier-then-time order; each joins the group whose seed
 * (first item) it matches best, provided that group has no item from its outlet yet; otherwise it
 * starts a new group.
 * @param {{ item: object, tokens: Set<string>, names: Set<string> }[]} entries from prepare()
 * @param {{ weight: Function }} idf
 * @returns {{ seed: object, members: { entry: object, score: number }[] }[]} members in the order they joined (the seed first)
 */
export function groupEntries(entries, idf) {
  const groups = [];
  const ordered = [...entries].sort((x, y) => byTierThenTime(x.item, y.item));
  for (const entry of ordered) {
    let best = null;
    for (const group of groups) {
      if (group.outlets.has(entry.item.outlet)) continue;
      const m = matchTitles(group.seed, entry, idf);
      if (m.ok && (!best || m.score > best.score)) best = { group, score: m.score };
    }
    if (best) {
      best.group.members.push({ entry, score: best.score });
      best.group.outlets.add(entry.item.outlet);
    } else {
      groups.push({ seed: entry, members: [{ entry, score: 1 }], outlets: new Set([entry.item.outlet]) });
    }
  }
  return groups.map(({ seed, members }) => ({ seed, members }));
}

// ---- Region and kind --------------------------------------------------------------------

// Words that place a story, matched as whole words. Case-sensitive lists are for words that are
// also ordinary English ("US", "Meta", "Apple").
const words = (list) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${list.join('|')})(?=$|[^\\p{L}\\p{N}])`, 'giu');
const exact = (list) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${list.join('|')})(?=$|[^\\p{L}\\p{N}])`, 'gu');
export const REGION_WORDS = Object.freeze({
  china: [
    words(['china', 'chinese', 'beijing', 'shanghai', 'shenzhen', 'hangzhou', 'guangzhou', 'xi jinping', 'miit',
      'alibaba', 'qwen', 'deepseek', 'baidu', 'ernie', 'tencent', 'hunyuan', 'bytedance', 'doubao', 'seedance', 'tiktok', 'huawei',
      'xiaomi', 'kimi', 'zhipu', 'z\\.ai', 'glm-?\\d[\\w.]*', 'minimax', 'unitree', 'ubtech', 'agibot', 'byd', 'smic', 'cambricon',
      'iflytek', 'sensetime', 'megvii', 'stepfun', 'baichuan', 'meituan', 'kuaishou', 'kling', 'xpeng', 'li auto', 'horizon robotics',
      'hikvision', 'lenovo', 'yuanbao', '36kr']),
    exact(['PRC', 'CCP', 'CAC', 'NIO', 'Ascend', 'Manus', 'Moonshot']),
  ],
  eu: [
    words(['european union', 'european commission', 'european parliament', 'brussels', 'ai act', 'gdpr', 'digital markets act', 'digital services act',
      'europe', 'european', 'mistral', 'aleph alpha', 'helsing', 'asml', 'eurostack']),
    exact(['EU', 'DMA', 'DSA']),
  ],
  us: [
    words(['united states', 'american', 'white house', 'congress', 'senate', 'senators?', 'house republicans', 'house democrats', 'pentagon',
      'trump', 'commerce department', 'department of commerce', 'bureau of industry and security', 'federal register', 'federal trade commission',
      'justice department', 'department of justice', 'nist', 'caisi', 'washington', 'california', 'new york', 'texas', 'silicon valley',
      'openai', 'chatgpt', 'anthropic', 'claude', 'google', 'gemini', 'deepmind', 'alphabet', 'microsoft', 'copilot', 'nvidia', 'intel', 'amd',
      'tesla', 'xai', 'grok', 'ibm', 'oracle', 'salesforce', 'qualcomm', 'broadcom', 'micron', 'palantir', 'perplexity', 'coreweave',
      'databricks', 'cerebras', 'scale ai', 'anduril', 'waymo', 'spacex', 'starlink', 'meta platforms', 'facebook', 'instagram', 'whatsapp']),
    exact(['US', 'USA', 'FTC', 'FCC', 'SEC', 'DOJ', 'BIS', 'Meta', 'Apple', 'Amazon', 'AWS']),
  ],
  // Elsewhere: the other countries the desk's sources cover, by name (the lowest in a tie).
  other: [
    words(['canada', 'canadian', 'ottawa', 'ontario', 'quebec', 'britain', 'british', 'england', 'scotland', 'united kingdom', 'india', 'indian',
      'japan', 'japanese', 'tokyo', 'south korea', 'korea', 'korean', 'seoul', 'taiwan', 'taiwanese', 'israel', 'israeli', 'saudi', 'emirates', 'uae',
      'qatar', 'australia', 'australian', 'brazil', 'brazilian', 'singapore', 'indonesia', 'vietnam', 'mexico', 'nigeria', 'kenya', 'africa', 'african']),
    exact(['UK']),
  ],
});
/**
 * Names known without looking: the one-word places, companies and labs in the region lists, plus a
 * few more that place nothing. (A capital letter alone can't tell a name in a Title Case headline.)
 */
export const KNOWN_NAMES = new Set([
  ...['china', 'chinese', 'beijing', 'shanghai', 'shenzhen', 'hangzhou', 'alibaba', 'qwen', 'deepseek', 'baidu', 'tencent', 'bytedance', 'tiktok',
    'huawei', 'xiaomi', 'moonshot', 'kimi', 'zhipu', 'minimax', 'unitree', 'ubtech', 'byd', 'smic', 'cambricon', 'europe', 'european', 'brussels',
    'mistral', 'asml', 'american', 'congress', 'senate', 'pentagon', 'trump', 'washington', 'california', 'texa', 'openai', 'chatgpt',
    'anthropic', 'claude', 'google', 'gemini', 'deepmind', 'alphabet', 'microsoft', 'copilot', 'nvidia', 'intel', 'amd', 'tesla', 'xai', 'grok',
    'ibm', 'oracle', 'salesforce', 'qualcomm', 'broadcom', 'micron', 'palantir', 'perplexity', 'coreweave', 'databricks', 'cerebras', 'waymo',
    'spacex', 'meta', 'apple', 'amazon', 'aws', 'usa', 'eu', 'uk', 'britain', 'india', 'japan', 'korea', 'canada', 'taiwan', 'tsmc', 'samsung',
    'softbank', 'cohere', 'arm', 'sk', 'hynix', 'llama', 'siri', 'iphone', 'android', 'windows', 'azure'],
]);
const HEADLINE_WEIGHT = 3;
const HINT_WEIGHT = 2;
// Ties go to the narrower story: most stories mention a US company, so the US wins only outright.
const REGION_TIE_ORDER = ['china', 'eu', 'us', 'other'];

function countMatches(text, patterns) {
  let n = 0;
  for (const re of patterns) {
    re.lastIndex = 0;
    n += (String(text).match(re) || []).length;
  }
  return n;
}

/**
 * A group's region, us | china | eu | global | other: the region words in its headlines (counted
 * three times) and excerpts, plus each item's source region_hint (counted twice); the highest wins,
 * ties go china, eu, us, other ("other" is another country by name: Canada, the UK, India, Japan...).
 * Nothing found: global.
 * @param {object[]} items the group's items
 */
export function regionOf(items) {
  const score = { china: 0, us: 0, eu: 0, other: 0 };
  for (const item of items) {
    const title = normalText(item.title);
    const excerpt = normalText(item.excerpt || '');
    for (const region of ['china', 'us', 'eu', 'other']) {
      score[region] += HEADLINE_WEIGHT * countMatches(title, REGION_WORDS[region]) + Math.min(5, countMatches(excerpt, REGION_WORDS[region]));
    }
    if (item.regionHint && item.regionHint !== 'global' && Object.hasOwn(score, item.regionHint)) score[item.regionHint] += HINT_WEIGHT;
  }
  let best = 'global';
  let top = 0;
  for (const region of REGION_TIE_ORDER) {
    if (score[region] > top) {
      best = region;
      top = score[region];
    }
  }
  return best;
}

export const KIND_WORDS = Object.freeze([
  ['deal', words(['raises?', 'raised', 'raising', 'funding', 'series [a-h]\\d?', 'seed round', 'funding rounds?', 'acquires?', 'acquired', 'acquisition',
    'buys', 'bought', 'merger', 'merges?', 'ipo', 'valuation', 'valued', 'invests?', 'investment', 'stake'])],
  ['policy', words(['rules?', 'ruling', 'laws?', 'bans?', 'banned', 'export controls?', 'export rules?', 'regulators?', 'regulation', 'regulates?',
    // A bill only in a law's sense ("passes AI safety bill", "bill to ban"), never "Bill Gates".
    '(?:pass(?:es|ed)?|signs?|signed|introduces?|introduced|vetoe?s|vetoed|backs?|advances?|kills?|blocks?) (?:an? |the |its |new )?(?:[\\w-]+ ){0,3}?bills?',
    'bills? (?:to|would|that|requiring|banning|aimed)', '(?:ai|safety|privacy|chips?|state|federal) bills?',
    // Fined, or a fine by someone or of a sum; never "fine-tuning" or "fine".
    'court', 'judge', 'lawsuit', 'sues?', 'sued', 'antitrust', 'fined', 'fines', 'fine(?= by\\b| [$€£])', '(?:\\d[\\d.,]*\\s?(?:k|m|bn|b|million|billion)|record|eu|antitrust|privacy|gdpr) fine(?![-\\s]?tun)', '(?:hit|slapped|slaps|faces?|facing|pays?|paid|imposes?|imposed|levies|levied|appeals?|appealed) (?:\\S+ ){0,4}?fine(?![-\\s]?tun)', 'probe', 'investigation', 'ai act', 'entity list', 'sanctions?', 'tariffs?',
    'legislation', 'lawmakers?', 'senate', 'congress', 'executive order', 'policy', 'governance', 'compliance'])],
  // A sum of money alone means a deal, after the policy words ("fined Meta $1.3 billion" is policy).
  ['deal', words(['\\$\\d+(?:\\.\\d+)?\\s?(?:m|b|bn|million|billion)'])],
  ['research', words(['study', 'studies', 'paper', 'papers', 'researchers?', 'research', 'benchmarks?', 'scientists?', 'dataset', 'preprint', 'findings?', 'evaluation'])],
  // Not "since debut" (a share price) and not "open source" the noun (an opinion piece): only the verb.
  ['launch', words(['launch(?:es|ed|ing)?', 'unveil(?:s|ed|ing)?', 'release[sd]?', 'releasing', 'introduc(?:es|ed|ing)', '(?<!since )(?<!since its )debut(?:s|ed)?',
    'rolls? out', 'ships?', 'announc(?:es|ed)', 'available', 'open-sources', 'open-sourced', 'open-sourcing', 'open sources', 'open sourced', '(?:is|are|now|goes|went) (?:now |fully )?open[- ]source', 'arrives?'])],
]);

/**
 * A group's kind, launch | policy | research | deal | event: keyword rules on its headlines (the
 * lead's counts twice). The first rule a headline meets decides its vote, in the order deal words,
 * policy, a sum of money (deal), research, launch; the most votes win, ties in that order. No rule met: event.
 * @param {object[]} items the group's items, the lead first
 */
export function kindOf(items) {
  const votes = new Map();
  items.forEach((item, i) => {
    for (const [kind, re] of KIND_WORDS) {
      re.lastIndex = 0;
      if (re.test(String(item.title))) {
        votes.set(kind, (votes.get(kind) || 0) + (i === 0 ? 2 : 1));
        break;
      }
    }
  });
  let best = 'event';
  let top = 0;
  for (const [kind] of KIND_WORDS) {
    if ((votes.get(kind) || 0) > top) {
      best = kind;
      top = votes.get(kind);
    }
  }
  return best;
}

// ---- Score and pick ---------------------------------------------------------------------

/** Freshness of a group from its newest item: exp(-ageHours / 36), 1 for anything not in the past. */
export function freshness(items, nowMs) {
  const newest = Math.max(...items.map((i) => (typeof i.time === 'number' ? i.time : -Infinity)));
  if (!Number.isFinite(newest)) return 0;
  const ageHours = Math.max(0, (nowMs - newest) / 3_600_000);
  return Math.exp(-ageHours / FRESHNESS_HOURS);
}

/** The sum over distinct outlets of their best tier's weight. */
export function outletWeight(items) {
  const best = new Map();
  for (const item of items) {
    const w = TIER_WEIGHT[item.tier] ?? 0;
    if (!best.has(item.outlet) || w > best.get(item.outlet)) best.set(item.outlet, w);
  }
  return [...best.values()].reduce((a, b) => a + b, 0);
}

export function scoreItems(items, region, nowMs) {
  return outletWeight(items) * freshness(items, nowMs) * (REGION_WEIGHT[region] ?? 1);
}

/** The story id: "n" and 10 hex characters of the lead link's sha1, so a rerun gives the same id. */
export function storyId(leadUrl) {
  return `n${crypto.createHash('sha1').update(String(leadUrl)).digest('hex').slice(0, 10)}`;
}

/**
 * Picks the stories: the highest scores first, at most 10, a near repeat of one already picked
 * skipped (its lead's title matches an item of a picked story by matchTitles, the grouping's own
 * rule, so a shared amount, measure, period or generic word alone never makes one: the same story split in two). When
 * a China story is eligible and none made the 10, the best one takes the 10th place.
 * @param {object[]} candidates each { score, region, items, entries } (eligible, not repeats)
 * @param {{ weight: Function }} idf
 * @returns {object[]} in rank order
 */
export function pickStories(candidates, idf, max = MAX_PICKED) {
  const ranked = [...candidates].sort((a, b) => b.score - a.score || byTierThenTime(a.items[0], b.items[0]));
  const picked = [];
  const nearRepeat = (c, list) => list.some((p) => p.entries.some((e) => matchTitles(c.entries[0], e, idf).ok));
  const usable = [];
  for (const c of ranked) {
    if (nearRepeat(c, usable)) continue;
    usable.push(c);
  }
  picked.push(...usable.slice(0, max));
  if (picked.length === max && !picked.some((c) => c.region === 'china')) {
    const china = usable.slice(max).find((c) => c.region === 'china');
    if (china) picked[max - 1] = china;
  }
  return picked;
}

// ---- The edition ------------------------------------------------------------------------

/** A headline as the edition carries it: plain text, cut at a word to 160 characters with "…". */
export function headlineOf(title) {
  return cutText(cleanText(title), MAX_HEADLINE);
}

/**
 * One story in the edition's shape: no summary, why or skeptic (the agent adds those later).
 * @param {object} c a picked candidate: { items (the lead first, one per outlet), region, kind }
 * @param {number} rank 1 to 10
 */
export function storyOf(c, rank) {
  const lead = c.items[0];
  return {
    id: storyId(lead.url),
    rank,
    headline: headlineOf(lead.title),
    date: typeof lead.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(lead.date) ? lead.date : '',
    region: c.region,
    kind: c.kind,
    sources: c.items.slice(0, MAX_SOURCES).map((item) => ({ name: cutText(cleanText(item.label), MAX_LABEL), url: item.url })),
  };
}

/** The desk's note: how it was made, and plainly why when there are fewer than 3 stories. At most 300 characters. */
export function noteFor({ stories, answered, tried }) {
  const made = `Picked by code from ${answered} of ${tried} sources today: headlines and links only for now. Summaries and analysis come once the News agent is set up.`;
  let note = made;
  if (stories === 0) note = `No story had two independent free sources today. ${made}`;
  else if (stories < TOP_STORIES) note = `Only ${stories === 1 ? '1 story' : `${stories} stories`} had two independent free sources today. ${made}`;
  return cutText(note, MAX_NOTE);
}

/**
 * The whole editing step, from the collector's items to an edition.
 * @param {object} options
 * @param {object[]} options.items the collector's items
 * @param {number} options.nowMs
 * @param {string} options.date the edition's day (Toronto)
 * @param {Set<string>} [options.recentLinks] every source link of the editions from the last 7 days (not today's)
 * @param {number} options.answered sources that answered, for the note
 * @param {number} options.tried sources fetched, for the note
 * @param {boolean} [options.pageCheck] the links will be checked (link-check.js), so mostly-free
 *   items with a short excerpt take part, pending their page check
 * @param {(item: object) => boolean} [options.linkOk] false drops an item's link (it failed its
 *   check, or wasn't checked when only checked links may show)
 * @param {object} [options.prepared] prepareGroups(items)'s result, to re-pick over the same groups
 * @returns {{ edition: object, picked: object[], groups: object[], eligible: number, repeats: number }}
 *   picked: the chosen candidates with { id, score, region, kind, items (the shown ones, the lead
 *   first), group (the group it came from) }; groups: every group, for the work log
 */
export function edit({ items, nowMs, date, recentLinks = new Set(), answered, tried, pageCheck = false, linkOk = () => true, prepared = null }) {
  const { idf, groups } = prepared ?? prepareGroups(items, { pageCheck });
  const candidates = [];
  let repeats = 0;
  for (const group of groups) {
    const all = group.members.map((m) => m.entry);
    if (all.some((e) => recentLinks.has(e.item.url))) {
      if (all.length > 1) repeats++;
      continue;
    }
    // The lead: the best tier, then the earliest, among the links still standing. A count-only item
    // is never shown (so never checked): it adds to the score, never to the 2 outlets.
    const live = all.filter((e) => e.item.countOnly === true || linkOk(e.item)).sort((x, y) => byTierThenTime(x.item, y.item));
    const shown = live.filter((e) => e.item.countOnly !== true).map((e) => e.item);
    if (new Set(shown.map((i) => i.outlet)).size < MIN_OUTLETS) continue;
    const liveItems = live.map((e) => e.item);
    const region = regionOf(liveItems);
    const counted = liveItems.filter((i) => i.countOnly === true);
    candidates.push({ group, entries: live, items: shown, region, kind: kindOf([...shown, ...counted]), score: scoreItems(liveItems, region, nowMs) });
  }
  const picked = pickStories(candidates, idf).map((c) => ({ ...c, id: storyId(c.items[0].url) }));
  const stories = picked.map((c, i) => storyOf(c, i + 1));
  const edition = {
    desk: 'news',
    edition: date,
    note: noteFor({ stories: Math.min(stories.length, TOP_STORIES), answered, tried }),
    stories: stories.slice(0, TOP_STORIES),
    more: stories.slice(TOP_STORIES),
  };
  return { edition, picked, groups, eligible: candidates.length, repeats };
}

/** Prepares and groups the showable (and count-only) items once (the link check re-picks over the same groups). */
export function prepareGroups(items, { pageCheck = false } = {}) {
  const showable = items.filter((item) => {
    const s = showability(item);
    return s === 'yes' || s === 'count' || (pageCheck && s === 'page');
  });
  const { entries, idf } = prepare(showable, { corpus: items });
  return { entries, idf, groups: groupEntries(entries, idf) };
}

/** The links of an edition (stories and more), for the repeats rule. */
export function editionLinks(edition) {
  const links = [];
  if (!edition || typeof edition !== 'object') return links;
  for (const list of ['stories', 'more']) {
    if (!Array.isArray(edition[list])) continue;
    for (const story of edition[list].slice(0, 20)) {
      if (!story || !Array.isArray(story.sources)) continue;
      for (const source of story.sources.slice(0, 20)) if (source && typeof source.url === 'string') links.push(source.url);
    }
  }
  return links;
}
