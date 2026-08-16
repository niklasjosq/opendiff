/**
 * PDF text extraction, via the vendored pdf.js.
 *
 * A PDF has no paragraphs, no words and no reading order — only glyph runs at
 * coordinates. Everything below is the job of rebuilding text from that:
 *
 *   1. group the runs on each page into lines by their baseline,
 *   2. order the lines down the page and the runs across each line,
 *   3. start a new paragraph where the vertical gap jumps,
 *   4. join words broken across a line by a hyphen,
 *   5. split each run into words, apportioning its width between them so every
 *      word keeps a box that layout mode can highlight.
 *
 * Where a PDF was produced from a word processor this reconstructs the
 * original text almost exactly. Where it was produced by a scanner there is no
 * text at all, and we say so rather than pretending.
 */

import { WordStream, tokenize } from './common.js';

/** Lines whose baselines are closer than this fraction of the text height are the same line. */
const LINE_TOLERANCE = 0.5;
/** A vertical gap larger than this multiple of the usual line pitch starts a paragraph. */
const PARAGRAPH_GAP = 1.5;
/** Below this many words per page, a PDF is almost certainly a scan. */
const THIN_TEXT_PER_PAGE = 8;

/**
 * Advance widths for ASCII 32–126, in thousandths of an em, from the Helvetica
 * metrics every PDF reader ships with.
 *
 * pdf.js reports the width of a whole run, not of each glyph, so a run has to
 * be divided up to give individual words a box. Dividing it by character count
 * puts an "i" and an "m" at the same width, and by the end of a line the boxes
 * have drifted a character or more off the words they mark. Weighting by these
 * widths keeps them on the words: Helvetica for a Helvetica document, and a far
 * better guess than uniform for anything else proportional.
 */
const GLYPH_WIDTHS = Uint16Array.from(
  `278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278
   556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556
   1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778
   667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556
   333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556
   556 556 333 500 278 556 500 722 500 500 500 334 260 334 584`
    .trim()
    .split(/\s+/)
    .map(Number),
);
const DEFAULT_GLYPH_WIDTH = 556;

/**
 * Cumulative relative width up to each character position, ending with the
 * total. `cumulative[i]` is the width of `text.slice(0, i)`.
 * @param {string} text
 * @returns {Float64Array} length text.length + 1
 */
function cumulativeWidths(text) {
  const cumulative = new Float64Array(text.length + 1);
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const width = code >= 32 && code <= 126 ? GLYPH_WIDTHS[code - 32] : DEFAULT_GLYPH_WIDTH;
    total += width;
    cumulative[i + 1] = total;
  }
  return cumulative;
}

/**
 * Load the vendored pdf.js and point it at its worker and data files.
 *
 * Every URL is resolved relative to this module, so the app works from a
 * GitHub Pages subpath as readily as from the root — and never reaches the
 * network, because all of it is served from this origin.
 *
 * @returns {Promise<object>} the pdf.js module namespace
 */
export async function loadPdfjs() {
  const pdfjs = await import('../../vendor/pdfjs/pdf.mjs');
  const vendor = new URL('../../vendor/pdfjs/', import.meta.url);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', vendor).href;
  return pdfjs;
}

/**
 * Open a PDF. Returns the pdf.js document proxy, which layout mode keeps for
 * rendering pages to canvas — so the file is parsed once, not twice.
 *
 * @param {Uint8Array} bytes
 * @param {{pdfjs?: object}} [options]
 * @returns {Promise<object>} PDFDocumentProxy
 */
export async function openPdf(bytes, options = {}) {
  const pdfjs = options.pdfjs || (await loadPdfjs());
  const vendor = new URL('../../vendor/pdfjs/', import.meta.url);
  return pdfjs.getDocument({
    // pdf.js takes ownership of the buffer, so hand it a copy: the original is
    // still needed if the user compares the same file twice.
    data: bytes.slice(),
    standardFontDataUrl: new URL('standard_fonts/', vendor).href,
    wasmUrl: new URL('wasm/', vendor).href,
    iccUrl: new URL('iccs/', vendor).href,
    // No CJK cmaps are vendored (they are megabytes); documents that need them
    // extract as garbled text, which is called out in the README.
    cMapUrl: null,
    // JavaScript inside a PDF is never run: the viewer options that would
    // enable it are not passed, annotations are never requested, and pages are
    // only ever rasterised. `isEvalSupported` is belt and braces — current
    // pdf.js generates no code at all, so the flag is a no-op there, but it
    // costs nothing and says what is intended.
    isEvalSupported: false,
    useSystemFonts: false, // do not probe the user's installed fonts
    disableAutoFetch: true,
    enableXfa: false,
  }).promise;
}

