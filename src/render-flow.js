/**
 * Flow mode: the two documents side by side as reflowed text, with deletions
 * struck through on the left and insertions underlined on the right.
 *
 * ## Why the columns are rendered independently
 *
 * The obvious design — one row per paragraph, padded so both sides line up —
 * falls apart the moment the two documents disagree about where paragraphs
 * are, which is exactly what happens when a PDF is compared against a .docx.
 * So each column renders its own document faithfully, and the two are tied
 * together by the anchors in `sync-scroll.js`.
 *
 * Anchor positions here are measured from the DOM: the anchor spans are real
 * elements, and where they end up depends on wrapping, zoom and the width of
 * the window.
 */

import { markWords } from './diff.js';
import { createSyncScroll } from './sync-scroll.js';

/**
 * @typedef {object} ViewController
 * @property {(index: number, options?: {behavior?: string}) => void} scrollToHunk
 * @property {(index: number) => void} setActiveHunk
 * @property {() => void} invalidate  positions changed (zoom, resize)
 * @property {(zoom: number) => void} setZoom
 * @property {() => void} destroy
 */

/**
 * @param {HTMLElement} container
 * @param {{
 *   a: import('./extractors/common.js').Extraction,
 *   b: import('./extractors/common.js').Extraction,
 *   diff: {ops: object[], hunks: object[]},
 *   labels: {a: string, b: string},
 * }} model
 * @returns {ViewController}
 */
export function renderFlow(container, model) {
  const { a, b, diff, labels } = model;
  const marks = markWords(diff.ops, a.words.length, b.words.length);

  const root = document.createElement('div');
  root.className = 'flow';

  const columnA = buildColumn('a', labels.a, a, marks.a);
  const columnB = buildColumn('b', labels.b, b, marks.b);
  root.append(columnA.element, columnB.element);
  container.replaceChildren(root);

  const sync = createSyncScroll(columnA, columnB, () => measureAnchors([columnA, columnB], marks.anchorCount));

  /** Elements that carry each hunk, per side, for navigation and highlighting. */
  const hunkElements = diff.hunks.map((hunk) => ({
    a: columnA.element.querySelectorAll(`[data-hunk="${hunk.index}"]`),
    b: columnB.element.querySelectorAll(`[data-hunk="${hunk.index}"]`),
  }));

  let activeIndex = -1;

  const setActiveHunk = (index) => {
    if (activeIndex === index) return;
    for (const side of ['a', 'b']) {
      for (const element of hunkElements[activeIndex]?.[side] || []) element.classList.remove('is-active');
      for (const element of hunkElements[index]?.[side] || []) element.classList.add('is-active');
    }
    activeIndex = index;
  };

  const scrollToHunk = (index, options = {}) => {
    const entry = hunkElements[index];
    if (!entry) return;
    setActiveHunk(index);
    // Scroll whichever side actually shows this change: a pure deletion only
    // exists on the left, a pure insertion only on the right.
    const [column, elements] = entry.b.length ? [columnB, entry.b] : [columnA, entry.a];
    const target = elements[0];
    if (!target) return;
    const top = offsetWithin(target, column.scroller);
    sync.scrollColumn(column, Math.max(0, top - column.scroller.clientHeight * 0.35), options.behavior);
  };

  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => sync.invalidate()) : null;
  observer?.observe(columnA.doc);
  observer?.observe(columnB.doc);

  return {
    scrollToHunk,
    setActiveHunk,
    invalidate: sync.invalidate,
    // Flow mode zooms through a CSS custom property, so there is nothing to
    // re-render — only the measured anchor positions go stale.
    setZoom: () => sync.invalidate(),
    destroy() {
      observer?.disconnect();
      sync.destroy();
      container.replaceChildren();
    },
  };
}

// ───────────────────────────  building a column  ───────────────────────────

/**
 * @param {'a'|'b'} side
 * @param {string} label
 * @param {import('./extractors/common.js').Extraction} extraction
 * @param {{type: Uint8Array, hunk: Int32Array, anchor: Int32Array}} marks
 */
function buildColumn(side, label, extraction, marks) {
  const scroller = document.createElement('div');
  scroller.className = 'flow__col';
  // `data-col`, not `data-side`: the intake drop zones already use data-side,
  // and a document-wide query must not be able to confuse the two.
  scroller.dataset.col = side;

  const head = document.createElement('div');
  head.className = 'flow__colhead';
  head.textContent = label;

  const doc = document.createElement('div');
  doc.className = 'doc';

  const changeClass = side === 'a' ? 'seg seg--del' : 'seg seg--ins';
  const fragment = document.createDocumentFragment();
  for (const paragraph of extraction.paragraphs) {
    fragment.append(buildParagraph(extraction, paragraph, marks, changeClass));
  }
  doc.append(fragment);

  scroller.append(head, doc);
  return { element: scroller, scroller, doc, side };
}

/**
 * Render one paragraph, grouping consecutive words that share a fate into a
 * single span — the DOM ends up with roughly one element per change rather
 * than one per word.
 */
function buildParagraph(extraction, paragraph, marks, changeClass) {
  const element = document.createElement('p');
  element.className = `para para--${paragraph.kind}`;
  element.dataset.para = String(paragraph.index);
  if (paragraph.page !== undefined) element.dataset.page = String(paragraph.page);

  if (paragraph.start === paragraph.end) {
    element.classList.add('para--empty');
    return element;
  }

  const words = extraction.words;
  let index = paragraph.start;

  while (index < paragraph.end) {
    const type = marks.type[index];
    const hunk = marks.hunk[index];
    const anchor = marks.anchor[index];

    // Extend the run while nothing that would change the markup changes.
    let end = index + 1;
    while (
      end < paragraph.end &&
      marks.type[end] === type &&
      marks.hunk[end] === hunk &&
      marks.anchor[end] === -1
    ) {
      end++;
    }

    // Whitespace before the run stays outside it: highlighting the space that
    // precedes a deletion makes the mark look like it starts a word early.
    if (words[index].pre) element.append(document.createTextNode(words[index].pre));

    let text = words[index].text;
    for (let i = index + 1; i < end; i++) text += words[i].pre + words[i].text;

    if (type === 0 && anchor === -1) {
      element.append(document.createTextNode(text));
    } else {
      const span = document.createElement('span');
      span.textContent = text;
      if (type === 1) {
        span.className = changeClass;
        span.dataset.hunk = String(hunk);
      } else {
        span.className = 'anchor-mark';
      }
      if (anchor !== -1) span.dataset.anchor = String(anchor);
      element.append(span);
    }

    index = end;
  }

  return element;
}

// ───────────────────────────  measuring  ───────────────────────────

/** Vertical offset of `element` inside a scroll container's content. */
function offsetWithin(element, scroller) {
  return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/**
 * Read every anchor's position in both columns. One pass per column, so the
 * browser flushes layout twice however many anchors there are.
 */
function measureAnchors(columns, anchorCount) {
  const result = {};
  for (const column of columns) {
    const offsets = new Float64Array(anchorCount);
    const scrollerRect = column.scroller.getBoundingClientRect();
    const scrollTop = column.scroller.scrollTop;
    for (const element of column.doc.querySelectorAll('[data-anchor]')) {
      const index = Number(element.dataset.anchor);
      offsets[index] = element.getBoundingClientRect().top - scrollerRect.top + scrollTop;
    }
    result[column.side] = offsets;
  }
  return result;
}
