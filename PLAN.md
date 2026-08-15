# Plan: Build **redline** — client-side legal document redline tool

## Context

Hegemann Technologies wants an open-source, 100% client-side tool that compares two versions of a legal document (PDF, DOCX, ODT, TXT, MD — cross-format allowed) and shows a word-level redline side by side in the browser. Confidentiality is the driver: no server, no uploads, no runtime network calls. The user provided a complete spec; this plan resolves the implementation details the spec leaves open and sequences the build.

**Environment verified:** working dir `/Users/nik/git/opendiff` is empty (not a git repo); Node v22.15.1 has `DecompressionStream('deflate-raw')` (ZIP tests work under `node --test`); network available; latest `pdfjs-dist` is **6.2.108**.

## Decisions / assumptions (defaults taken, called out for approval)

1. **Repo root = current directory** `/Users/nik/git/opendiff`. The tool is named **redline** everywhere in code/docs; the local folder name is irrelevant. `git init` + one initial commit at the end (no remote push).
2. **pdf.js**: vendor `pdfjs-dist@6.2.x` → `vendor/pdfjs/pdf.mjs`, `vendor/pdfjs/pdf.worker.mjs`, plus `standard_fonts/` (needed for canvas rendering of PDFs without embedded fonts). Skip `cmaps/` (~MB of CJK data) — documented limitation. Downloaded once at dev time via npm tarball; runtime stays offline.
3. **Diff runs in a module Web Worker** (`src/diff-worker.js`) with progress messages; `diff.js` itself is pure/environment-free so `node --test` can import it directly.
4. **Node-testable XML extractors without jsdom**: Node has no `DOMParser`. Extractors (`docx.js`, `odt.js`) accept an already-parsed Document and only use a small documented DOM subset (`childNodes`, `nodeType`, `localName`, `getAttribute`, namespace-agnostic walking). Browser passes `new DOMParser().parseFromString(...)`; tests pass a tree from a minimal (~120-line) XML parser in `test/helpers/xml.js` implementing exactly that subset. Zero runtime deps preserved.
5. **Myers diff, linear-space variant**: word interning (string→int via Map) + common prefix/suffix trimming + Myers middle-snake divide & conquer (O(min(N,M)) memory). Plain O(ND)-with-trace would blow memory on two large, mostly-different documents.
6. **Encrypted Office files share the OLE2 magic (`D0 CF 11 E0`) with legacy .doc** (password-protected .docx is repackaged as CFB). The OLE2 error message covers both: "This looks like a legacy .doc or an encrypted Office file… save as .docx / remove the password." ZIP entries with the encryption bit set (general-purpose bit 0) get their own error.
7. **Easy local use + desktop app (user-confirmed: PWA + start script, no Electron)**:
   - `./start.sh` (POSIX sh, macOS + Linux): detects `python3` or `node`, serves the repo on a free localhost port via a tiny bundled server (`scripts/serve.py` / `scripts/serve.mjs`) with an explicit MIME map (plain `python3 -m http.server` can serve `.mjs`/`.webmanifest` with wrong types), then opens the app — app-mode window (`--app=`) when Chrome/Chromium/Edge/Brave is found, else default browser via `open`/`xdg-open`. Plus `Redline.command` (double-clickable on macOS, just execs start.sh).
   - **Installable PWA**: `manifest.webmanifest` (relative paths + scope so it works on localhost and under the GitHub Pages subpath), committed 192/512px PNG + SVG icons, and `sw.js` service worker precaching all static assets (versioned cache name, cache-first, old-cache cleanup on activate). localhost and Pages are both secure contexts, so users click "Install" in Chrome/Edge/Brave and get a standalone desktop-app window that works fully offline afterwards. Zero new dependencies, no build step.

## Architecture

