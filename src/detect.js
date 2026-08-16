/**
 * Format detection.
 *
 * Pure functions over bytes and file names only — no DOM, no fetch — so the
 * whole module is importable from `node --test`.
 *
 * Detection is magic-byte first and extension second: a `.docx` that is really
 * a PDF is treated as a PDF, because the bytes cannot lie about themselves the
 * way a file name can.
 */

/** Container kinds `sniffContainer()` can return. */
export const CONTAINER = {
  PDF: 'pdf',
  ZIP: 'zip',
  OLE2: 'ole2',
  RTF: 'rtf',
  TEXT: 'text',
  BINARY: 'binary',
};

/** Document formats the app can diff. */
export const FORMAT = {
  PDF: 'pdf',
  DOCX: 'docx',
  ODT: 'odt',
  MD: 'md',
  TXT: 'txt',
};

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const UTF16LE_BOM = [0xff, 0xfe];
const UTF16BE_BOM = [0xfe, 0xff];

function startsWith(bytes, signature, offset = 0) {
  if (bytes.length < offset + signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) return false;
  }
  return true;
}

function ascii(str) {
  return Array.from(str, (c) => c.charCodeAt(0));
}

/**
 * Number of bytes at the start of `bytes` taken up by a byte-order mark.
 * @param {Uint8Array} bytes
 * @returns {number}
 */
export function bomLength(bytes) {
  if (startsWith(bytes, UTF8_BOM)) return 3;
  if (startsWith(bytes, UTF16LE_BOM) || startsWith(bytes, UTF16BE_BOM)) return 2;
  return 0;
}

/**
 * Text encoding declared by a byte-order mark, if there is one.
 *
 * Only a BOM counts. Windows tools still write UTF-16 text files and mark
 * them; guessing the encoding of a file that does *not* say is how a binary
 * ends up being read as text and compared as gibberish.
 *
 * @param {Uint8Array} bytes
 * @returns {string} an encoding label for TextDecoder
 */
export function encodingFromBom(bytes) {
  if (startsWith(bytes, UTF16LE_BOM)) return 'utf-16le';
  if (startsWith(bytes, UTF16BE_BOM)) return 'utf-16be';
  return 'utf-8';
}

/**
 * Heuristic "is this plain text?" check, used to reject binaries that carry no
 * recognisable magic bytes (a `.jpg`, a `.zip` of something else, random data).
 *
 * A NUL byte anywhere in the sample, or more than 5% C0 control characters
 * outside of tab/LF/CR/FF, means "not text".
 *
 * A UTF-16 byte-order mark is taken at its word and skips the test, since
 * UTF-16 text is half NUL bytes and would never pass it.
 *
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
export function looksLikeText(bytes) {
  const limit = Math.min(bytes.length, 4096);
  if (limit === 0) return true; // an empty file is a (very short) text file
  if (encodingFromBom(bytes) !== 'utf-8') return true;
  const start = bomLength(bytes);
  let controls = 0;
  for (let i = start; i < limit; i++) {
    const b = bytes[i];
    if (b === 0x00) return false;
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c) controls++;
  }
  return controls / Math.max(1, limit - start) <= 0.05;
}

/**
 * How far into a file a PDF reader will look for the header. pdf.js and
 * Acrobat both scan a leading window rather than requiring offset 0.
 */
const PDF_HEADER_WINDOW = 1024;

/**
 * Does `%PDF-` appear somewhere after the start of the file?
 *
 * A file can be built to satisfy two formats at once — a ZIP whose first entry
 * happens to contain a PDF header. Readers then disagree about what it is:
 * Acrobat shows one document, a word processor shows another. Nobody needs
 * such a file, so the app refuses it rather than picking a side.
 *
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
export function hasLatePdfHeader(bytes) {
  const signature = ascii('%PDF-');
  const limit = Math.min(bytes.length, PDF_HEADER_WINDOW);
  for (let offset = 1; offset <= limit - signature.length; offset++) {
    if (startsWith(bytes, signature, offset)) return true;
  }
  return false;
}

/**
 * Classify a file by its leading bytes.
 * @param {Uint8Array} bytes
 * @returns {string} one of CONTAINER
 */
export function sniffContainer(bytes) {
  if (startsWith(bytes, ascii('%PDF-'))) return CONTAINER.PDF;
  // Local file header ("PK\x03\x04"); also accept an empty archive ("PK\x05\x06").
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) {
    return CONTAINER.ZIP;
  }
  // OLE2 / CFB: legacy .doc, .xls, .ppt — and password-protected OOXML files,
  // which are re-wrapped in a CFB container.
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return CONTAINER.OLE2;
  if (startsWith(bytes, ascii('{\\rtf'))) return CONTAINER.RTF;
  return looksLikeText(bytes) ? CONTAINER.TEXT : CONTAINER.BINARY;
}

/**
 * Decide which OOXML/ODF flavour a ZIP holds, from its entry names alone.
 * @param {string[]} names entry names from the central directory
 * @returns {string|null} FORMAT.DOCX, FORMAT.ODT, or null if neither
 */
export function formatFromZipNames(names) {
  const set = new Set(names);
  if (set.has('word/document.xml')) return FORMAT.DOCX;
  if (set.has('content.xml') && (set.has('mimetype') || set.has('META-INF/manifest.xml'))) {
    return FORMAT.ODT;
  }
  return null;
}

/**
 * Distinguish an ODF *text* document from a spreadsheet/presentation, using the
 * `mimetype` entry (uncompressed and first by spec, but we only need its text).
 * @param {string} mimetype
 * @returns {boolean}
 */
export function isOdfText(mimetype) {
  return mimetype.trim() === 'application/vnd.oasis.opendocument.text';
}

/**
 * Lowercase extension without the dot, or '' when there is none.
 * @param {string} fileName
 * @returns {string}
 */
export function extensionOf(fileName) {
  const base = String(fileName || '').split(/[\\/]/).pop();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown', 'mdown', 'mkd', 'mdx']);

/**
 * Plain-text files split into "markdown" and "everything else" purely by
 * extension — the two are handled identically apart from a UI notice.
 * @param {string} fileName
 * @returns {string} FORMAT.MD or FORMAT.TXT
 */
export function textFormatFor(fileName) {
  return MARKDOWN_EXTENSIONS.has(extensionOf(fileName)) ? FORMAT.MD : FORMAT.TXT;
}

/**
 * Short badge label for a detected format.
 * @param {string} format
 * @returns {string}
 */
export function formatLabel(format) {
  switch (format) {
    case FORMAT.PDF: return 'PDF';
    case FORMAT.DOCX: return 'DOCX';
    case FORMAT.ODT: return 'ODT';
    case FORMAT.MD: return 'Markdown';
    case FORMAT.TXT: return 'Text';
    default: return String(format || '').toUpperCase();
  }
}
