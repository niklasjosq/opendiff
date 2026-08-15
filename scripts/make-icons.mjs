#!/usr/bin/env node
/**
 * Dev-only: rasterise the SVG app icons to the PNG sizes the web app manifest
 * needs, using the headless Chrome that `scripts/smoke.mjs` already requires —
 * so the repo needs no image toolchain and no dependencies.
 *
 *   node scripts/make-icons.mjs
 *
 * The PNGs are committed; re-run this only when an SVG changes.
 */

import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { connect, launchChrome, openPage } from './cdp.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const TARGETS = [
  { svg: 'icons/icon.svg', png: 'icons/icon-192.png', size: 192 },
  { svg: 'icons/icon.svg', png: 'icons/icon-512.png', size: 512 },
  { svg: 'icons/icon-maskable.svg', png: 'icons/icon-maskable-512.png', size: 512 },
];

const chrome = await launchChrome();
const cdp = await connect(chrome.wsUrl);
const page = await openPage(cdp, null);

for (const target of TARGETS) {
  await page.setViewport(target.size, target.size);
  await page.goto(pathToFileURL(resolve(ROOT, target.svg)).href);
  // An SVG opened directly is centred in a scrollable document; render it into
  // a page of exactly the icon size instead so the capture is edge to edge.
  await page.eval(`
    (() => {
      const svg = document.documentElement;
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
      svg.style.display = 'block';
      document.body?.style.setProperty('margin', '0');
      return true;
    })()
  `);
  await page.screenshot(resolve(ROOT, target.png), {
    clip: { x: 0, y: 0, width: target.size, height: target.size, scale: 1 },
    captureBeyondViewport: true,
  });
  console.log(`  ${target.png}  ${target.size}×${target.size}`);
}

await page.close();
cdp.close();
await chrome.stop();

process.exit(0);
