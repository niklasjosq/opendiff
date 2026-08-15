#!/usr/bin/env node
/**
 * Dev-only browser smoke harness.
 *
 * Runs redline in headless Chrome over the DevTools protocol, so the checks
 * that need a real browser (ES modules, workers, pdf.js, canvas, file input)
 * are automated rather than eyeballed. Nothing here ships to users: it is not
 * precached by the service worker and is not needed to use the app.
 *
 *   node scripts/smoke.mjs test/browser/*.mjs
 *   node scripts/smoke.mjs --headed test/browser/intake.mjs
 *   node scripts/smoke.mjs --shot /tmp/shots test/browser/intake.mjs
 *
 * A scenario module exports `name` and `async run(page, helpers)`, and throws
 * to fail. Console errors and page exceptions fail the run on their own unless
 * the scenario sets `allowConsoleErrors`.
 */

import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { connect, launchChrome, openPage, sleep, startServer } from './cdp.mjs';

/** No single scenario may run longer than this; a hang has to fail, not stall. */
const SCENARIO_TIMEOUT = 120000;

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((unused, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not finish within ${ms / 1000}s`)), ms);
    }),
  ]);
}

async function main() {
  const argv = process.argv.slice(2);
  const headed = argv.includes('--headed');
  const shotIndex = argv.indexOf('--shot');
  const shotDir = shotIndex >= 0 ? resolve(argv[shotIndex + 1]) : null;
  const scenarioPaths = argv.filter(
    (arg, i) => !arg.startsWith('--') && !(shotDir && i === shotIndex + 1),
  );
  if (scenarioPaths.length === 0) {
    console.error('usage: node scripts/smoke.mjs [--headed] <scenario.mjs>...');
    process.exit(2);
  }

  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  let server = await startServer(root);
  const chrome = await launchChrome({ headed });
  const cdp = await connect(chrome.wsUrl);

  /**
   * Scenarios can take the server away and put it back. Emulating an offline
   * *page* is not enough to test a service worker — the worker fetches from its
   * own process — so the honest way to be offline is for there to be nothing
   * listening.
   */
  const url = server.url;
  const serverControl = {
    url,
    stop() {
      server.stop();
      server = null;
    },
    async restart() {
      if (server) return;
      server = await startServer(root);
      if (server.url !== url) throw new Error(`the server came back on ${server.url}, not ${url}`);
    },
  };

  let failures = 0;
  for (const scenarioPath of scenarioPaths) {
    const scenario = await import(pathToFileURL(resolve(scenarioPath)).href);
    const label = scenario.name || scenarioPath;
    const page = await openPage(cdp, url);
    const started = Date.now();
    try {
      const shot = shotDir
        ? async (tag) => {
            await mkdir(shotDir, { recursive: true });
            return page.screenshot(join(shotDir, `${label}-${tag}.png`));
          }
        : async () => null;
      await withTimeout(
        scenario.run(page, { root, url, sleep, resolve, shot, server: serverControl }),
        SCENARIO_TIMEOUT,
        label,
      );

      // A scenario that deliberately provokes an error (a failed request, a
      // rejected file) says so with `ignoreConsoleErrors`; everything else on
      // the console fails the run.
      const ignore = scenario.ignoreConsoleErrors;
      const noise = (text) => Boolean(ignore && ignore.test(text));
      const problems = [...page.logs.consoleErrors, ...page.logs.exceptions].filter((text) => !noise(text));
      if (!scenario.allowConsoleErrors && problems.length) {
        throw new Error(`console errors:\n  ${problems.slice(0, 8).join('\n  ')}`);
      }
      console.log(`  ✔ ${label}  (${Date.now() - started}ms)`);
    } catch (err) {
      failures++;
      console.log(`  ✘ ${label}\n      ${String(err.message).split('\n').join('\n      ')}`);
      const shot = join(tmpdir(), `redline-fail-${label.replace(/\W+/g, '-')}.png`);
      await page.screenshot(shot).then(
        () => console.log(`      screenshot: ${shot}`),
        () => {},
      );
    } finally {
      await serverControl.restart().catch(() => {});
      await page.close().catch(() => {});
    }
  }

  cdp.close();
  await chrome.stop();
  server?.stop();
  console.log(failures ? `\n${failures} scenario(s) failed` : '\nall scenarios passed');
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
