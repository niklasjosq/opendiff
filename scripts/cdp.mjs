/**
 * Dev-only: a very small Chrome DevTools Protocol client.
 *
 * Shared by `scripts/smoke.mjs` (browser checks) and `scripts/make-icons.mjs`
 * (SVG → PNG). Node built-ins only — Node 22 ships a global WebSocket, and
 * Chrome's own `--screenshot` flag hangs in current versions, so we drive it
 * over the protocol instead.
 *
 * Nothing in here ships to users.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

export function findChrome() {
  const found = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!found) throw new Error('No Chrome/Chromium found. Set CHROME_PATH.');
  return found;
}

/** Start `scripts/serve.mjs` on a free port and resolve once it reports one. */
export async function startServer(root) {
  const child = spawn(process.execPath, [join(root, 'scripts/serve.mjs'), '--root', root, '--quiet'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const port = await new Promise((res, rej) => {
    let buf = '';
    const timer = setTimeout(() => rej(new Error('server did not start')), 5000);
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      const match = buf.match(/REDLINE_PORT=(\d+)/);
      if (match) {
        clearTimeout(timer);
        res(Number(match[1]));
      }
    });
    child.on('exit', (code) => rej(new Error(`server exited with ${code}`)));
  });
  return { port, url: `http://127.0.0.1:${port}/`, stop: () => child.kill() };
}

/** Launch Chrome with a throwaway profile and return its DevTools endpoint. */
export async function launchChrome({ headed = false, windowSize = '1400,900' } = {}) {
  const bin = findChrome();
  const profile = await mkdtemp(join(tmpdir(), 'redline-chrome-'));
  const args = [
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-sync',
    '--disable-features=Translate,MediaRouter',
    '--metrics-recording-only',
    '--force-device-scale-factor=1',
    `--window-size=${windowSize}`,
    'about:blank',
  ];
  if (!headed) args.unshift('--headless=new', '--hide-scrollbars');
  // CI containers usually lack the user namespaces Chrome's sandbox needs, and
  // /dev/shm is typically 64 MB there, which crashes the renderer on a big PDF.
  if (process.env.CI) args.push('--no-sandbox', '--disable-dev-shm-usage');

  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((res, rej) => {
    let buf = '';
    const timer = setTimeout(() => rej(new Error('Chrome did not expose a DevTools endpoint')), 20000);
    child.stderr.on('data', (chunk) => {
      buf += chunk;
      const match = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        res(match[1]);
      }
    });
    child.on('exit', (code) => rej(new Error(`Chrome exited with ${code}`)));
  });

  return {
    wsUrl,
    async stop() {
      child.kill();
      await rm(profile, { recursive: true, force: true }).catch(() => {});
    },
  };
}

/** Connect to a DevTools endpoint: `send(method, params, sessionId)` + `on()`. */
export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP connect failed')), { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
      return;
    }
    for (const fn of listeners.get(msg.method) || []) fn(msg.params, msg.sessionId);
  });

  return {
    send(method, params = {}, sessionId) {
      const id = nextId++;
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      ws.send(JSON.stringify(payload));
      return new Promise((res, rej) => {
        pending.set(id, { res, rej });
        setTimeout(() => {
          if (pending.delete(id)) rej(new Error(`CDP timeout: ${method}`));
        }, 90000);
      });
    },
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
    },
    close: () => ws.close(),
  };
}

/**
 * Open a page target and wrap it in the handful of operations the scenarios and
 * tools need. Also records console output, exceptions and network requests —
 * the logs a scenario is judged on.
 *
 * @param {object} cdp
 * @param {string} url
 */
