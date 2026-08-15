/**
 * Layout mode: PDF against PDF, each shown as its own pages with the changed
 * words highlighted where they actually sit.
 *
 * Flow mode answers "what changed in the text". This answers "where is it on
 * the page I have in front of me" — which is the question when the signed copy
 * is a PDF and the point of reference is page 14, not paragraph 212.
 *
 * ## Rendering
 *
 * Pages are rendered to canvas on demand, driven by an `IntersectionObserver`,
 * and released again once they are well out of view. A 200-page contract
 * therefore costs a handful of canvases rather than 200 — the difference
 * between a responsive tab and one the browser kills.
 *
 * ## Coordinates
 *
 * Word boxes come out of extraction in PDF user space: origin bottom-left, `y`
 * on the *baseline*. Highlights are placed with the page's own viewport
 * transform, which handles page rotation correctly. The ascent/descent split
 * around the baseline is an approximation (pdf.js reports a run's height, not
 * its font metrics), and it only has to be good enough to cover the word.
 */

import { markWords } from './diff.js';
import { createSyncScroll } from './sync-scroll.js';

/** Render pages this far outside the viewport, in viewport heights. */
const RENDER_MARGIN = 0.75;
/** Drop a rendered canvas once it is this many viewport heights away. */
const RELEASE_DISTANCE = 3;
/** Gap between pages, in CSS pixels. */
const PAGE_GAP = 18;
/** Side padding inside a column, in CSS pixels. */
const COLUMN_PADDING = 16;
/** Fraction of a run's height above the baseline; the rest hangs below. */
const ASCENT = 0.78;

/**
 * @param {HTMLElement} container
 * @param {{
 *   a: import('./extractors/common.js').Extraction,
 *   b: import('./extractors/common.js').Extraction,
 *   diff: {ops: object[], hunks: object[]},
 *   labels: {a: string, b: string},
 *   zoom: number,
 * }} model
 * @returns {import('./render-flow.js').ViewController}
 */
export function renderLayout(container, model) {
  const { a, b, diff, labels } = model;
  const marks = markWords(diff.ops, a.words.length, b.words.length);
  let zoom = model.zoom || 1;

  const root = document.createElement('div');
  root.className = 'layout';

  const columnA = buildColumn('a', labels.a, a, marks.a);
  const columnB = buildColumn('b', labels.b, b, marks.b);
  root.append(columnA.element, columnB.element);
  container.replaceChildren(root);

  // The scale is only known once the columns have a width.
  for (const column of [columnA, columnB]) layoutColumn(column, zoom);

  const sync = createSyncScroll(columnA, columnB, () => ({
    a: anchorOffsets(columnA, a, marks.a, marks.anchorCount),
    b: anchorOffsets(columnB, b, marks.b, marks.anchorCount),
  }));

  const renderers = [makeRenderer(columnA), makeRenderer(columnB)];
  let activeIndex = -1;

  const setActiveHunk = (index) => {
    activeIndex = index;
    for (const column of [columnA, columnB]) {
      for (const element of column.overlayRoot.querySelectorAll('.hl.is-active')) {
        element.classList.remove('is-active');
      }
      for (const element of column.overlayRoot.querySelectorAll(`.hl[data-hunk="${index}"]`)) {
        element.classList.add('is-active');
      }
    }
  };

  const scrollToHunk = (index, options = {}) => {
    const hunk = diff.hunks[index];
    if (!hunk) return;
    setActiveHunk(index);

    // Prefer the side the change is visible on, as flow mode does.
    const onB = hunk.bEnd > hunk.bStart;
    const column = onB ? columnB : columnA;
    const extraction = onB ? b : a;
    const word = extraction.words[onB ? hunk.bStart : hunk.aStart];
    if (!word) return;

    const top = wordOffset(column, extraction, word);
    sync.scrollColumn(column, Math.max(0, top - column.scroller.clientHeight * 0.35), options.behavior);
  };

  const relayout = () => {
    for (const column of [columnA, columnB]) layoutColumn(column, zoom);
    for (const renderer of renderers) renderer.refresh();
    sync.invalidate();
    if (activeIndex >= 0) setActiveHunk(activeIndex);
  };

  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(relayout) : null;
  observer?.observe(container);

  return {
    scrollToHunk,
    setActiveHunk,
    invalidate: sync.invalidate,
    setZoom(next) {
      zoom = next;
      relayout();
    },
    destroy() {
      observer?.disconnect();
      for (const renderer of renderers) renderer.destroy();
      sync.destroy();
      container.replaceChildren();
    },
  };
}

