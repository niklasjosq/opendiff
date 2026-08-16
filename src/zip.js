/**
 * Minimal ZIP reader — enough of the format to open a .docx or .odt, and
 * nothing more.
 *
 * Reads the end-of-central-directory record, then the central directory, then
 * individual entries on demand. Stored (method 0) and deflated (method 8)
 * entries are supported; deflate goes through the platform's
 * `DecompressionStream('deflate-raw')`, which both browsers and Node 22 have,
 * so there is no bundled inflate implementation to audit.
 *
 * Deliberately unsupported, each with its own error code so the UI can say
 * something useful: encryption, and compression methods nobody puts in an
 * office document.
 *
 * Pure apart from `DecompressionStream`, so `node --test` exercises the same
 * code the browser runs.
 */

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;

const EOCD_MIN_SIZE = 22;
const MAX_COMMENT = 0xffff;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const FLAG_UTF8_NAMES = 0x0800;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

/** A problem with the archive itself, carrying a code the UI can branch on. */
export class ZipError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'ZipError';
    this.code = code;
  }
}

/**
 * @typedef {object} ZipEntry
 * @property {string} name
 * @property {number} method
 * @property {number} flags
 * @property {number} compressedSize
 * @property {number} uncompressedSize
 * @property {number} crc32
 * @property {number} localHeaderOffset
 * @property {boolean} isDirectory
 */

/**
 * @typedef {object} Zip
 * @property {() => string[]} names
 * @property {(name: string) => boolean} has
 * @property {(name: string) => ZipEntry|undefined} entry
 * @property {(name: string) => Promise<Uint8Array>} read
 * @property {(name: string) => Promise<string>} readText
 */

// ───────────────────────────  byte helpers  ───────────────────────────

/** ZIP is little-endian throughout. */
const u16 = (view, off) => view.getUint16(off, true);
const u32 = (view, off) => view.getUint32(off, true);
/** 64-bit fields are only ever sizes/offsets, so Number is safe up to 2^53. */
const u64 = (view, off) => {
  const value = view.getBigUint64(off, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ZipError('too-large', 'the archive declares an implausibly large entry');
  }
  return Number(value);
};

const utf8 = new TextDecoder('utf-8');

/**
 * Entry names are UTF-8 when flag bit 11 is set, and otherwise nominally
 * CP437. Office and OpenDocument writers only ever use ASCII names for the
 * parts we read, so the fallback decodes the bytes as Latin-1 — right for
 * ASCII, and never throws on the rest.
 */
