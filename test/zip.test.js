import assert from 'node:assert/strict';
import test from 'node:test';

import { ZipError, crc32, openZip } from '../src/zip.js';
import { buildZip } from './helpers/zip-writer.js';

const decoder = new TextDecoder();
const text = (bytes) => decoder.decode(bytes);

/** A body long enough that deflate actually shrinks it. */
const LOREM = 'The party of the first part shall indemnify the party of the second part. '.repeat(40);

test('crc32 matches the known check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('reads stored and deflated entries', async () => {
  const bytes = await buildZip([
    { name: 'mimetype', data: 'application/vnd.oasis.opendocument.text' },
    { name: 'content.xml', data: LOREM, method: 'deflate' },
    { name: 'META-INF/manifest.xml', data: '<manifest/>', method: 'deflate' },
  ]);

  const zip = await openZip(bytes);
  assert.deepEqual(zip.names(), ['mimetype', 'content.xml', 'META-INF/manifest.xml']);
  assert.equal(zip.has('content.xml'), true);
  assert.equal(zip.has('nope.xml'), false);
  assert.equal(text(await zip.read('mimetype')), 'application/vnd.oasis.opendocument.text');
  assert.equal(text(await zip.read('content.xml')), LOREM);
  assert.equal(await zip.readText('META-INF/manifest.xml'), '<manifest/>');

  // Deflate must actually have been used, or this test proves nothing.
  assert.ok(zip.entry('content.xml').compressedSize < LOREM.length / 2);
});

test('accepts an ArrayBuffer as well as a Uint8Array', async () => {
  const bytes = await buildZip([{ name: 'a.txt', data: 'hello' }]);
  const zip = await openZip(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  assert.equal(await zip.readText('a.txt'), 'hello');
});

test('round-trips binary data of every byte value', async () => {
  const data = new Uint8Array(4096);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7 + (i >> 5)) & 0xff;
  const zip = await openZip(
    await buildZip([
      { name: 'stored.bin', data },
      { name: 'deflated.bin', data, method: 'deflate' },
    ]),
  );
  assert.deepEqual(await zip.read('stored.bin'), data);
  assert.deepEqual(await zip.read('deflated.bin'), data);
});

test('reads entries written with a data descriptor', async () => {
  // Streaming writers leave the local header's sizes at zero and append them
  // after the data; the central directory is then the only reliable source.
  const zip = await openZip(
    await buildZip([
      { name: 'word/document.xml', data: LOREM, method: 'deflate', dataDescriptor: true },
      { name: 'word/styles.xml', data: 'plain', dataDescriptor: true },
    ]),
  );
  assert.equal(text(await zip.read('word/document.xml')), LOREM);
  assert.equal(text(await zip.read('word/styles.xml')), 'plain');
});

test('decodes UTF-8 entry names when the flag is set', async () => {
  const zip = await openZip(
    await buildZip([
      { name: 'Änderungen/übersicht.xml', data: 'x', utf8: true },
      { name: 'plain.xml', data: 'y' },
    ]),
  );
  assert.deepEqual(zip.names(), ['Änderungen/übersicht.xml', 'plain.xml']);
});

test('caches decompressed entries', async () => {
  const zip = await openZip(await buildZip([{ name: 'a.xml', data: LOREM, method: 'deflate' }]));
  const first = await zip.read('a.xml');
  const second = await zip.read('a.xml');
  assert.equal(first, second, 'the same buffer should come back on a second read');
});

test('rejects encrypted entries', async () => {
  const zip = await openZip(
    await buildZip([
      { name: 'word/document.xml', data: 'secret', encrypted: true },
      { name: 'word/settings.xml', data: 'fine' },
    ]),
  );
  // The directory is still readable — only reading the entry fails, which is
  // what lets the app detect the format before it reports the password error.
  assert.equal(await zip.readText('word/settings.xml'), 'fine');
  await assert.rejects(() => zip.read('word/document.xml'), (err) => {
    assert.ok(err instanceof ZipError);
    assert.equal(err.code, 'encrypted');
    return true;
  });
});

test('rejects unsupported compression methods', async () => {
  const bytes = await buildZip([{ name: 'a.xml', data: 'hello' }]);
  // Rewrite the method field in both the local header (offset 8) and the
  // central directory entry to 12 (bzip2), which we do not implement.
  const view = new DataView(bytes.buffer);
  view.setUint16(8, 12, true);
  const centralOffset = bytes.length - 22 - 46 - 'a.xml'.length;
  view.setUint16(centralOffset + 10, 12, true);

  const zip = await openZip(bytes);
  await assert.rejects(() => zip.read('a.xml'), (err) => err.code === 'bad-method');
});

