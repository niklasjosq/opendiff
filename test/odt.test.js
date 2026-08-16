import assert from 'node:assert/strict';
import test from 'node:test';

import { plainText } from '../src/extractors/common.js';
import { extractOdt } from '../src/extractors/odt.js';
import { parseXml } from './helpers/xml.js';

/** Wrap body XML the way content.xml has it. */
const doc = (body, extra = '') => parseXml(
  `<?xml version="1.0" encoding="UTF-8"?>
   <office:document-content
     xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
     xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
     xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
     xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
     xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0">
     <office:body><office:text>${extra}${body}</office:text></office:body>
   </office:document-content>`,
);

/** The same document, but with whatever `head` is put before the real body. */
const docWithHead = (head, body) => parseXml(
  `<?xml version="1.0" encoding="UTF-8"?>
   <office:document-content
     xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
     xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
     xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"
     xmlns:decoy="urn:attacker">
     ${head}
     <office:body><office:text>${body}</office:text></office:body>
   </office:document-content>`,
);

const extract = (body, extra) => extractOdt(doc(body, extra));

test('reads paragraphs and headings in order', () => {
  const extraction = extract(
    `<text:h text:outline-level="1">1. Definitions</text:h>
     <text:p>“Agreement” means this agreement.</text:p>`,
  );
  assert.equal(plainText(extraction), '1. Definitions\n“Agreement” means this agreement.');
  assert.deepEqual(extraction.paragraphs.map((p) => p.kind), ['h', 'p']);
  assert.equal(extraction.format, 'odt');
});

test('reads through spans and links', () => {
  const extraction = extract(
    `<text:p>The <text:span text:style-name="T1">material</text:span> breach of ` +
      `<text:a xlink:href="#s3">clause 3</text:a>.</text:p>`,
  );
  assert.equal(plainText(extraction), 'The material breach of clause 3.');
});

test('expands tabs, multiple spaces and line breaks', () => {
  const extraction = extract(
    `<text:p>Left<text:tab/>Right<text:line-break/>Next<text:s text:c="3"/>line</text:p>`,
  );
  assert.deepEqual(extraction.words.map((w) => w.text), ['Left', 'Right', 'Next', 'line']);
  assert.equal(extraction.words[1].pre, '\t');
  assert.equal(extraction.words[2].pre, '\n');
  assert.equal(extraction.words[3].pre, '   ');
  assert.equal(extraction.paragraphs.length, 1);
});

test('a bare text:s means one space', () => {
  const extraction = extract('<text:p>one<text:s/>two</text:p>');
  assert.equal(plainText(extraction), 'one two');
});

test('reads list items', () => {
  const extraction = extract(
    `<text:list>
       <text:list-item><text:p>first</text:p></text:list-item>
       <text:list-item><text:p>second</text:p></text:list-item>
     </text:list>`,
  );
  assert.equal(plainText(extraction), 'first\nsecond');
  assert.deepEqual(extraction.paragraphs.map((p) => p.kind), ['li', 'li']);
});

test('reads table cells in reading order', () => {
  const cell = (text) => `<table:table-cell><text:p>${text}</text:p></table:table-cell>`;
  const extraction = extract(
    `<table:table>
       <table:table-row>${cell('Party')}${cell('Obligation')}</table:table-row>
       <table:table-row>${cell('Buyer')}${cell('Pay the price')}</table:table-row>
     </table:table>`,
  );
  assert.equal(plainText(extraction), 'Party\nObligation\nBuyer\nPay the price');
  assert.deepEqual(extraction.paragraphs.map((p) => p.kind), ['cell', 'cell', 'cell', 'cell']);
});

test('accepts tracked insertions and rejects tracked deletions', () => {
  // ODF keeps deleted text in <text:tracked-changes> and leaves a <text:change/>
  // marker where it used to be; insertions stay inline between change marks.
  const extraction = extract(
    `<text:p>The fee is <text:change-start text:change-id="ct1"/>twenty` +
      `<text:change-end text:change-id="ct1"/><text:change text:change-id="ct2"/> euro.</text:p>`,
    `<text:tracked-changes>
       <text:changed-region xml:id="ct2">
         <text:deletion><text:p>ten</text:p></text:deletion>
       </text:changed-region>
     </text:tracked-changes>`,
  );
  assert.equal(plainText(extraction), 'The fee is twenty euro.');
  assert.equal(extraction.trackedChanges, true);
});

