import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CONTAINER,
  FORMAT,
  bomLength,
  encodingFromBom,
  extensionOf,
  formatFromZipNames,
  formatLabel,
  hasLatePdfHeader,
  isOdfText,
  looksLikeText,
  sniffContainer,
  textFormatFor,
} from '../src/detect.js';

const bytes = (...parts) =>
  new Uint8Array(
    parts.flatMap((part) => (typeof part === 'string' ? [...part].map((c) => c.charCodeAt(0)) : part)),
  );

test('recognises a PDF by its header', () => {
  assert.equal(sniffContainer(bytes('%PDF-1.7\n')), CONTAINER.PDF);
  assert.equal(sniffContainer(bytes('%PDF-1.4')), CONTAINER.PDF);
  // Close but not a PDF.
  assert.notEqual(sniffContainer(bytes('%PDF')), CONTAINER.PDF);
});

test('recognises a ZIP, including an empty one', () => {
  assert.equal(sniffContainer(bytes([0x50, 0x4b, 0x03, 0x04], 'rest')), CONTAINER.ZIP);
  assert.equal(sniffContainer(bytes([0x50, 0x4b, 0x05, 0x06])), CONTAINER.ZIP);
});

test('recognises the OLE2 container legacy .doc and locked Office files share', () => {
  const ole2 = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  assert.equal(sniffContainer(ole2), CONTAINER.OLE2);
  // The first four bytes alone are not enough to claim it.
  assert.notEqual(sniffContainer(bytes([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0])), CONTAINER.OLE2);
});

test('recognises RTF', () => {
  assert.equal(sniffContainer(bytes('{\\rtf1\\ansi')), CONTAINER.RTF);
});

test('treats readable bytes as text and unreadable bytes as binary', () => {
  assert.equal(sniffContainer(bytes('Section 1. Definitions\n')), CONTAINER.TEXT);
  assert.equal(sniffContainer(bytes('')), CONTAINER.TEXT);
  assert.equal(sniffContainer(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0])), CONTAINER.BINARY); // JPEG
  assert.equal(sniffContainer(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), CONTAINER.BINARY);
});

test('a stray control character does not make a text file binary', () => {
  const text = bytes(`Clause 1.\tIndented\r\nClause 2.\f\n${'ordinary text '.repeat(40)}`);
  assert.equal(looksLikeText(text), true);
  assert.equal(sniffContainer(text), CONTAINER.TEXT);
});

test('a single NUL byte is enough to reject', () => {
  assert.equal(looksLikeText(bytes('mostly text', [0x00], 'more text')), false);
});

test('byte-order marks are measured and named', () => {
  assert.equal(bomLength(bytes([0xef, 0xbb, 0xbf], 'x')), 3);
  assert.equal(bomLength(bytes([0xff, 0xfe], 'x')), 2);
  assert.equal(bomLength(bytes([0xfe, 0xff], 'x')), 2);
  assert.equal(bomLength(bytes('x')), 0);

  assert.equal(encodingFromBom(bytes([0xff, 0xfe])), 'utf-16le');
  assert.equal(encodingFromBom(bytes([0xfe, 0xff])), 'utf-16be');
  assert.equal(encodingFromBom(bytes([0xef, 0xbb, 0xbf])), 'utf-8');
  assert.equal(encodingFromBom(bytes('plain')), 'utf-8');
});

test('UTF-16 text is accepted when its BOM says so', () => {
  // Half of UTF-16 ASCII is NUL bytes; only the BOM makes it readable.
  const utf16 = bytes([0xff, 0xfe, 0x43, 0x00, 0x6c, 0x00]);
  assert.equal(looksLikeText(utf16), true);
  assert.equal(sniffContainer(utf16), CONTAINER.TEXT);
  // The same bytes without the mark are binary as far as we are concerned.
  assert.equal(sniffContainer(bytes([0x43, 0x00, 0x6c, 0x00])), CONTAINER.BINARY);
});

