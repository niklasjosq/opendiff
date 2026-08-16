/**
 * WordprocessingML (.docx) text extraction.
 *
 * Takes an already-parsed `word/document.xml` (see the DOM subset in
 * `common.js`) and walks the body in reading order.
 *
 * ## Elements are matched by namespace, not by name
 *
 * Every element that decides what happens to text is matched on (namespace,
 * local name). A `.docx` may legally carry elements from other namespaces, and
 * a conforming reader ignores them — so if we matched on the local name alone,
 * a document could carry a `<decoy:body>` before its real `<w:body>` and we
 * would compare the decoy while Word rendered the real thing. Both the
 * transitional and the ISO-strict WordprocessingML namespaces are accepted,
 * because Word writes either.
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
 *
 * Anything else that is dropped without being understood raises a warning if
 * it contained text, so a hole in the comparison is visible rather than
 * silent.
 */

import {
  WordStream,
  attr,
  childByName,
  children,
  collectDescendants,
  hasText,
  nameIn,
  tag,
  textOf,
} from './common.js';

/** WordprocessingML: transitional (what Word writes) and ISO strict. */
const W = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
/** Markup Compatibility and Extensibility — `mc:AlternateContent` and friends. */
const MC = new Set([
  'http://schemas.openxmlformats.org/markup-compatibility/2006',
  'http://purl.oclc.org/ooxml/markup-compatibility',
]);

/** Runs whose content is a deletion — dropped, because deletions are accepted. */
const DELETED_CONTAINERS = new Set(['del', 'moveFrom']);
/** Wrappers that contribute nothing themselves but hold content we want. */
const TRANSPARENT = new Set(['ins', 'moveTo', 'hyperlink', 'smartTag', 'bookmarkStart', 'sdtContent', 'sdt', 'customXml', 'fldSimple']);
/** Parts of a run we must not read as text, and need not warn about. */
const SKIP_IN_RUN = new Set([
  'instrText', 'delInstrText', 'delText', 'rPr', 'fldChar', 'footnoteReference',
  'endnoteReference', 'commentReference', 'annotationRef', 'softHyphen', 'lastRenderedPageBreak',
]);
/** Run children that can hold a text box. */
const SHAPE_CONTAINERS = new Set(['pict', 'drawing', 'object']);

/**
 * @param {object} doc parsed word/document.xml
 * @param {{format?: string}} [options]
 * @returns {import('./common.js').Extraction}
 */
export function extractDocx(doc, options = {}) {
  const stream = new WordStream(options.format || 'docx');
  const root = doc.documentElement || doc;
  // The body is the `w:body` child of `w:document` — exactly there, and in the
  // WordprocessingML namespace.
  const body = childByName(root, W, 'body');
  if (!body) {
    const error = new Error('no <w:body> in word/document.xml');
    error.code = 'docx-no-body';
    throw error;
  }

  const state = { trackedChanges: false, boxes: [] };
  walkBlocks(body, stream, state);
  flushTextBoxes(stream, state);

  return stream.finish({ trackedChanges: state.trackedChanges });
}

/** Block level: paragraphs, tables, and the wrappers that hold them. */
function walkBlocks(node, stream, state, kindOverride) {
  for (const child of children(node)) {
    if (nameIn(child, MC) === 'AlternateContent') {
      walkAlternateContent(child, stream, state, walkBlocks, kindOverride);
      continue;
    }

    switch (nameIn(child, W)) {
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
      case '':
        // Not WordprocessingML at all: a conforming reader ignores it, and so
        // do we — but not silently, if it was carrying text.
        noteDropped(child, stream);
        break;
      default:
        break;
    }
  }
}

/**
 * Markup Compatibility: `mc:Choice` is what a reader that understands the
 * required extension shows, `mc:Fallback` is what everyone else shows. They
 * carry the same content, so exactly one must be read — reading both would
 * double every word inside a text box.
 */
function walkAlternateContent(element, stream, state, walker, kindOverride) {
  const choice = children(element).find((child) => nameIn(child, MC) === 'Choice');
  const fallback = children(element).find((child) => nameIn(child, MC) === 'Fallback');
  const chosen = choice || fallback;
  if (chosen) walker(chosen, stream, state, kindOverride);
}

/**
 * Cells are emitted in reading order — every paragraph of the first cell, then
 * the next cell — which is how the text reads aloud and how a diff of a table
 * stays comprehensible.
 */