/**
 * @param {Uint8Array|object} input raw bytes, or an already-open PDFDocumentProxy
 * @param {{
 *   pdfjs?: object,
 *   format?: string,
 *   onProgress?: (page: number, total: number) => void,
 *   signal?: {aborted: boolean},
 * }} [options]
 * @returns {Promise<import('./common.js').Extraction & {pdfDocument: object}>}
 */
export async function extractPdf(input, options = {}) {
  const pdf = input instanceof Uint8Array ? await openPdf(input, options) : input;
  const stream = new WordStream(options.format || 'pdf');
  const pages = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    if (options.signal?.aborted) break;
    options.onProgress?.(pageNumber, pdf.numPages);

    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    pages.push({
      number: pageNumber,
      width: viewport.width,
      height: viewport.height,
      rotation: viewport.rotation,
    });

    const content = await page.getTextContent();
    emitPage(stream, content.items, pageNumber);
    // Text content holds on to a lot of memory per page; a 300-page contract
    // will exhaust the tab without this.
    page.cleanup();
  }

  return finishExtraction(stream, {
    pageCount: pdf.numPages,
    pages,
    pdfDocument: pdf,
  });
}

/**
 * The same reconstruction, driven from text items directly instead of from a
 * PDF file.
 *
 * pdf.js only runs in a browser, but the interesting part of this module — how
 * runs become lines, lines become paragraphs and words get their boxes — is
 * plain arithmetic. Exposing it lets `node --test` cover the reconstruction
 * with hand-built items, while the browser smoke test covers the pdf.js half
 * against real files.
 *
 * @param {Array<Array<object>>} pagesOfItems one array of pdf.js text items per page
 * @param {{format?: string, pages?: object[]}} [options]
 * @returns {import('./common.js').Extraction}
 */
export function extractFromTextItems(pagesOfItems, options = {}) {
  const stream = new WordStream(options.format || 'pdf');
  pagesOfItems.forEach((items, index) => emitPage(stream, items, index + 1));
  return finishExtraction(stream, {
    pageCount: pagesOfItems.length,
    pages: options.pages,
  });
}

/** Close the stream and attach the warnings that depend on the whole document. */
function finishExtraction(stream, extra) {
  stream.endParagraph();

  const wordCount = stream.words.length;
  if (wordCount === 0) {
    stream.warn('scannedPdf');
  } else if (wordCount < THIN_TEXT_PER_PAGE * Math.max(1, extra.pageCount)) {
    stream.warn('thinTextLayer', { words: wordCount });
  }

  return stream.finish({ ...extra, textLayerEmpty: wordCount === 0 });
}

// ───────────────────────────  page reconstruction  ───────────────────────────

/**
 * @typedef {object} Run
 * @property {string} text
 * @property {number} x left edge, PDF user space
 * @property {number} y baseline
 * @property {number} width
 * @property {number} height
 */

/** Turn pdf.js text items into runs with usable geometry, dropping empties. */
function toRuns(items) {
  const runs = [];
  for (const item of items) {
    if (!item || typeof item.str !== 'string' || item.str.length === 0) continue;
    if (!item.str.trim()) continue;
    const transform = item.transform || [1, 0, 0, 1, 0, 0];
    // A rotated or skewed run has no honest axis-aligned box; take the scale
    // factors' magnitude so the geometry stays sane instead of collapsing.
    const height = item.height || Math.hypot(transform[2], transform[3]) || 1;
    runs.push({
      text: item.str,
      x: transform[4],
      y: transform[5],
      width: item.width || 0,
      height,
    });
  }
  return runs;
}

/**
 * Group runs into lines by baseline. Runs are sorted top-down and then
 * left-right, because content-stream order is whatever the producer felt like.
 */
function toLines(runs) {
  const sorted = runs.slice().sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const run of sorted) {
    const line = lines[lines.length - 1];
    const tolerance = Math.max(1, run.height * LINE_TOLERANCE);
    if (line && Math.abs(line.y - run.y) <= tolerance) {
      line.runs.push(run);
      line.height = Math.max(line.height, run.height);
    } else {
      lines.push({ y: run.y, height: run.height, runs: [run] });
    }
  }
  for (const line of lines) line.runs.sort((a, b) => a.x - b.x);
  return lines;
}