test('tells .docx and .odt apart by what is inside the archive', () => {
  assert.equal(formatFromZipNames(['[Content_Types].xml', 'word/document.xml']), FORMAT.DOCX);
  assert.equal(formatFromZipNames(['mimetype', 'content.xml', 'styles.xml']), FORMAT.ODT);
  assert.equal(formatFromZipNames(['META-INF/manifest.xml', 'content.xml']), FORMAT.ODT);
  assert.equal(formatFromZipNames(['xl/workbook.xml']), null);
  assert.equal(formatFromZipNames(['ppt/presentation.xml']), null);
  assert.equal(formatFromZipNames([]), null);
});

test('only an OpenDocument *text* document is accepted', () => {
  assert.equal(isOdfText('application/vnd.oasis.opendocument.text'), true);
  assert.equal(isOdfText('application/vnd.oasis.opendocument.text\n'), true);
  assert.equal(isOdfText('application/vnd.oasis.opendocument.spreadsheet'), false);
  assert.equal(isOdfText(''), false);
});

test('markdown is distinguished from plain text by extension alone', () => {
  assert.equal(textFormatFor('notes.md'), FORMAT.MD);
  assert.equal(textFormatFor('NOTES.MD'), FORMAT.MD);
  assert.equal(textFormatFor('readme.markdown'), FORMAT.MD);
  assert.equal(textFormatFor('contract.txt'), FORMAT.TXT);
  assert.equal(textFormatFor('LICENSE'), FORMAT.TXT);
  assert.equal(textFormatFor('/some/path/to/file.md'), FORMAT.MD);
});

test('extensions are read from the file name, not the path', () => {
  assert.equal(extensionOf('a/b.c/file.DOCX'), 'docx');
  assert.equal(extensionOf('no-extension'), '');
  assert.equal(extensionOf('.hidden'), '');
  assert.equal(extensionOf(''), '');
  assert.equal(extensionOf('archive.tar.gz'), 'gz');
});

test('format labels are the ones shown on the badges', () => {
  assert.equal(formatLabel(FORMAT.PDF), 'PDF');
  assert.equal(formatLabel(FORMAT.DOCX), 'DOCX');
  assert.equal(formatLabel(FORMAT.ODT), 'ODT');
  assert.equal(formatLabel(FORMAT.MD), 'Markdown');
  assert.equal(formatLabel(FORMAT.TXT), 'Text');
});

test('spots a PDF header hidden inside another container', () => {
  // A file built to be two documents at once: a ZIP whose first entry carries
  // a PDF header where Acrobat and pdf.js will find it.
  const zip = bytes([0x50, 0x4b, 0x03, 0x04], 'x'.repeat(30), '%PDF-1.7', 'x'.repeat(200));
  assert.equal(sniffContainer(zip), CONTAINER.ZIP);
  assert.equal(hasLatePdfHeader(zip), true);
});

test('an ordinary PDF is not called ambiguous', () => {
  // The header at offset 0 is the file saying what it is, not a second claim.
  const pdf = bytes('%PDF-1.7\n', 'body '.repeat(50));
  assert.equal(sniffContainer(pdf), CONTAINER.PDF);
  assert.equal(hasLatePdfHeader(pdf), false);
});

test('a PDF header beyond the window a reader scans is ignored', () => {
  // Far enough in, no PDF reader would find it — it is just file content, and
  // refusing the document would be wrong.
  const zip = bytes([0x50, 0x4b, 0x03, 0x04], 'x'.repeat(1400), '%PDF-1.7');
  assert.equal(hasLatePdfHeader(zip), false);
});

test('the phrase %PDF- in ordinary text is not a second format', () => {
  const text = bytes('The file begins with %PDF- and is therefore a PDF.');
  assert.equal(sniffContainer(text), CONTAINER.TEXT);
  // It does match the window rule, which is why the check is only applied to
  // ZIP containers, never to text.
  assert.equal(hasLatePdfHeader(text), true);
});
