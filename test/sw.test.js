import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Directories that hold the app itself, as opposed to its development. */
const RUNTIME_DIRECTORIES = ['src', 'styles', 'icons', 'brand', 'vendor'];
/** Files at the repo root that the app needs at runtime. */
const RUNTIME_ROOT_FILES = ['index.html', 'manifest.webmanifest'];
/**
 * Files that live in a runtime directory but that the app never requests, so
 * precaching them would make every offline install carry something it cannot
 * display:
 *
 *   - licences and notes, which are there for compliance and for readers;
 *   - the fixed-colour brand marks, which exist to be handed out to a README,
 *     a slide or an email — the app paints `hegemann-mark.svg` as a CSS mask;
 *   - the maskable icon's SVG source, since the manifest names the PNG.
 */
const NOT_LOADED = /(^|\/)(LICENSE|README\.md)|hegemann-mark-(black|white)\.(svg|png)$|icons\/icon-maskable\.svg$/;

async function walk(directory) {
  const out = [];
  for (const entry of await readdir(join(ROOT, directory), { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path)));
    else out.push(path);
  }
  return out;
}

async function precacheList() {
  const source = await readFile(join(ROOT, 'sw.js'), 'utf8');
  const block = source.match(/const PRECACHE = \[([\s\S]*?)\];/);
  assert.ok(block, 'sw.js should declare a PRECACHE array');
  return block[1]
    .split('\n')
    .map((line) => line.trim().replace(/^'|',?$/g, ''))
    .filter((line) => line && !line.startsWith('//'));
}

test('the service worker precaches every file the app is made of', async () => {
  const precache = new Set(await precacheList());

  const runtimeFiles = [
    ...RUNTIME_ROOT_FILES,
    ...(await Promise.all(RUNTIME_DIRECTORIES.map((d) => walk(d)))).flat(),
  ]
    .map((path) => path.split('\\').join('/'))
    .filter((path) => !NOT_LOADED.test(path));

  const missing = runtimeFiles.filter((path) => !precache.has(path));
  assert.deepEqual(missing, [], 'these files would be unavailable offline');
});

test('every precached path exists', async () => {
  const precache = await precacheList();
  for (const path of precache) {
    if (path === './') continue;
    const info = await stat(join(ROOT, path)).catch(() => null);
    assert.ok(info?.isFile(), `sw.js precaches "${path}", which does not exist`);
  }
});

test('the service worker and the manifest agree with index.html', async () => {
  const html = await readFile(join(ROOT, 'index.html'), 'utf8');
  const manifest = JSON.parse(await readFile(join(ROOT, 'manifest.webmanifest'), 'utf8'));

  // Every icon the manifest promises has to be there.
  for (const icon of manifest.icons) {
    const info = await stat(join(ROOT, icon.src)).catch(() => null);
    assert.ok(info?.isFile(), `the manifest lists ${icon.src}, which does not exist`);
  }

  // Relative paths throughout, so the app works from a GitHub Pages subpath.
  assert.ok(manifest.start_url.startsWith('./'), 'start_url must be relative');
  assert.ok(manifest.scope.startsWith('./'), 'scope must be relative');
  assert.ok(!/(src|href)="\//.test(html), 'index.html must not use absolute paths');

  // Nothing may be *loaded* from another origin. Three things that look like
  // external URLs are not loads and are fine: a link the user can click (the
  // footer's link to the source), the canonical link, and the discovery
  // metadata in <meta> tags — search engines read those from the markup, and
  // the page itself never requests any of them.
  const loaded = [
    ...(html.match(/\bsrc="https?:\/\/[^"]+"/g) || []),
    ...(html.match(/<link\b(?![^>]*\brel="canonical")[^>]*href="https?:\/\/[^"]+"/g) || []),
  ];
  assert.deepEqual(loaded, [], 'index.html must not load resources from another origin');
});

test('the cache version looks like a version', async () => {
  const source = await readFile(join(ROOT, 'sw.js'), 'utf8');
  const version = source.match(/const CACHE_VERSION = '([^']+)'/);
  assert.ok(version, 'sw.js should declare CACHE_VERSION');
  assert.match(version[1], /^redline-v\d+/);
});

/**
 * XML namespace URIs are identifiers, not addresses — nothing ever fetches
 * them, and the formats define them as these exact strings. Everything else
 * that looks like a URL in the source is forbidden.
 */
const NAMESPACE_URI = /^https?:\/\/(schemas\.openxmlformats\.org|purl\.oclc\.org\/ooxml|schemas\.microsoft\.com\/office|www\.w3\.org)\//;

/** Strip comments and comment-only lines, so prose about URLs is not scanned. */
async function codeOf(path) {
  const text = await readFile(join(ROOT, path), 'utf8');
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*)/.test(line))
    .join('\n');
}

test('no source file references an external URL', async () => {
  // The whole promise of the app: every URL in the source resolves to this
  // origin. A CDN reference, or an absolute URL handed to any loader, breaks it.
  const sources = (await Promise.all([walk('src'), walk('styles')])).flat();
  for (const path of sources) {
    const urls = ((await codeOf(path)).match(/https?:\/\/[^\s'")]+/g) || []).filter(
      (url) => !NAMESPACE_URI.test(url),
    );
    assert.deepEqual(urls, [], `${relative('.', path)} references an external URL`);
  }
});

test('no source file calls a network API', async () => {
  // The stronger statement, and the one that actually holds the promise up:
  // the app never asks the network for anything, whatever the URL would be.
  // (`sw.js` is exempt — serving a cache miss is the one legitimate fetch.)
  const forbidden = /\b(fetch|XMLHttpRequest|WebSocket|EventSource|importScripts|sendBeacon)\s*\(/;
  const sources = (await Promise.all([walk('src'), walk('styles')])).flat();
  for (const path of sources) {
    const match = forbidden.exec(await codeOf(path));
    assert.equal(match, null, `${relative('.', path)} calls ${match && match[1]}()`);
  }
});
