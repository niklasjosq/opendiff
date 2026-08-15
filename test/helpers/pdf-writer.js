/**
 * Test-only PDF writer.
 *
 * Emits the smallest PDF that a real reader accepts: a catalogue, a page tree,
 * one uncompressed content stream per page, and Helvetica (one of the 14
 * standard fonts, so nothing has to be embedded). That keeps the fixtures
 * byte-for-byte reproducible and readable in a text editor — which matters
 * when a text-extraction bug has to be traced back to what was on the page.
 *
 * Not a general PDF library: no images, no encryption, no compression.
 */

const encoder = new TextEncoder();

/** Escape the three characters that are special inside a PDF literal string. */
function pdfString(text) {
  return `(${text.replace(/[\\()]/g, (c) => `\\${c}`)})`;
}

/**
 * Rough width of a string in Helvetica at a given size. Real widths come from
 * the font's metrics; half the point size per character is close enough to
 * lay out a fixture that wraps like a real document.
 */
const textWidth = (text, size) => text.length * size * 0.5;

/**
 * @typedef {object} PdfItem
 * @property {number} x
 * @property {number} y  baseline, PDF coordinates (origin bottom-left)
 * @property {string} text
 * @property {number} [size]
 */

/**
 * @param {Array<{items: PdfItem[]}>} pages
 * @param {{width?: number, height?: number, title?: string}} [options]
 * @returns {Uint8Array}
 */
export function buildPdf(pages, options = {}) {
  const width = options.width ?? 595.28;
  const height = options.height ?? 841.89;

  /** @type {string[]} object bodies, 1-based by index+1 */
  const objects = [];
  const add = (body) => objects.push(body) && objects.length;

  const catalogId = add(''); // placeholder, filled once the page tree exists
  const pagesId = add('');
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');

  const pageIds = [];
  for (const page of pages) {
    const stream = contentStream(page.items || []);
    const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] ` +
          `/Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
      ),
    );
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  return assemble(objects, catalogId, options.title);
}

function contentStream(items) {
  const parts = ['BT'];
  let lastSize = null;
  for (const item of items) {
    const size = item.size ?? 11;
    if (size !== lastSize) {
      parts.push(`/F1 ${size} Tf`);
      lastSize = size;
    }
    // Absolute positioning per item: Td is relative to the line matrix, so set
    // the matrix each time rather than tracking a cursor.
    parts.push(`1 0 0 1 ${item.x.toFixed(2)} ${item.y.toFixed(2)} Tm`);
    parts.push(`${pdfString(item.text)} Tj`);
  }
  parts.push('ET');
  return parts.join('\n');
}

/** Serialise objects with a cross-reference table and trailer. */
function assemble(objects, rootId, title) {
  let body = '%PDF-1.4\n%âãÏÓ\n';
  const offsets = [];

  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteLength(body));
    body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefOffset = byteLength(body);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) xref += `${String(offset).padStart(10, '0')} 00000 n \n`;

  const info = title ? ` /Info << /Title ${pdfString(title)} >>` : '';
  const trailer =
    `trailer\n<< /Size ${objects.length + 1} /Root ${rootId} 0 R${info} >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;

  return encodeLatin1(body + xref + trailer);
}

/**
 * PDF syntax is byte-oriented and the fixtures stay within Latin-1, so offsets
 * must be counted in bytes rather than in UTF-16 code units.
 */
function byteLength(text) {
  let count = 0;
  for (let i = 0; i < text.length; i++) count += text.charCodeAt(i) > 0xff ? 2 : 1;
  return count;
}

function encodeLatin1(text) {
  const out = new Uint8Array(byteLength(text));
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0xff) {
      out[at++] = (code >> 8) & 0xff;
      out[at++] = code & 0xff;
    } else {
      out[at++] = code;
    }
  }
  return out;
}

/**
 * Lay paragraphs out into pages the way a word processor would: wrap to the
 * text column, leave a gap between paragraphs, break to a new page at the
 * bottom margin.
 *
 * @param {string[]} paragraphs
 * @param {{
 *   width?: number, height?: number, margin?: number,
 *   size?: number, leading?: number, paragraphGap?: number,
 * }} [options]
 * @returns {Array<{items: PdfItem[]}>}
 */
export function layoutParagraphs(paragraphs, options = {}) {
  const width = options.width ?? 595.28;
  const height = options.height ?? 841.89;
  const margin = options.margin ?? 72;
  const size = options.size ?? 11;
  const leading = options.leading ?? size * 1.35;
  const paragraphGap = options.paragraphGap ?? leading * 0.8;
  const columnWidth = width - margin * 2;

  const pages = [{ items: [] }];
  let y = height - margin;

  const newPage = () => {
    pages.push({ items: [] });
    y = height - margin;
  };

  for (let p = 0; p < paragraphs.length; p++) {
    if (p > 0) y -= paragraphGap;
    for (const line of wrap(paragraphs[p], columnWidth, size)) {
      if (y < margin) newPage();
      pages[pages.length - 1].items.push({ x: margin, y, text: line, size });
      y -= leading;
    }
  }

  return pages;
}

function wrap(paragraph, columnWidth, size) {
  const lines = [];
  let line = '';
  for (const word of paragraph.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && textWidth(candidate, size) > columnWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}
