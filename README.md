# redline — compare two documents, privately, in your browser

Compare two versions of a document and see exactly what changed — every word,
side by side. Works with **PDF, Word (.docx), OpenDocument (.odt), plain text
and Markdown**, in any combination.

**Nothing you open here leaves your device.** There is no server, no upload, no
account and no network request of any kind. The whole tool is a folder of static
files that runs inside your browser tab, which is what makes it usable for
documents you are not allowed to send anywhere.

**[Try it →](https://hegemann-technologies.github.io/redline/)**

![redline comparing two versions of a services agreement](docs/screenshot.png)

---

## What it does

- **Word-level redline.** Deleted text struck through on the left, inserted text
  underlined on the right, using a minimal-edit (Myers) diff — so a changed
  amount shows up as one changed word, not as a rewritten clause.
- **Any pair of formats.** A PDF against a Word file, an ODT against Markdown —
  whatever you have. Only the text is compared.
- **Page view for PDFs.** When both sides are PDFs, see the changes highlighted
  on the pages themselves, at the position they occupy in the signed copy.
- **A change list you can work through.** Numbered, classified, located by page
  or paragraph, with `j`/`k` to step through them.
- **A printable report.** One merged marked-up text plus the change list, opened
  in a new tab; your browser's Print command turns it into a PDF.
- **Works offline.** Install it once and it keeps working with the network off.

## Formats

| Format | Read | Notes |
| --- | --- | --- |
| `.pdf` | yes | Text layer only. Scans are detected and reported, never OCR'd. |
| `.docx` | yes | Tracked changes are shown as if accepted; tables in reading order. |
| `.odt` | yes | Same tracked-changes policy as `.docx`. |
| `.txt` | yes | Paragraphs split on blank lines. |
| `.md` | yes | Compared as raw source — `**bold**` is text, and a change to it is a change. |
| `.doc`, `.rtf`, `.pages` | no | Save as `.docx` first; the app says so when you try. |
| `.xlsx`, `.pptx`, `.ods` | no | Not text documents. |

## Quick start

```sh
git clone https://github.com/hegemann-technologies/redline.git
cd redline
./start.sh
```

`start.sh` serves the folder on `127.0.0.1` with `python3` or `node` — whichever
you have — and opens it. On macOS you can also double-click **Redline.command**
in Finder.

Opening `index.html` directly with `file://` does *not* work: browsers refuse to
load ES modules and web workers from file URLs. That is why there is a
one-command local server rather than a file to click.

### Install it as a desktop app

Open the app (locally or from the link above) in Chrome, Edge or Brave and use
**Install** in the address bar — or ⋮ → *Cast, save and share* → *Install page as
app*. You get a windowed app with its own icon that works with the network
switched off, because a service worker keeps every file it needs on your
machine.

To remove it: `chrome://apps` → right-click → *Remove*.

## Privacy

This is the whole point, so it is worth being precise about it.

- **No uploads.** Files are read with the browser's `FileReader` and stay in the
  tab's memory. Nothing is sent anywhere. Closing the tab is all the cleanup
  there is.
- **No network.** After the page has loaded, the app makes no requests at all —
  not for fonts, not for analytics, not for error reporting. There is no
  analytics code, no telemetry and no third-party script; pdf.js is vendored
  into this repository rather than loaded from a CDN.
- **No storage.** Nothing is written to disk, to local storage or to a database.
  The service worker caches the *application's own files* only — never your
  documents.
- **Verify it yourself.** Open DevTools → Network, compare two documents, and
  watch what happens: after the initial page load, nothing. Or turn the network
  off entirely and use it anyway.
- **Hosting.** The demo link is served by GitHub Pages, which sees that you
  requested the app, exactly as any web page would. Your documents are not part
  of that — clone the repository and run `./start.sh` if even the page request
  should stay on your network.

## Limitations

Worth knowing before you rely on it:

- **Scanned PDFs cannot be read.** A scan is a picture of text. redline says so
  rather than showing an empty comparison, but there is no OCR.
- **Text only.** Formatting, styles, colours, images, headers, footers,
  footnotes and comments are not compared. Two documents that differ only in
  font come out identical.
- **CJK PDFs may be garbled.** The predefined CJK character maps pdf.js needs
  are ~1.6 MB and are deliberately not vendored. PDFs with embedded fonts (the
  usual case) are fine; PDFs relying on a predefined CJK encoding are not.
- **PDF text order is reconstructed, not given.** A PDF stores glyphs at
  coordinates, not paragraphs. Multi-column layouts, tables and text in figures
  can come out in an order the eye would not choose.
- **Tracked changes are shown as accepted.** Insertions kept, deletions dropped.
  The app says which side had revision marks. Comparing "before and after
  accepting changes" in one file is not what this tool does.
- **Some parts of a document are not compared** — headers, footers, footnotes
  and comments by design, and anything in a part redline cannot read, such as a
  chart or an embedded object. Where text is dropped, it says so rather than
  leaving a silent hole. Body text, tables and text boxes *are* compared.
- **Password-protected files are refused.** Remove the password first; there is
  no decryption here.
- **A move looks like a deletion plus an insertion**, because that is what a
  minimal edit script contains. Nothing detects moved clauses.
- **Very large documents.** Files above 100 MB are refused outright. Two
  book-length documents will take a few seconds and a lot of memory.
- **Modern browsers only.** Chrome, Edge, Brave, Firefox and Safari, recent
  versions. It needs ES modules, module workers and `DecompressionStream`.

## How it works

```
index.html ──► src/app.js         state machine: intake → detect → extract → diff → render
                 │
                 ├─ detect.js     magic bytes → pdf / zip / ole2 / text
                 ├─ zip.js        minimal ZIP reader (DecompressionStream)
                 ├─ extractors/   pdf · docx · odt · text → one word stream each
                 ├─ diff.js       linear-space Myers word diff  (runs in diff-worker.js)
                 ├─ render-flow.js    two flowed columns, anchor-synchronised
                 ├─ render-layout.js  PDF pages on canvas with highlight overlays
                 └─ report.js     printable merged redline
```

Every extractor produces the same thing — a list of words, each knowing its
paragraph and, for PDFs, its box on the page — which is why any format can be
compared with any other, and why the diff, the renderers and the report do not
need to know where a document came from.

There is no build step, no bundler and no dependency to install. `vendor/pdfjs`
holds a copy of [pdf.js](https://mozilla.github.io/pdf.js/); see
[vendor/pdfjs/README.md](vendor/pdfjs/README.md) for exactly which files and
why.

## Development

```sh
node --test test/*.test.js        # unit tests: zip, diff, extractors, report, service worker
node test/fixtures/generate.js    # build the sample documents
node scripts/smoke.mjs test/browser/*.mjs   # end-to-end tests in headless Chrome
./start.sh                        # serve locally
```

Requires Node 22+ (for `DecompressionStream` and the test runner) and, for the
browser tests, Chrome or Chromium. There is nothing to install.

`test/MANUAL.md` is the checklist for the things a machine should not be trusted
to judge — how it looks, how it feels, and whether the errors are actually
helpful.

See [CONTRIBUTING.md](CONTRIBUTING.md) for how the code is organised and what a
change is expected to come with, and [SECURITY.md](SECURITY.md) for what counts
as a vulnerability in a tool like this one and how to report it. Short version:
if you can craft a document whose comparison disagrees with what Word or
Acrobat displays, we want to hear about it.

## Deployment

Pushing to `main` runs the tests and publishes the repository to GitHub Pages as
it is — there is nothing to build. All paths are relative, so it works from a
project subpath as readily as from a domain root.

Any static host works the same way: copy the folder. The only requirement is
HTTPS (or localhost), which the service worker needs.

### If you publish it somewhere else

The site's own address appears in `index.html` (the canonical link and the
`og:`/`twitter:` tags), `robots.txt`, `sitemap.xml` and `llms.txt`. Change them
together — `test/seo.test.js` fails if they disagree, which is there to stop a
move from quietly breaking link previews and sitemaps.

Discovery files, and what each is for:

| File | Read by |
| --- | --- |
| `robots.txt` | Crawlers. Everything is allowed, including the AI crawlers most sites block — there is no user content here to protect. |
| `sitemap.xml` | Search engines. One page, because the app is one page. |
| `llms.txt` | Language models: a plain-language summary of what this is and the answers to the questions people actually ask, so an assistant can describe it without scraping the DOM. |
| `AGENTS.md` | Coding agents working in the repository. |
| JSON-LD in `index.html` | `SoftwareApplication` and `FAQPage` structured data. |

The landing copy is deliberately in `index.html` as well as in `src/i18n.js`: a
page whose text only exists after JavaScript has run is a blank page to most of
the crawlers that feed answering assistants.

## Licence

[Apache-2.0](LICENSE). pdf.js is Apache-2.0 as well; its licence travels with
the vendored copy.

---

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/hegemann-mark-white.png">
  <img src="brand/hegemann-mark-black.png" alt="Hegemann Technologies" width="56" align="left" hspace="12">
</picture>

Made by **Hegemann Technologies**.
Brand assets and how to update them: [brand/README.md](brand/README.md).
