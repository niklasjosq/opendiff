# Contributing to redline

Thanks for taking a look. This document is about how the project is put
together and what a change is expected to come with.

## The constraints

These are not preferences; the tool exists because of them. A change that
breaks one of them is a change to a different product.

1. **Nothing leaves the device.** No uploads, no analytics, no error reporting,
   no fonts from a CDN, no requests of any kind once the page has loaded. If a
   feature needs a server, it does not belong here.
2. **No runtime dependencies.** Everything ships in this repository. The only
   third-party code is the vendored pdf.js in `vendor/pdfjs`, updated by hand
   (see its README).
3. **No build step.** The repository is the deployable artefact. What you edit
   is what runs, and what runs is what is served.
4. **Errors explain themselves.** A user who drops the wrong file should be told
   what the file is and what to do about it — not "an error occurred". Every
   message lives in `src/i18n.js`.
5. **What we compare is what the reader sees.** Documents are attacker-supplied.
   Elements are therefore matched on (namespace, local name) and at the position
   the format specifies — never on the local name alone, or a document can carry
   a decoy body that a word processor ignores and we compare instead. Anything
   dropped without being understood raises a warning if it contained text, so a
   hole in the comparison is visible rather than silent. `test/docx.test.js` and
   `test/odt.test.js` have a "decoy content" section; add to it rather than
   loosening it.

## Layout

| Path | What lives there |
| --- | --- |
| `index.html`, `styles/main.css` | The shell and all styling. |
| `src/app.js` | The only file that touches the DOM of `index.html`. State machine, wiring, error presentation. |
| `src/detect.js` | Magic-byte format detection. Pure. |
| `src/zip.js` | Minimal ZIP reader. Pure apart from `DecompressionStream`. |
| `src/extractors/` | One per format; each produces the same word stream. `common.js` holds the tokeniser, the `WordStream` and the DOM subset the XML extractors may use. |
| `src/diff.js` | Linear-space Myers word diff, hunks, per-word marks. Pure. |
| `src/diff-worker.js` | Runs `diff.js` off the main thread. |
| `src/render-flow.js`, `src/render-layout.js` | The two view modes. |
| `src/sync-scroll.js` | Anchor-based synchronised scrolling, shared by both. |
| `src/report.js` | The printable report. Pure. |
| `scripts/` | Dev tooling: the two static servers, the CDP client, the smoke runner, icon and screenshot generation. Never shipped to users. |
| `test/` | `*.test.js` run under `node --test`; `browser/*.mjs` run in headless Chrome. |

**The word stream is the contract.** Every extractor returns

```js
{
  format, words: [{ text, pre, para, page?, x?, y?, width?, height?, boxes? }],
  paragraphs: [{ index, kind, start, end, page? }],
  warnings: [{ code, params }], trackedChanges?, textLayerEmpty?, pageCount?, pages?
}
```

`pre` is the whitespace that came *before* the word, which is what lets any
paragraph be rebuilt exactly as it was written. Adding a format means adding an
extractor that produces this, and nothing else has to change.

## Testing

```sh
node --test test/*.test.js                   # fast; no browser needed
node test/fixtures/generate.js               # sample documents (not committed)
node scripts/smoke.mjs test/browser/*.mjs    # the real thing, in headless Chrome
node scripts/smoke.mjs --headed --shot /tmp/shots test/browser/compare-flow.mjs
```

The split is deliberate:

- **Node tests** cover everything that is arithmetic or parsing: the ZIP reader,
  the diff (including a fuzz check against a dynamic-programming reference —
  every edit script it produces must be both valid and minimal), the XML
  extractors, the PDF *reconstruction* logic, the report, and whether the
  service worker's precache list still matches the repository.
- **Browser tests** cover what only exists in a browser: real `DOMParser`, real
  pdf.js with its worker and fonts, canvas rendering, file input, synchronised
  scrolling, and the offline behaviour — which is verified by stopping the
  server and reloading, not by trusting a flag.

A scenario fails if anything reaches the console. If your scenario provokes an
error deliberately, export `ignoreConsoleErrors` with a pattern.

Please add tests to the layer where the logic lives. A parsing bug belongs in a
Node test with the input that broke it; a rendering bug belongs in a scenario.

`test/MANUAL.md` is the human checklist — appearance, feel, and whether the
error messages actually help. Run it before a release.

## Style

- Modern JavaScript, ES modules, no transpilation. Formatting: 2 spaces, single
  quotes, semicolons, ~110 columns.
- Comments explain **why**, not what. The interesting comments in this codebase
  are the ones that say why the obvious approach was rejected — keep that habit.
- Public functions get a JSDoc block with types. The types are for editors and
  for readers; there is no type checker in the loop.
- User-visible strings go in `src/i18n.js`, never inline.
- Keep pure things pure. If a module can be imported by `node --test` today,
  do not give it a DOM dependency tomorrow.

## Adding a format

1. Write `src/extractors/<format>.js` producing the word stream above. Take
   already-parsed input (a DOM `Document`, bytes) rather than parsing inside, so
   it can be tested without a browser.
2. Teach `src/detect.js` to recognise it — from its bytes, not its extension.
3. Add it to the dispatch in `extractSide()` in `src/app.js`, to `FORMAT`, and
   to `formatLabel()`.
4. Add fixtures to `test/fixtures/generate.js` and tests to
   `test/<format>.test.js`.
5. Update the formats table in the README and the accepted types in
   `index.html`.

## Releasing

1. `node --test test/*.test.js` and `node scripts/smoke.mjs test/browser/*.mjs`
   both green.
2. Work through `test/MANUAL.md`.
3. Bump `CACHE_VERSION` in `sw.js` if any precached file changed — otherwise
   installed copies keep serving the old version.
4. Push to `main`. GitHub Pages serves the branch directly, so whatever you
   push is live within a minute — there is no pipeline to catch a mistake after
   the fact, which is why steps 1 to 3 come first.

## Deploying

There is nothing to build and nothing to deploy: GitHub Pages is set to serve
the `main` branch from the repository root, and the repository *is* the site.
Every path is relative, so it works from a project subpath as readily as from a
domain root. Any static host works the same way — copy the folder. The only
requirement is HTTPS (or localhost), which the service worker needs.

`.nojekyll` disables the Jekyll pass GitHub would otherwise run over a branch
deploy; without it, any file or directory whose name begins with an underscore
would silently not be published.

There is deliberately no CI. Running the two suites before you push is the whole
of the process, and `test/MANUAL.md` covers what a machine should not be trusted
to judge.

### Publishing it somewhere else

The site's own address appears in `index.html` (the canonical link and the
`og:`/`twitter:` tags), `robots.txt`, `sitemap.xml` and `llms.txt`. Change them
together — `test/seo.test.js` fails when they disagree, which is there to stop a
move from quietly breaking link previews and sitemaps.

The files that exist to be found, and by whom:

| File | Read by |
| --- | --- |
| `robots.txt` | Crawlers. Everything is allowed, including the AI crawlers most sites block — there is no user content here to protect. |
| `sitemap.xml` | Search engines. One page, because the app is one page. |
| `llms.txt` | Language models: a plain-language summary and the answers to the questions people ask, so an assistant can describe the project without scraping the DOM. |
| `AGENTS.md` | Coding agents working in the repository. |
| JSON-LD in `index.html` | `SoftwareApplication` and `FAQPage` structured data. |

The landing copy is deliberately duplicated between `index.html` and
`src/i18n.js`: a page whose text only exists after JavaScript has run is a blank
page to most of the crawlers that feed answering assistants. `test/seo.test.js`
keeps the two identical.
