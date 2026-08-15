/**
 * Stage 1 scenario: the shell renders, files can be taken in, formats are
 * detected from magic bytes, and unreadable files explain themselves.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const name = 'intake';

/** Files that must be refused, and what the refusal has to tell the user. */
const REJECTED = [
  ['encrypted.docx', /password-protected/i],
  ['damaged.docx', /damaged/i],
  ['numbers.ods', /not a text document/i],
];

async function makeFixtures() {
  const dir = await mkdtemp(join(tmpdir(), 'redline-intake-'));
  const write = async (fileName, data) => {
    const path = join(dir, fileName);
    await writeFile(path, data);
    return path;
  };
  return {
    txt: await write('contract-v1.txt', 'The party of the first part.\n'),
    md: await write('contract-v2.md', '# Heading\n\nThe party of the second part.\n'),
    pdf: await write('doc.pdf', '%PDF-1.7\n%\xE2\xE3\xCF\xD3\ntrailer\n%%EOF\n'),
    doc: await write('legacy.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])),
    jpg: await write('scan.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x00, 0x01])),
    empty: await write('empty.txt', ''),
  };
}

export async function run(page, { shot, root }) {
  const fixtures = await makeFixtures();
  const generated = (file) => join(root, 'test/fixtures/generated', file);

  // ---- shell -------------------------------------------------------------
  const shell = await page.eval(`({
    compare: document.querySelector('#compare').textContent,
    compareDisabled: document.querySelector('#compare').disabled,
    hint: document.querySelector('#slot-a .dropzone__hint').textContent.trim(),
    browse: !!document.querySelector('#slot-a .dropzone__hint button'),
    titleA: document.querySelector('#slot-a .slot__title').textContent,
    titleB: document.querySelector('#slot-b .slot__title').textContent,
    stage: document.body.dataset.stage,
  })`);
  if (shell.compare !== 'Compare') throw new Error(`compare button says "${shell.compare}"`);
  if (!shell.compareDisabled) throw new Error('compare should start disabled');
  if (!shell.browse) throw new Error('drop zone is missing its "choose a file" button');
  if (shell.titleA !== 'Original' || shell.titleB !== 'Revised') {
    throw new Error(`slot titles are "${shell.titleA}"/"${shell.titleB}"`);
  }

  await shot('empty');

  // ---- text + markdown ---------------------------------------------------
  await page.setFiles('#slot-a .dropzone__input', [fixtures.txt]);
  await page.setFiles('#slot-b .dropzone__input', [fixtures.md]);
  await page.waitFor(`document.querySelector('#slot-b .filechip__format').textContent === 'Markdown'`, {
    label: 'markdown badge',
  });

  const filled = await page.eval(`({
    a: document.querySelector('#slot-a .filechip__format').textContent,
    aName: document.querySelector('#slot-a .filechip__name').textContent,
    b: document.querySelector('#slot-b .filechip__format').textContent,
    compareDisabled: document.querySelector('#compare').disabled,
  })`);
  if (filled.a !== 'Text') throw new Error(`.txt detected as "${filled.a}"`);
  if (filled.aName !== 'contract-v1.txt') throw new Error(`file name shows "${filled.aName}"`);
  if (filled.compareDisabled) throw new Error('compare should enable once both sides are readable');

  await shot('filled');

  // ---- pdf by magic bytes ------------------------------------------------
  await page.setFiles('#slot-a .dropzone__input', [fixtures.pdf]);
  await page.waitFor(`document.querySelector('#slot-a .filechip__format').textContent === 'PDF'`, {
    label: 'pdf badge',
  });

  // ---- legacy .doc → OLE2 message ---------------------------------------
  await page.setFiles('#slot-a .dropzone__input', [fixtures.doc]);
  await page.waitFor(`!document.querySelector('#errorpanel').hidden`, { label: 'ole2 error' });
  const ole2 = await page.eval(`({
    title: document.querySelector('#error-title').textContent,
    message: document.querySelector('#error-message').textContent,
    zoneError: document.querySelector('#slot-a .dropzone').classList.contains('is-error'),
    compareDisabled: document.querySelector('#compare').disabled,
  })`);
  if (!/legacy \.doc/.test(ole2.message) || !/password/i.test(ole2.message)) {
    throw new Error(`OLE2 message does not cover both cases: ${ole2.message}`);
  }
  if (!ole2.title.includes('legacy.doc')) throw new Error(`error title lost the file name: ${ole2.title}`);
  if (!ole2.zoneError) throw new Error('the drop zone should show an error state');
  if (!ole2.compareDisabled) throw new Error('compare must disable when a side failed');

  await shot('error');
  await page.eval(`document.querySelector('#error-dismiss').click()`);
  await page.waitFor(`document.querySelector('#errorpanel').hidden`, { label: 'error dismissed' });

  // ---- binary and empty --------------------------------------------------
  await page.setFiles('#slot-a .dropzone__input', [fixtures.jpg]);
  await page.waitFor(`!document.querySelector('#errorpanel').hidden`, { label: 'binary error' });
  const binary = await page.eval(`document.querySelector('#error-message').textContent`);
  if (!/not a document/i.test(binary)) throw new Error(`binary message: ${binary}`);
  await page.eval(`document.querySelector('#error-dismiss').click()`);

  await page.setFiles('#slot-a .dropzone__input', [fixtures.empty]);
  await page.waitFor(`!document.querySelector('#errorpanel').hidden`, { label: 'empty error' });
  const empty = await page.eval(`document.querySelector('#error-message').textContent`);
  if (!/empty/i.test(empty)) throw new Error(`empty-file message: ${empty}`);
  await page.eval(`document.querySelector('#error-dismiss').click()`);

  // ---- documents that have to be refused, with a reason ------------------
  for (const [file, expected] of REJECTED) {
    await page.setFiles('#slot-a .dropzone__input', [generated(file)]);
    await page.waitFor(`!document.querySelector('#errorpanel').hidden`, { label: `${file} rejected` });
    const message = await page.eval(`document.querySelector('#error-message').textContent`);
    if (!expected.test(message)) throw new Error(`${file} was refused with: ${message}`);
    await page.eval(`document.querySelector('#error-dismiss').click()`);
    await page.waitFor(`document.querySelector('#errorpanel').hidden`);
  }

  // A password-protected PDF looks like an ordinary PDF from the outside, so
  // it is only refused once pdf.js tries to open it — at comparison time.
  await page.setFiles('#slot-a .dropzone__input', [join(root, 'test/fixtures/encrypted.pdf')]);
  await page.setFiles('#slot-b .dropzone__input', [generated('agreement-v1.pdf')]);
  await page.waitFor(`!document.querySelector('#compare').disabled`);
  await page.eval(`document.querySelector('#compare').click()`);
  await page.waitFor(`!document.querySelector('#errorpanel').hidden`, { label: 'PDF password error' });
  const pdfPassword = await page.eval(`document.querySelector('#error-message').textContent`);
  if (!/password-protected/i.test(pdfPassword)) {
    throw new Error(`a password-protected PDF was reported as: ${pdfPassword}`);
  }
  await page.eval(`document.querySelector('#error-dismiss').click()`);
  await page.waitFor(`document.querySelector('#errorpanel').hidden`);

  // A scan is readable but has nothing in it — that is a notice at comparison
  // time, not a refusal at intake.
  await page.setFiles('#slot-a .dropzone__input', [generated('scanned.pdf')]);
  await page.setFiles('#slot-b .dropzone__input', [generated('agreement-v1.pdf')]);
  await page.waitFor(`document.querySelector('#slot-a .filechip__format').textContent === 'PDF'`);
  await page.eval(`document.querySelector('#compare').click()`);
  await page.waitFor(`document.body.dataset.stage === 'workspace'`, { label: 'scanned PDF compared' });
  const scanned = await page.eval(
    `[...document.querySelectorAll('.notice__text')].map((n) => n.textContent).join(' | ')`,
  );
  if (!/no text layer/.test(scanned)) throw new Error(`no scanned-PDF notice: ${scanned}`);
  if (/OCR/.test(scanned) && !/nothing here is OCR/.test(scanned)) {
    throw new Error('the scanned-PDF notice must not promise OCR');
  }
  await page.eval(`document.querySelector('#reset').click()`);
  await page.waitFor(`document.body.dataset.stage === 'intake'`);

  // ---- remove clears the slot -------------------------------------------
  await page.setFiles('#slot-a .dropzone__input', [fixtures.txt]);
  await page.waitFor(`document.querySelector('#slot-a .filechip__format').textContent === 'Text'`);
  await page.eval(`document.querySelector('#slot-a .filechip__remove').click()`);
  const cleared = await page.eval(`({
    hidden: document.querySelector('#slot-a .dropzone__file').hidden,
    compareDisabled: document.querySelector('#compare').disabled,
  })`);
  if (!cleared.hidden || !cleared.compareDisabled) throw new Error('remove did not clear the slot');

  // ---- privacy: nothing left the origin ---------------------------------
  const offOrigin = page.logs.requests.filter((u) => !u.startsWith(new URL(page.logs.requests[0]).origin));
  if (offOrigin.length) throw new Error(`off-origin requests: ${offOrigin.join(', ')}`);
}
