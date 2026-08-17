/**
 * redline — application shell.
 *
 * Owns the state machine: intake → detect → extract → diff → render.
 * Everything it calls into (detect, zip, extractors, diff, renderers) is
 * side-effect free and separately testable; this file is the only one that
 * touches the DOM of index.html.
 */

import { formatBytes, formatCount, t } from './i18n.js';
import {
  CONTAINER,
  FORMAT,
  formatFromZipNames,
  formatLabel,
  hasLatePdfHeader,
  isOdfText,
  sniffContainer,
  textFormatFor,
} from './detect.js';
import { extractText } from './extractors/text.js';
import { extractDocx } from './extractors/docx.js';
import { extractOdt } from './extractors/odt.js';
import { extractPdf } from './extractors/pdf.js';
import { joinWords } from './extractors/common.js';
import { DELETION, INSERTION, MODIFICATION, diffWords, intern } from './diff.js';
import { renderFlow } from './render-flow.js';
import { renderLayout } from './render-layout.js';

/** Refuse anything larger than this: the whole file lives in tab memory. */
const MAX_BYTES = 100 * 1024 * 1024;
/** Warn before comparing documents this long — it will take a moment. */
const LARGE_DOCUMENT_WORDS = 120000;
/** Zoom steps, in percent. */
const ZOOM_STEPS = [75, 90, 100, 115, 130, 150, 175, 200];
/** Words shown per side in a change-list entry. */
const SNIPPET_WORDS = 12;

/** Raised for problems we can explain to the user in their own terms. */
export class UserError extends Error {
  /** @param {string} message @param {{detail?: string, title?: string}} [opts] */
  constructor(message, opts = {}) {
    super(message);
    this.name = 'UserError';
    this.detail = opts.detail || '';
    this.title = opts.title || '';
  }
}

