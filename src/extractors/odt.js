/**
 * OpenDocument Text (.odt) extraction.
 *
 * Takes an already-parsed `content.xml` (see the DOM subset in `common.js`)
 * and walks `office:text` in reading order.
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

import { ELEMENT_NODE, WordStream, attr, children, findElement, tag, textOf } from './common.js';

/**
 * Inline elements that contribute nothing to the reading text. Anything not
 * listed here is treated as a formatting wrapper (`text:span`, `text:a`,
 * `text:ruby`, vendor extensions …) and recursed into, which is the safe
 * default: unknown markup loses its formatting, never its words.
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
  const stream = new WordStream(options.format || 'odt');
  const root = doc.documentElement || doc;
  const body = findElement(root, 'text') || findElement(root, 'body');
  if (!body) {
    const error = new Error('no <office:text> in content.xml');
    error.code = 'odt-no-body';
    throw error;
  }

  const state = { trackedChanges: Boolean(findElement(root, 'tracked-changes')) };
  walkBlocks(body, stream, state);

  return stream.finish({ trackedChanges: state.trackedChanges });
}

function walkBlocks(node, stream, state, kindOverride) {
  for (const child of children(node)) {
    const name = tag(child);
    switch (name) {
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

    const name = tag(child);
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