function walkTable(table, stream, state) {
  for (const row of children(table)) {
    if (nameIn(row, W) !== 'tr') continue;
    for (const cell of children(row)) {
      if (nameIn(cell, W) !== 'tc') continue;
      walkBlocks(cell, stream, state, 'cell');
    }
  }
}

function emitParagraph(paragraph, stream, state, kindOverride) {
  stream.startParagraph(kindOverride || paragraphKind(paragraph));
  walkInline(paragraph, stream, state);
  stream.endParagraph();
  // A text box is anchored to a paragraph but is not part of its sentence, so
  // its content follows the paragraph rather than interrupting it.
  flushTextBoxes(stream, state);
}

function paragraphKind(paragraph) {
  const properties = childByName(paragraph, W, 'pPr');
  if (!properties) return 'p';
  const style = childByName(properties, W, 'pStyle');
  const value = style ? attr(style, 'val') || '' : '';
  if (/^heading/i.test(value) || /^Überschrift/i.test(value)) return 'h';
  if (childByName(properties, W, 'numPr')) return 'li';
  if (/list ?paragraph/i.test(value)) return 'li';
  return 'p';
}

/** Inline level: runs and the revision/link wrappers around them. */
function walkInline(node, stream, state) {
  for (const child of children(node)) {
    if (child.nodeType !== 1) continue;

    if (nameIn(child, MC) === 'AlternateContent') {
      walkAlternateContent(child, stream, state, walkInline);
      continue;
    }

    const name = nameIn(child, W);
    if (!name) {
      noteDropped(child, stream);
      continue;
    }

    if (DELETED_CONTAINERS.has(name)) {
      state.trackedChanges = true;
      continue;
    }
    if (name === 'ins' || name === 'moveTo') {
      state.trackedChanges = true;
      walkInline(child, stream, state);
      continue;
    }
    if (TRANSPARENT.has(name)) {
      walkInline(child, stream, state);
      continue;
    }
    if (name === 'r') {
      emitRun(child, stream, state);
      continue;
    }
    if (name === 'p') {
      // A paragraph nested inside inline content (Word does this inside some
      // shapes): keep its words rather than losing them.
      stream.addText(' ');
      walkInline(child, stream, state);
      continue;
    }
    if (SHAPE_CONTAINERS.has(name)) {
      // A shape can sit here rather than inside a run: `mc:Choice` holds the
      // `w:drawing` directly, which is exactly how Word writes a text box.
      collectTextBoxes(child, state);
      continue;
    }
    if (name === 'pPr') continue;
    noteDropped(child, stream);
  }
}

function emitRun(run, stream, state) {
  for (const child of children(run)) {
    if (child.nodeType !== 1) continue;

    if (nameIn(child, MC) === 'AlternateContent') {
      walkAlternateContent(child, stream, state, walkInline);
      continue;
    }

    const name = nameIn(child, W);
    if (!name) {
      noteDropped(child, stream);
      continue;
    }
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
      case 'sym':
        // A symbol font character; its code point is in `w:char` as hex.
        stream.addText(symbolText(child));
        break;
      default:
        if (SHAPE_CONTAINERS.has(name)) collectTextBoxes(child, state);
        else noteDropped(child, stream);
        break;
    }
  }
}

/**
 * A shape may carry a text box, whose text Word lays out on the page — often
 * right in the middle of the body. `w:txbxContent` holds ordinary block
 * content, so it is queued up and walked with the block walker once the
 * surrounding paragraph has closed.
 */
function collectTextBoxes(shape, state) {
  for (const box of collectDescendants(shape, W, 'txbxContent')) state.boxes.push(box);
}

function flushTextBoxes(stream, state) {
  if (state.boxes.length === 0) return;
  const boxes = state.boxes;
  state.boxes = [];
  for (const box of boxes) walkBlocks(box, stream, state);
  // A box can itself contain a box.
  flushTextBoxes(stream, state);
}

/**
 * Markup we did not understand and are dropping. Empty wrappers are
 * housekeeping; one with words in it is a hole in the comparison, and the user
 * is told rather than left to assume the text was never there.
 */
function noteDropped(element, stream) {
  if (element.nodeType === 1 && hasText(element)) {
    stream.warn('droppedContent', { part: tag(element) || 'unknown' });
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
