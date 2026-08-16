/**
 * Printable redline report.
 *
 * Builds a single self-contained HTML document — the two versions merged into
 * one marked-up text, preceded by a summary and the list of changes — and
 * opens it in a new tab through a blob URL. From there the browser's own Print
 * command turns it into a PDF, which is the one way to produce a file that
 * needs no server and no library: the browser already has a PDF writer, and it
 * is the one the user's IT department has already approved.
 *
 * The report is deliberately plain HTML with inline CSS and no scripts, so it
 * can be saved, mailed, or pasted into a document management system as-is.
 */

import { t } from './i18n.js';
import { DELETE, EQUAL, INSERT } from './diff.js';
import { joinWords } from './extractors/common.js';

const INSERTION = 'insertion';
const DELETION = 'deletion';
const MODIFICATION = 'modification';

/** Escape text for use in HTML content or a quoted attribute. */
export function escapeHtml(text) {
  return String(text).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

/**
 * Merge both documents into one sequence of marked words.
 *
 * A redline is read as a single text, not as two columns, so unchanged and
 * deleted words come from the original and inserted words from the revision,
 * in the order the edit script puts them.
 *
 * Each word also records whether it opens or closes a paragraph in the
 * document it came from — which is what lets `groupParagraphs` tell an
 * inserted clause from an insertion inside a clause.
 *
 * @param {object} a @param {object} b @param {object[]} ops
 * @returns {Array<{
 *   text: string, pre: string, type: string, side: string,
 *   para: number, opens: boolean, closes: boolean,
 * }>}
 */
export function mergeWords(a, b, ops) {
  const merged = [];

  const take = (extraction, side, type, start, end) => {
    for (let i = start; i < end; i++) {
      const word = extraction.words[i];
      const paragraph = extraction.paragraphs[word.para];
      merged.push({
        text: word.text,
        pre: word.pre,
        type,
        side,
        para: word.para,
        opens: !paragraph || i === paragraph.start,
        closes: !paragraph || i === paragraph.end - 1,
      });
    }
  };

  for (const op of ops) {
    if (op.type === EQUAL || op.type === DELETE) take(a, 'a', op.type, op.aStart, op.aEnd);
    else if (op.type === INSERT) take(b, 'b', op.type, op.bStart, op.bEnd);
  }
  return merged;
}

/**
 * Group merged words into paragraphs.
 *
 * The original's paragraphs are the spine. An insertion that lands inside one
 * of them stays inside it — only an insertion that spans several of the
 * revision's paragraphs is allowed to start new ones, which is what makes a
 * newly added clause come out as its own paragraph instead of being glued to
 * the end of the clause before it.
 *
 * @param {Array<object>} merged
 * @returns {Array<Array<object>>}
 */
export function groupParagraphs(merged) {
  const blocks = [];
  let current = null;
  let previous = null;
  let lastA = -1;
  let lastB = -1;

  for (const word of merged) {
    let startsBlock = !current;

    if (word.side === 'a') {
      // Moving on to a different paragraph of the original always breaks.
      if (lastA !== -1 && word.para !== lastA) startsBlock = true;
    } else if (previous?.side === 'b') {
      // Consecutive inserted words from different paragraphs of the revision
      // keep those paragraph breaks.
      if (word.para !== lastB) startsBlock = true;
    } else if (previous?.closes && word.opens) {
      // An insertion that begins exactly where one paragraph ended and another
      // began is a new clause, not an addition to the previous one.
      startsBlock = true;
    }

    if (startsBlock) {
      current = [];
      blocks.push(current);
    }
    current.push(word);
    if (word.side === 'a') lastA = word.para;
    else lastB = word.para;
    previous = word;
  }
  return blocks;
}

/**
 * @param {{
 *   a: object, b: object,
 *   diff: {ops: object[], hunks: object[], stats: object},
 *   names: {a: string, b: string},
 *   locations?: string[],
 *   date?: string,
 * }} model
 * @returns {string} a complete HTML document
 */
export function buildReport(model) {
  const { a, b, diff, names } = model;
  const date = model.date || new Date().toLocaleString();

  const body = groupParagraphs(mergeWords(a, b, diff.ops))
    .map((block) => `<p>${block.map(renderWord).join('')}</p>`)
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(t('report.heading', { a: names.a, b: names.b }))}</title>
<style>${STYLE}</style>
</head>
<body>
<header class="head">
  <h1>${escapeHtml(t('report.heading', { a: names.a, b: names.b }))}</h1>
  <p class="meta">${escapeHtml(t('report.generated', { date }))}</p>
  <p class="legend">${escapeHtml(t('report.legend'))}</p>
  <p class="hint">${escapeHtml(t('report.printHint'))}</p>
</header>

<section>
  <h2>${escapeHtml(t('report.summaryHeading'))}</h2>
  ${renderSummary(diff.stats)}
</section>

${renderChangeList(a, b, diff, model.locations)}

<section>
  <h2>${escapeHtml(t('report.documentHeading'))}</h2>
  <div class="doc">
${body}
  </div>
</section>
</body>
</html>
`;
}

function renderWord(word) {
  const pre = escapeHtml(word.pre);
  const text = escapeHtml(word.text);
  if (word.type === INSERT) return `${pre}<ins>${text}</ins>`;
  if (word.type === DELETE) return `${pre}<del>${text}</del>`;
  return pre + text;
}

function renderSummary(stats) {
  if (stats.identical) return `<p class="identical">${escapeHtml(t('summary.identical'))}</p>`;
  const rows = [
    [t('changes.insertion'), stats.insertions],
    [t('changes.deletion'), stats.deletions],
    [t('changes.modification'), stats.modifications],
    [t('report.wordsAdded'), stats.insertedWords],
    [t('report.wordsDeleted'), stats.deletedWords],
  ];
  return `<table class="summary">${rows
    .map(([label, value]) => `<tr><th>${escapeHtml(label)}</th><td>${value}</td></tr>`)
    .join('')}</table>`;
}

function renderChangeList(a, b, diff, locations = []) {
  if (diff.hunks.length === 0) return '';
  const typeLabel = {
    [INSERTION]: t('changes.insertion'),
    [DELETION]: t('changes.deletion'),
    [MODIFICATION]: t('changes.modification'),
  };

  const items = diff.hunks
    .map((hunk, index) => {
      const removed = joinWords(a, hunk.aStart, hunk.aEnd);
      const added = joinWords(b, hunk.bStart, hunk.bEnd);
      const where = locations[index] ? `<span class="where">${escapeHtml(locations[index])}</span>` : '';
      return `<li>
        <span class="type type--${hunk.type}">${escapeHtml(typeLabel[hunk.type])}</span>${where}
        <span class="text">${removed ? `<del>${escapeHtml(removed)}</del>` : ''}${
          removed && added ? ' ' : ''
        }${added ? `<ins>${escapeHtml(added)}</ins>` : ''}</span>
      </li>`;
    })
    .join('\n');

  return `<section>
  <h2>${escapeHtml(t('report.changesHeading'))}</h2>
  <ol class="changes">${items}</ol>
</section>`;
}

const STYLE = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body {
  margin: 0 auto;
  padding: 32px 24px 64px;
  max-width: 46em;
  font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #1a1d23;
  background: #fff;
}
h1 { font-size: 20px; margin: 0 0 4px; overflow-wrap: anywhere; }
h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .08em; color: #6b7280; margin: 32px 0 10px; }
.head { border-bottom: 1px solid #e5e7eb; padding-bottom: 16px; }
.meta, .legend, .hint { margin: 2px 0; font-size: 13px; color: #6b7280; }
.hint { margin-top: 10px; padding: 8px 10px; background: #f3f4f6; border-radius: 6px; }
.summary { border-collapse: collapse; font-size: 14px; }
.summary th { text-align: left; font-weight: 600; padding: 3px 18px 3px 0; color: #4b5563; }
.summary td { text-align: right; font-variant-numeric: tabular-nums; padding: 3px 0; }
.identical { font-weight: 600; color: #157a45; }
.changes { list-style: none; padding: 0; margin: 0; counter-reset: change; }
.changes li {
  counter-increment: change;
  display: grid;
  grid-template-columns: 5.5em auto 1fr;
  gap: 4px 10px;
  padding: 7px 0 7px 2.4em;
  border-top: 1px solid #f1f2f4;
  position: relative;
  font-size: 14px;
}
.changes li::before {
  content: counter(change);
  position: absolute;
  left: 0;
  color: #9ca3af;
  font-variant-numeric: tabular-nums;
}
.type { font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; padding-top: 2px; }
.type--insertion { color: #157a45; }
.type--deletion { color: #b3261e; }
.type--modification { color: #8a5a00; }
.where { font-size: 12px; color: #9ca3af; white-space: nowrap; padding-top: 3px; }
.changes .text { overflow-wrap: anywhere; }
.doc { font-family: "Iowan Old Style", Palatino, Georgia, "Times New Roman", serif; font-size: 16px; line-height: 1.7; }
.doc p { margin: 0 0 .85em; white-space: pre-wrap; overflow-wrap: break-word; }
del { color: #b3261e; background: #fdeceb; text-decoration: line-through; }
ins { color: #157a45; background: #e6f6ec; text-decoration: underline; }

@media print {
  body { padding: 0; max-width: none; font-size: 11pt; }
  .hint { display: none; }
  h2 { margin-top: 18pt; }
  .changes li { break-inside: avoid; }
  del { color: #000; background: none; }
  ins { color: #000; background: none; }
  .doc { font-size: 11pt; }
  @page { margin: 18mm; }
}
`;

/**
 * Build the report and open it in a new tab.
 *
 * @param {object} model see `buildReport`
 * @returns {{ok: boolean, url: string}} ok is false when the browser blocked the tab
 */
export function openReport(model) {
  const html = buildReport(model);
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  // Not `noopener`: with it in the features string `window.open` returns null
  // by specification, which would leave us unable to tell a blocked pop-up
  // from a successful one — and every export would claim to have failed. The
  // report is same-origin and contains no script, so an opener reference costs
  // nothing here.
  const tab = window.open(url, '_blank');
  // Give the new tab time to load before dropping the blob; revoking too early
  // leaves the user with a blank page.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return { ok: Boolean(tab), url };
}