export async function openPage(cdp, url) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });

  const logs = { consoleErrors: [], consoleAll: [], exceptions: [], requests: [], failedRequests: [] };

  /**
   * Sessions for the page's workers, service worker included.
   *
   * Network emulation is per session, and a service worker fetches from its
   * own target — so "go offline" has to be told to the worker as well, or the
   * worker happily reaches a server the page can no longer see, and an offline
   * test proves nothing.
   *
   * Auto-attach is switched on only when it is needed (see `setOffline`), and
   * never before: while it is on, a `window.open()` that keeps an opener
   * reference never returns, and `Runtime.evaluate` deadlocks with it. That is
   * a debugger artefact — the same call takes 18ms with auto-attach off — but
   * it would make an ordinary "open the report in a tab" untestable.
   */
  const workerSessions = new Set();
  let autoAttaching = false;

  cdp.on('Target.attachedToTarget', async (params) => {
    const type = params.targetInfo?.type;
    if (type !== 'service_worker' && type !== 'worker' && type !== 'shared_worker') return;
    workerSessions.add(params.sessionId);
    await cdp.send('Network.enable', {}, params.sessionId).catch(() => {});
  });
  cdp.on('Target.detachedFromTarget', (params) => workerSessions.delete(params.sessionId));

  /** Attach to the page's workers, announcing any that are already running. */
  async function attachWorkers() {
    if (autoAttaching) return;
    autoAttaching = true;
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    await sleep(200);
  }

  cdp.on('Runtime.consoleAPICalled', (params, sid) => {
    if (sid !== sessionId) return;
    const text = (params.args || [])
      .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type))
      .join(' ');
    logs.consoleAll.push({ type: params.type, text });
    if (params.type === 'error' || params.type === 'assert') logs.consoleErrors.push(text);
  });
  cdp.on('Runtime.exceptionThrown', (params, sid) => {
    if (sid !== sessionId) return;
    const d = params.exceptionDetails;
    logs.exceptions.push(d.exception?.description || d.text);
  });
  cdp.on('Log.entryAdded', (params, sid) => {
    if (sid !== sessionId) return;
    const e = params.entry;
    logs.consoleAll.push({ type: e.level, text: `[${e.source}] ${e.text}` });
    if (e.level === 'error') logs.consoleErrors.push(`[${e.source}] ${e.text} ${e.url || ''}`);
  });
  cdp.on('Network.requestWillBeSent', (params, sid) => {
    if (sid === sessionId) logs.requests.push(params.request.url);
  });
  cdp.on('Network.loadingFailed', (params, sid) => {
    if (sid === sessionId) logs.failedRequests.push(params.errorText);
  });

  for (const domain of ['Runtime', 'Log', 'Page', 'Network', 'DOM']) {
    await cdp.send(`${domain}.enable`, {}, sessionId);
  }

  const page = {
    sessionId,
    targetId,
    logs,
    send: (method, params) => cdp.send(method, params, sessionId),

    async eval(expression, { awaitPromise = true } = {}) {
      const result = await cdp.send(
        'Runtime.evaluate',
        { expression, awaitPromise, returnByValue: true, userGesture: true },
        sessionId,
      );
      if (result.exceptionDetails) {
        const d = result.exceptionDetails;
        throw new Error(`page eval failed: ${d.exception?.description || d.text}`);
      }
      return result.result.value;
    },

    async waitFor(expression, { timeout = 30000, interval = 60, label } = {}) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const value = await page.eval(
          `(() => { try { return ${expression} } catch (e) { return false } })()`,
        );
        if (value) return value;
        await sleep(interval);
      }
      // A wait that times out is nearly always a script that died on load, so
      // report what the page threw rather than only what we were waiting for.
      const failures = [...logs.exceptions, ...logs.consoleErrors].slice(0, 4);
      throw new Error(
        `timed out waiting for ${label || expression}` +
          (failures.length ? `\n  page errors:\n    ${failures.join('\n    ')}` : ''),
      );
    },

    async goto(target) {
      await cdp.send('Page.navigate', { url: target }, sessionId);
      await page.waitFor('document.readyState === "complete"', { label: 'page load' });
    },

    /** Fill a hidden <input type=file>, as choosing a file in the picker does. */
    async setFiles(selector, paths) {
      const doc = await cdp.send('DOM.getDocument', { depth: -1 }, sessionId);
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector }, sessionId);
      if (!nodeId) throw new Error(`no element for ${selector}`);
      await cdp.send('DOM.setFileInputFiles', { files: paths.map((p) => resolve(p)), nodeId }, sessionId);
    },

    async key(key, code, keyCode) {
      for (const type of ['keyDown', 'keyUp']) {
        await cdp.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: keyCode }, sessionId);
      }
    },

    /** Every top-level target the browser has open (tabs, popups, workers). */
    async targets() {
      const { targetInfos } = await cdp.send('Target.getTargets');
      return targetInfos;
    },

    async closeTarget(id) {
      await cdp.send('Target.closeTarget', { targetId: id }).catch(() => {});
    },

    /**
     * Make this page the visible one again. A popup steals focus, and a
     * backgrounded tab has its rendering and timers throttled — which looks
     * exactly like a bug in whatever the page was supposed to draw next.
     */
    async bringToFront() {
      await cdp.send('Page.bringToFront', {}, sessionId);
    },

    /**
     * Emulate a network outage for the page and any worker already attached.
     *
     * This is *not* enough on its own to test offline behaviour: emulation is
     * per session, and a service worker fetches from its own target — one that
     * may be idle and unattachable at the moment you ask. Stop the server
     * (`server.stop()` in a scenario) to take the network away from everything
     * at once; use this to make the page itself believe it too.
     */
    async setOffline(offline) {
      await attachWorkers();
      const conditions = {
        offline,
        latency: 0,
        downloadThroughput: offline ? 0 : -1,
        uploadThroughput: offline ? 0 : -1,
      };
      await cdp.send('Network.emulateNetworkConditions', conditions, sessionId);
      for (const worker of workerSessions) {
        // An idle service-worker session can simply not answer; never let that
        // stall the run.
        await Promise.race([
          cdp.send('Network.emulateNetworkConditions', conditions, worker).catch(() => {}),
          sleep(2000),
        ]);
      }
    },

    async setViewport(width, height, deviceScaleFactor = 1) {
      await cdp.send(
        'Emulation.setDeviceMetricsOverride',
        { width, height, deviceScaleFactor, mobile: false },
        sessionId,
      );
    },

    async screenshot(path, params = {}) {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', ...params }, sessionId);
      await writeFile(path, Buffer.from(data, 'base64'));
      return path;
    },

    async close() {
      await cdp.send('Target.closeTarget', { targetId });
    },
  };

  if (url) await page.goto(url);
  return page;
}
