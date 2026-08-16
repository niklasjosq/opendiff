/**
 * Stage 7 scenario: the report export, and the service worker that makes the
 * app installable and usable offline.
 *
 * The offline check is the important one — "works with no network" is the
 * claim the whole product rests on, so it is verified by actually cutting the
 * network and reloading.
 */

import { join } from 'node:path';

export const name = 'report-and-pwa';

/** The offline check asks for a file that cannot exist, on purpose. */
export const ignoreConsoleErrors = /not-in-any-cache/;

const fixture = (root, file) => join(root, 'test/fixtures/generated', file);

export async function run(page, { root, shot, sleep, server }) {
  // ───────────────  compare, then export a report  ───────────────
  await page.setFiles('#slot-a .dropzone__input', [fixture(root, 'agreement-v1.docx')]);
  await page.setFiles('#slot-b .dropzone__input', [fixture(root, 'agreement-v2.docx')]);
  await page.waitFor(`!document.querySelector('#compare').disabled`);
  await page.eval(`document.querySelector('#compare').click()`);
  await page.waitFor(`document.body.dataset.stage === 'workspace'`);

  // Build the report through the app's own code path, but read the HTML here
  // instead of opening a tab, so its content can be asserted on.
  const report = await page.eval(`(async () => {
    const { buildReport } = await import('/src/report.js');
    const app = await import('/src/app.js');
    const html = buildReport({
      a: app.state.extraction.a,
      b: app.state.extraction.b,
      diff: app.state.diff,
      names: { a: app.state.a.file.name, b: app.state.b.file.name },
      date: '1 March 2026',
    });
    return { html, length: html.length };
  })()`);

  const html = report.html;
  if (!html.startsWith('<!DOCTYPE html>')) throw new Error('the report is not a complete document');
  for (const expected of ['<del>4,500</del>', '<ins>5,200</ins>', '<del>Frankfurt am Main</del>', '@media print']) {
    if (!html.includes(expected)) throw new Error(`the report is missing ${expected}`);
  }
  if (/<script/i.test(html)) throw new Error('the report must not contain scripts');

  // Render it in the tab to prove it is valid, printable HTML.
  const rendered = await page.eval(`(async () => {
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:9999;border:0;background:#fff';
    document.body.append(frame);
    frame.srcdoc = ${JSON.stringify(html)};
    await new Promise((r) => frame.addEventListener('load', r, { once: true }));
    const doc = frame.contentDocument;
    return {
      title: doc.title,
      dels: doc.querySelectorAll('del').length,
      inses: doc.querySelectorAll('ins').length,
      paragraphs: doc.querySelectorAll('.doc p').length,
      changes: doc.querySelectorAll('.changes li').length,
      strikethrough: getComputedStyle(doc.querySelector('.doc del')).textDecorationLine,
      height: doc.body.scrollHeight,
    };
  })()`);

  if (!/Redline: agreement-v1\.docx/.test(rendered.title)) throw new Error(`report title: ${rendered.title}`);
  if (rendered.dels < 4 || rendered.inses < 4) throw new Error('the report lost some marks');
  if (rendered.paragraphs < 10) throw new Error(`the report has only ${rendered.paragraphs} paragraphs`);
  if (rendered.changes < 4) throw new Error('the report is missing its change list');
  if (!rendered.strikethrough.includes('line-through')) throw new Error('deletions are not struck through');
  if (rendered.height < 400) throw new Error('the report rendered nearly empty');

  await shot('report');
  await page.eval(`document.querySelector('iframe').remove()`);

  // The export button opens the report in a new tab, from a blob URL — no
  // download, no server, nothing written to disk unless the user prints it.
  const before = (await page.targets()).map((target) => target.targetId);
  await page.eval(`document.querySelector('#export-report').click()`);
  await sleep(400);
  const opened = (await page.targets()).filter((target) => !before.includes(target.targetId));
  if (!opened.some((target) => target.url.startsWith('blob:'))) {
    throw new Error(`export did not open a blob tab (opened: ${opened.map((t) => t.url).join(', ') || 'nothing'})`);
  }
  // ...and having opened it, the app must not then claim it was blocked.
  const complained = await page.eval(`(() => {
    const panel = document.querySelector('#errorpanel');
    return panel.hidden ? null : document.querySelector('#error-message').textContent;
  })()`);
  if (complained) throw new Error(`export succeeded but reported: ${complained}`);
  for (const target of opened) await page.closeTarget(target.targetId);
  // A popup backgrounds this tab, and a backgrounded tab renders nothing.
  await page.bringToFront();

  // ───────────────  the service worker installs  ───────────────
  const worker = await page.eval(`(async () => {
    const registration = await navigator.serviceWorker.ready;
    const cacheNames = await caches.keys();
    const cache = await caches.open(cacheNames[0]);
    const keys = await cache.keys();
    return {
      scope: registration.scope,
      active: !!registration.active,
      cacheNames,
      cached: keys.length,
      hasShell: keys.some((r) => r.url.endsWith('/index.html') || r.url.endsWith('/')),
      hasWorkerScript: keys.some((r) => r.url.includes('pdf.worker.mjs')),
      hasFonts: keys.some((r) => r.url.includes('standard_fonts/')),
    };
  })()`);

  if (!worker.active) throw new Error('the service worker did not activate');
  if (worker.cacheNames.length !== 1) throw new Error(`caches present: ${worker.cacheNames.join(', ')}`);
  if (!/redline-v\d/.test(worker.cacheNames[0])) throw new Error(`cache name: ${worker.cacheNames[0]}`);
  if (worker.cached < 30) throw new Error(`only ${worker.cached} files precached`);
  if (!worker.hasShell) throw new Error('the app shell was not precached');
  if (!worker.hasWorkerScript) throw new Error('the pdf.js worker was not precached');
  if (!worker.hasFonts) throw new Error('the standard PDF fonts were not precached');

  // ───────────────  and the app works offline  ───────────────
  // Take the server away entirely. Emulating an offline page is not enough:
  // the service worker fetches from its own process, so it would still be able
  // to reach a server the page cannot see, and the test would prove nothing.
  server.stop();
  await page.setOffline(true);

  // Confirm there really is nothing to talk to before concluding anything from
  // the fact that the app still works. With a server up this is a 404; with
  // none, the service worker's own offline branch answers 504.
  const status = await page.eval(`(async () => {
    try {
      const response = await fetch('./not-in-any-cache-' + Math.random(), { cache: 'no-store' });
      return response.status;
    } catch {
      return 'rejected';
    }
  })()`);
  if (status !== 504 && status !== 'rejected') {
    throw new Error(`the server is still answering (uncached request returned ${status})`);
  }

  await page.goto(page.logs.requests[0]);
  await page.waitFor(`document.querySelector('#compare') !== null`, { label: 'the app loads offline' });

  await page.setFiles('#slot-a .dropzone__input', [fixture(root, 'agreement-v1.pdf')]);
  await page.setFiles('#slot-b .dropzone__input', [fixture(root, 'agreement-v2.pdf')]);
  await page.waitFor(`!document.querySelector('#compare').disabled`, { label: 'files read offline' });
  await page.eval(`document.querySelector('#compare').click()`);
  await page.waitFor(`document.body.dataset.stage === 'workspace'`, { label: 'comparison offline' });
  await page.waitFor(`document.querySelectorAll('#changelist .change').length > 0`, {
    label: 'changes found offline',
  });

  const offline = await page.eval(`(() => ({
    changes: document.querySelectorAll('#changelist .change').length,
    insertions: document.querySelectorAll('.flow__col[data-col="b"] .seg--ins').length,
  }))()`);

  if (offline.changes < 4) throw new Error(`only ${offline.changes} changes found offline`);
  if (offline.insertions < 1) throw new Error('nothing was marked up offline');

  // Page view needs pdf.js's worker and fonts, all from the cache.
  await page.eval(`document.querySelector('#mode-layout').click()`);
  await page.waitFor(`document.querySelectorAll('.pagewrap canvas').length >= 2`, {
    label: 'PDF pages render offline',
  });

  await shot('offline');

  await page.setOffline(false);
  await server.restart();
}