// ───────────────────────────  structure  ───────────────────────────

/**
 * Build a column of empty page frames. Nothing is rendered yet — the frames
 * exist so the column has its full scroll height from the start, which is what
 * makes the scrollbar honest and the anchor arithmetic possible.
 */
function buildColumn(side, label, extraction, marks) {
  const scroller = document.createElement('div');
  scroller.className = 'layout__col';
  scroller.dataset.col = side;

  const head = document.createElement('div');
  head.className = 'flow__colhead';
  head.textContent = label;

  const stack = document.createElement('div');
  stack.className = 'pagestack';

  const pages = (extraction.pages || []).map((page) => {
    const wrapper = document.createElement('div');
    wrapper.className = 'pagewrap';
    wrapper.dataset.page = String(page.number);

    const number = document.createElement('div');
    number.className = 'pagewrap__num';
    number.textContent = String(page.number);

    const placeholder = document.createElement('div');
    placeholder.className = 'pagewrap__placeholder';

    const overlay = document.createElement('div');
    overlay.className = 'overlay';

    wrapper.append(placeholder, overlay, number);
    stack.append(wrapper);
    return { info: page, wrapper, overlay, placeholder, canvas: null, task: null, rendered: false };
  });

  scroller.append(head, stack);

  return {
    element: scroller,
    scroller,
    stack,
    side,
    pages,
    extraction,
    marks,
    scale: 0,
    /** @type {number[]|null} page top offsets, invalidated on relayout */
    pageTops: null,
    changeClass: side === 'a' ? 'hl hl--del' : 'hl hl--ins',
    overlayRoot: stack,
    /** Words that need a highlight, bucketed by page. */
    highlights: bucketHighlights(extraction, marks),
  };
}

/**
 * Group changed words by page once, so rendering a page is a lookup rather
 * than a scan of the whole word list.
 */
function bucketHighlights(extraction, marks) {
  /** @type {Map<number, Array<{box: object, hunk: number}>>} */
  const byPage = new Map();
  for (let i = 0; i < extraction.words.length; i++) {
    if (marks.type[i] !== 1) continue;
    const word = extraction.words[i];
    // A word hyphenated across two lines carries one box per fragment.
    for (const box of word.boxes || [word]) {
      if (box.page === undefined) continue;
      if (!byPage.has(box.page)) byPage.set(box.page, []);
      byPage.get(box.page).push({ box, hunk: marks.hunk[i] });
    }
  }
  return byPage;
}

/** Size every page frame for the current column width and zoom. */
function layoutColumn(column, zoom) {
  const available = Math.max(120, column.scroller.clientWidth - COLUMN_PADDING * 2);
  const widest = column.pages.reduce((max, page) => Math.max(max, page.info.width), 1);
  const scale = (available / widest) * zoom;
  const scaleChanged = scale !== column.scale;
  column.scale = scale;
  column.pageTops = null;

  for (const page of column.pages) {
    page.wrapper.style.width = `${page.info.width * scale}px`;
    page.wrapper.style.height = `${page.info.height * scale}px`;
    page.wrapper.style.marginBottom = `${PAGE_GAP}px`;

    if (!page.rendered) continue;
    // The rendered viewport belongs to the old scale; dropping it makes the
    // highlights fall back to the arithmetic mapping, which is right at the
    // new scale straight away instead of being visibly wrong until the page
    // has re-rendered.
    if (scaleChanged) page.viewport = null;
    drawOverlay(column, page);
  }
}

