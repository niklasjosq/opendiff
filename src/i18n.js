/**
 * Tiny string table.
 *
 * Every user-visible string in redline goes through `t()` so that adding a
 * second language later means adding one more table, not hunting through the
 * DOM code. Pure — importable from tests.
 */

/** @type {Record<string, Record<string, string>>} */
const TABLES = {
  en: {
    // ---- shell -------------------------------------------------------------
    'app.name': 'redline',
    // Kept identical to the <title> in index.html; test/seo.test.js enforces it.
    'app.documentTitle': 'redline — compare two documents in your browser, with no upload',
    'app.tagline': 'Compare two versions of a document. Entirely in your browser.',
    'app.sub': 'Word, OpenDocument, PDF, plain text or Markdown — in any combination.',
    'app.privacy': 'Your documents never leave this device — no upload, no server, no network.',
    'app.maker': 'Made by Hegemann Technologies',

    // ---- drop zones --------------------------------------------------------
    'drop.original.title': 'Original',
    'drop.revised.title': 'Revised',
    'drop.hint': 'Drop a file here, or',
    'drop.browse': 'choose a file',
    'drop.formats': 'PDF · DOCX · ODT · TXT · MD',
    'drop.replace': 'Drop another file to replace',
    'drop.remove': 'Remove',
    'drop.reading': 'Reading…',

    // ---- controls ----------------------------------------------------------
    'action.compare': 'Compare',
    'action.recompare': 'Compare again',
    'action.reset': 'Start over',
    'action.report': 'Export report',
    'action.print': 'Print',
    'action.prev': 'Previous change',
    'action.next': 'Next change',
    'action.zoomIn': 'Zoom in',
    'action.zoomOut': 'Zoom out',
    'action.zoomReset': 'Reset zoom',
    'action.toggleSidebar': 'Toggle change list',
    'action.dismiss': 'Dismiss',
    'action.copy': 'Copy',
    'action.copied': 'Copied',

    // ---- view modes --------------------------------------------------------
    'mode.flow': 'Text',
    'mode.flow.title': 'Flowed text, side by side',
    'mode.layout': 'Pages',
    'mode.layout.title': 'Original page layout with highlights (PDF vs PDF only)',

    // ---- progress ----------------------------------------------------------
    'progress.reading': 'Reading files…',
    'progress.extracting': 'Extracting text from {name}…',
    'progress.extractingPage': 'Extracting text from {name} — page {page} of {total}…',
    'progress.diffing': 'Comparing…',
    'progress.diffingPercent': 'Comparing… {percent}%',
    'progress.rendering': 'Rendering…',

    // ---- summary bar -------------------------------------------------------
    'summary.identical': 'The two documents are identical.',
    'summary.identicalText': 'No differences in the extracted text.',
    'summary.counts': '{changes} changes',
    'summary.countsOne': '1 change',
    'summary.insertions': '{count} added',
    'summary.deletions': '{count} deleted',
    'summary.modifications': '{count} changed',
    'summary.words': '{count} words',

    // ---- change list -------------------------------------------------------
    'changes.title': 'Changes',
    'changes.empty': 'No changes',
    'changes.insertion': 'Added',
    'changes.deletion': 'Deleted',
    'changes.modification': 'Changed',
    'changes.atParagraph': 'Paragraph {para}',
    'changes.atPage': 'Page {page}',
    'changes.atPageParagraph': 'Page {page}, paragraph {para}',
    'changes.jump': 'Jump to this change',
    'changes.position': 'Change {index} of {total}',

    // ---- notices -----------------------------------------------------------
    'notice.trackedChanges':
      '{name} contains tracked changes. Insertions are shown as accepted and deletions as rejected — i.e. the document as it would look if every change were accepted.',
    'notice.markdownRaw':
      'Markdown is compared as raw source, so formatting characters such as ** and # count as text.',
    'notice.scannedPdf':
      '{name} has no text layer — it is most likely a scan. redline cannot read text from images; nothing here is OCR.',
    'notice.thinTextLayer':
      '{name} yielded very little text ({words} words). If it is a scan, the comparison below will be meaningless.',
    'notice.mixedFormats':
      'Comparing {a} with {b}. Only the text is compared; formatting and layout differences are ignored.',
    'notice.layoutUnavailable':
      'Page view needs a PDF on both sides. Showing the text view instead.',
    'notice.droppedContent':
      '{name} contains text in a part redline cannot read (for example a chart or an embedded object). That text is not compared — check it by eye.',
    'notice.pdfFonts':
      '{name} uses fonts redline cannot map to characters, so some text may be garbled.',
    'notice.largeDocument':
      'These documents are large ({words} words). Comparing may take a moment.',

    // ---- errors ------------------------------------------------------------
    'error.title': 'Could not read {name}',
    'error.genericTitle': 'Something went wrong',
    'error.empty': 'The file is empty.',
    'error.tooLarge':
      'The file is {size}, which is larger than the {limit} limit. Very large files can exhaust the browser tab’s memory.',
    'error.ole2':
      'This looks like a legacy .doc file or a password-protected Office document. redline reads .docx and .odt. Open it in Word or LibreOffice and save it as .docx, and remove the password if it has one.',
    'error.rtf':
      'RTF is not supported. Open the file in Word or LibreOffice and save it as .docx.',
    'error.ambiguousFormat':
      'This file is built to be two documents at once — it is a ZIP archive and also carries a PDF header. What you would see depends on which program opened it, so redline will not guess. Ask whoever sent it for the document in one format.',
    'error.binary':
      'This file is not a document redline can read. Supported formats are PDF, DOCX, ODT, TXT and Markdown.',
    'error.zipUnknown':
      'This is a ZIP archive, but not a .docx or .odt document. If it is an .xlsx or .pptx, redline cannot read it.',
    'error.zipCorrupt': 'The file is damaged: {detail}',
    'error.zipEncrypted':
      'This document is password-protected. Remove the password in Word or LibreOffice and try again.',
    'error.odfNotText':
      'This is an OpenDocument file, but not a text document (.odt). Spreadsheets and presentations are not supported.',
    'error.pdfPassword':
      'This PDF is password-protected. Remove the password (for example, print it to a new PDF after unlocking) and try again.',
    'error.pdfCorrupt': 'This PDF is damaged and could not be opened: {detail}',
    'error.docxNoBody': 'The .docx file has no readable document body.',
    'error.odtNoBody': 'The .odt file has no readable document body.',
    'error.xmlParse': 'The document’s XML could not be parsed: {detail}',
    'error.noText':
      'No text could be extracted from {name}. If it is a scanned document, redline cannot read it.',
    'error.unexpected': 'Unexpected error: {detail}',
    'error.detail': 'Technical detail',

    // ---- report ------------------------------------------------------------
    'report.title': 'Redline report',
    'report.heading': 'Redline: {a} → {b}',
    'report.generated': 'Generated {date} by redline',
    'report.legend': 'Deleted text is struck through, added text is underlined.',
    'report.summaryHeading': 'Summary',
    'report.wordsAdded': 'Words added',
    'report.wordsDeleted': 'Words deleted',
    'report.changesHeading': 'Changes',
    'report.documentHeading': 'Marked-up text',
    'report.printHint':
      'To save as PDF, use your browser’s Print command and choose “Save as PDF”. Nothing is uploaded.',
    'report.opened': 'The report opened in a new tab.',
    'report.blocked':
      'Your browser blocked the new tab. Allow pop-ups for this page, then export again.',

    // ---- keyboard help -----------------------------------------------------
    'help.title': 'Keyboard',
    'help.next': 'Next change',
    'help.prev': 'Previous change',
    'help.zoom': 'Zoom in / out',
    'help.reset': 'Start over',
  },
};

