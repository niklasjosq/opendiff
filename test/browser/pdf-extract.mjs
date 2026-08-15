/**
 * Stage 3 scenario: the vendored pdf.js actually reads the generated PDFs in a
 * browser, with its worker, fonts and wasm all loading from this origin.
 *
 * The reconstruction arithmetic is covered by `test/pdf.test.js` under Node;
 * this covers the half that only exists in a browser.
 */

export const name = 'pdf-extract';

export async function run(page) {
  const result = await page.eval(`(async () => {
    const { extractPdf, openPdf } = await import('/src/extractors/pdf.js');
    const { plainText } = await import('/src/extractors/common.js');

    const load = async (name) => {
      const response = await fetch('/test/fixtures/generated/' + name);
      if (!response.ok) throw new Error(name + ': HTTP ' + response.status);
      return new Uint8Array(await response.arrayBuffer());
    };

    const v1 = await extractPdf(await load('agreement-v1.pdf'));
    const scanned = await extractPdf(await load('scanned.pdf'));

    let pageCount = 0;
    const long = await extractPdf(await load('long-v1.pdf'), {
      onProgress: (n, total) => { pageCount = total; },
    });

    return {
      text: plainText(v1),
      words: v1.words.length,
      pages: v1.pageCount,
      pageBoxes: v1.pages.map((p) => [Math.round(p.width), Math.round(p.height)]),
      firstWord: v1.words[0],
      scannedEmpty: scanned.textLayerEmpty,
      scannedWarnings: scanned.warnings.map((w) => w.code),
      longPages: long.pageCount,
      progressTotal: pageCount,
      longText: plainText(long).slice(0, 60),
    };
  })()`);

  // ---- the agreement -----------------------------------------------------
  if (!/SERVICES AGREEMENT/.test(result.text)) {
    throw new Error(`heading missing from extracted text:\n${result.text.slice(0, 200)}`);
  }
  for (const phrase of ['EUR 4,500', 'thirty (30) days', 'Frankfurt am Main', 'twelve (12) months']) {
    if (!result.text.includes(phrase)) throw new Error(`"${phrase}" was not extracted`);
  }
  if (result.words < 150) throw new Error(`only ${result.words} words extracted`);
  if (result.pages !== 1) throw new Error(`expected a 1-page fixture, got ${result.pages}`);
  if (result.pageBoxes[0][0] !== 595 || result.pageBoxes[0][1] !== 842) {
    throw new Error(`page size came back as ${result.pageBoxes[0]}`);
  }

  // ---- word geometry -----------------------------------------------------
  const first = result.firstWord;
  if (!first || first.page !== 1 || !(first.width > 0) || !(first.height > 0)) {
    throw new Error(`first word has no usable box: ${JSON.stringify(first)}`);
  }
  if (Math.abs(first.x - 72) > 2) throw new Error(`first word x=${first.x}, expected the 72pt margin`);

  // ---- a scan ------------------------------------------------------------
  if (!result.scannedEmpty) throw new Error('a PDF with no text operators should report an empty text layer');
  if (!result.scannedWarnings.includes('scannedPdf')) {
    throw new Error(`scanned PDF warnings: ${result.scannedWarnings.join(', ')}`);
  }

  // ---- a long document ---------------------------------------------------
  if (result.longPages < 100) throw new Error(`the long fixture has only ${result.longPages} pages`);
  if (result.progressTotal !== result.longPages) throw new Error('progress did not report the page count');
  if (!/Clause 1\./.test(result.longText)) throw new Error(`long text starts: ${result.longText}`);

  // ---- privacy -----------------------------------------------------------
  const origin = new URL(page.logs.requests[0]).origin;
  const offOrigin = page.logs.requests.filter((u) => !u.startsWith(origin) && !u.startsWith('blob:'));
  if (offOrigin.length) throw new Error(`off-origin requests: ${offOrigin.join(', ')}`);
}
