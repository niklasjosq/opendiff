# Notes for coding agents

Short version: read [CONTRIBUTING.md](CONTRIBUTING.md). It is written for
people, and everything in it applies to you. This file exists so you do not
have to infer the parts that are easy to get wrong.

## What this project is

A document comparison tool that runs entirely in the browser. Two documents in
(PDF, DOCX, ODT, TXT, MD, any combination), a word-level redline out. No
server, no build step, no dependencies.

## Before you change anything

Four constraints define the product. A change that breaks one of them is a
change to a different product, so if a task seems to require it, say so rather
than doing it:

1. **Nothing leaves the device.** No network call, ever, after page load — no
   uploads, no analytics, no CDN, no telemetry. `test/sw.test.js` fails the
   build if a source file so much as references an external URL or calls
   `fetch`.
2. **No runtime dependencies and no build step.** What you edit is what runs.
   The only third-party code is the vendored pdf.js in `vendor/`.
3. **What we compare is what the reader sees.** Documents are attacker-supplied.
   Match elements on (namespace, local name) at the position the format
   specifies — never on local name alone. See the "decoy content" tests.
4. **Errors explain themselves**, and every user-visible string lives in
   `src/i18n.js`.

## Commands

```sh
node --test test/*.test.js                   # unit tests; fast, no browser
node test/fixtures/generate.js               # sample documents (not committed)
node scripts/smoke.mjs test/browser/*.mjs    # end-to-end, headless Chrome
./start.sh                                   # run it locally
```

Both suites must pass, and you have to run them yourself: there is no CI, and
GitHub Pages publishes the branch as it is, so an untested push is live within
a minute. The browser suite fails on any console error, which is deliberate.

## Where things live

`src/app.js` is the only file that touches the DOM of `index.html`. Everything
else is pure and separately testable: `detect.js` (magic bytes), `zip.js`,
`extractors/` (one per format, all producing the same word stream), `diff.js`
(Myers, runs in a worker), the two renderers, `report.js`.

The word stream is the contract between extraction and everything downstream;
its shape is documented in CONTRIBUTING.md. Adding a format means adding an
extractor that produces it, and nothing else has to change.

## Two things that will bite you

- **Copy is written twice on purpose.** The landing copy is in `index.html`
  *and* in `src/i18n.js`, because a page whose text only appears after
  JavaScript runs is invisible to most crawlers. `test/seo.test.js` checks the
  two agree — change both, or the test fails.
- **`test/helpers/xml.js` is not a toy.** It resolves element namespaces
  because the extractors depend on them for correctness, not tidiness. If you
  extend the DOM subset the extractors use, extend that parser too, and check
  the browser's real `DOMParser` agrees via the browser suite.

## Style

Modern JavaScript, ES modules, two spaces, single quotes, ~110 columns. JSDoc
on public functions. Comments explain *why* — the useful ones here say why the
obvious approach was rejected. Keep that habit; it is most of what makes this
codebase followable.