// ───────────────────────────  tiny DOM helpers  ───────────────────────────

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function setText(sel, text, root = document) {
  const el = typeof sel === 'string' ? $(sel, root) : sel;
  if (el) el.textContent = text;
  return el;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ───────────────────────────  state  ───────────────────────────

/**
 * @typedef {object} Side
 * @property {File|null} file
 * @property {Uint8Array|null} bytes
 * @property {string|null} format
 * @property {object|null} zip open archive, reused by the extractor
 * @property {UserError|null} error
 */

const state = {
  /** @type {Side} */ a: emptySide(),
  /** @type {Side} */ b: emptySide(),
  /** @type {{a: object, b: object}|null} */ extraction: null,
  /** @type {{ops: object[], hunks: object[], stats: object}|null} */ diff: null,
  /** @type {'flow'|'layout'} */ mode: 'flow',
  /** @type {object|null} */ controller: null,
  activeHunk: -1,
  zoom: 100,
  busy: false,
};

function emptySide() {
  return { file: null, bytes: null, format: null, zip: null, error: null };
}

// ───────────────────────────  document intake  ───────────────────────────

/**
 * Work out what kind of document `bytes` holds, opening the ZIP container when
 * there is one (the open archive is handed to the extractor so the file is
 * only parsed once).
 *
 * @param {Uint8Array} bytes
 * @param {string} fileName
 * @returns {Promise<{format: string, zip: object|null}>}
 * @throws {UserError}
 */
export async function resolveDocument(bytes, fileName) {
  if (bytes.length === 0) throw new UserError(t('error.empty'));

  switch (sniffContainer(bytes)) {
    case CONTAINER.PDF:
      return { format: FORMAT.PDF, zip: null };
    case CONTAINER.OLE2:
      throw new UserError(t('error.ole2'));
    case CONTAINER.RTF:
      throw new UserError(t('error.rtf'));
    case CONTAINER.BINARY:
      throw new UserError(t('error.binary'));
    case CONTAINER.TEXT:
      return { format: textFormatFor(fileName), zip: null };

    case CONTAINER.ZIP: {
      // A ZIP carrying a PDF header where a PDF reader will find it is a file
      // built to be two documents at once. Which one you see depends on which
      // program opens it, so there is no honest answer to give.
      if (hasLatePdfHeader(bytes)) throw new UserError(t('error.ambiguousFormat'));

      const { openZip } = await import('./zip.js');
      let zip;
      try {
        zip = await openZip(bytes);
      } catch (err) {
        throw new UserError(t('error.zipCorrupt', { detail: err.message }), { detail: stackOf(err) });
      }
      const format = formatFromZipNames(zip.names());
      if (!format) throw new UserError(t('error.zipUnknown'));

      // The encryption flag lives in the directory, so a password-protected
      // file can be recognised now rather than after the user has chosen a
      // second document and pressed Compare.
      const main = zip.entry(format === FORMAT.DOCX ? 'word/document.xml' : 'content.xml');
      if (main && main.flags & 0x41) throw new UserError(t('error.zipEncrypted'));

      if (format === FORMAT.ODT && zip.has('mimetype')) {
        const mimetype = new TextDecoder().decode(await zip.read('mimetype'));
        if (!isOdfText(mimetype)) throw new UserError(t('error.odfNotText'));
      }
      return { format, zip };
    }

    default:
      throw new UserError(t('error.binary'));
  }
}

const stackOf = (err) => String(err && err.stack ? err.stack : err);

/**
 * Read a dropped or chosen file into a side slot and update its card.
 * @param {'a'|'b'} side
 * @param {File} file
 */
async function acceptFile(side, file) {
  const slot = Object.assign(state[side], emptySide(), { file });
  renderSlot(side, { reading: true });

  try {
    if (file.size > MAX_BYTES) {
      throw new UserError(
        t('error.tooLarge', { size: formatBytes(file.size), limit: formatBytes(MAX_BYTES) }),
      );
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { format, zip } = await resolveDocument(bytes, file.name);
    slot.bytes = bytes;
    slot.format = format;
    slot.zip = zip;
  } catch (err) {
    slot.error = asUserError(err, t('error.title', { name: file.name }));
    showError(slot.error);
  }
  renderSlot(side);
  updateCompareButton();
}

function asUserError(err, title) {
  const error = err instanceof UserError
    ? err
    : new UserError(t('error.unexpected', { detail: err.message || String(err) }), { detail: stackOf(err) });
  error.title = error.title || title;
  return error;
}

/** @param {'a'|'b'} side */
function clearSlot(side) {
  state[side] = emptySide();
  renderSlot(side);
  updateCompareButton();
}

// ───────────────────────────  extraction  ───────────────────────────

/**
 * Parse XML with the browser's parser, turning its in-band error reporting
 * (a `<parsererror>` element in the result) into a real exception.
 * @param {string} xml
 * @param {string} what
 */
function parseXml(xml, what) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const failure = doc.querySelector('parsererror');
  if (failure) {
    throw new UserError(t('error.xmlParse', { detail: `${what}: ${failure.textContent.trim().slice(0, 200)}` }));
  }
  return doc;
}

/**
 * Turn one side's bytes into a word stream.
 * @param {'a'|'b'} side
 * @param {(label: string, fraction?: number) => void} report
 */
async function extractSide(side, report) {
  const { bytes, format, zip, file } = state[side];
  const name = file.name;
  report(t('progress.extracting', { name }));

  try {
    switch (format) {
      case FORMAT.PDF:
        return await extractPdf(bytes, {
          format,
          onProgress: (page, total) => {
            report(t('progress.extractingPage', { name, page, total }), page / total);
          },
        });

      case FORMAT.DOCX: {
        const xml = await zip.readText('word/document.xml');
        return extractDocx(parseXml(xml, 'word/document.xml'), { format });
      }

      case FORMAT.ODT: {
        const xml = await zip.readText('content.xml');
        return extractOdt(parseXml(xml, 'content.xml'), { format });
      }

      default:
        return extractText(bytes, { format });
    }
  } catch (err) {
    throw asUserError(translateExtractionError(err, name), t('error.title', { name }));
  }
}

/** Map the errors the extractors and their libraries raise onto plain language. */
function translateExtractionError(err, name) {
  if (err instanceof UserError) return err;

  if (err?.name === 'PasswordException') return new UserError(t('error.pdfPassword'));
  if (err?.name === 'InvalidPDFException') {
    return new UserError(t('error.pdfCorrupt', { detail: err.message }), { detail: stackOf(err) });
  }
  if (err?.code === 'encrypted') return new UserError(t('error.zipEncrypted'));
  if (err?.code === 'docx-no-body') return new UserError(t('error.docxNoBody'));
  if (err?.code === 'odt-no-body') return new UserError(t('error.odtNoBody'));
  if (err?.name === 'ZipError') {
    return new UserError(t('error.zipCorrupt', { detail: err.message }), { detail: stackOf(err) });
  }
  return new UserError(t('error.unexpected', { detail: err?.message || String(err) }), {
    detail: stackOf(err),
    title: t('error.title', { name }),
  });
}

// ───────────────────────────  diffing  ───────────────────────────

/**
 * Run the diff in a worker, falling back to running it inline.
 *
 * The fallback matters: a worker cannot be constructed from a `file://` page,
 * and some managed browsers block them outright. Losing the worker costs
 * responsiveness, not the feature.
 *
 * @param {string[]} aWords
 * @param {string[]} bWords
 * @param {(fraction: number) => void} onProgress
 */
async function runDiff(aWords, bWords, onProgress) {
  const interned = intern(aWords, bWords);

  let worker;
  try {
    worker = new Worker(new URL('./diff-worker.js', import.meta.url), { type: 'module' });
  } catch {
    return diffWords(interned.a, interned.b, { onProgress });
  }

  try {
    return await new Promise((resolve, reject) => {
      const id = 1;
      worker.addEventListener('message', (event) => {
        const message = event.data;
        if (!message || message.id !== id) return;
        if (message.type === 'progress') onProgress(message.fraction);
        else if (message.type === 'result') resolve(message);
        else if (message.type === 'error') reject(new Error(message.message));
      });
      worker.addEventListener('error', (event) => reject(new Error(event.message || 'worker failed')));
      worker.postMessage({ id, a: interned.a, b: interned.b }, [interned.a.buffer, interned.b.buffer]);
    });
  } catch (err) {
    // The buffers were transferred (and so detached) before the failure, so
    // the fallback has to intern again.
    console.warn('[redline] diff worker failed, running inline:', err.message);
    const retry = intern(aWords, bWords);
    return diffWords(retry.a, retry.b, { onProgress });
  } finally {
    worker.terminate();
  }
}

// ───────────────────────────  the pipeline  ───────────────────────────

async function compare() {
  if (state.busy || !state.a.format || !state.b.format) return;
  state.busy = true;
  updateCompareButton();

  try {
    showProgress(t('progress.reading'));
    const a = await extractSide('a', showProgress);
    const b = await extractSide('b', showProgress);
    state.extraction = { a, b };

    showProgress(t('progress.diffing'), 0);
    const diff = await runDiff(
      a.words.map((word) => word.text),
      b.words.map((word) => word.text),
      (fraction) => showProgress(t('progress.diffingPercent', { percent: Math.round(fraction * 100) }), fraction),
    );
    state.diff = diff;

    showProgress(t('progress.rendering'));
    enterWorkspace();
  } catch (err) {
    showError(asUserError(err, t('error.genericTitle')));
  } finally {
    state.busy = false;
    showProgress(null);
    updateCompareButton();
  }
}

function enterWorkspace() {
  document.body.dataset.stage = 'workspace';
  $('#workspace').hidden = false;
  $('#workspace-actions').hidden = false;

  renderFilePills();
  renderSummary();
  renderNotices();
  renderChangeList();

  // On a narrow window, two columns of text matter more than the change list;
  // the toggle is still there for anyone who disagrees.
  $('#sidebar').classList.toggle('is-collapsed', window.innerWidth < 820);

  // Layout mode only means anything when both sides are PDFs with a text layer.
  const bothPdf = state.a.format === FORMAT.PDF && state.b.format === FORMAT.PDF;
  $('#mode-layout').disabled = !bothPdf;
  setMode(bothPdf && state.mode === 'layout' ? 'layout' : 'flow');

  state.activeHunk = -1;
  updateNavigation();
}

function renderView() {
  state.controller?.destroy();
  state.controller = null;

  const view = $('#view');
  view.style.setProperty('--zoom', String(state.zoom / 100));

  const model = {
    a: state.extraction.a,
    b: state.extraction.b,
    diff: state.diff,
    labels: { a: state.a.file.name, b: state.b.file.name },
    zoom: state.zoom / 100,
  };

  state.controller = state.mode === 'layout' ? renderLayout(view, model) : renderFlow(view, model);
  if (state.activeHunk >= 0) state.controller.setActiveHunk(state.activeHunk);
}

function setMode(mode) {
  state.mode = mode;
  for (const button of $$('#mode-toggle .segmented__btn')) {
    button.classList.toggle('is-active', button.dataset.mode === mode);
  }
  renderView();
}

// ───────────────────────────  workspace rendering  ───────────────────────────

function renderFilePills() {
  for (const side of ['a', 'b']) {
    const pill = $(`#pill-${side}`);
    setText('.filepill__name', state[side].file.name, pill);
    setText('.filepill__format', formatLabel(state[side].format), pill);
  }
}

function renderSummary() {
  const stats = state.diff.stats;
  const bar = $('#summary-stats');
  bar.replaceChildren();

  if (stats.identical) {
    bar.append(element('span', 'stat stat--identical', t('summary.identical')));
    return;
  }

  const add = (className, count, key) => {
    if (!count) return;
    const stat = element('span', `stat ${className}`);
    stat.append(element('strong', null, formatCount(count)), document.createTextNode(` ${t(key)}`));
    bar.append(stat);
  };
  add('stat--ins', stats.insertions, 'changes.insertion');
  add('stat--del', stats.deletions, 'changes.deletion');
  add('stat--mod', stats.modifications, 'changes.modification');
}

function renderNotices() {
  const notices = $('#notices');
  notices.replaceChildren();

  const add = (text, kind = 'warn') => {
    const notice = element('div', `notice notice--${kind}`);
    notice.append(element('span', 'notice__text', text));
    const close = element('button', 'icon-btn notice__close', '×');
    close.type = 'button';
    close.title = t('action.dismiss');
    close.addEventListener('click', () => notice.remove());
    notice.append(close);
    notices.append(notice);
  };

  for (const side of ['a', 'b']) {
    const extraction = state.extraction[side];
    const name = state[side].file.name;

    if (extraction.trackedChanges) add(t('notice.trackedChanges', { name }));
    for (const warning of extraction.warnings) {
      add(t(`notice.${warning.code}`, { name, ...warning.params }));
    }
    if (state[side].format === FORMAT.MD) add(t('notice.markdownRaw'), 'info');
  }

  if (state.a.format !== state.b.format) {
    add(
      t('notice.mixedFormats', {
        a: formatLabel(state.a.format),
        b: formatLabel(state.b.format),
      }),
      'info',
    );
  }

  const words = state.extraction.a.words.length + state.extraction.b.words.length;
  if (words > LARGE_DOCUMENT_WORDS) add(t('notice.largeDocument', { words: formatCount(words) }), 'info');
}

/** Where a change sits, in the terms the source document uses. */
function hunkLocation(hunk) {
  const onB = hunk.bEnd > hunk.bStart;
  const extraction = onB ? state.extraction.b : state.extraction.a;
  const wordIndex = onB ? hunk.bStart : hunk.aStart;
  const word = extraction.words[wordIndex];
  if (!word) return '';

  const paragraph = extraction.paragraphs[word.para];
  const page = word.page ?? paragraph?.page;
  if (page !== undefined) return t('changes.atPage', { page });
  return t('changes.atParagraph', { para: word.para + 1 });
}

function snippetWords(extraction, start, end) {
  const shown = Math.min(end, start + SNIPPET_WORDS);
  const text = joinWords(extraction, start, shown);
  return end > shown ? `${text} …` : text;
}

function renderChangeList() {
  const list = $('#changelist');
  list.replaceChildren();

  const hunks = state.diff.hunks;
  if (hunks.length === 0) {
    list.append(element('li', 'changelist__empty', t('summary.identicalText')));
    return;
  }

  const typeLabel = {
    [INSERTION]: t('changes.insertion'),
    [DELETION]: t('changes.deletion'),
    [MODIFICATION]: t('changes.modification'),
  };

  const fragment = document.createDocumentFragment();
  for (const hunk of hunks) {
    const item = element('li');
    const button = element('button', `change change--${hunk.type}`);
    button.type = 'button';
    button.dataset.hunk = String(hunk.index);
    button.title = t('changes.jump');

    const head = element('div', 'change__head');
    head.append(
      element('span', 'change__index', String(hunk.index + 1)),
      element('span', 'change__type', typeLabel[hunk.type]),
      element('span', 'change__where', hunkLocation(hunk)),
    );

    const snippet = element('div', 'change__snippet');
    if (hunk.aEnd > hunk.aStart) {
      snippet.append(element('del', null, snippetWords(state.extraction.a, hunk.aStart, hunk.aEnd)));
    }
    if (hunk.aEnd > hunk.aStart && hunk.bEnd > hunk.bStart) snippet.append(document.createTextNode(' '));
    if (hunk.bEnd > hunk.bStart) {
      snippet.append(element('ins', null, snippetWords(state.extraction.b, hunk.bStart, hunk.bEnd)));
    }

    button.append(head, snippet);
    button.addEventListener('click', () => goToHunk(hunk.index));
    item.append(button);
    fragment.append(item);
  }
  list.append(fragment);
}

// ───────────────────────────  report  ───────────────────────────

async function exportReport() {
  if (!state.diff) return;
  const { openReport } = await import('./report.js');
  const { ok } = openReport({
    a: state.extraction.a,
    b: state.extraction.b,
    diff: state.diff,
    names: { a: state.a.file.name, b: state.b.file.name },
    locations: state.diff.hunks.map(hunkLocation),
  });
  if (!ok) showError(new UserError(t('report.blocked'), { title: t('action.report') }));
}

// ───────────────────────────  navigation  ───────────────────────────

function goToHunk(index) {
  const hunks = state.diff?.hunks || [];
  if (hunks.length === 0) return;
  const bounded = Math.max(0, Math.min(hunks.length - 1, index));
  state.activeHunk = bounded;
  state.controller?.scrollToHunk(bounded);
  updateNavigation();
}

function step(delta) {
  const hunks = state.diff?.hunks || [];
  if (hunks.length === 0) return;
  const next = state.activeHunk < 0
    ? (delta > 0 ? 0 : hunks.length - 1)
    : (state.activeHunk + delta + hunks.length) % hunks.length;
  goToHunk(next);
}

function updateNavigation() {
  const total = state.diff?.hunks.length || 0;
  const position = $('#nav-position');
  position.textContent = total === 0
    ? ''
    : t('changes.position', { index: state.activeHunk + 1 || 1, total });

  $('#nav-prev').disabled = total === 0;
  $('#nav-next').disabled = total === 0;

  for (const button of $$('#changelist .change')) {
    button.classList.toggle('is-active', Number(button.dataset.hunk) === state.activeHunk);
  }
  const active = $(`#changelist .change[data-hunk="${state.activeHunk}"]`);
  active?.scrollIntoView({ block: 'nearest' });
}

// ───────────────────────────  zoom  ───────────────────────────

function setZoom(percent) {
  state.zoom = Math.max(ZOOM_STEPS[0], Math.min(ZOOM_STEPS.at(-1), percent));
  $('#zoom-level').textContent = `${state.zoom}%`;
  $('#view').style.setProperty('--zoom', String(state.zoom / 100));
  state.controller?.setZoom(state.zoom / 100);
  $('#zoom-out').disabled = state.zoom <= ZOOM_STEPS[0];
  $('#zoom-in').disabled = state.zoom >= ZOOM_STEPS.at(-1);
}

function stepZoom(direction) {
  const index = ZOOM_STEPS.findIndex((step) => step >= state.zoom);
  const at = index < 0 ? ZOOM_STEPS.length - 1 : index;
  setZoom(ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, at + direction))]);
}

