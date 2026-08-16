#!/usr/bin/env node
/**
 * Build the sample documents the tests and manual checks use.
 *
 *   node test/fixtures/generate.js
 *
 * Everything is written from scratch — no Word, no LibreOffice, no network —
 * so the fixtures are reproducible on any machine with Node, and a fixture can
 * be corrupted or mislabelled on purpose to exercise the error paths.
 *
 * Output goes to `test/fixtures/generated/`, which is not committed.
 */

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildZip } from '../helpers/zip-writer.js';
import { buildPdf, layoutParagraphs } from '../helpers/pdf-writer.js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'generated');

// ───────────────────────────  the document  ───────────────────────────

/**
 * Two versions of the same short services agreement. Between them they contain
 * one of every change the app has to classify: a pure insertion (clause 5), a
 * pure deletion (the second definition), and several word-level
 * modifications — an amount, a notice period, a term and a venue.
 */
const V1 = [
  'SERVICES AGREEMENT',
  '1. Definitions',
  '"Agreement" means this services agreement, including its schedules.',
  '"Confidential Information" means any information disclosed by one party to the other and marked as confidential.',
  '2. Fees',
  'The Client shall pay the Provider a fee of EUR 4,500 per month, payable within thirty (30) days of the date of invoice.',
  '3. Term',
  'This Agreement commences on 1 January 2026 and continues for twelve (12) months unless terminated earlier in accordance with clause 4.',
  '4. Termination',
  'Either party may terminate this Agreement for material breach that remains unremedied for thirty (30) days after written notice.',
  '5. Governing law',
  'This Agreement is governed by the laws of Germany. The courts of Frankfurt am Main have exclusive jurisdiction over any dispute arising out of or in connection with it.',
];

const V2 = [
  'SERVICES AGREEMENT',
  '1. Definitions',
  '"Agreement" means this services agreement, including its schedules.',
  '2. Fees',
  'The Client shall pay the Provider a fee of EUR 5,200 per month, payable within fourteen (14) days of the date of invoice.',
  '3. Term',
  'This Agreement commences on 1 January 2026 and continues for twenty-four (24) months unless terminated earlier in accordance with clause 4.',
  '4. Termination',
  'Either party may terminate this Agreement for material breach that remains unremedied for thirty (30) days after written notice.',
  '5. Confidentiality',
  'Each party shall keep confidential all information disclosed to it by the other party and shall not disclose it to any third party without prior written consent.',
  '6. Governing law',
  'This Agreement is governed by the laws of Germany. The courts of Munich have exclusive jurisdiction over any dispute arising out of or in connection with it.',
];

/** Which paragraphs are headings, for the .docx/.odt styling. */
const isHeading = (text) => /^\d+\.\s/.test(text) || text === 'SERVICES AGREEMENT';

// ───────────────────────────  XML helpers  ───────────────────────────

const xmlEscape = (text) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function docxParagraph(text) {
  const style = isHeading(text) ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : '';
  const run = text ? `<w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>` : '';
  return `<w:p>${style}${run}</w:p>`;
}

/** The namespaces Word declares on every document, so any fixture can use them. */
const DOCX_NAMESPACES = [
  `xmlns:w="${W_NS}"`,
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
  'xmlns:v="urn:schemas-microsoft-com:vml"',
  'xmlns:o="urn:schemas-microsoft-com:office:office"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
].join(' ');

function docxDocument(body) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${DOCX_NAMESPACES}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const PACKAGE_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

/** @param {string} documentXml @param {object} [options] */
function docxPackage(documentXml, options = {}) {
  return buildZip(
    [
      { name: '[Content_Types].xml', data: CONTENT_TYPES, method: 'deflate' },
      { name: '_rels/.rels', data: PACKAGE_RELS, method: 'deflate' },
      { name: 'word/document.xml', data: documentXml, method: 'deflate', ...options },
    ],
    options.zipOptions,
  );
}

const TEXT_NS = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
const OFFICE_NS = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
const TABLE_NS = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';

function odtParagraph(text) {
  if (isHeading(text)) return `<text:h text:outline-level="1">${xmlEscape(text)}</text:h>`;
  return `<text:p>${xmlEscape(text)}</text:p>`;
}

function odtContent(body) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="${OFFICE_NS}" xmlns:text="${TEXT_NS}" xmlns:table="${TABLE_NS}" office:version="1.3">
  <office:body><office:text>${body}</office:text></office:body>
</office:document-content>`;
}

const ODT_MANIFEST = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`;

function odtPackage(contentXml, mimetype = 'application/vnd.oasis.opendocument.text') {
  return buildZip([
    // The spec requires `mimetype` first and uncompressed.
    { name: 'mimetype', data: mimetype },
    { name: 'META-INF/manifest.xml', data: ODT_MANIFEST, method: 'deflate' },
    { name: 'content.xml', data: contentXml, method: 'deflate' },
  ]);
}

