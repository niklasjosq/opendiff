/**
 * Plain text and Markdown.
 *
 * Markdown is treated as its own source: `**shall**` differs from `shall`,
 * because in a contract the emphasis is part of what changed. The app says so
 * in a notice rather than quietly rendering the Markdown away.
 */

import { WordStream } from './common.js';

const UTF8_BOM = 0xfeff;

/**
 * Decode bytes as UTF-8, dropping a byte-order mark.
 *
 * Legal documents exported from Windows tools are sometimes UTF-16 or
 * Windows-1252; UTF-16 is caught earlier (it fails the "looks like text" check
 * in `detect.js`), and lone Windows-1252 bytes decode to U+FFFD rather than
 * throwing, which is the right trade — a few mangled characters beat refusing
 * the file.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function decodeText(bytes) {
  const text = new TextDecoder('utf-8').decode(bytes);
  return text.charCodeAt(0) === UTF8_BOM ? text.slice(1) : text;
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
