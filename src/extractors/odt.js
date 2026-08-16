/**
 * OpenDocument Text (.odt) extraction.
 *
 * Takes an already-parsed `content.xml` (see the DOM subset in `common.js`)
 * and walks `office:text` in reading order.
 *
 * ## Elements are matched by namespace, not by name
 *
 * The body is `office:body/office:text` — that exact path, in the OpenDocument
 * office namespace. Searching the tree for the first element whose local name
 * happens to be `text` is not the same thing: `<number:text>` is a perfectly
 * legal part of a date style in `office:automatic-styles`, and a crafted file
 * can put one before the real body. A reader ignores it; we must too, or we
 * end up comparing text nobody will ever see on screen.
 *
 * For the same reason, elements in namespaces that are not part of
 * OpenDocument are not read at all — a conforming consumer ignores foreign
 * elements, so anything we took from one would be text the reader never sees.
 * Unknown elements *within* OpenDocument are still recursed into: that way a
 * newer version of the format loses its formatting here, never its words.
 *
 * ## Tracked changes
 *
 * Same policy as .docx — the document is shown as if every change had been
 * accepted. ODF stores it differently: deleted content is moved out into
 * `<text:tracked-changes>` and replaced inline by an empty `<text:change/>`
 * marker, while inserted content stays inline between `<text:change-start/>`
 * and `<text:change-end/>`. Skipping the tracked-changes region and the
 * markers, and keeping everything else, gives exactly "all changes accepted".
 *
 * ## What is deliberately ignored
 *
 * Footnotes and endnotes (`text:note`), which are not part of the body's
 * reading order, and the declarations at the top of `office:text`.
 */

import {
  ELEMENT_NODE,
  WordStream,
  attr,
  childByName,
  children,
  findDescendant,
  hasText,
  inNamespace,
  nameIn,
  tag,
  textOf,
} from './common.js';

const OFFICE = new Set(['urn:oasis:names:tc:opendocument:xmlns:office:1.0']);

/**
 * The OpenDocument namespaces whose elements carry body content. Anything
 * outside this set is foreign markup and is not read.
 */
const ODF = new Set([
  'urn:oasis:names:tc:opendocument:xmlns:office:1.0',
  'urn:oasis:names:tc:opendocument:xmlns:text:1.0',
  'urn:oasis:names:tc:opendocument:xmlns:table:1.0',
  'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0',
  'urn:oasis:names:tc:opendocument:xmlns:presentation:1.0',
  'urn:oasis:names:tc:opendocument:xmlns:chart:1.0',
]);

/**
 * Inline elements that contribute nothing to the reading text. Anything else
 * inside OpenDocument is treated as a formatting wrapper (`text:span`,
 * `text:a`, `text:ruby`, a newer element we have not met) and recursed into.
 */
const INLINE_SKIP = new Set([
  'note', // footnotes and endnotes
  'change', // the marker left where deleted text used to be
  'change-start',
  'change-end',
  'bookmark',
  'bookmark-start',
  'bookmark-end',
  'annotation',
  'annotation-end',
  'soft-page-break',
  'sequence-decls',
  'tracked-changes',
  'forms',
]);

/**
 * @param {object} doc parsed content.xml
 * @param {{format?: string}} [options]
 * @returns {import('./common.js').Extraction}
 */
export function extractOdt(doc, options = {}) {
  const root = doc.documentElement || doc;
  const officeBody = childByName(root, OFFICE, 'body');
  const body = officeBody && childByName(officeBody, OFFICE, 'text');
  if (!body) {
    const error = new Error('no <office:text> in content.xml');
    error.code = 'odt-no-body';
    throw error;
  }

  const stream = new WordStream(options.format || 'odt');
  const state = { trackedChanges: Boolean(findDescendant(root, ODF, 'tracked-changes')) };
  walkBlocks(body, stream, state);

  return stream.finish({ trackedChanges: state.trackedChanges });
}

function walkBlocks(node, stream, state, kindOverride) {
  for (const child of children(node)) {
    if (child.nodeType !== ELEMENT_NODE) continue;
    if (!inNamespace(child, ODF)) {
      noteDropped(child, stream);
      continue;
    }

    switch (child.localName) {
      case 'p':
        emitParagraph(child, stream, state, kindOverride || 'p');
        break;
      case 'h':
        emitParagraph(child, stream, state, kindOverride || 'h');
        break;
      case 'list':
      case 'list-item':
      case 'list-header':
        walkBlocks(child, stream, state, 'li');
        break;
      case 'table':
      case 'table-row':
      case 'table-header-rows':
      case 'table-row-group':
        walkBlocks(child, stream, state, kindOverride);
        break;
      case 'table-cell':
        walkBlocks(child, stream, state, 'cell');
        break;
      case 'section':
      case 'text-box':
      case 'frame':
      case 'index-body':
      case 'table-of-content':
      case 'alphabetical-index':
        walkBlocks(child, stream, state, kindOverride);
        break;
      case 'tracked-changes':
        state.trackedChanges = true;
        break;
      default:
        break;
    }
  }
}

function emitParagraph(paragraph, stream, state, kind) {
  stream.startParagraph(kind);
  walkInline(paragraph, stream, state);
  stream.endParagraph();
}

function walkInline(node, stream, state) {
  for (const child of children(node)) {
    if (child.nodeType !== ELEMENT_NODE) {
      const text = textOf(child);
      if (text) stream.addText(text);
      continue;
    }

    const name = nameIn(child, ODF);
    if (!name) {
      noteDropped(child, stream);
      continue;
    }
    if (INLINE_SKIP.has(name)) {
      if (name === 'change' || name === 'change-start') state.trackedChanges = true;
      continue;
    }

    switch (name) {
      case 'tab':
        stream.addText('\t');
        break;
      case 'line-break':
        stream.addText('\n');
        break;
      case 's':
        // `text:s` stands in for a run of spaces; `text:c` says how many.
        stream.addText(' '.repeat(Math.max(1, Number.parseInt(attr(child, 'c') || '1', 10) || 1)));
        break;
      case 'p':
        // A paragraph nested inside a frame or note body: keep its text in the
        // current paragraph rather than losing it.
        stream.addText(' ');
        walkInline(child, stream, state);
        break;
      default:
        walkInline(child, stream, state);
        break;
    }
  }
}

/**
 * Foreign markup we are dropping. Empty foreign wrappers are common and
 * uninteresting; one carrying words means the comparison has a hole in it, and
 * the user is told rather than left to assume the text was never there.
 */
function noteDropped(element, stream) {
  if (element.nodeType === ELEMENT_NODE && hasText(element)) {
    stream.warn('droppedContent', { part: tag(element) || 'unknown' });
  }
}