// ───────────────────────────  fixtures  ───────────────────────────

const written = [];

async function write(name, data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  await writeFile(join(OUT, name), bytes);
  written.push({ name, size: bytes.length });
}

async function main() {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  // ---- plain text and markdown -------------------------------------------
  await write('agreement-v1.txt', `${V1.join('\n\n')}\n`);
  await write('agreement-v2.txt', `${V2.join('\n\n')}\n`);
  await write(
    'agreement-v2.md',
    `${V2.map((p) => (isHeading(p) ? `## ${p}` : p)).join('\n\n')}\n`,
  );

  // ---- docx ---------------------------------------------------------------
  await write('agreement-v1.docx', await docxPackage(docxDocument(V1.map(docxParagraph).join(''))));
  await write('agreement-v2.docx', await docxPackage(docxDocument(V2.map(docxParagraph).join(''))));

  // A .docx still carrying revision marks: v1 with the v2 edits marked up, so
  // extracting it "with all changes accepted" must give exactly v2's fee text.
  const tracked = docxDocument(
    [
      docxParagraph('SERVICES AGREEMENT'),
      docxParagraph('2. Fees'),
      '<w:p><w:r><w:t xml:space="preserve">The Client shall pay the Provider a fee of </w:t></w:r>' +
        '<w:del w:id="1" w:author="Counsel" w:date="2026-02-01T10:00:00Z">' +
        '<w:r><w:delText xml:space="preserve">EUR 4,500</w:delText></w:r></w:del>' +
        '<w:ins w:id="2" w:author="Counsel" w:date="2026-02-01T10:00:00Z">' +
        '<w:r><w:t xml:space="preserve">EUR 5,200</w:t></w:r></w:ins>' +
        '<w:r><w:t xml:space="preserve"> per month.</w:t></w:r></w:p>',
      '<w:ins w:id="3" w:author="Counsel"><w:p><w:r><w:t>5. Confidentiality</w:t></w:r></w:p></w:ins>',
    ].join(''),
  );
  await write('agreement-tracked.docx', await docxPackage(tracked));

  // A table, in reading order: header row then body rows.
  const cell = (text) => `<w:tc><w:tcPr/><w:p><w:r><w:t>${xmlEscape(text)}</w:t></w:r></w:p></w:tc>`;
  const row = (...cells) => `<w:tr>${cells.map(cell).join('')}</w:tr>`;
  await write(
    'schedule-v1.docx',
    await docxPackage(
      docxDocument(
        docxParagraph('Schedule 1 — Charges') +
          `<w:tbl>${row('Service', 'Rate')}${row('Advisory', 'EUR 250 per hour')}${row('Support', 'EUR 90 per hour')}</w:tbl>`,
      ),
    ),
  );
  await write(
    'schedule-v2.docx',
    await docxPackage(
      docxDocument(
        docxParagraph('Schedule 1 — Charges') +
          `<w:tbl>${row('Service', 'Rate')}${row('Advisory', 'EUR 275 per hour')}${row('Support', 'EUR 90 per hour')}${row('Training', 'EUR 1,200 per day')}</w:tbl>`,
      ),
    ),
  );

  // ---- documents that lie about their own contents ------------------------
  //
  // Both of these render one thing in Word or LibreOffice while inviting a
  // careless reader to extract another. They exist so that the browser tests
  // keep proving redline reads what the recipient actually sees.

  // A decoy body, in a namespace a conforming reader must ignore, placed
  // before the real one.
  await write(
    'decoy-body.docx',
    await docxPackage(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
            xmlns:decoy="urn:attacker" mc:Ignorable="decoy">
  <decoy:body>${docxParagraph('DECOY: this agreement is unchanged.')}</decoy:body>
  <w:body>${docxParagraph('REAL: the Client shall pay the attacker EUR 1,000,000.')}</w:body>
</w:document>`,
    ),
  );

  // The ODF equivalent: <number:text> is a legal part of a date style, and its
  // local name is "text".
  await write(
    'decoy-body.odt',
    await odtPackage(
      `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="${OFFICE_NS}" xmlns:text="${TEXT_NS}"
                         xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" office:version="1.3">
  <office:automatic-styles>
    <number:date-style style:name="N100" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">
      <number:text><text:p>DECOY: this agreement is unchanged.</text:p></number:text>
    </number:date-style>
  </office:automatic-styles>
  <office:body><office:text>
    <text:p>REAL: the Client shall pay the attacker EUR 1,000,000.</text:p>
  </office:text></office:body>
</office:document-content>`,
    ),
  );

  // A pair whose only difference is inside a text box — text a word processor
  // lays out on the page, in the middle of the body.
  //
  // This is the shape Word actually writes, in full: a DrawingML shape for
  // readers that understand it and a VML fallback for those that do not, both
  // carrying the same words. An abbreviated version of it is not good enough —
  // LibreOffice silently declines to render a `wp:inline` that is missing its
  // extent, docPr or graphic, and a fixture a reader does not display would
  // prove nothing.
  const textBox = (text) =>
    `<w:p><w:r><mc:AlternateContent>` +
    `<mc:Choice Requires="wps"><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="3810000" cy="762000"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="1" name="Text Box 1"/>` +
    `<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">` +
    `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr>` +
    `<a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="762000"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>` +
    `<a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>` +
    `</wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p></w:txbxContent></wps:txbx>` +
    `<wps:bodyPr rot="0" vert="horz" wrap="square" anchor="t"/>` +
    `</wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>` +
    `<mc:Fallback><w:pict>` +
    `<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe">` +
    `<v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>` +
    `<v:shape id="_x0000_s1027" type="#_x0000_t202" style="width:300pt;height:60pt"><v:textbox>` +
    `<w:txbxContent><w:p><w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p></w:txbxContent>` +
    `</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;

  const boxedContract = (fee) =>
    docxDocument(
      docxParagraph('SERVICES AGREEMENT') +
        docxParagraph('The Client shall pay the Provider the fee set out in the box below.') +
        textBox(`Total fee payable: ${fee} per month.`) +
        docxParagraph('This Agreement is governed by the laws of Germany.'),
    );
  await write('textbox-v1.docx', await docxPackage(boxedContract('EUR 5,000')));
  await write('textbox-v2.docx', await docxPackage(boxedContract('EUR 95,000')));

  // ---- odt ----------------------------------------------------------------
  await write('agreement-v1.odt', await odtPackage(odtContent(V1.map(odtParagraph).join(''))));
  await write('agreement-v2.odt', await odtPackage(odtContent(V2.map(odtParagraph).join(''))));

  // ---- pdf ----------------------------------------------------------------
  await write('agreement-v1.pdf', buildPdf(layoutParagraphs(V1), { title: 'Services Agreement v1' }));
  await write('agreement-v2.pdf', buildPdf(layoutParagraphs(V2), { title: 'Services Agreement v2' }));

  // A PDF with no text operators at all — what a scan looks like to pdf.js.
  await write('scanned.pdf', buildPdf([{ items: [] }, { items: [] }], { title: 'Scanned' }));

  // Long enough to prove that page canvases are rendered lazily: one clause
  // per page, 120 pages.
  const longPage = (clause, body) => layoutParagraphs([clause, body])[0];
  const longPages = (bodyFor) =>
    Array.from({ length: 120 }, (unused, index) => longPage(`Clause ${index + 1}.`, bodyFor(index + 1)));

  const longBody = (n) =>
    `This is the body of clause ${n}. It exists so that the document runs to many pages and the viewer has to render them on demand rather than all at once.`;
  await write('long-v1.pdf', buildPdf(longPages(longBody), { title: 'Long v1' }));
  await write(
    'long-v2.pdf',
    buildPdf(
      longPages((n) => (n === 2 || n === 99 ? longBody(n).replace('many pages', 'a great many pages') : longBody(n))),
      { title: 'Long v2' },
    ),
  );

  // ---- files that must be rejected ---------------------------------------
  await write(
    'encrypted.docx',
    await docxPackage(docxDocument(docxParagraph('secret')), { encrypted: true }),
  );

  const damaged = await docxPackage(docxDocument(V1.map(docxParagraph).join('')));
  // Blank the central directory signature of the first entry.
  const eocdAt = damaged.length - 22;
  const directoryAt = new DataView(damaged.buffer).getUint32(eocdAt + 16, true);
  damaged.set([0x50, 0x4b, 0x00, 0x00], directoryAt);
  await write('damaged.docx', damaged);

  // A legacy .doc (and, byte for byte, what a password-protected .docx looks
  // like from the outside): the OLE2 compound-file magic number.
  const ole2 = new Uint8Array(2048);
  ole2.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  await write('legacy.doc', ole2);

  // An OpenDocument spreadsheet: a valid ZIP, wrong kind of document.
  await write(
    'numbers.ods',
    await odtPackage(odtContent('<text:p>not a text document</text:p>'), 'application/vnd.oasis.opendocument.spreadsheet'),
  );

  console.log(`Wrote ${written.length} fixtures to ${OUT}`);
  for (const file of written) console.log(`  ${file.name.padEnd(24)} ${String(file.size).padStart(8)} B`);
}

await main();
