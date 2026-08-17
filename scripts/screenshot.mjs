#!/usr/bin/env node
/**
 * Dev-only: take the screenshots used in the README.
 *
 *   node test/fixtures/generate.js
 *   node scripts/screenshot.mjs
 *
 * Drives the real app through the same headless Chrome the smoke tests use, so
 * the pictures in the README are always of the app as it actually is.
 */

import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { connect, launchChrome, openPage, sleep, startServer } from './cdp.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = join(ROOT, 'docs');
const FIXTURES = join(ROOT, 'test/fixtures/generated');

const SHOTS = [
  { file: 'screenshot.png', scheme: 'light', mode: 'flow', a: 'agreement-v1.docx', b: 'agreement-v2.docx' },
  { file: 'screenshot-dark.png', scheme: 'dark', mode: 'flow', a: 'agreement-v1.docx', b: 'agreement-v2.docx' },
  { file: 'screenshot-pages.png', scheme: 'light', mode: 'layout', a: 'agreement-v1.pdf', b: 'agreement-v2.pdf' },
  // The link preview: 1200×630 is what Open Graph and Twitter cards expect,
  // and it is the app itself rather than a mock-up, so it cannot drift from
  // what someone actually sees when they follow the link.
  {
    file: 'og-image.png',
    scheme: 'light',
    mode: 'flow',
    a: 'agreement-v1.docx',
    b: 'agreement-v2.docx',
    width: 1200,
    height: 630,
  },
];

await mkdir(OUT, { recursive: true });

const server = await startServer(ROOT);
const chrome = await launchChrome({ windowSize: '1440,900' });
const cdp = await connect(chrome.wsUrl);

for (const shot of SHOTS) {
  const page = await openPage(cdp, null);
  await page.setViewport(shot.width || 1440, shot.height || 900);
  await page.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: shot.scheme }],
  });
  await page.goto(server.url);

  await page.setFiles('#slot-a .dropzone__input', [join(FIXTURES, shot.a)]);
  await page.setFiles('#slot-b .dropzone__input', [join(FIXTURES, shot.b)]);
  await page.waitFor(`!document.querySelector('#compare').disabled`);
  await page.eval(`document.querySelector('#compare').click()`);
  await page.waitFor(`document.body.dataset.stage === 'workspace'`);

  if (shot.mode === 'layout') {
    await page.eval(`document.querySelector('#mode-layout').click()`);
    await page.waitFor(`document.querySelectorAll('.pagewrap canvas').length >= 2`);
  }
  // Put the first change in view, as a reader of the README would find it.
  await page.eval(`document.querySelector('#changelist .change').click()`);
  await sleep(900);

  await page.screenshot(join(OUT, shot.file));
  console.log(`  docs/${shot.file}`);
  await page.close();
}

cdp.close();
await chrome.stop();
server.stop();
process.exit(0);