// ───────────────────────────  reset  ───────────────────────────

function reset() {
  state.controller?.destroy();
  Object.assign(state, {
    a: emptySide(),
    b: emptySide(),
    extraction: null,
    diff: null,
    controller: null,
    activeHunk: -1,
    busy: false,
  });
  document.body.dataset.stage = 'intake';
  $('#workspace').hidden = true;
  $('#workspace-actions').hidden = true;
  $('#view').replaceChildren();
  renderSlot('a');
  renderSlot('b');
  updateCompareButton();
}

// ───────────────────────────  intake rendering  ───────────────────────────

function renderSlot(side, options = {}) {
  const root = $(`#slot-${side}`);
  const zone = $('.dropzone', root);
  const empty = $('.dropzone__empty', root);
  const chip = $('.dropzone__file', root);
  const slot = state[side];

  const filled = Boolean(slot.file);
  zone.classList.toggle('is-filled', filled);
  zone.classList.toggle('is-error', Boolean(slot.error));
  empty.hidden = filled;
  chip.hidden = !filled;
  if (!filled) return;

  setText('.filechip__name', slot.file.name, chip);
  setText('.filechip__size', formatBytes(slot.file.size), chip);

  const badge = $('.filechip__format', chip);
  if (options.reading) {
    badge.textContent = t('drop.reading');
  } else if (slot.error) {
    badge.textContent = '!';
    badge.title = slot.error.message;
  } else {
    badge.textContent = formatLabel(slot.format);
    badge.title = '';
  }
}