// ───────────────────────────  lazy rendering  ───────────────────────────

/**
 * Keep the pages near the viewport rendered and everything else released.
 */
function makeRenderer(column) {
  const margin = `${Math.round(column.scroller.clientHeight * RENDER_MARGIN) || 600}px`;

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const page = column.pages[Number(entry.target.dataset.page) - 1];
        if (!page) continue;
        if (entry.isIntersecting) renderPage(column, page);
      }
      releaseDistantPages(column);
    },
    { root: column.scroller, rootMargin: margin },
  );

  for (const page of column.pages) observer.observe(page.wrapper);

  return {
    /** Re-render what is on screen after a zoom or a resize. */
    refresh() {
      for (const page of column.pages) {
        if (!page.rendered && !page.task) continue;
        page.rendered = false;
        renderPage(column, page);
      }
    },
    destroy() {
      observer.disconnect();
      for (const page of column.pages) releasePage(page);
    },
  };
}

async function renderPage(column, page) {
  const document_ = column.extraction.pdfDocument;
  if (!document_) return;

  const targetScale = column.scale;
  if (page.rendered && page.renderedScale === targetScale) return;
  page.task?.cancel();
  page.task = null;

  try {
    const proxy = await document_.getPage(page.info.number);
    const viewport = proxy.getViewport({ scale: targetScale });
    page.viewport = viewport;

    // Render at device resolution so text stays crisp on a HiDPI screen, but
    // cap the multiplier: at 3× a full-page canvas costs 50 MB.
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
    const canvas = page.canvas || document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width * ratio);
    canvas.height = Math.ceil(viewport.height * ratio);
    canvas.style.width = `${Math.round(viewport.width)}px`;
    canvas.style.height = `${Math.round(viewport.height)}px`;

    const context = canvas.getContext('2d', { alpha: false });
    const task = proxy.render({
      canvasContext: context,
      viewport,
      transform: ratio === 1 ? null : [ratio, 0, 0, ratio, 0, 0],
    });
    page.task = task;
    await task.promise;
    page.task = null;

    if (!page.canvas) {
      page.canvas = canvas;
      page.wrapper.insertBefore(canvas, page.overlay);
      page.placeholder.remove();
    }
    page.rendered = true;
    page.renderedScale = targetScale;
    drawOverlay(column, page);
  } catch (error) {
    page.task = null;
    // A cancelled render is the normal result of scrolling quickly past a page.
    if (error?.name !== 'RenderingCancelledException') {
      console.warn(`[redline] could not render page ${page.info.number}:`, error?.message || error);
    }
  }
}

function releaseDistantPages(column) {
  const viewTop = column.scroller.scrollTop;
  const viewHeight = column.scroller.clientHeight || 1;
  for (const page of column.pages) {
    if (!page.canvas) continue;
    const top = page.wrapper.offsetTop;
    const bottom = top + page.wrapper.offsetHeight;
    const distance = Math.max(top - (viewTop + viewHeight), viewTop - bottom) / viewHeight;
    if (distance > RELEASE_DISTANCE) releasePage(page);
  }
}

function releasePage(page) {
  page.task?.cancel();
  page.task = null;
  if (!page.canvas) return;
  // Zero the canvas before dropping it: some browsers hold the backing store
  // until the next GC otherwise.
  page.canvas.width = 0;
  page.canvas.height = 0;
  page.canvas.remove();
  page.canvas = null;
  page.rendered = false;
  page.wrapper.insertBefore(page.placeholder, page.wrapper.firstChild);
  page.overlay.replaceChildren();
}

// ───────────────────────────  highlights  ───────────────────────────