const DEFAULT_LOCALE = 'en';
let locale = DEFAULT_LOCALE;

/** @param {string} next */
export function setLocale(next) {
  locale = TABLES[next] ? next : DEFAULT_LOCALE;
}

/**
 * Look up `key` and interpolate `{placeholder}` values.
 * Unknown keys return the key itself, which makes a missing string obvious in
 * the UI instead of rendering as an empty gap.
 *
 * @param {string} key
 * @param {Record<string, string|number>} [params]
 * @returns {string}
 */
export function t(key, params) {
  const table = TABLES[locale] || TABLES[DEFAULT_LOCALE];
  const template = table[key] ?? TABLES[DEFAULT_LOCALE][key];
  if (template === undefined) return key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}

/**
 * Pluralise by picking one of two keys.
 * @param {number} count
 * @param {string} oneKey
 * @param {string} manyKey
 * @param {Record<string, string|number>} [params]
 */
export function plural(count, oneKey, manyKey, params) {
  return t(count === 1 ? oneKey : manyKey, { count, ...params });
}

/** Human-readable byte size, e.g. `1.4 MB`. @param {number} bytes */
export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['kB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** Thousands-separated integer. @param {number} n */
export function formatCount(n) {
  return new Intl.NumberFormat(locale).format(n);
}
