/**
 * Stage 5 scenario: the whole pipeline, end to end, in a browser.
 *
 * Drop two files in, press Compare, and check what a user would check — the
 * summary counts, the change list, the marked-up text in both columns,
 * keyboard navigation, zoom, synchronised scrolling and starting over.
 */

import { join } from 'node:path';

export const name = 'compare-flow';

const fixture = (root, file) => join(root, 'test/fixtures/generated', file);

/** Load two documents and run the comparison. */
async function compare(page, root, fileA, fileB) {
  await page.setFiles('#slot-a .dropzone__input', [fixture(root, fileA)]);
  await page.setFiles('#slot-b .dropzone__input', [fixture(root, fileB)]);
  await page.waitFor(`!document.querySelector('#compare').disabled`, { label: 'compare enabled' });
  await page.eval(`document.querySelector('#compare').click()`);
  await page.waitFor(`document.body.dataset.stage === 'workspace'`, { label: 'workspace' });
  await page.waitFor(`document.querySelector('#progress').hidden`, { label: 'progress cleared' });
}

const summary = `(() => ({
  stats: [...document.querySelectorAll('#summary-stats .stat')].map((s) => s.textContent.trim()),
  changes: document.querySelectorAll('#changelist .change').length,
  notices: [...document.querySelectorAll('.notice__text')].map((n) => n.textContent),
  deletions: [...document.querySelectorAll('[data-col="a"] .seg--del')].map((s) => s.textContent),
  insertions: [...document.querySelectorAll('[data-col="b"] .seg--ins')].map((s) => s.textContent),
  columnA: document.querySelector('[data-col="a"] .doc').textContent,
  columnB: document.querySelector('[data-col="b"] .doc').textContent,
  pills: [document.querySelector('#pill-a .filepill__name').textContent,
          document.querySelector('#pill-b .filepill__name').textContent],
  formats: [document.querySelector('#pill-a .filepill__format').textContent,
            document.querySelector('#pill-b .filepill__format').textContent],
  layoutDisabled: document.querySelector('#mode-layout').disabled,
}))()`;