/**
 * The usual distance between consecutive baselines. The median is the right
 * summary here: headings and footnotes have their own pitch, and an average
 * would be dragged around by them.
 */
function medianPitch(lines, fallback) {
  const gaps = [];
  for (let i = 1; i < lines.length; i++) {
    const gap = lines[i - 1].y - lines[i].y;
    if (gap > 0.5) gaps.push(gap);
  }
  if (gaps.length === 0) return fallback;
  gaps.sort((a, b) => a - b);
  // The lower median of an even-length set: paragraph gaps are the large
  // values, and the pitch we want is the ordinary leading between them.
  return gaps[Math.floor((gaps.length - 1) / 2)];
}

function emitPage(stream, items, pageNumber) {
  const lines = toLines(toRuns(items));
  if (lines.length === 0) return;

  const pitch = medianPitch(lines, lines[0].height * 1.2);

  // A page break always starts a paragraph: there is no vertical relationship
  // between the bottom of one page and the top of the next to reason from.
  stream.startParagraph('p', { page: pageNumber });
  let pendingHyphen = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i > 0) {
      const gap = lines[i - 1].y - line.y;
      if (gap > pitch * PARAGRAPH_GAP) {
        stream.endParagraph();
        stream.startParagraph('p', { page: pageNumber });
        pendingHyphen = false;
      }
    }

    const lineText = line.runs.map((run) => run.text).join('');
    // A word broken across lines: drop the hyphen and join, but only when the
    // next line continues in lower case — "Sub-\nsection" is one word, while
    // "Purchaser -\nSeller" is a dash between two.
    const hyphenated = /[\p{L}]-\s*$/u.test(lineText) && startsLowercase(lines[i + 1]);

    emitLine(stream, line, pageNumber, {
      joinWithPrevious: pendingHyphen,
      dropTrailingHyphen: hyphenated,
      isFirstLine: i === 0,
    });
    pendingHyphen = hyphenated;
  }

  stream.endParagraph();
}

function startsLowercase(line) {
  if (!line) return false;
  const text = line.runs.map((run) => run.text).join('').trimStart();
  return /^\p{Ll}/u.test(text);
}

/**
 * Emit one line's words. Each run's advance width is shared out between its
 * words in proportion to their length — the only apportionment available
 * without measuring glyphs, and accurate enough for a highlight box.
 */
function emitLine(stream, line, pageNumber, flags) {
  let firstWordOfLine = true;

  for (let runIndex = 0; runIndex < line.runs.length; runIndex++) {
    const run = line.runs[runIndex];
    let text = run.text;
    const isLastRun = runIndex === line.runs.length - 1;
    if (flags.dropTrailingHyphen && isLastRun) text = text.replace(/-\s*$/, '');
    if (!text.trim()) continue;

    // Share the run's advance width out between its words in proportion to
    // what the glyphs are actually worth.
    const cumulative = cumulativeWidths(text);
    const total = cumulative[text.length] || 1;
    const at = (index) => run.x + (run.width * cumulative[index]) / total;

    for (const token of tokenize(text)) {
      const x = at(token.index);
      const width = Math.max(at(token.index + token.text.length) - x, 0.5);
      const box = { page: pageNumber, x, y: run.y, width, height: run.height };

      // The tail of a word hyphenated across a line break belongs to the word
      // on the previous line, not beside it: the differ must see one word,
      // even though it needs two highlight boxes to draw it.
      if (firstWordOfLine && flags.joinWithPrevious && stream.words.length) {
        const previous = stream.words[stream.words.length - 1];
        previous.text += token.text;
        previous.boxes = [...(previous.boxes || [boxOf(previous)]), box];
        firstWordOfLine = false;
        continue;
      }

      let pre = token.pre;
      if (firstWordOfLine && !pre) {
        // A line break reads as a space, except at the very top of a paragraph.
        pre = flags.isFirstLine ? '' : '\n';
      } else if (!pre && stream.words.length && runIndex > 0) {
        // Adjacent runs on the same line: insert a space only where there is a
        // visible gap, so "in-" + "demnify" stays one word.
        const previous = stream.words[stream.words.length - 1];
        const gap = x - (previous.x + previous.width);
        if (gap > run.height * 0.18) pre = ' ';
      }

      stream.addWord({ text: token.text, pre, ...box });
      firstWordOfLine = false;
    }
  }
}

/** The single box of a word that has not (yet) been joined across a line. */
function boxOf(word) {
  return { page: word.page, x: word.x, y: word.y, width: word.width, height: word.height };
}
