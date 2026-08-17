/**
 * Service worker: makes redline work with the network switched off, and makes
 * it installable as a desktop app.
 *
 * The strategy is deliberately the simplest one that is correct for this app:
 * precache every file the app is made of at install time, then serve those
 * files from the cache and never go to the network for them. redline has no
 * API, no user content on a server and no dynamic anything — the only thing a
 * network request could ever fetch is a newer copy of these same files, and
 * that is what a version bump is for.
 *
 * Bump CACHE_VERSION whenever any precached file changes. The old cache is
 * deleted on activation, so a release never leaves half of the previous
 * version behind.
 *
 * `test/sw.test.js` checks this list against what is actually in the repo, so
 * a file cannot be added to the app and quietly left out of offline support.
 */

const CACHE_VERSION = 'redline-v3';

/** Every file the app needs to run, relative to this worker's scope. */
const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'styles/main.css',

  'src/app.js',
  'src/detect.js',
  'src/diff.js',
  'src/diff-worker.js',
  'src/i18n.js',
  'src/render-flow.js',
  'src/render-layout.js',
  'src/report.js',
  'src/sync-scroll.js',
  'src/zip.js',
  'src/extractors/common.js',
  'src/extractors/docx.js',
  'src/extractors/odt.js',
  'src/extractors/pdf.js',
  'src/extractors/text.js',

  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  // icons/icon-maskable.svg is the source the maskable PNG is drawn from; the
  // manifest names the PNG, so nothing ever requests the SVG.

  // Only the single-colour mark: it is the one the app paints, as a CSS mask.
  // The fixed-colour copies beside it exist to be handed out — to a README, a
  // slide, an email — and an offline install has no reason to carry them.
  'brand/hegemann-mark.svg',

  'vendor/pdfjs/pdf.mjs',
  'vendor/pdfjs/pdf.worker.mjs',
  'vendor/pdfjs/iccs/CGATS001Compat-v2-micro.icc',
  'vendor/pdfjs/wasm/jbig2.wasm',
  'vendor/pdfjs/wasm/openjpeg.wasm',
  'vendor/pdfjs/wasm/qcms_bg.wasm',
  'vendor/pdfjs/standard_fonts/FoxitDingbats.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixed.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerif.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb',
  'vendor/pdfjs/standard_fonts/FoxitSymbol.pfb',
  'vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf',
  'vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf',
  'vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf',
  'vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      // `reload` bypasses the HTTP cache: installing must fetch the files that
      // are on the server now, not whatever the browser happens to be holding.
      await cache.addAll(PRECACHE.map((path) => new Request(path, { cache: 'reload' })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name !== CACHE_VERSION).map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      // Look only in this version's cache. `caches.match()` searches every
      // cache in the origin, and on a shared host — a github.io user page, say
      // — that means another project's entry for one of these URLs could be
      // served here indefinitely.
      const cache = await caches.open(CACHE_VERSION);
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;

      // A navigation to any path inside the scope is the app itself: serve the
      // shell rather than failing, so a bookmarked deep link works offline.
      if (request.mode === 'navigate') {
        const shell = await cache.match('index.html', { ignoreSearch: true });
        if (shell) return shell;
      }

      try {
        return await fetch(request);
      } catch (error) {
        return new Response('redline is offline and this file is not in its cache.', {
          status: 504,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    })(),
  );
});
