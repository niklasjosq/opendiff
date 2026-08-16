# Manual test checklist

The automated tests cover behaviour. This covers judgement: whether it looks
right, feels right, and says something useful when it cannot help.

Work through it before a release, on a real machine, with a real document you
know well.

```sh
node test/fixtures/generate.js   # sample documents used below
./start.sh
```

---

## 1. Launching

- [ ] `./start.sh` opens the app. On macOS with Chrome installed it opens in an
      app-mode window (no tabs, no address bar).
- [ ] `./start.sh --no-browser` prints a URL that works when pasted in.
- [ ] Double-clicking `Redline.command` in Finder works.
- [ ] Ctrl-C stops the server and leaves no process behind (`pgrep -f serve`).
- [ ] With `python3` renamed away, it falls back to `node`; with neither, the
      message explains what to install.

## 2. Intake

- [ ] Drag a file over a drop zone: it highlights. Drag out: it stops.
- [ ] Dropping a file outside the drop zones does **not** navigate away.
- [ ] Clicking a drop zone opens the file picker; so does Tab-to-focus + Enter.
- [ ] The badge shows the right format for `.pdf`, `.docx`, `.odt`, `.txt`,
      `.md` — including for a file with a wrong or missing extension.
- [ ] "Remove" clears a slot and disables **Compare**.
- [ ] Dropping a second file replaces the first.

## 3. Comparing

Use the generated fixtures, then a real document of your own.

- [ ] `agreement-v1.docx` vs `agreement-v2.docx`: eight changes, in the order
      they occur, correctly classified as added / deleted / changed.
- [ ] The redline reads correctly: only the changed words are marked, and
      unchanged text is untouched on both sides.
- [ ] `agreement-v1.txt` vs `agreement-v2.md`: same changes, plus a notice that
      Markdown is compared as raw source.
- [ ] `agreement-v1.docx` vs `agreement-v2.odt`: same changes, plus a
      mixed-format notice.
- [ ] `agreement-v1.pdf` vs `agreement-v2.pdf`: same changes; the change list
      says *Page 1* rather than *Paragraph n*.
- [ ] `agreement-v1.pdf` vs `agreement-v2.docx`: works, and page view stays
      disabled.
- [ ] `schedule-v1.docx` vs `schedule-v2.docx`: the added table row is found and
      cells read across, then down.
- [ ] `agreement-tracked.docx`: the tracked-changes notice appears and the text
      shown is the document with all changes accepted.
- [ ] Comparing a file with itself says the documents are identical.
- [ ] `textbox-v1.docx` vs `textbox-v2.docx`: the fee inside the text box is
      compared, and the change is found. Open both in Word to confirm the box
      is what the reader sees.
- [ ] `decoy-body.docx` and `decoy-body.odt`: the text shown is the one Word and
      LibreOffice render (it starts with "REAL"), never the decoy.

## 4. Reading the result

- [ ] Scrolling one column moves the other so the same clause stays level — all
      the way to the bottom, not just at the top.
- [ ] Text is selectable and copies as plain text.
- [ ] Clicking a change in the sidebar jumps to it in both columns and outlines
      it.
- [ ] `j`/`k` (and `n`/`p`) step through changes and wrap around; the counter
      keeps up; the sidebar scrolls to follow.
- [ ] Zoom in and out: the text resizes, sync scrolling still lines up, `0`
      resets to 100%.
- [ ] Collapsing the sidebar gives the columns the space.
- [ ] Resizing the window (and a narrow window) leaves the layout usable.

## 5. Page view (PDF vs PDF)

- [ ] Pages render, right way up, sharp on a HiDPI screen.
- [ ] Highlights sit **on** the changed words, not beside them, at every zoom
      level.
- [ ] `long-v1.pdf` vs `long-v2.pdf` (120 pages) opens promptly; only nearby
      pages render — watch memory in the task manager while scrolling.
- [ ] Jumping to the last change scrolls there and renders that page.
- [ ] Switching Text ↔ Pages keeps the current change selected.

## 6. Errors

Each of these should name the problem and say what to do about it:

- [ ] `legacy.doc` → legacy `.doc` or password-protected Office file.
- [ ] `encrypted.docx` → password-protected.
- [ ] `damaged.docx` → damaged file.
- [ ] `numbers.ods` → not a text document.
- [ ] `scanned.pdf` → no text layer, most likely a scan (and no OCR claim).
- [ ] An empty file, an image, a `.zip` of something else.
- [ ] A password-protected PDF.
- [ ] Escape and **Dismiss** both close the error; the app stays usable.

## 7. Report

- [ ] **Export report** opens a new tab with the merged redline.
- [ ] Deletions are struck through, insertions underlined; the change list is
      numbered and located.
- [ ] Print preview (⌘P): sensible margins, nothing clipped, no colour needed to
      read it, the on-screen hint is not printed.
- [ ] "Save as PDF" produces a usable file.
- [ ] With pop-ups blocked, the app says so rather than doing nothing.

## 8. Privacy

- [ ] DevTools → Network, then compare two documents: no request after the
      initial page load. Nothing at all to another origin.
- [ ] DevTools → Application → Storage: no document content in local storage,
      IndexedDB or cookies. The only cache is `redline-v…`, holding the app's
      own files.

## 9. Install and offline

- [ ] Chrome shows **Install** in the address bar; installing gives a windowed
      app with the redline icon.
- [ ] The installed app opens documents and compares them.
- [ ] DevTools → Network → *Offline*, then reload: the app loads, and a
      comparison — including a PDF one, which needs pdf.js and its fonts — still
      works.
- [ ] Better still: stop `start.sh` entirely and reload the installed app.
- [ ] After bumping `CACHE_VERSION`, a reload picks up the new version and
      Application → Cache Storage holds one cache, not two.

## 10. Browsers

Repeat §3 and §4 in each:

- [ ] Chrome / Edge / Brave
- [ ] Firefox
- [ ] Safari
- [ ] Dark mode and light mode both legible; `prefers-reduced-motion` respected.
