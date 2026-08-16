# Security policy

## Reporting

Please report anything you find privately, through GitHub's **Report a
vulnerability** button on the Security tab of this repository. Please do not
open a public issue for a vulnerability.

<!-- Before publishing: enable private vulnerability reporting in Settings →
     Code security, and add a contact address here if you want one. -->


Tell us what you found, how to reproduce it, and — if you can — attach the file
that triggers it. A crafted document is usually the whole proof, and a redline
tool is exactly the kind of program you should be suspicious of. We will
acknowledge within a few working days.

## What counts as a vulnerability here

redline has no server, no accounts and no data of its own, so the usual
categories mostly do not apply. Three things do, in order of severity:

1. **Anything that gets a document off the device.** A network request carrying
   document content, or content written anywhere it could later be read by
   something else, is the most serious class of bug this project can have. The
   app must make no request at all after the page has loaded.
2. **Anything that makes the comparison lie.** A document that renders one way
   in Word, LibreOffice or Acrobat and is compared as something else defeats
   the point of the tool: a change can be hidden from the person reviewing it.
   Both fixed issues in the initial release were of this kind — a decoy body
   element, and text in containers we did not read. If you can build a file
   whose comparison disagrees with what the reader displays, that is a
   vulnerability, and a valuable one.
3. **Code execution from a document.** Script or markup from a document that
   reaches the DOM as anything other than text, or a parser that can be made to
   do more than parse.

Denial of service is out of scope: a document that makes the tab busy or runs
it out of memory is a bug, and worth reporting as one, but it is not a security
issue. The tab is the user's own, and closing it is the whole remedy.

## What we do about it

There is no server to patch, so a fix means a new commit and a bumped
`CACHE_VERSION` in `sw.js`; anyone running an installed copy picks it up on
their next load. Fixes are described in the commit message, in plain terms, and
credited to the reporter unless they would rather not be.

## Supported versions

The tip of `main` is the only supported version. It has no dependencies to keep
up to date; the only third-party code is the vendored pdf.js in
`vendor/pdfjs`, whose version and provenance are recorded in
[vendor/pdfjs/README.md](vendor/pdfjs/README.md) and which is updated by hand.
