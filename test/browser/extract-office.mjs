/**
 * Stage 3 scenario: the .docx and .odt extractors work against the browser's
 * real `DOMParser`, not just the parser the Node tests use.
 *
 * That is the whole point of the documented DOM subset in
 * `src/extractors/common.js`, so it needs proving in a browser: same fixtures,
 * same expectations, real `Document` objects — and the three formats of the
 * same agreement must extract to the same words.
 */

export const name = 'extract-office';

export async function run(page) {
  const result = await page.eval(`(async () => {
    const { openZip } = await import('/src/zip.js');
    const { extractDocx } = await import('/src/extractors/docx.js');
    const { extractOdt } = await import('/src/extractors/odt.js');
    const { extractText } = await import('/src/extractors/text.js');
    const { plainText } = await import('/src/extractors/common.js');

    const load = async (name) => {
      const response = await fetch('/test/fixtures/generated/' + name);
      if (!response.ok) throw new Error(name + ': HTTP ' + response.status);
      return new Uint8Array(await response.arrayBuffer());
    };

    const parse = (xml) => {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const error = doc.querySelector('parsererror');
      if (error) throw new Error('XML parse error: ' + error.textContent.slice(0, 120));
      return doc;
    };

    const readDocx = async (name) => {
      const zip = await openZip(await load(name));
      return extractDocx(parse(await zip.readText('word/document.xml')));
    };
    const readOdt = async (name) => {
      const zip = await openZip(await load(name));
      return extractOdt(parse(await zip.readText('content.xml')));
    };

    const docx = await readDocx('agreement-v1.docx');
    const odt = await readOdt('agreement-v1.odt');
    const txt = extractText(await load('agreement-v1.txt'), { format: 'txt' });
    const tracked = await readDocx('agreement-tracked.docx');
    const table = await readDocx('schedule-v1.docx');

    const words = (extraction) => extraction.words.map((w) => w.text);

    // Documents that render one thing and invite a careless reader to extract
    // another. What matters here is that the BROWSER's DOMParser resolves
    // namespaces the way the extractors expect.
    const decoyDocx = await readDocx('decoy-body.docx');
    const decoyOdt = await readOdt('decoy-body.odt');
    const boxed1 = await readDocx('textbox-v1.docx');
    const boxed2 = await readDocx('textbox-v2.docx');

    let encryptedError = null;
    try {
      const zip = await openZip(await load('encrypted.docx'));
      await zip.readText('word/document.xml');
    } catch (err) {
      encryptedError = err.code || err.name;
    }

    let damagedError = null;
    try {
      await openZip(await load('damaged.docx'));
    } catch (err) {
      damagedError = err.code || err.name;
    }

    return {
      docxText: plainText(docx),
      docxKinds: docx.paragraphs.map((p) => p.kind).join(','),
      sameAsOdt: JSON.stringify(words(docx)) === JSON.stringify(words(odt)),
      sameAsTxt: JSON.stringify(words(docx)) === JSON.stringify(words(txt)),
      odtHeadings: odt.paragraphs.filter((p) => p.kind === 'h').length,
      trackedText: plainText(tracked),
      trackedFlag: tracked.trackedChanges,
      untrackedFlag: docx.trackedChanges,
      tableText: plainText(table),
      decoyDocx: plainText(decoyDocx),
      decoyOdt: plainText(decoyOdt),
      boxed1: plainText(boxed1),
      boxed2: plainText(boxed2),
      encryptedError,
      damagedError,
    };
  })()`);

  if (!/SERVICES AGREEMENT/.test(result.docxText)) {
    throw new Error(`docx text starts: ${result.docxText.slice(0, 120)}`);
  }
  if (!result.docxKinds.startsWith('h,h,p')) {
    throw new Error(`paragraph kinds from the real DOMParser: ${result.docxKinds}`);
  }
  if (!result.sameAsOdt) throw new Error('the same agreement extracted differently from .docx and .odt');
  if (!result.sameAsTxt) throw new Error('the same agreement extracted differently from .docx and .txt');
  if (result.odtHeadings !== 6) throw new Error(`expected 6 headings in the .odt, got ${result.odtHeadings}`);

  // Tracked changes: shown as if accepted.
  if (!result.trackedText.includes('EUR 5,200')) throw new Error('a tracked insertion was dropped');
  if (result.trackedText.includes('EUR 4,500')) throw new Error('a tracked deletion was kept');
  if (result.trackedFlag !== true) throw new Error('the tracked-changes flag was not set');
  if (result.untrackedFlag !== false) throw new Error('a clean document was flagged as tracked');

  if (!/Service\nRate\nAdvisory\nEUR 250 per hour/.test(result.tableText)) {
    throw new Error(`table came out in the wrong order:\n${result.tableText}`);
  }

  if (result.encryptedError !== 'encrypted') {
    throw new Error(`encrypted entry reported as: ${result.encryptedError}`);
  }
  if (!result.damagedError) throw new Error('a damaged archive was accepted');

  // A decoy body must not be read, in either format. LibreOffice renders the
  // real body of both fixtures — anything else here means we would be
  // comparing text the recipient never sees.
  for (const [format, text] of [['docx', result.decoyDocx], ['odt', result.decoyOdt]]) {
    if (!/REAL/.test(text)) {
      throw new Error(`the ${format} decoy body was compared instead of the real one: ${text}`);
    }
    if (/DECOY/.test(text)) throw new Error(`decoy text leaked into the ${format} comparison: ${text}`);
  }

  // Text a word processor lays out in a box is part of the document.
  if (!result.boxed1.includes('EUR 5,000') || !result.boxed2.includes('EUR 95,000')) {
    throw new Error(`text box content missing:\n  v1: ${result.boxed1}\n  v2: ${result.boxed2}`);
  }
  if (result.boxed1 === result.boxed2) throw new Error('the two text boxes came out identical');
}