function updateCompareButton() {
  $('#compare').disabled = !(state.a.format && state.b.format) || state.busy;
}

// ───────────────────────────  progress & errors  ───────────────────────────

/**
 * @param {string|null} label null hides the overlay
 * @param {number} [fraction] 0–1; omit for an indeterminate bar
 */
export function showProgress(label, fraction) {
  const panel = $('#progress');
  if (label === null) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  setText('#progress-label', label);
  const fill = $('#progress-fill');
  const determinate = typeof fraction === 'number' && Number.isFinite(fraction);
  fill.classList.toggle('is-indeterminate', !determinate);
  fill.style.width = determinate ? `${Math.max(0, Math.min(1, fraction)) * 100}%` : '';
}

/** @param {UserError|Error} err */
export function showError(err) {
  setText('#error-title', err.title || t('error.genericTitle'));
  setText('#error-message', err.message);
  const detail = $('#error-detail');
  detail.hidden = !err.detail;
  if (err.detail) setText('#error-detail-text', err.detail);
  $('#errorpanel').hidden = false;
  $('#error-dismiss').focus();
}

function hideError() {
  $('#errorpanel').hidden = true;
}

// ───────────────────────────  wiring  ───────────────────────────

function applyStaticStrings() {
  // Same string as the <title> in index.html, which is the one search results
  // show — assembling a different one here would mean the indexed title and the
  // rendered title disagree.
  document.title = t('app.documentTitle');
  setText('.intake__title', t('app.tagline'));
  setText('.intake__sub', t('app.sub'));
  setText('#privacy-note', t('app.privacy'));
  setText('#footer-maker', t('app.maker'));
  setText('#compare', t('action.compare'));
  setText('#reset', t('action.reset'));
  setText('#export-report', t('action.report'));
  setText('#mode-flow', t('mode.flow'));
  setText('#mode-layout', t('mode.layout'));
  $('#mode-flow').title = t('mode.flow.title');
  $('#mode-layout').title = t('mode.layout.title');
  $('#nav-prev').title = `${t('action.prev')} (k)`;
  $('#nav-next').title = `${t('action.next')} (j)`;
  $('#zoom-in').title = t('action.zoomIn');
  $('#zoom-out').title = t('action.zoomOut');
  $('#zoom-level').title = t('action.zoomReset');
  setText('.sidebar__title', t('changes.title'));
  setText('#error-dismiss', t('action.dismiss'));
  setText('#error-detail summary', t('error.detail'));

  setText('#slot-a .slot__title', t('drop.original.title'));
  setText('#slot-b .slot__title', t('drop.revised.title'));
  for (const side of ['a', 'b']) {
    const root = $(`#slot-${side}`);
    const hint = $('.dropzone__hint', root);
    hint.textContent = `${t('drop.hint')} `;
    const browse = element('button', null, t('drop.browse'));
    browse.type = 'button';
    browse.addEventListener('click', (event) => {
      event.stopPropagation();
      $('.dropzone__input', root).click();
    });
    hint.append(browse);
    setText('.dropzone__formats', t('drop.formats'), root);
    $('.filechip__remove', root).title = t('drop.remove');
  }
}