/** Place a highlight rectangle for every changed word on this page. */
function drawOverlay(column, page) {
  const items = column.highlights.get(page.info.number);
  page.overlay.replaceChildren();
  if (!items || items.length === 0) return;

  const fragment = document.createDocumentFragment();
  for (const { box, hunk } of items) {
    const rect = toViewportRect(box, page, column.scale);
    if (!rect) continue;
    const element = document.createElement('div');
    element.className = column.changeClass;
    element.dataset.hunk = String(hunk);
    element.style.left = `${rect.left}px`;
    element.style.top = `${rect.top}px`;
    element.style.width = `${rect.width}px`;
    element.style.height = `${rect.height}px`;
    fragment.append(element);
  }
  page.overlay.append(fragment);
}

/**
 * Convert a word box from PDF user space to pixels inside the page frame.
 *
 * Uses the page's own viewport when it has one — that is exact, rotation
 * included. Before a page has rendered there is no viewport yet, so fall back
 * to the unrotated mapping, which is right for the overwhelming majority of
 * documents and only ever affects where a jump lands, never a drawn highlight.
 */
function toViewportRect(box, page, scale) {
  const top = box.y + box.height * ASCENT;
  const bottom = box.y - box.height * (1 - ASCENT);

  if (page.viewport) {
    const [x1, y1] = page.viewport.convertToViewportPoint(box.x, top);
    const [x2, y2] = page.viewport.convertToViewportPoint(box.x + box.width, bottom);
    return {
      left: Math.min(x1, x2),
      top: Math.min(y1, y2),
      width: Math.max(1, Math.abs(x2 - x1)),
      height: Math.max(2, Math.abs(y2 - y1)),
    };
  }

  return {
    left: box.x * scale,
    top: (page.info.height - top) * scale,
    width: Math.max(1, box.width * scale),
    height: Math.max(2, (top - bottom) * scale),
  };
}

// ───────────────────────────  positions  ───────────────────────────

/**
 * Vertical offsets, in scroll pixels, of every page's top edge within its
 * column. Measured against the scroller itself rather than read from
 * `offsetTop`, which is relative to whichever ancestor happens to be
 * positioned — a detail of the stylesheet that this must not depend on.
 *
 * Cached until the next relayout: one measurement pass, then arithmetic.
 */
function pageOffsets(column) {
  if (column.pageTops) return column.pageTops;
  const scrollerTop = column.scroller.getBoundingClientRect().top;
  const scrollTop = column.scroller.scrollTop;
  column.pageTops = column.pages.map(
    (page) => page.wrapper.getBoundingClientRect().top - scrollerTop + scrollTop,
  );
  return column.pageTops;
}

/** Vertical offset, in scroll pixels, of a page's top edge within its column. */
function pageTop(column, pageNumber) {
  return pageOffsets(column)[pageNumber - 1] ?? 0;
}

/** Vertical offset, in scroll pixels, of a word within its column. */
function wordOffset(column, extraction, word) {
  const box = (word.boxes && word.boxes[0]) || word;
  const page = column.pages[(box.page || 1) - 1];
  if (!page) return 0;
  const withinPage = toViewportRect(box, page, column.scale);
  return pageTop(column, box.page || 1) + (withinPage ? withinPage.top : 0);
}

/**
 * Anchor positions, computed rather than measured: a page's top edge is known
 * from the layout, and the word's height on the page is arithmetic. No DOM
 * reads, so this stays cheap on a 300-page document.
 */
function anchorOffsets(column, extraction, marks, anchorCount) {
  const offsets = new Float64Array(anchorCount);
  let last = 0;
  for (let i = 0; i < extraction.words.length; i++) {
    const anchor = marks.anchor[i];
    if (anchor === -1) continue;
    last = wordOffset(column, extraction, extraction.words[i]);
    offsets[anchor] = last;
  }
  return offsets;
}