```
opendiff/                      (repo root; project name "redline")
├── index.html                 # shell: header/summary bar, sidebar, dual pane, drop zones
├── start.sh                   # clone-and-run launcher (macOS/Linux)
├── Redline.command            # macOS double-click wrapper for start.sh
├── manifest.webmanifest       # PWA install (desktop app window, offline)
├── sw.js                      # service worker: versioned precache of all statics
├── icons/                     # SVG + 192/512 PNG app icons
├── scripts/serve.py, serve.mjs# tiny static servers w/ correct MIME map (dev + start.sh)
├── src/
│   ├── app.js                 # state machine: input → detect → extract → diff → render
│   ├── detect.js              # magic-byte format detection (kept out of app.js for testability)
│   ├── zip.js                 # minimal ZIP reader (EOCD → central dir → entries)
│   ├── extractors/pdf.js      # pdf.js getTextContent → word stream w/ coords
│   ├── extractors/docx.js     # walk w:p/w:r/w:t, w:ins/w:del policy, tables
│   ├── extractors/odt.js      # walk text:p/text:h/text:span, text:tab/text:s
│   ├── extractors/text.js     # UTF-8 + BOM, paragraphs on blank lines
│   ├── diff.js                # pure Myers word diff + hunk merge + modification classify
│   ├── diff-worker.js         # module worker wrapper, progress postMessage
│   ├── render-flow.js         # flowed columns, inline spans, anchor-based sync scroll
│   ├── render-layout.js       # PDF/PDF: lazy canvas pages + coordinate overlays
│   ├── report.js              # printable HTML redline report (blob URL + print CSS)
│   └── i18n.js                # t(key), all strings in `en` table
├── styles/main.css
├── vendor/pdfjs/              # pdf.mjs, pdf.worker.mjs, standard_fonts/
├── test/                      # *.test.js (node --test), helpers/xml.js, fixtures/generate.js, MANUAL.md
├── .github/workflows/deploy-pages.yml
├── LICENSE (Apache-2.0, Hegemann Technologies), README.md, CONTRIBUTING.md
```

**Word stream interface** (every extractor): `[{ text, para, page?, x?, y?, width?, height? }]` + metadata `{ format, warnings: [], trackedChanges?: bool, textLayerEmpty?: bool }`.

## Implementation stages (verify each before moving on)

### Stage 1 — Scaffold + vendor + detection + start script
- `index.html`, `styles/main.css`, `src/i18n.js`, `src/detect.js`, stub `app.js` (two drop zones wired, format badges).
- `start.sh` + `Redline.command` + `scripts/serve.py`/`serve.mjs` (runtime detection, free port, correct MIME types, browser open with app-mode preference) — this is also the dev server for all later stages.
- Vendor pdfjs-dist 6.2.x (npm tarball → extract the three assets).
- `detect.js`: `%PDF` → pdf; `PK\x03\x04` → zip (then central-directory names: `word/document.xml` → docx, `mimetype`/`content.xml` → odt); `D0 CF 11 E0` → OLE2 error; else text (strip UTF-8 BOM).
- Verify: `./start.sh` serves and opens the app on macOS; drop files, correct badges/errors, no console errors.