/** @param {DataTransfer|null} dt */
function firstFileFrom(dt) {
  if (!dt) return null;
  if (dt.files && dt.files.length) return dt.files[0];
  const item = Array.from(dt.items || []).find((entry) => entry.kind === 'file');
  return item ? item.getAsFile() : null;
}

function wireDropzones() {
  for (const side of ['a', 'b']) {
    const root = $(`#slot-${side}`);
    const zone = $('.dropzone', root);
    const input = $('.dropzone__input', root);

    zone.addEventListener('click', () => {
      if (!state[side].file) input.click();
    });
    zone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        input.click();
      }
    });
    input.addEventListener('change', () => {
      if (input.files && input.files[0]) acceptFile(side, input.files[0]);
      input.value = '';
    });

    let depth = 0;
    zone.addEventListener('dragenter', (event) => {
      event.preventDefault();
      depth++;
      zone.classList.add('is-dragover');
    });
    zone.addEventListener('dragover', (event) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });
    zone.addEventListener('dragleave', () => {
      if (--depth <= 0) {
        depth = 0;
        zone.classList.remove('is-dragover');
      }
    });
    zone.addEventListener('drop', (event) => {
      event.preventDefault();
      depth = 0;
      zone.classList.remove('is-dragover');
      const file = firstFileFrom(event.dataTransfer);
      if (file) acceptFile(side, file);
    });

    $('.filechip__remove', root).addEventListener('click', (event) => {
      event.stopPropagation();
      clearSlot(side);
    });
  }

  // Dropping anywhere else must not navigate away from the app.
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => event.preventDefault());
}

