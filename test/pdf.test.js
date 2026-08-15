import assert from 'node:assert/strict';
import test from 'node:test';

import { plainText } from '../src/extractors/common.js';
import { extractFromTextItems } from '../src/extractors/pdf.js';

/**
 * Build a pdf.js text item. `y` is the baseline in PDF coordinates, which grow
 * upwards from the bottom of the page — the source of most off-by-one thinking
 * in this module.
 */
function item(text, x, y, { size = 11, width } = {}) {
  return {
    str: text,
    width: width ?? text.length * size * 0.5,
    height: size,
    transform: [size, 0, 0, size, x, y],
  };
}

/** Lines top to bottom, at a constant pitch — an ordinary page of prose. */
function page(lines, { x = 72, top = 770, pitch = 15, size = 11 } = {}) {
  return lines.map((text, index) => item(text, x, top - index * pitch, { size }));
}

test('reads lines down the page and words across each line', () => {
  const extraction = extractFromTextItems([
    page(['The party of the first part', 'shall indemnify the second party.']),
  ]);
  assert.equal(plainText(extraction), 'The party of the first part\nshall indemnify the second party.');
  assert.equal(extraction.paragraphs.length, 1, 'a wrapped line is not a new paragraph');
  assert.equal(extraction.pageCount, 1);
  assert.equal(extraction.textLayerEmpty, false);
});

test('orders runs that the content stream emitted out of order', () => {
  // Producers routinely emit text in whatever order suits their layout engine.
  const items = [
    item('second', 200, 700),
    item('fourth', 200, 685),
    item('first', 72, 700),
    item('third', 72, 685),
  ];
  const extraction = extractFromTextItems([items]);
  assert.deepEqual(extraction.words.map((w) => w.text), ['first', 'second', 'third', 'fourth']);
});

test('treats slightly different baselines as one line', () => {
  // Subscripts, inline symbols and kerned runs sit a fraction off the baseline.
  const extraction = extractFromTextItems([
    [item('EUR', 72, 700), item('4,500', 100, 700.4), item('per month', 140, 699.6)],
  ]);
  assert.equal(extraction.paragraphs.length, 1);
  assert.deepEqual(extraction.words.map((w) => w.text), ['EUR', '4,500', 'per', 'month']);
});

test('starts a paragraph where the vertical gap jumps', () => {
  const items = [
    ...page(['1. Definitions'], { top: 770 }),
    ...page(['"Agreement" means this agreement,', 'including its schedules.'], { top: 730 }),
  ];
  const extraction = extractFromTextItems([items]);
  assert.equal(extraction.paragraphs.length, 2);
  assert.equal(plainText(extraction), '1. Definitions\n"Agreement" means this agreement,\nincluding its schedules.');
});

test('joins a word broken across lines by a hyphen', () => {
  const extraction = extractFromTextItems([
    page(['The parties agree to in-', 'demnify each other.']),
  ]);
  assert.match(plainText(extraction), /indemnify/);
  assert.ok(
    !extraction.words.some((w) => w.text === 'in' || w.text === 'demnify'),
    'the two halves should not survive as separate words',
  );
});

test('keeps a dash that is not a hyphenation', () => {
  // The next line starts with a capital, so the dash joins two things rather
  // than splitting one word.
  const extraction = extractFromTextItems([page(['Purchaser -', 'Seller relationship'])]);
  assert.match(plainText(extraction), /Purchaser -\s*Seller/);
});

test('gives every word a box on its page', () => {
  const extraction = extractFromTextItems([page(['alpha beta'], { x: 72, top: 700, size: 12 })]);
  const [alpha, beta] = extraction.words;
  assert.equal(alpha.page, 1);
  assert.equal(alpha.x, 72);
  assert.equal(alpha.y, 700);
  assert.equal(alpha.height, 12);
  assert.ok(alpha.width > 0);
  assert.ok(beta.x > alpha.x + alpha.width * 0.5, 'the second word sits to the right of the first');
});

test('numbers pages from one and starts a paragraph on each', () => {
  const extraction = extractFromTextItems([
    page(['Page one text.']),
    page(['Page two text.']),
  ]);
  assert.equal(extraction.pageCount, 2);
  assert.deepEqual(extraction.paragraphs.map((p) => p.page), [1, 2]);
  assert.deepEqual([...new Set(extraction.words.map((w) => w.page))], [1, 2]);
});

test('flags a PDF with no text layer as a scan', () => {
  const extraction = extractFromTextItems([[], []]);
  assert.equal(extraction.textLayerEmpty, true);
  assert.deepEqual(extraction.warnings.map((w) => w.code), ['scannedPdf']);
  assert.deepEqual(extraction.words, []);
});

test('flags a PDF whose text layer is suspiciously thin', () => {
  const extraction = extractFromTextItems([page(['Page 1'])]);
  assert.deepEqual(extraction.warnings.map((w) => w.code), ['thinTextLayer']);
});

test('ignores whitespace-only and malformed items', () => {
  const extraction = extractFromTextItems([
    [item('real text here', 72, 700), item('   ', 200, 700), { str: '' }, null, { notAnItem: true }],
  ]);
  assert.equal(plainText(extraction), 'real text here');
});

test('separates runs that have a visible gap between them', () => {
  // A table row: two cells on the same baseline, far apart.
  const extraction = extractFromTextItems([
    [item('Advisory', 72, 700), item('EUR 250', 300, 700)],
  ]);
  assert.equal(plainText(extraction), 'Advisory EUR 250');
});

test('does not insert a space where a word was split into runs', () => {
  // Kerning pairs and font switches split words mid-glyph-run; the pieces sit
  // exactly adjacent, so nothing should be inserted between them.
  const extraction = extractFromTextItems([
    [item('inde', 72, 700, { width: 22 }), item('mnity', 94, 700, { width: 26 })],
  ]);
  assert.equal(plainText(extraction), 'indemnity');
});

test('handles a page whose text is all on one baseline', () => {
  const extraction = extractFromTextItems([[item('single line only', 72, 400)]]);
  assert.equal(plainText(extraction), 'single line only');
  assert.equal(extraction.paragraphs.length, 1);
});
