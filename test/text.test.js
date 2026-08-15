import assert from 'node:assert/strict';
import test from 'node:test';

import { plainText, tokenize } from '../src/extractors/common.js';
import { decodeText, extractText } from '../src/extractors/text.js';

const bytes = (str) => new TextEncoder().encode(str);

test('strips a UTF-8 BOM', () => {
  assert.equal(decodeText(bytes('﻿Hello')), 'Hello');
  assert.equal(decodeText(bytes('Hello')), 'Hello');
});

test('splits paragraphs on blank lines and keeps soft wraps together', () => {
  const extraction = extractText(
    bytes('First clause,\nwrapped over two lines.\n\nSecond clause.\n'),
  );
  assert.equal(extraction.paragraphs.length, 2);
  assert.equal(plainText(extraction), 'First clause,\nwrapped over two lines.\nSecond clause.');
  assert.deepEqual(
    extraction.words.map((w) => w.text),
    ['First', 'clause', ',', 'wrapped', 'over', 'two', 'lines', '.', 'Second', 'clause', '.'],
  );
});

test('treats CRLF and CR the same as LF', () => {
  const crlf = extractText(bytes('One.\r\n\r\nTwo.\r\n'));
  const lf = extractText(bytes('One.\n\nTwo.\n'));
  assert.deepEqual(crlf.words.map((w) => w.text), lf.words.map((w) => w.text));
  assert.equal(crlf.paragraphs.length, 2);
});

test('tolerates blank lines containing spaces or tabs', () => {
  const extraction = extractText(bytes('One.\n \t \nTwo.'));
  assert.equal(extraction.paragraphs.length, 2);
});

test('preserves the exact spacing of each paragraph', () => {
  const source = 'Clause  1.   Indented\tby a tab.';
  const extraction = extractText(bytes(source));
  const rebuilt = extraction.words.map((w) => w.pre + w.text).join('');
  assert.equal(rebuilt, source);
});

test('labels markdown headings and list items', () => {
  const extraction = extractText(bytes('# Agreement\n\n- first item\n\nBody text.'), { format: 'md' });
  assert.deepEqual(extraction.paragraphs.map((p) => p.kind), ['h', 'li', 'p']);
  assert.equal(extraction.format, 'md');
});

test('keeps markdown syntax as comparable text', () => {
  const extraction = extractText(bytes('The **material** breach.'), { format: 'md' });
  assert.deepEqual(
    extraction.words.map((w) => w.text),
    ['The', '*', '*', 'material', '*', '*', 'breach', '.'],
  );
});

test('handles an empty document and a whitespace-only document', () => {
  assert.deepEqual(extractText(bytes('')).words, []);
  assert.deepEqual(extractText(bytes('   \n\n  \n')).words, []);
  assert.deepEqual(extractText(bytes('')).paragraphs, []);
});

test('drops trailing empty paragraphs but keeps internal ones', () => {
  const extraction = extractText(bytes('One.\n\n\n\nTwo.\n\n\n'));
  assert.equal(extraction.paragraphs.at(-1).end > extraction.paragraphs.at(-1).start, true);
  assert.equal(plainText(extraction), 'One.\n\nTwo.');
});

test('tokenizer keeps numbers, contractions and hyphenated words whole', () => {
  const words = (str) => tokenize(str).map((t) => t.text);
  assert.deepEqual(words('Section 3.1 applies'), ['Section', '3.1', 'applies']);
  assert.deepEqual(words('USD 1,250,000.00'), ['USD', '1,250,000.00']);
  assert.deepEqual(words("the parties don't agree"), ['the', 'parties', "don't", 'agree']);
  assert.deepEqual(words('a well-known term'), ['a', 'well-known', 'term']);
  assert.deepEqual(words('(a) first; (b) second.'), [
    '(', 'a', ')', 'first', ';', '(', 'b', ')', 'second', '.',
  ]);
  assert.deepEqual(words('§ 12 Abs. 3'), ['§', '12', 'Abs', '.', '3']);
});

test('tokenizer handles non-Latin scripts as words, not as punctuation', () => {
  assert.deepEqual(tokenize('Übertragung der Änderungen').map((t) => t.text), [
    'Übertragung', 'der', 'Änderungen',
  ]);
  assert.deepEqual(tokenize('договор № 5').map((t) => t.text), ['договор', '№', '5']);
});

test('reads UTF-16 text when a byte-order mark says so', () => {
  // Older Windows tools still export UTF-16, always with a BOM.
  const encode = (str, littleEndian) => {
    const out = new Uint8Array(2 + str.length * 2);
    out.set(littleEndian ? [0xff, 0xfe] : [0xfe, 0xff]);
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      out[2 + i * 2] = littleEndian ? code & 0xff : code >> 8;
      out[3 + i * 2] = littleEndian ? code >> 8 : code & 0xff;
    }
    return out;
  };

  for (const littleEndian of [true, false]) {
    const extraction = extractText(encode('Clause 1.\n\nClause 2.', littleEndian));
    assert.equal(plainText(extraction), 'Clause 1.\nClause 2.');
    assert.equal(extraction.words[0].text, 'Clause');
  }
});