function wireChrome() {
  $('#compare').addEventListener('click', compare);
  $('#reset').addEventListener('click', reset);
  $('#export-report').addEventListener('click', exportReport);
  $('#error-dismiss').addEventListener('click', hideError);
  $('#nav-prev').addEventListener('click', () => step(-1));
  $('#nav-next').addEventListener('click', () => step(1));
  $('#zoom-in').addEventListener('click', () => stepZoom(1));
  $('#zoom-out').addEventListener('click', () => stepZoom(-1));
  $('#zoom-level').addEventListener('click', () => setZoom(100));
  $('#sidebar-collapse').addEventListener('click', () => {
    $('#sidebar').classList.toggle('is-collapsed');
  });
  for (const button of $$('#mode-toggle .segmented__btn')) {
    button.addEventListener('click', () => {
      if (!button.disabled) setMode(button.dataset.mode);
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (!$('#errorpanel').hidden) {
      if (event.key === 'Escape') hideError();
      return;
    }
    if (document.body.dataset.stage !== 'workspace') return;

    switch (event.key) {
      case 'j':
      case 'n':
        event.preventDefault();
        step(1);
        break;
      case 'k':
      case 'p':
        event.preventDefault();
        step(-1);
        break;
      case '+':
      case '=':
        event.preventDefault();
        stepZoom(1);
        break;
      case '-':
        event.preventDefault();
        stepZoom(-1);
        break;
      case '0':
        event.preventDefault();
        setZoom(100);
        break;
      default:
        break;
    }
  });
}

/**
 * Register the service worker, which is what makes redline installable and
 * lets it run with the network switched off.
 *
 * Deliberately quiet about failure: a service worker needs a secure context,
 * so opening the page over plain HTTP from another machine — or in a browser
 * with workers disabled by policy — simply means no offline support, not a
 * broken app.
 */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(new URL('./sw.js', document.baseURI), { scope: './' })
      .catch((err) => console.info('[redline] offline support unavailable:', err.message));
  });
}

function init() {
  applyStaticStrings();
  wireDropzones();
  wireChrome();
  renderSlot('a');
  renderSlot('b');
  updateCompareButton();
  setZoom(state.zoom);
  registerServiceWorker();
}

if (typeof document !== 'undefined') init();

export { $, $$, compare, state };
