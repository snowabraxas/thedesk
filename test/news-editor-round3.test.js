// Round 3 fixes from the review of N9 round 2: fines as policy, Boxing Day and other sale posts,
// "is open source" as a launch, and ASCII-only lowercasing in the page scans.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { kindOf, SHOPPING } from '../agents/news/editor.js';
import { paragraphText } from '../agents/news/link-check.js';

const kind = (title) => kindOf([{ title }]);

describe('news editor: round 3 kind rules', () => {
  test('a fine (the noun) is policy', () => {
    for (const t of ['Apple hit with €1.8 billion EU fine over music streaming', 'Meta faces record fine in Europe over data transfers', 'EU slaps Microsoft with fine for Teams bundling', 'Italy fine by regulator for chatbot']) {
      assert.equal(kind(t), 'policy', t);
    }
  });
  test('fine-tuning and "fine" in other senses are not policy', () => {
    for (const t of ['A startup pays for fine-tuning of open models', 'Fine-tuning gets cheaper with new tools', 'Chip stocks look fine for now']) {
      assert.notEqual(kind(t), 'policy', t);
    }
  });
  test('an AI or state bill is policy', () => {
    assert.equal(kind('California AI safety bill heads to Newsom’s desk'), 'policy');
  });
  test('"is open source" is a launch', () => {
    assert.equal(kind('Huawei Cloud Confirms CloudRobo-WM1.2 Is Open Source on GitCode'), 'launch');
  });
});

describe('news editor: round 3 shopping filter', () => {
  test('sale-day and discount posts are caught', () => {
    for (const t of ['Boxing Day deals: the best tech discounts', 'Boxing Day sale 2026: what to buy', 'Black Friday 2026 live: the biggest discounts on Apple gear', 'Get 50% off ChatGPT Plus', '£200 off the new Pixel Watch', 'Cyber Week deals on GPUs']) {
      assert.ok(SHOPPING.test(t), t);
    }
  });
  test('business news about sales stays news', () => {
    for (const t of ['Black Friday online sales hit a record as shoppers lean on AI assistants', 'Nvidia shares 12% off record after export news', 'Amazon signs compute deal for 100,000 GPUs']) {
      assert.ok(!SHOPPING.test(t), t);
    }
  });
});

describe('link check: round 3 page scan', () => {
  test('a dotted capital I does not shift the cut', () => {
    const { text } = paragraphText('<p>İİİİİİ</p><p>Second paragraph of the article.</p>');
    assert.ok(text.includes('Second paragraph of the article.'), text);
    assert.ok(!text.includes('<p'), text);
  });
});
