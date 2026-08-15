/**
 * Stage 6 scenario: PDF against PDF in page view.
 *
 * Checks the things that only exist in this mode — page canvases, highlight
 * rectangles over the words that changed, lazy rendering of a long document,
 * zoom, and jumping to a change on a page that has not been rendered yet.
 */

import { join } from 'node:path';

export const name = 'compare-layout';

const fixture = (root, file) => join(root, 'test/fixtures/generated', file);

async function compare(page, root, fileA, fileB) {
  await page.setFiles('#slot-a .dropzone__input', [fixture(root, fileA)]);
  await page.setFiles('#slot-b .dropzone__input', [fixture(root, fileB)]);
  await page.waitFor(`!document.querySelector('#compare').disabled`, { label: 'compare enabled' });
  await page.eval(`document.querySelector('#compare').click()`);
  await page.waitFor(`document.body.dataset.stage === 'workspace'`, { label: 'workspace' });
  await page.waitFor(`document.querySelector('#progress').hidden`, { label: 'progress cleared' });
}

export async function run(page, { root, shot, sleep }) {
  // ───────────────  pdf vs pdf: page view becomes available  ───────────────
  await compare(page, root, 'agreement-v1.pdf', 'agreement-v2.pdf');

  const flow = await page.eval(`(() => ({
    layoutDisabled: document.querySelector('#mode-layout').disabled,
    changes: document.querySelectorAll('#changelist .change').length,
    where: document.querySelector('#changelist .change__where').textContent,
    deletions: [...document.querySelectorAll('.flow__col[data-col="a"] .seg--del')].map((s) => s.textContent).join(' '),
    insertions: [...document.querySelectorAll('.flow__col[data-col="b"] .seg--ins')].map((s) => s.textContent).join(' '),
  }))()`);

  if (flow.layoutDisabled) throw new Error('page view should be available for two PDFs');
  if (flow.changes < 4) throw new Error(`only ${flow.changes} changes found between the PDF versions`);
  if (!/Page \d+/.test(flow.where)) throw new Error(`a PDF change should be located by page, got "${flow.where}"`);
  if (!flow.deletions.includes('4,500')) throw new Error(`PDF deletions: ${flow.deletions}`);
  if (!flow.insertions.includes('5,200')) throw new Error(`PDF insertions: ${flow.insertions}`);

  // ───────────────  switch to page view  ───────────────
  await page.eval(`document.querySelector('#mode-layout').click()`);
  await page.waitFor(`document.querySelectorAll('.pagewrap canvas').length >= 2`, {
    label: 'page canvases rendered',
  });
  await sleep(250);

  const layout = await page.eval(`(() => {
    const canvases = [...document.querySelectorAll('.pagewrap canvas')];
    const highlights = [...document.querySelectorAll('.hl')];
    const del = document.querySelector('.layout__col[data-col="a"] .hl--del');
    const ins = document.querySelector('.layout__col[data-col="b"] .hl--ins');
    const wrapper = document.querySelector('.pagewrap');
    const painted = (() => {
      const canvas = canvases[0];
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, Math.min(canvas.height, 400)).data;
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 200) dark++;
      return dark;
    })();
    return {
      canvases: canvases.length,
      canvasSize: [canvases[0].width, canvases[0].height],
      wrapperSize: [Math.round(wrapper.getBoundingClientRect().width), Math.round(wrapper.getBoundingClientRect().height)],
      highlights: highlights.length,
      delRect: del && del.getBoundingClientRect().toJSON(),
      insRect: ins && ins.getBoundingClientRect().toJSON(),
      painted,
      modeActive: document.querySelector('#mode-layout').classList.contains('is-active'),
    };
  })()`);

  if (!layout.modeActive) throw new Error('the page-view button did not become active');
  if (layout.canvases < 2) throw new Error(`only ${layout.canvases} page canvases`);
  if (layout.painted < 200) throw new Error(`the page canvas looks blank (${layout.painted} dark pixels)`);
  if (layout.highlights < 4) throw new Error(`only ${layout.highlights} highlight rectangles`);
  if (!layout.delRect || !layout.insRect) throw new Error('missing a deletion or insertion highlight');

  // A highlight has to sit on the page and be the size of what it marks — a
  // lone comma is only a few pixels wide, a word is more, neither is a band
  // across the page.
  for (const [name, rect] of [['deletion', layout.delRect], ['insertion', layout.insRect]]) {
    if (rect.width < 2 || rect.width > layout.wrapperSize[0] * 0.5) {
      throw new Error(`${name} highlight is ${rect.width}px wide on a ${layout.wrapperSize[0]}px page`);
    }
    if (rect.height < 4 || rect.height > 60) throw new Error(`${name} highlight is ${rect.height}px tall`);
  }

  // The page aspect ratio must survive: A4 is 1:1.414.
  const ratio = layout.wrapperSize[1] / layout.wrapperSize[0];
  if (Math.abs(ratio - 841.89 / 595.28) > 0.02) throw new Error(`page aspect ratio is ${ratio.toFixed(3)}`);

  await shot('pages');

  // ───────────────  zoom re-renders at the new scale  ───────────────
  const zoomed = await page.eval(`(async () => {
    const before = document.querySelector('.pagewrap').getBoundingClientRect().width;
    document.querySelector('#zoom-in').click();
    await new Promise((r) => setTimeout(r, 400));
    const wrapper = document.querySelector('.pagewrap');
    const canvas = wrapper.querySelector('canvas');
    return {
      before,
      after: wrapper.getBoundingClientRect().width,
      canvasWidth: canvas && canvas.width,
      styleWidth: canvas && parseFloat(canvas.style.width),
      highlight: document.querySelector('.hl').getBoundingClientRect().width,
    };
  })()`);
  if (!(zoomed.after > zoomed.before + 5)) {
    throw new Error(`zoom did not enlarge the page (${zoomed.before} → ${zoomed.after})`);
  }
  if (Math.abs(zoomed.styleWidth - zoomed.after) > 2) {
    throw new Error(`canvas (${zoomed.styleWidth}px) and page frame (${zoomed.after}px) disagree after zoom`);
  }
  await page.eval(`document.querySelector('#zoom-level').click()`);
  await sleep(300);

  await page.eval(`document.querySelector('#reset').click()`);
  await page.waitFor(`document.body.dataset.stage === 'intake'`);

  // ───────────────  a long document renders lazily  ───────────────
  await compare(page, root, 'long-v1.pdf', 'long-v2.pdf');
  await page.eval(`document.querySelector('#mode-layout').click()`);
  await page.waitFor(`document.querySelectorAll('.pagewrap canvas').length >= 1`, { label: 'first page' });
  await sleep(400);

  const lazy = await page.eval(`(() => ({
    frames: document.querySelectorAll('.layout__col[data-col="a"] .pagewrap').length,
    canvases: document.querySelectorAll('.layout__col[data-col="a"] .pagewrap canvas').length,
    scrollHeight: document.querySelector('.layout__col[data-col="a"]').scrollHeight,
  }))()`);

  if (lazy.frames < 120) throw new Error(`expected 120 page frames, got ${lazy.frames}`);
  if (lazy.canvases > 12) throw new Error(`${lazy.canvases} pages rendered at once — that is not lazy`);
  if (lazy.scrollHeight < 10000) throw new Error('the column does not have its full scroll height');

  // ───────────────  jump to a change deep in the document  ───────────────
  const jumped = await page.eval(`(async () => {
    const items = [...document.querySelectorAll('#changelist .change')];
    const last = items[items.length - 1];
    last.click();
    await new Promise((r) => setTimeout(r, 900));
    const column = document.querySelector('.layout__col[data-col="b"]');
    const active = document.querySelector('.hl.is-active');
    return {
      scrollTop: column.scrollTop,
      scrollHeight: column.scrollHeight,
      canvases: document.querySelectorAll('.layout__col[data-col="b"] .pagewrap canvas').length,
      activeVisible: active
        ? (() => {
            const r = active.getBoundingClientRect();
            const c = column.getBoundingClientRect();
            return r.top >= c.top - 5 && r.bottom <= c.bottom + 5;
          })()
        : null,
      where: last.querySelector('.change__where').textContent,
    };
  })()`);

  if (jumped.scrollTop < 1000) throw new Error(`jumping to the last change only scrolled to ${jumped.scrollTop}`);
  if (!/Page 9\d/.test(jumped.where)) throw new Error(`the last change is on "${jumped.where}"`);
  if (jumped.activeVisible === false) throw new Error('the change jumped to is not in view');
  if (jumped.canvases > 12) throw new Error(`${jumped.canvases} canvases alive after scrolling — pages are not released`);

  await shot('long');

  const origin = new URL(page.logs.requests[0]).origin;
  const offOrigin = page.logs.requests.filter((u) => !u.startsWith(origin) && !u.startsWith('blob:'));
  if (offOrigin.length) throw new Error(`off-origin requests: ${offOrigin.join(', ')}`);
}
