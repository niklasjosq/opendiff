/**
 * WordprocessingML (.docx) text extraction.
 *
 * Takes an already-parsed `word/document.xml` (see the DOM subset in
 * `common.js`) and walks the body in reading order.
 *
 * ## Tracked changes
 *
 * A .docx under review usually still carries revision marks. redline shows the
 * document **as if every tracked change had been accepted**: `w:ins` content is
 * kept, `w:del` content is dropped. That is the version people are actually
 * comparing, and the UI says which side had revision marks so nobody is
 * surprised. Moves (`w:moveFrom` / `w:moveTo`) follow the same rule.
 *
 * ## What is deliberately ignored
 *
 * Headers, footers, footnotes, endnotes and comments live in their own parts
 * and are not read: they are page furniture, and interleaving them would put
 * text in the comparison that appears nowhere in the body's reading order.
 * Field *codes* (`w:instrText`) are skipped while field *results* are kept, so
 * a cross-reference compares as the text the reader sees.
 */

import { WordStream, attr, children, findElement, tag, textOf } from './common.js';

/** Runs whose content is a deletion — dropped, because deletions are accepted. */
const DELETED_CONTAINERS = new Set(['del', 'moveFrom']);
/** Wrappers that contribute nothing themselves but hold content we want. */
const TRANSPARENT = new Set(['ins', 'moveTo', 'hyperlink', 'smartTag', 'bookmarkStart', 'sdtContent', 'sdt']);
/** Parts of a run we must not read as text. */
const SKIP_IN_RUN = new Set(['instrText', 'delInstrText', 'delText', 'rPr', 'footnoteReference', 'endnoteReference', 'commentReference']);

/**
 * @param {object} doc parsed word/document.xml
 * @param {{format?: string}} [options]
 * @returns {import('./common.js').Extraction}
 */
export function extractDocx(doc, options = {}) {
  const stream = new WordStream(options.format || 'docx');
  const root = doc.documentElement || doc;
  const body = tag(root) === 'body' ? root : findElement(root, 'body');
  if (!body) {
    const error = new Error('no <w:body> in word/document.xml');
    error.code = 'docx-no-body';
    throw error;
  }

  const state = { trackedChanges: false };
  walkBlocks(body, stream, state);

  return stream.finish({ trackedChanges: state.trackedChanges });
}

/** Block level: paragraphs, tables, and the wrappers that hold them. */
function walkBlocks(node, stream, state, kindOverride) {
  for (const child of children(node)) {
    switch (tag(child)) {
      case 'p':
        emitParagraph(child, stream, state, kindOverride);
        break;
      case 'tbl':
        walkTable(child, stream, state);
        break;
      case 'sdt':
      case 'sdtContent':
      case 'customXml':
        walkBlocks(child, stream, state, kindOverride);
        break;
      case 'ins':
      case 'moveTo':
        // Whole paragraphs can be wrapped in a revision mark.
        state.trackedChanges = true;
        walkBlocks(child, stream, state, kindOverride);
        break;
      case 'del':
      case 'moveFrom':
        state.trackedChanges = true;
        break;
      default:
        break;
    }
  }
}

/**
 * Cells are emitted in reading order — every paragraph of the first cell, then
 * the next cell — which is how the text reads aloud and how a diff of a table
 * stays comprehensible.
 */
function walkTable(table, stream, state) {
  for (const row of children(table)) {
    if (tag(row) !== 'tr') continue;
    for (const cell of children(row)) {
      if (tag(cell) !== 'tc') continue;
      walkBlocks(cell, stream, state, 'cell');
    }
  }
}

function emitParagraph(paragraph, stream, state, kindOverride) {
  stream.startParagraph(kindOverride || paragraphKind(paragraph));
  walkInline(paragraph, stream, state);
  stream.endParagraph();
}

function paragraphKind(paragraph) {
  const properties = children(paragraph).find((child) => tag(child) === 'pPr');
  if (!properties) return 'p';
  const style = children(properties).find((child) => tag(child) === 'pStyle');
  const value = style ? attr(style, 'val') || '' : '';
  if (/^heading/i.test(value) || /^Überschrift/i.test(value)) return 'h';
  if (children(properties).some((child) => tag(child) === 'numPr')) return 'li';
  if (/list ?paragraph/i.test(value)) return 'li';
  return 'p';
}

/** Inline level: runs and the revision/link wrappers around them. */
function walkInline(node, stream, state) {
  for (const child of children(node)) {
    const name = tag(child);
    if (!name) continue;

    if (DELETED_CONTAINERS.has(name)) {
      state.trackedChanges = true;
      continue;
    }
    if (name === 'ins' || name === 'moveTo') {
      state.trackedChanges = true;
      walkInline(child, stream, state);
      continue;
    }
    if (TRANSPARENT.has(name) || name === 'fldSimple' || name === 'customXml') {
      walkInline(child, stream, state);
      continue;
    }
    if (name === 'r') {
      emitRun(child, stream);
      continue;
    }
    if (name === 'pPr') continue;
  }
}

function emitRun(run, stream) {
  for (const child of children(run)) {
    const name = tag(child);
    if (SKIP_IN_RUN.has(name)) continue;

    switch (name) {
      case 't':
        stream.addText(runText(child));
        break;
      case 'tab':
        stream.addText('\t');
        break;
      case 'br':
      case 'cr':
        stream.addText('\n');
        break;
      case 'noBreakHyphen':
        stream.addText('‑');
        break;
      case 'softHyphen':
        break;
      case 'sym':
        // A symbol font character; its code point is in `w:char` as hex.
        stream.addText(symbolText(child));
        break;
      default:
        break;
    }
  }
}

/**
 * `w:t` holds one text node, but a document that has been through several
 * editors can have it split by comments or entities, so all text children are
 * concatenated. Leading and trailing spaces only count when the element opts
 * in with `xml:space="preserve"` — otherwise Word treats them as insignificant
 * XML whitespace.
 */
function runText(element) {
  let text = '';
  for (const child of children(element)) text += textOf(child);
  if (attr(element, 'space') === 'preserve') return text;
  return text.replace(/^[\n\r\t ]+|[\n\r\t ]+$/g, '');
}

function symbolText(element) {
  const code = attr(element, 'char');
  if (!code) return '';
  const value = Number.parseInt(code, 16);
  if (!Number.isFinite(value)) return '';
  // Symbol fonts live in the F0xx private use area; map back to ASCII where
  // that is what they mean (bullets and the like stay as they are).
  return String.fromCodePoint(value >= 0xf000 && value <= 0xf0ff ? value - 0xf000 : value);
}