test('detects a damaged entry through its checksum', async () => {
  const zip = await openZip(
    await buildZip([{ name: 'a.xml', data: 'the quick brown fox', crcOverride: 0x12345678 }]),
  );
  await assert.rejects(() => zip.read('a.xml'), (err) => err.code === 'bad-crc');
});

test('reports a missing entry by name', async () => {
  const zip = await openZip(await buildZip([{ name: 'a.xml', data: 'x' }]));
  await assert.rejects(() => zip.read('word/document.xml'), (err) => {
    assert.equal(err.code, 'missing-entry');
    assert.match(err.message, /word\/document\.xml/);
    return true;
  });
});

test('rejects a file with no end-of-directory record', async () => {
  await assert.rejects(() => openZip(new TextEncoder().encode('PK not really a zip file at all')), (err) => {
    assert.ok(err instanceof ZipError);
    assert.equal(err.code, 'no-eocd');
    return true;
  });
});

test('rejects a file that is too small to be an archive', async () => {
  await assert.rejects(() => openZip(new Uint8Array([0x50, 0x4b, 0x05, 0x06])), (err) => err.code === 'too-small');
});

test('rejects a truncated archive', async () => {
  const bytes = await buildZip([{ name: 'a.xml', data: LOREM, method: 'deflate' }]);
  // Keep the directory and its EOCD, but cut out the entry data they describe
  // by moving the whole tail forward — the offsets now point past the end.
  const cut = bytes.slice(0, 40);
  const tail = bytes.slice(bytes.length - 200);
  const damaged = new Uint8Array(cut.length + tail.length);
  damaged.set(cut);
  damaged.set(tail, cut.length);
  await assert.rejects(() => openZip(damaged));
});

test('rejects an archive whose directory does not start where it says', async () => {
  const bytes = await buildZip([{ name: 'a.xml', data: 'hello' }]);
  const view = new DataView(bytes.buffer);
  const eocd = bytes.length - 22;
  view.setUint32(eocd + 16, 3, true); // central directory offset → nonsense
  await assert.rejects(() => openZip(bytes), (err) => err.code === 'bad-directory');
});

test('finds the directory past a trailing comment', async () => {
  const zip = await openZip(
    await buildZip([{ name: 'a.xml', data: 'hello' }], { comment: 'x'.repeat(500) }),
  );
  assert.equal(await zip.readText('a.xml'), 'hello');
});

test('is not fooled by an EOCD signature inside file data', async () => {
  // A stored entry whose bytes happen to contain "PK\x05\x06".
  const payload = new Uint8Array(80);
  payload.set(new TextEncoder().encode('PK'), 20);
  const zip = await openZip(await buildZip([{ name: 'a.bin', data: payload }]));
  assert.deepEqual(await zip.read('a.bin'), payload);
});

test('handles an empty archive', async () => {
  const zip = await openZip(await buildZip([]));
  assert.deepEqual(zip.names(), []);
});

test('handles an empty entry', async () => {
  const zip = await openZip(
    await buildZip([
      { name: 'empty.txt', data: '' },
      { name: 'empty-deflated.txt', data: '', method: 'deflate' },
    ]),
  );
  assert.equal(await zip.readText('empty.txt'), '');
  assert.equal(await zip.readText('empty-deflated.txt'), '');
});

test('refuses an archive with two entries of the same name', async () => {
  // Readers disagree about which one is real — Word and LibreOffice reject the
  // file, unzip extracts both, macOS's previewer takes the last — so a file
  // that reads differently depending on who opens it is not accepted at all.
  const bytes = await buildZip([
    { name: 'word/document.xml', data: '<document>benign</document>' },
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'word/document.xml', data: '<document>altered</document>' },
  ]);
  await assert.rejects(() => openZip(bytes), (err) => {
    assert.ok(err instanceof ZipError);
    assert.equal(err.code, 'duplicate-entry');
    assert.match(err.message, /word\/document\.xml/);
    return true;
  });
});

test('an archive with distinct names is unaffected', async () => {
  const zip = await openZip(
    await buildZip([
      { name: 'word/document.xml', data: 'a' },
      { name: 'word/styles.xml', data: 'b' },
    ]),
  );
  assert.deepEqual(zip.names(), ['word/document.xml', 'word/styles.xml']);
});