test('ignores footnotes', () => {
  const extraction = extract(
    `<text:p>Confidential<text:note text:note-class="footnote">` +
      `<text:note-citation>1</text:note-citation>` +
      `<text:note-body><text:p>As defined in clause 9.</text:p></text:note-body>` +
      `</text:note> information.</text:p>`,
  );
  assert.equal(plainText(extraction), 'Confidential information.');
});

test('reads text inside frames and sections', () => {
  const extraction = extract(
    `<text:section text:name="S1"><text:p>In a section.</text:p></text:section>
     <draw:frame><draw:text-box><text:p>In a text box.</text:p></draw:text-box></draw:frame>`,
  );
  assert.equal(plainText(extraction), 'In a section.\nIn a text box.');
});

test('keeps empty paragraphs between clauses', () => {
  const extraction = extract('<text:p>One.</text:p><text:p/><text:p>Two.</text:p>');
  assert.equal(extraction.paragraphs.length, 3);
});

test('skips the declarations at the top of the body', () => {
  const extraction = extract('<text:p>Body.</text:p>', '<text:sequence-decls><text:sequence-decl text:name="Table"/></text:sequence-decls>');
  assert.equal(plainText(extraction), 'Body.');
});

test('reports content with no office:text', () => {
  const parsed = parseXml('<office:document-content xmlns:office="urn:x"><office:meta/></office:document-content>');
  assert.throws(() => extractOdt(parsed), (err) => err.code === 'odt-no-body');
});

// ───────────────────────────  decoy content  ───────────────────────────
//
// A conforming reader takes the body from office:body/office:text and ignores
// foreign markup. If extraction went looking for the first element whose local
// name happened to be "text", a crafted file could put one earlier in the
// document and have us compare text that no reader ever displays.

test('ignores a foreign-namespace decoy body placed before the real one', () => {
  const extraction = extractOdt(
    docWithHead(
      '<decoy:text><text:p>DECOY: this agreement is unchanged.</text:p></decoy:text>',
      '<text:p>REAL: the Client shall pay EUR 1,000,000.</text:p>',
    ),
  );
  assert.equal(plainText(extraction), 'REAL: the Client shall pay EUR 1,000,000.');
  // No warning: the decoy is outside office:body, where content.xml legitimately
  // keeps styles and declarations. Nothing there was ever part of the document.
  assert.deepEqual(extraction.warnings, []);
});

test('ignores a <number:text> decoy, which is legal ODF in a date style', () => {
  // number:text is a real part of a data style, and its local name is "text".
  const extraction = extractOdt(
    docWithHead(
      `<office:automatic-styles>
         <number:date-style><number:text><text:p>DECOY clause.</text:p></number:text></number:date-style>
       </office:automatic-styles>`,
      '<text:p>REAL clause.</text:p>',
    ),
  );
  assert.equal(plainText(extraction), 'REAL clause.');
});

test('ignores foreign markup inside the body, and says that it did', () => {
  const extraction = extract(
    '<text:p>Fee: <decoy:span xmlns:decoy="urn:attacker">EUR 1</decoy:span>EUR 100.</text:p>',
  );
  assert.equal(plainText(extraction), 'Fee: EUR 100.');
  assert.deepEqual(extraction.warnings.map((w) => w.code), ['droppedContent']);
});

test('still reads unknown elements that are part of OpenDocument', () => {
  // Forward compatibility: a newer ODF element loses its formatting, not its
  // words — the opposite of the foreign-namespace case above.
  const extraction = extract(
    '<text:p>The <text:some-future-thing>material</text:some-future-thing> breach.</text:p>',
  );
  assert.equal(plainText(extraction), 'The material breach.');
  assert.deepEqual(extraction.warnings, []);
});

test('an empty foreign element is dropped without a warning', () => {
  const extraction = extract('<text:p>Body.<decoy:x xmlns:decoy="urn:attacker"/></text:p>');
  assert.equal(plainText(extraction), 'Body.');
  assert.deepEqual(extraction.warnings, []);
});
