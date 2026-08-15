/**
 * Test-only ZIP writer.
 *
 * `src/zip.js` only reads, so the tests need something to read *from*. This
 * writes the byte layout by hand — including the awkward variants (data
 * descriptors, the encryption flag, ZIP64) — so the reader is exercised
 * against archives with known-good and known-bad structure rather than against
 * whatever a system `zip` binary happens to emit.
 *
 * Also used by `test/fixtures/generate.js` to build .docx and .odt fixtures.
 */

import { crc32 } from '../../src/zip.js';

const SIG_LOCAL = 0x04034b50;
const SIG_DESCRIPTOR = 0x08074b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const encoder = new TextEncoder();

/** Growable little-endian byte buffer. */
class Writer {
  constructor() {
    this.bytes = new Uint8Array(1024);
    this.length = 0;
  }

  #room(extra) {
    if (this.length + extra <= this.bytes.length) return;
    let size = this.bytes.length * 2;
    while (size < this.length + extra) size *= 2;
    const grown = new Uint8Array(size);
    grown.set(this.bytes.subarray(0, this.length));
    this.bytes = grown;
  }

  u16(value) {
    this.#room(2);
    this.bytes[this.length++] = value & 0xff;
    this.bytes[this.length++] = (value >>> 8) & 0xff;
    return this;
  }

  u32(value) {
    this.#room(4);
    this.bytes[this.length++] = value & 0xff;
    this.bytes[this.length++] = (value >>> 8) & 0xff;
    this.bytes[this.length++] = (value >>> 16) & 0xff;
    this.bytes[this.length++] = (value >>> 24) & 0xff;
    return this;
  }

  raw(data) {
    this.#room(data.length);
    this.bytes.set(data, this.length);
    this.length += data.length;
    return this;
  }

  finish() {
    return this.bytes.slice(0, this.length);
  }
}

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const chunks = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const toBytes = (data) => (typeof data === 'string' ? encoder.encode(data) : data);

/**
 * Build a ZIP archive.
 *
 * @param {Array<{
 *   name: string,
 *   data: string|Uint8Array,
 *   method?: 'store'|'deflate',
 *   dataDescriptor?: boolean,  put sizes after the data, as streaming writers do
 *   encrypted?: boolean,       set the encryption flag (without encrypting)
 *   utf8?: boolean,            set the UTF-8 name flag
 *   crcOverride?: number,      write a deliberately wrong checksum
 * }>} entries
 * @param {{comment?: string}} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function buildZip(entries, options = {}) {
  const out = new Writer();
  const central = [];

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const raw = toBytes(entry.data);
    const deflated = entry.method === 'deflate';
    const payload = deflated ? await deflateRaw(raw) : raw;
    const checksum = entry.crcOverride ?? crc32(raw);

    let flags = 0;
    if (entry.dataDescriptor) flags |= 0x0008;
    if (entry.encrypted) flags |= 0x0001;
    if (entry.utf8) flags |= 0x0800;

    const localOffset = out.length;
    out.u32(SIG_LOCAL).u16(20).u16(flags).u16(deflated ? 8 : 0).u16(0).u16(0);
    if (entry.dataDescriptor) {
      // A streaming writer does not know these yet, so it writes zeros here.
      out.u32(0).u32(0).u32(0);
    } else {
      out.u32(checksum).u32(payload.length).u32(raw.length);
    }
    out.u16(name.length).u16(0).raw(name).raw(payload);
    if (entry.dataDescriptor) {
      out.u32(SIG_DESCRIPTOR).u32(checksum).u32(payload.length).u32(raw.length);
    }

    central.push({ entry, name, flags, deflated, checksum, payload, raw, localOffset });
  }

  const directoryOffset = out.length;
  for (const item of central) {
    out
      .u32(SIG_CENTRAL)
      .u16(20)
      .u16(20)
      .u16(item.flags)
      .u16(item.deflated ? 8 : 0)
      .u16(0)
      .u16(0)
      .u32(item.checksum)
      .u32(item.payload.length)
      .u32(item.raw.length)
      .u16(item.name.length)
      .u16(0)
      .u16(0)
      .u16(0)
      .u16(0)
      .u32(0)
      .u32(item.localOffset)
      .raw(item.name);
  }
  const directorySize = out.length - directoryOffset;

  const comment = encoder.encode(options.comment || '');
  out
    .u32(SIG_EOCD)
    .u16(0)
    .u16(0)
    .u16(central.length)
    .u16(central.length)
    .u32(directorySize)
    .u32(directoryOffset)
    .u16(comment.length)
    .raw(comment);

  return out.finish();
}
