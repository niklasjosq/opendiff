/**
 * Plain text and Markdown.
 *
 * Markdown is treated as its own source: `**shall**` differs from `shall`,
 * because in a contract the emphasis is part of what changed. The app says so
 * in a notice rather than quietly rendering the Markdown away.
 */

import { encodingFromBom } from '../detect.js';
import { WordStream } from './common.js';

const BOM = 0xfeff;

/**
 * Decode bytes to text, honouring a byte-order mark and dropping it.
 *
 * UTF-8 unless a BOM says UTF-16 — documents exported from older Windows
 * tools still turn up as UTF-16. Anything else (Windows-1252, say) decodes as
 * UTF-8 with U+FFFD where the bytes do not fit, which is the right trade: a
 * few mangled characters beat refusing the file.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function decodeText(bytes) {
  const text = new TextDecoder(encodingFromBom(bytes)).decode(bytes);
  // TextDecoder strips the mark itself for most encodings, but not for every
  // engine and label, so check rather than assume.
  return text.charCodeAt(0) === BOM ? text.slice(1) : text;
}

/**
 * Paragraphs are separated by blank lines. A single newline inside a paragraph
 * is kept as whitespace, so hard-wrapped text still compares as running prose
 * rather than as a change on every line.
 *
 * @param {Uint8Array|string} input
 * @param {{format?: string}} [options]
 * @returns {import('./common.js').Extraction}
 */
export function extractText(input, options = {}) {
  const raw = typeof input === 'string' ? input : decodeText(input);
  const normalized = raw.replace(/\r\n?/g, '\n');
  const stream = new WordStream(options.format || 'txt');

  // Split on blank lines (any run of whitespace-only lines).
  const blocks = normalized.split(/\n[ \t]*\n/);
  for (const block of blocks) {
    stream.startParagraph(isHeading(block) ? 'h' : isListItem(block) ? 'li' : 'p');
    stream.addText(block);
    stream.endParagraph();
  }

  return stream.finish();
}

/** Markdown ATX/setext headings, so the change list can say "heading". */
function isHeading(block) {
  return /^#{1,6}\s/.test(block) || /^[^\n]+\n[=-]{2,}\s*$/.test(block);
}

function isListItem(block) {
  return /^\s*([-*+]|\d+[.)])\s/.test(block);
}
