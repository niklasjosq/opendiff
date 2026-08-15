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

function docxDocument(body) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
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