export async function run(page, { root, shot }) {
  // ───────────────  docx vs docx  ───────────────
  await compare(page, root, 'agreement-v1.docx', 'agreement-v2.docx');
  const docx = await page.eval(summary);

  if (docx.changes < 4) throw new Error(`expected several changes, got ${docx.changes}`);
  if (!docx.stats.some((s) => /Changed/.test(s))) throw new Error(`summary stats: ${docx.stats.join(' | ')}`);
  if (!docx.pills[0].includes('agreement-v1.docx')) throw new Error(`file pill: ${docx.pills[0]}`);
  if (docx.formats[0] !== 'DOCX') throw new Error(`format badge: ${docx.formats[0]}`);
  if (!docx.layoutDisabled) throw new Error('page view must stay disabled unless both sides are PDFs');

  // The known edits must be marked on the correct side.
  const deleted = docx.deletions.join(' ');
  const inserted = docx.insertions.join(' ');
  for (const gone of ['4,500', 'thirty', 'twelve', 'Frankfurt']) {
    if (!deleted.includes(gone)) throw new Error(`"${gone}" is not struck through on the left: ${deleted}`);
  }
  for (const added of ['5,200', 'fourteen', 'twenty-four', 'Munich', 'Confidentiality']) {
    if (!inserted.includes(added)) throw new Error(`"${added}" is not underlined on the right: ${inserted}`);
  }
  // The deleted definition is on the left only, the new clause on the right only.
  if (!docx.columnA.includes('"Confidential Information" means')) throw new Error('left column lost a deleted clause');
  if (docx.columnB.includes('"Confidential Information" means')) throw new Error('right column shows a deleted clause');

  // Unchanged text must not be marked up anywhere.
  if (deleted.includes('Termination') || inserted.includes('Termination')) {
    throw new Error('an unchanged clause was marked as changed');
  }

  await shot('docx');

  // ───────────────  change list and navigation  ───────────────
  const nav = await page.eval(`(async () => {
    const first = document.querySelector('#changelist .change');
    first.click();
    await new Promise((r) => setTimeout(r, 350));
    const active = document.querySelector('#changelist .change.is-active');
    const highlighted = document.querySelectorAll('.seg.is-active').length;
    const scrolledB = document.querySelector('[data-col="b"]').scrollTop;
    const scrolledA = document.querySelector('[data-col="a"]').scrollTop;
    return {
      position: document.querySelector('#nav-position').textContent,
      activeIndex: active && active.dataset.hunk,
      highlighted,
      scrolledA,
      scrolledB,
      snippetHasDel: !!document.querySelector('#changelist del'),
      snippetHasIns: !!document.querySelector('#changelist ins'),
      where: document.querySelector('#changelist .change__where').textContent,
    };
  })()`);

  if (nav.activeIndex !== '0') throw new Error(`clicking a change did not activate it (${nav.activeIndex})`);
  if (!/Change 1 of/.test(nav.position)) throw new Error(`nav position reads "${nav.position}"`);
  if (nav.highlighted < 1) throw new Error('the active change is not outlined in the text');
  if (!nav.snippetHasDel || !nav.snippetHasIns) throw new Error('change snippets should show both sides');
  if (!/Paragraph \d+/.test(nav.where)) throw new Error(`change location reads "${nav.where}"`);

  // j / k step through changes and wrap around.
  await page.key('j', 'KeyJ', 74);
  await page.waitFor(`document.querySelector('#nav-position').textContent.startsWith('Change 2')`, {
    label: 'j moves to the next change',
  });
  await page.key('k', 'KeyK', 75);
  await page.waitFor(`document.querySelector('#nav-position').textContent.startsWith('Change 1')`, {
    label: 'k moves back',
  });
  await page.key('k', 'KeyK', 75);
  const wrapped = await page.eval(`document.querySelector('#nav-position').textContent`);
  if (!/Change \d+ of \d+/.test(wrapped) || wrapped.startsWith('Change 0')) {
    throw new Error(`navigation wrapped badly: ${wrapped}`);
  }

  // ───────────────  synchronised scrolling  ───────────────
  const sync = await page.eval(`(async () => {
    const a = document.querySelector('.flow__col[data-col="a"]');
    const b = document.querySelector('.flow__col[data-col="b"]');
    // Let the jump animation from the last navigation settle first.
    await new Promise((r) => setTimeout(r, 400));
    a.scrollTop = 0; b.scrollTop = 0;
    await new Promise((r) => setTimeout(r, 120));
    a.scrollTop = Math.floor(a.scrollHeight * 0.5);
    a.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 120));
    return { a: a.scrollTop, b: b.scrollTop, aMax: a.scrollHeight, bMax: b.scrollHeight };
  })()`);
  if (sync.b <= 0) throw new Error('scrolling the left column did not move the right one');

  // ───────────────  zoom  ───────────────
  const zoom = await page.eval(`(() => {
    const before = getComputedStyle(document.querySelector('.doc')).fontSize;
    document.querySelector('#zoom-in').click();
    const after = getComputedStyle(document.querySelector('.doc')).fontSize;
    const label = document.querySelector('#zoom-level').textContent;
    document.querySelector('#zoom-level').click();
    return { before, after, label, reset: document.querySelector('#zoom-level').textContent };
  })()`);
  if (parseFloat(zoom.after) <= parseFloat(zoom.before)) {
    throw new Error(`zoom did not change the text size (${zoom.before} → ${zoom.after})`);
  }
  if (zoom.label !== '115%' || zoom.reset !== '100%') {
    throw new Error(`zoom label went "${zoom.label}" then "${zoom.reset}"`);
  }

  // ───────────────  start over  ───────────────
  await page.eval(`document.querySelector('#reset').click()`);
  await page.waitFor(`document.body.dataset.stage === 'intake'`, { label: 'back to intake' });

  // ───────────────  cross-format: docx vs odt  ───────────────
  await compare(page, root, 'agreement-v1.docx', 'agreement-v2.odt');
  const mixed = await page.eval(summary);
  if (!mixed.notices.some((n) => /Comparing DOCX with ODT/.test(n))) {
    throw new Error(`no mixed-format notice: ${mixed.notices.join(' | ')}`);
  }
  if (mixed.changes !== docx.changes) {
    throw new Error(`same edits across formats gave ${mixed.changes} changes, not ${docx.changes}`);
  }

  await page.eval(`document.querySelector('#reset').click()`);
  await page.waitFor(`document.body.dataset.stage === 'intake'`);

  // ───────────────  identical documents  ───────────────
  await compare(page, root, 'agreement-v1.txt', 'agreement-v1.txt');
  const identical = await page.eval(summary);
  if (!identical.stats.some((s) => /identical/i.test(s))) {
    throw new Error(`identical documents summarised as: ${identical.stats.join(' | ')}`);
  }
  if (identical.changes !== 0) throw new Error('identical documents produced changes');

  await page.eval(`document.querySelector('#reset').click()`);
  await page.waitFor(`document.body.dataset.stage === 'intake'`);

  // ───────────────  tracked changes and markdown notices  ───────────────
  await compare(page, root, 'agreement-tracked.docx', 'agreement-v2.md');
  const notices = await page.eval(summary);
  const noticeText = notices.notices.join(' | ');
  if (!/tracked changes/.test(noticeText)) throw new Error(`no tracked-changes notice: ${noticeText}`);
  if (!/Markdown is compared as raw source/.test(noticeText)) throw new Error(`no markdown notice: ${noticeText}`);

  await shot('notices');

  // ───────────────  privacy  ───────────────
  const origin = new URL(page.logs.requests[0]).origin;
  const offOrigin = page.logs.requests.filter((u) => !u.startsWith(origin) && !u.startsWith('blob:'));
  if (offOrigin.length) throw new Error(`off-origin requests: ${offOrigin.join(', ')}`);
}
