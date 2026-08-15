import assert from 'node:assert/strict';
import test from 'node:test';

import { diffWords } from '../src/diff.js';
import { extractText } from '../src/extractors/text.js';
import { buildReport, escapeHtml, groupParagraphs, mergeWords } from '../src/report.js';

const bytes = (str) => new TextEncoder().encode(str);

/** Extract both sides and diff them, as the app does. */
function compare(sourceA, sourceB) {
  const a = extractText(bytes(sourceA));
  const b = extractText(bytes(sourceB));
  const diff = diffWords(a.words.map((w) => w.text), b.words.map((w) => w.text));
  return { a, b, diff };
}

test('escapes everything that could break out of the markup', () => {
  assert.equal(escapeHtml('<script>alert("x") & \'y\'</script>'), '&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;');
});

test('a file name full of markup cannot inject into the report', () => {
  const { a, b, diff } = compare('one', 'two');
  const html = buildReport({
    a,
    b,
    diff,
    names: { a: '<img src=x onerror=alert(1)>.txt', b: 'b.txt' },
    date: 'today',
  });
  assert.ok(!html.includes('<img src=x'), 'the raw tag must not appear');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;.txt'));
});

test('merges the two versions into one marked-up sequence', () => {
  const { a, b, diff } = compare('the fee is ten euro', 'the fee is twenty euro');
  const merged = mergeWords(a, b, diff.ops);
  assert.deepEqual(
    merged.map((word) => `${word.type[0]}:${word.text}`),
    ['e:the', 'e:fee', 'e:is', 'd:ten', 'i:twenty', 'e:euro'],
  );
});

test('an insertion inside a paragraph stays inside it', () => {
  const { a, b, diff } = compare(
    'First clause here.\n\nSecond clause here.',
    'First much longer clause here.\n\nSecond clause here.',
  );
  const blocks = groupParagraphs(mergeWords(a, b, diff.ops));
  assert.equal(blocks.length, 2, 'two paragraphs in, two paragraphs out');
  assert.ok(blocks[0].some((word) => word.type === 'insert'));
});

test('a wholly new paragraph becomes its own paragraph', () => {
  const { a, b, diff } = compare(
    'One.\n\nTwo.',
    'One.\n\nInserted clause.\n\nTwo.',
  );
  const blocks = groupParagraphs(mergeWords(a, b, diff.ops));
  const texts = blocks.map((block) => block.map((word) => word.text).join(' '));
  assert.equal(blocks.length, 3, `expected three paragraphs, got ${JSON.stringify(texts)}`);
  assert.match(texts[1], /Inserted clause/);
  assert.ok(blocks[1].every((word) => word.type === 'insert'));
});

test('a deleted paragraph keeps its place in the merged text', () => {
  const { a, b, diff } = compare('One.\n\nGone.\n\nThree.', 'One.\n\nThree.');
  const blocks = groupParagraphs(mergeWords(a, b, diff.ops));
  assert.equal(blocks.length, 3);
  assert.ok(blocks[1].every((word) => word.type === 'delete'));
});

test('renders a complete standalone document', () => {
  const { a, b, diff } = compare(
    'The fee is EUR 4,500 per month.',
    'The fee is EUR 5,200 per month.',
  );
  const html = buildReport({ a, b, diff, names: { a: 'v1.txt', b: 'v2.txt' }, date: '1 March 2026' });

  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('<title>Redline: v1.txt → v2.txt</title>'));
  assert.ok(html.includes('1 March 2026'));
  assert.ok(html.includes('<del>4,500</del>'));
  assert.ok(html.includes('<ins>5,200</ins>'));
  assert.ok(html.includes('@media print'), 'a print stylesheet is the point of the export');
  assert.ok(!/<script/i.test(html), 'the report must not contain scripts');
  assert.ok(!/https?:\/\//.test(html.replace(/xmlns[^"]*"[^"]*"/g, '')), 'no external references');
});

test('says so when the documents are identical', () => {
  const { a, b, diff } = compare('Same text.', 'Same text.');
  const html = buildReport({ a, b, diff, names: { a: 'a.txt', b: 'b.txt' } });
  assert.ok(html.includes('The two documents are identical.'));
  assert.ok(!html.includes('<ol class="changes">'));
});

test('lists every change with its location', () => {
  const { a, b, diff } = compare('alpha one.\n\nbeta two.', 'alpha ONE.\n\nbeta TWO.');
  const html = buildReport({
    a,
    b,
    diff,
    names: { a: 'a.txt', b: 'b.txt' },
    locations: diff.hunks.map((hunk, index) => `Paragraph ${index + 1}`),
  });
  assert.equal(diff.hunks.length, 2);
  assert.ok(html.includes('Paragraph 1'));
  assert.ok(html.includes('Paragraph 2'));
  assert.ok(html.includes('Changed'));
});

test('preserves the original spacing of the text', () => {
  const { a, b, diff } = compare('Clause  1.\tIndented text.', 'Clause  1.\tIndented prose.');
  const html = buildReport({ a, b, diff, names: { a: 'a', b: 'b' } });
  assert.ok(html.includes('Clause  1.\tIndented'), 'runs of whitespace should survive');
  assert.ok(html.includes('white-space: pre-wrap'), 'and be rendered as written');
});
