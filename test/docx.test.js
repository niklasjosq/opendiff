import assert from 'node:assert/strict';
import test from 'node:test';

import { plainText } from '../src/extractors/common.js';
import { extractDocx } from '../src/extractors/docx.js';
import { parseXml } from './helpers/xml.js';

/** Wrap body XML in the document element, as word/document.xml has it. */
const doc = (body) => parseXml(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
   <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
);

const extract = (body) => extractDocx(doc(body));
const words = (body) => extract(body).words.map((w) => w.text);

const p = (...runs) => `<w:p>${runs.join('')}</w:p>`;
const r = (text, attrs = '') => `<w:r><w:t${attrs}>${text}</w:t></w:r>`;

test('reads paragraphs and runs in order', () => {
  const extraction = extract(
    p(r('The party of the first part')) + p(r('Section 2. ')) + p(r('Term and termination.')),
  );
  assert.equal(plainText(extraction), 'The party of the first part\nSection 2.\nTerm and termination.');
  assert.equal(extraction.format, 'docx');
  assert.equal(extraction.trackedChanges, false);
});

test('joins runs into whole words', () => {
  // Word splits a word across runs whenever formatting or spell-check state
  // changes mid-word; the tokens must not inherit that split.
  assert.deepEqual(words(p(r('inde'), r('mnif'), r('ication'))), ['indemnification']);
});

test('honours xml:space="preserve" and trims runs without it', () => {
  // Word writes xml:space="preserve" whenever a leading or trailing space is
  // meant to be there; without it the whitespace is XML indentation and Word
  // itself drops it, so we do too.
  const preserved = extract(p(r('one ', ' xml:space="preserve"'), r('two')));
  assert.deepEqual(preserved.words.map((w) => w.text), ['one', 'two']);
  assert.equal(preserved.words[1].pre, ' ');

  const trimmed = extract(p(r('\n        one\n      '), r(' two', ' xml:space="preserve"')));
  assert.equal(plainText(trimmed), 'one two');
});

test('turns tabs and breaks into whitespace, not into words', () => {
  const extraction = extract(
    `<w:p><w:r><w:t>Left</w:t><w:tab/><w:t>Right</w:t><w:br/><w:t>Next line</w:t></w:r></w:p>`,
  );
  assert.deepEqual(extraction.words.map((w) => w.text), ['Left', 'Right', 'Next', 'line']);
  assert.equal(extraction.words[1].pre, '\t');
  assert.equal(extraction.words[2].pre, '\n');
  assert.equal(extraction.paragraphs.length, 1, 'a line break does not start a new paragraph');
});

test('accepts tracked insertions and rejects tracked deletions', () => {
  const extraction = extract(
    p(
      r('The fee is ', ' xml:space="preserve"'),
      `<w:del w:id="1" w:author="A"><w:r><w:delText>ten</w:delText></w:r></w:del>`,
      `<w:ins w:id="2" w:author="A"><w:r><w:t>twenty</w:t></w:r></w:ins>`,
      r(' euro.', ' xml:space="preserve"'),
    ),
  );
  assert.equal(plainText(extraction), 'The fee is twenty euro.');
  assert.equal(extraction.trackedChanges, true);
});

test('treats moves like insertions and deletions', () => {
  const extraction = extract(
    p(
      `<w:moveFrom w:id="1"><w:r><w:delText>moved away</w:delText></w:r></w:moveFrom>`,
      `<w:moveTo w:id="2"><w:r><w:t>moved here</w:t></w:r></w:moveTo>`,
    ),
  );
  assert.equal(plainText(extraction), 'moved here');
  assert.equal(extraction.trackedChanges, true);
});

test('handles whole paragraphs wrapped in a revision mark', () => {
  const extraction = extract(
    `<w:ins w:id="1">${p(r('An inserted clause.'))}</w:ins>` +
      `<w:del w:id="2">${p('<w:r><w:delText>A deleted clause.</w:delText></w:r>')}</w:del>` +
      p(r('Unchanged.')),
  );
  assert.equal(plainText(extraction), 'An inserted clause.\nUnchanged.');
  assert.equal(extraction.trackedChanges, true);
});

test('reads table cells in reading order', () => {
  const cell = (text) => `<w:tc>${p(r(text))}</w:tc>`;
  const extraction = extract(
    `<w:tbl>
       <w:tr>${cell('Party')}${cell('Obligation')}</w:tr>
       <w:tr>${cell('Buyer')}${cell('Pay the price')}</w:tr>
     </w:tbl>`,
  );
  assert.equal(plainText(extraction), 'Party\nObligation\nBuyer\nPay the price');
  assert.deepEqual(extraction.paragraphs.map((par) => par.kind), ['cell', 'cell', 'cell', 'cell']);
});

test('reads content controls and hyperlinks through their wrappers', () => {
  const extraction = extract(
    p(`<w:hyperlink r:id="rId4">${'<w:r><w:t>see the schedule</w:t></w:r>'}</w:hyperlink>`) +
      `<w:sdt><w:sdtContent>${p(r('Controlled content.'))}</w:sdtContent></w:sdt>`,
  );
  assert.equal(plainText(extraction), 'see the schedule\nControlled content.');
});

test('keeps field results and drops field codes', () => {
  const extraction = extract(
    p(
      r('See clause ', ' xml:space="preserve"'),
      `<w:r><w:instrText> REF _Ref12345 \\r \\h </w:instrText></w:r>`,
      `<w:fldSimple w:instr=" PAGE "><w:r><w:t>7</w:t></w:r></w:fldSimple>`,
    ),
  );
  assert.equal(plainText(extraction), 'See clause 7');
});

test('ignores footnote and comment references', () => {
  const extraction = extract(
    p(r('Confidential'), '<w:r><w:footnoteReference w:id="2"/></w:r>', '<w:r><w:commentReference w:id="1"/></w:r>'),
  );
  assert.equal(plainText(extraction), 'Confidential');
});

test('marks headings and numbered paragraphs', () => {
  const extraction = extract(
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${'<w:r><w:t>1. Definitions</w:t></w:r>'}</w:p>` +
      `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr>${'<w:r><w:t>first item</w:t></w:r>'}</w:p>` +
      p(r('Body.')),
  );
  assert.deepEqual(extraction.paragraphs.map((par) => par.kind), ['h', 'li', 'p']);
});

test('resolves symbol runs to characters', () => {
  const extraction = extract(p('<w:r><w:sym w:font="Symbol" w:char="F0A7"/><w:t>Item</w:t></w:r>'));
  assert.equal(plainText(extraction), '§Item');
});

test('keeps empty paragraphs between clauses', () => {
  const extraction = extract(p(r('One.')) + '<w:p/>' + p(r('Two.')));
  assert.equal(extraction.paragraphs.length, 3);
  assert.equal(extraction.paragraphs[1].start, extraction.paragraphs[1].end);
});

test('reports a document with no body', () => {
  const parsed = parseXml('<w:document xmlns:w="urn:x"><w:notABody/></w:document>');
  assert.throws(() => extractDocx(parsed), (err) => err.code === 'docx-no-body');
});

test('decodes entities and CDATA in run text', () => {
  const extraction = extract(
    p('<w:r><w:t>AT&amp;T &#8212; <![CDATA[R&D]]> &lt;terms&gt;</w:t></w:r>'),
  );
  assert.equal(plainText(extraction), 'AT&T — R&D <terms>');
});