### Stage 2 — `zip.js` + tests
- Scan last 64KB for EOCD (`PK\x05\x06`), parse central directory (`PK\x01\x02`), locate local headers, honor data-descriptor flag, UTF-8 name flag; methods: 0 (stored) copy, 8 (deflate) via `DecompressionStream('deflate-raw')`; reject encrypted entries. API: `openZip(ArrayBuffer)` → `{ names(), read(name): Promise<Uint8Array> }`.
- `test/zip.test.js`: build ZIPs in-test (stored bytes hand-rolled; deflate data via Node's `CompressionStream('deflate-raw')`), round-trip, data-descriptor case, encrypted-bit rejection, corrupt EOCD error.

### Stage 3 — Extractors + tests + fixture generator
- `text.js` (also used for MD; raw-source diff, UI notice). `docx.js`: paragraphs, runs, `w:tab`/`w:br` → whitespace, table cells in reading order, include `w:ins` / skip `w:del` + `trackedChanges` flag; ignore headers/footers/footnotes/comments. `odt.js`: `text:p`/`text:h`, spans, `text:tab`, `text:s` (count), line breaks.
- `pdf.js` extractor: per-page `getTextContent()`; reading-order sort (line grouping by Y), paragraph breaks on Y-jumps > ~1.5× line height, hyphenation join (line ends `-`, next starts lowercase), split items into words with proportional width apportionment (x = transform[4], y = transform[5]); empty text layer → scanned-PDF warning; `PasswordException` → password message.
- `test/helpers/xml.js` minimal DOM-subset parser; `docx.test.js` / `odt.test.js` on fixture XML strings (incl. tracked-changes and table cases); `text.test.js` (BOM, blank-line paragraphs).
- `test/fixtures/generate.js` (dev-only Node script): minimal ZIP **writer** (stored entries) → paired DOCX v1/v2 with known word edits + one DOCX with `w:ins`/`w:del`; handwritten minimal PDFs (uncompressed streams, Helvetica `Tj`) → paired PDF v1/v2.
- Verify: `node --test`, then load generated fixtures in the browser and eyeball extraction output.

### Stage 4 — `diff.js` + worker + tests
- Interning + prefix/suffix trim + linear-space Myers → ops `{type: equal|insert|delete, aStart, aEnd, bStart, bEnd}`; hunk merge (adjacent non-equal ops, small equal-gap tolerance of 0); classify delete+insert at same position as `modification`.
- `diff-worker.js`: module worker, transfers interned arrays, posts progress; `app.js` falls back to inline diff if worker construction fails.
- `test/diff.test.js`: empty/identical/all-changed, known cases, modification classification, hunk merging, and a fuzz check vs. a naive DP LCS on small random inputs (fixed seed — no `Math.random` reliance beyond a seeded PRNG).

### Stage 5 — Flow mode + app wiring (first end-to-end usable build)
- `render-flow.js`: two synchronized columns of selectable paragraphs; inline `ins`/`del` spans; **anchor-based sync scroll**: map equal-run start elements' offsets in both columns, on scroll find nearest anchor and interpolate between anchors (not proportional).
- `app.js` full pipeline with progress states (extracting…/diffing…), summary bar (counts, file names, format badges, zoom 75–200% via root font-size / transform), change-list sidebar (numbered hunks, type, para/page ref, strikethrough/underline snippet, click-to-jump), prev/next navigation (buttons + `j`/`k` or `n`/`p` keys) with active-change outline, tracked-changes / markdown-raw / scanned-PDF notices, error panel (corrupt, encrypted, OLE2, unsupported).
- Verify: DOCX↔DOCX, TXT↔MD, DOCX↔ODT with fixtures; mixed PDF→flow (coords dropped).

### Stage 6 — Layout mode (PDF vs PDF)
- `render-layout.js`: page canvases rendered lazily via `IntersectionObserver`; per-page overlay div; highlight rects from word coords converted through `page.getViewport({scale})` (y is baseline → rect via height ascent approximation); zoom re-renders visible pages; same sync-scroll anchoring keyed on (page, y) of nearest equal run; nav/sidebar shared with flow mode.
- Verify with generated PDF pair + a real-world PDF pair; check 100+ page lazy behavior (fixture generator can emit a long PDF).

### Stage 7 — Report export + PWA + deploy + docs
- `report.js`: linear merged text with `<del>`/`<ins>` + change list, opened via blob URL in new tab; print stylesheet; "use browser print-to-PDF" hint.
- PWA: `manifest.webmanifest`, `icons/` (SVG + 192/512 PNGs), `sw.js` precaching all statics with a versioned cache name (bump on release; old caches purged on activate); registered from `app.js` with relative scope. Verify "Install app" works from Chrome on localhost and the installed window runs offline (DevTools → offline).
- `.github/workflows/deploy-pages.yml`: on push to `main`; `configure-pages` → `upload-pages-artifact` (path `.`) → `deploy-pages`. All asset paths relative so the Pages subpath works (manifest scope included).
- `README.md` (what it does, formats table, screenshot placeholder, demo link to hegemann-technologies Pages, **privacy statement**, quick start `git clone … && ./start.sh`, "Install as desktop app" instructions for macOS/Linux, full limitations list incl. no-CJK-cmaps, usage/dev/deploy, "Made by Hegemann Technologies"), `LICENSE` Apache-2.0, `CONTRIBUTING.md`, `test/MANUAL.md` checklist per spec (+ start.sh and PWA install/offline checks).
- Final: `node --test` green; `./start.sh` and run the MANUAL.md smoke pass; `git init` + initial commit.

## Verification (end-to-end)

1. `node --test test/` — zip, diff, docx/odt/text extraction all green on Node 22.
2. `node test/fixtures/generate.js` then `./start.sh`; compare each fixture pair: flow mode, layout mode, mixed PDF/DOCX; confirm highlights, hunk list, nav, sync scroll, zoom.
3. Negative cases: `.doc` (OLE2) rejection message, password-protected PDF message, scanned-PDF warning (fixture: PDF with no text ops), corrupt ZIP.
4. Report export renders and prints cleanly (print preview).
5. `./start.sh` cold-run check (picks python3 or node, opens browser); PWA installs from Chrome and the installed app works with network disabled.
6. No console errors/warnings throughout; no network requests in DevTools beyond same-origin statics.