function decodeName(bytes, flags) {
  if (flags & FLAG_UTF8_NAMES) return utf8.decode(bytes);
  let out = '';
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

// ───────────────────────────  CRC-32  ───────────────────────────

let crcTable = null;

function crc32Table() {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  return crcTable;
}

/**
 * CRC-32 (IEEE), the checksum ZIP stores per entry. Used to turn silent
 * corruption into a clear error message.
 * @param {Uint8Array} bytes
 * @returns {number}
 */
export function crc32(bytes) {
  const table = crc32Table();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ───────────────────────────  directory parsing  ───────────────────────────

/**
 * Find the end-of-central-directory record by scanning backwards; it sits at
 * the very end unless the archive has a comment (up to 64 KB).
 */
function findEocd(view) {
  const start = Math.max(0, view.byteLength - (EOCD_MIN_SIZE + MAX_COMMENT));
  for (let offset = view.byteLength - EOCD_MIN_SIZE; offset >= start; offset--) {
    if (u32(view, offset) !== SIG_EOCD) continue;
    // Guard against the signature turning up inside file data: the comment
    // length must account for exactly the remaining bytes.
    if (offset + EOCD_MIN_SIZE + u16(view, offset + 20) === view.byteLength) return offset;
  }
  throw new ZipError('no-eocd', 'it does not end with a ZIP directory');
}

/**
 * Resolve the central directory's location and size, following the ZIP64
 * records when the 32-bit fields are saturated (large .docx files hit this).
 */
function readDirectoryLocation(view) {
  const eocd = findEocd(view);
  let entryCount = u16(view, eocd + 10);
  let size = u32(view, eocd + 12);
  let offset = u32(view, eocd + 16);

  const needsZip64 = entryCount === 0xffff || size === 0xffffffff || offset === 0xffffffff;
  if (!needsZip64) return { entryCount, offset, size };

  const locator = eocd - 20;
  if (locator < 0 || u32(view, locator) !== SIG_EOCD64_LOCATOR) {
    throw new ZipError('no-zip64', 'it needs a ZIP64 directory that is missing');
  }
  const eocd64 = u64(view, locator + 8);
  if (eocd64 < 0 || eocd64 + 56 > view.byteLength || u32(view, eocd64) !== SIG_EOCD64) {
    throw new ZipError('no-zip64', 'its ZIP64 directory is missing or damaged');
  }
  entryCount = u64(view, eocd64 + 32);
  size = u64(view, eocd64 + 40);
  offset = u64(view, eocd64 + 48);
  return { entryCount, offset, size };
}

/**
 * ZIP64 moves saturated sizes and offsets into extra field 0x0001, in a fixed
 * order but only for the fields that were saturated.
 */
function applyZip64Extra(entry, extra) {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let pos = 0;
  while (pos + 4 <= extra.byteLength) {
    const id = u16(view, pos);
    const size = u16(view, pos + 2);
    if (pos + 4 + size > extra.byteLength) break;
    if (id === 0x0001) {
      let field = pos + 4;
      const take = () => {
        const value = u64(view, field);
        field += 8;
        return value;
      };
      if (entry.uncompressedSize === 0xffffffff && field + 8 <= pos + 4 + size) entry.uncompressedSize = take();
      if (entry.compressedSize === 0xffffffff && field + 8 <= pos + 4 + size) entry.compressedSize = take();
      if (entry.localHeaderOffset === 0xffffffff && field + 8 <= pos + 4 + size) entry.localHeaderOffset = take();
      break;
    }
    pos += 4 + size;
  }
}

/**
 * Walk the central directory into a name → entry map.
 * @returns {Map<string, ZipEntry>}
 */
function readCentralDirectory(bytes, view, { entryCount, offset, size }) {
  if (offset < 0 || offset + size > bytes.byteLength) {
    throw new ZipError('truncated', 'the file is truncated — its directory points past the end');
  }

  const entries = new Map();
  let pos = offset;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > bytes.byteLength || u32(view, pos) !== SIG_CENTRAL) {
      throw new ZipError('bad-directory', `its directory entry ${i + 1} is not where it should be`);
    }
    const flags = u16(view, pos + 8);
    const nameLength = u16(view, pos + 28);
    const extraLength = u16(view, pos + 30);
    const commentLength = u16(view, pos + 32);
    const name = decodeName(bytes.subarray(pos + 46, pos + 46 + nameLength), flags);

    /** @type {ZipEntry} */
    const entry = {
      name,
      flags,
      method: u16(view, pos + 10),
      crc32: u32(view, pos + 16),
      compressedSize: u32(view, pos + 20),
      uncompressedSize: u32(view, pos + 24),
      localHeaderOffset: u32(view, pos + 42),
      isDirectory: name.endsWith('/'),
    };
    if (extraLength) {
      applyZip64Extra(entry, bytes.subarray(pos + 46 + nameLength, pos + 46 + nameLength + extraLength));
    }
    // Two entries with the same name is malformed, and readers disagree about
    // which one is real: Word and LibreOffice refuse the file outright, while
    // `unzip` extracts both and macOS's previewer quietly takes the last. A
    // document that shows different text depending on who opens it is not
    // something to guess at, so it is refused here too.
    if (entries.has(name)) {
      throw new ZipError('duplicate-entry', `it contains two entries named “${name}”`);
    }
    entries.set(name, entry);
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

// ───────────────────────────  entry reading  ───────────────────────────

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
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

/**
 * Locate an entry's payload. The local header repeats the name and extra
 * fields — and may disagree with the central directory about their lengths —
 * so the data offset has to be computed from the local header, while the sizes
 * come from the central directory (the only place they are reliable when a
 * data descriptor is used).
 */
function dataRange(bytes, view, entry) {
  const at = entry.localHeaderOffset;
  if (at + 30 > bytes.byteLength || u32(view, at) !== SIG_LOCAL) {
    throw new ZipError('bad-entry', `the entry “${entry.name}” is not where the directory says it is`);
  }
  const start = at + 30 + u16(view, at + 26) + u16(view, at + 28);
  const end = start + entry.compressedSize;
  if (end > bytes.byteLength) {
    throw new ZipError('truncated', `the entry “${entry.name}” runs past the end of the file`);
  }
  return { start, end };
}

/**
 * Open an archive: parses the directory eagerly (cheap), decompresses entries
 * lazily, and caches what it has decompressed.
 *
 * @param {Uint8Array|ArrayBuffer} input
 * @returns {Promise<Zip>}
 */
export async function openZip(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < EOCD_MIN_SIZE) throw new ZipError('too-small', 'it is too small to be a ZIP file');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = readCentralDirectory(bytes, view, readDirectoryLocation(view));
  const cache = new Map();

  /** @type {Zip} */
  const zip = {
    names: () => Array.from(entries.keys()),
    has: (name) => entries.has(name),
    entry: (name) => entries.get(name),

    async read(name) {
      if (cache.has(name)) return cache.get(name);

      const entry = entries.get(name);
      if (!entry) throw new ZipError('missing-entry', `it has no “${name}” inside`);
      if (entry.flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) {
        throw new ZipError('encrypted', `the entry “${name}” is encrypted`);
      }

      const { start, end } = dataRange(bytes, view, entry);
      const raw = bytes.subarray(start, end);

      let out;
      if (entry.method === METHOD_STORE) {
        out = raw.slice();
      } else if (entry.method === METHOD_DEFLATE) {
        try {
          out = await inflateRaw(raw);
        } catch (err) {
          throw new ZipError('bad-deflate', `the entry “${name}” could not be decompressed (${err.message})`);
        }
      } else {
        throw new ZipError('bad-method', `the entry “${name}” uses compression method ${entry.method}`);
      }

      // The CRC is the only integrity check ZIP gives us; a mismatch means the
      // file is damaged, and every downstream parser would fail confusingly.
      if (entry.crc32 !== 0 && crc32(out) !== entry.crc32) {
        throw new ZipError('bad-crc', `the entry “${name}” is damaged (checksum mismatch)`);
      }

      cache.set(name, out);
      return out;
    },

    async readText(name) {
      return utf8.decode(await zip.read(name));
    },
  };

  return zip;
}
