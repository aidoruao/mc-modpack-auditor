import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

/**
 * Minimal, synchronous, read-only ZIP reader (methods 0 = stored and 8 = deflate).
 *
 * Deliberately dependency-free so Stage 6 can scan every class entry in mods/*.jar
 * without spawning `unzip` once per entry. Entries are returned in central-directory
 * order; callers sort by name when deterministic traversal is required.
 * ZIP64 central-directory fields are honoured. Encrypted entries are not supported.
 */

export interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc32: number;
  compressed_size: number;
  uncompressed_size: number;
  local_header_offset: number;
}

export interface ZipArchive {
  path: string;
  entries: ZipEntry[];
  read(entry: ZipEntry): Buffer;
  readText(entry: ZipEntry): string;
  close(): void;
}

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const SMALL_FILE_LIMIT = 64 * 1024 * 1024;

interface Source {
  fd: number;
  size: number;
  whole: Buffer | null;
}

function readAt(source: Source, offset: number, length: number): Buffer {
  if (length === 0) return Buffer.alloc(0);
  if (offset < 0 || offset + length > source.size) {
    throw new Error(`zip read out of bounds: offset ${offset} length ${length} size ${source.size}`);
  }
  if (source.whole !== null) {
    return source.whole.subarray(offset, offset + length);
  }
  const out = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const n = readSync(source.fd, out, filled, length - filled, offset + filled);
    if (n <= 0) throw new Error(`zip read truncated at offset ${offset + filled}`);
    filled += n;
  }
  return out;
}

function findEocd(tail: Buffer): number {
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) !== EOCD_SIGNATURE) continue;
    const commentLength = tail.readUInt16LE(i + 20);
    if (i + 22 + commentLength === tail.length) return i;
  }
  // Some archives carry trailing bytes after the comment; accept the last plausible record.
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === EOCD_SIGNATURE) return i;
  }
  return -1;
}

interface CentralLocation {
  total_entries: number;
  cd_size: number;
  cd_offset: number;
}

function locateCentralDirectory(source: Source): CentralLocation {
  const tailLength = Math.min(source.size, 22 + 65535 + 20);
  const tail = readAt(source, source.size - tailLength, tailLength);
  const eocdIndex = findEocd(tail);
  if (eocdIndex < 0) throw new Error("not a zip archive: end-of-central-directory record not found");
  const eocdFileOffset = source.size - tailLength + eocdIndex;

  let totalEntries = tail.readUInt16LE(eocdIndex + 10);
  let cdSize = tail.readUInt32LE(eocdIndex + 12);
  let cdOffset = tail.readUInt32LE(eocdIndex + 16);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    if (eocdFileOffset < 20) throw new Error("zip64 locator missing");
    const locator = readAt(source, eocdFileOffset - 20, 20);
    if (locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) {
      throw new Error("zip64 locator signature mismatch");
    }
    const zip64EocdOffset = Number(locator.readBigUInt64LE(8));
    const record = readAt(source, zip64EocdOffset, 56);
    if (record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
      throw new Error("zip64 end-of-central-directory signature mismatch");
    }
    totalEntries = Number(record.readBigUInt64LE(32));
    cdSize = Number(record.readBigUInt64LE(40));
    cdOffset = Number(record.readBigUInt64LE(48));
  }

  return { total_entries: totalEntries, cd_size: cdSize, cd_offset: cdOffset };
}

interface ExtraParsed {
  zip64_uncompressed: number | null;
  zip64_compressed: number | null;
  zip64_local_offset: number | null;
}

function parseZip64Extra(
  extra: Buffer,
  needUncompressed: boolean,
  needCompressed: boolean,
  needOffset: boolean,
): ExtraParsed {
  const out: ExtraParsed = { zip64_uncompressed: null, zip64_compressed: null, zip64_local_offset: null };
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = extra.readUInt16LE(pos);
    const size = extra.readUInt16LE(pos + 2);
    const dataStart = pos + 4;
    const dataEnd = dataStart + size;
    if (dataEnd > extra.length) break;
    if (id === 0x0001) {
      let cursor = dataStart;
      if (needUncompressed && cursor + 8 <= dataEnd) {
        out.zip64_uncompressed = Number(extra.readBigUInt64LE(cursor));
        cursor += 8;
      }
      if (needCompressed && cursor + 8 <= dataEnd) {
        out.zip64_compressed = Number(extra.readBigUInt64LE(cursor));
        cursor += 8;
      }
      if (needOffset && cursor + 8 <= dataEnd) {
        out.zip64_local_offset = Number(extra.readBigUInt64LE(cursor));
      }
    }
    pos = dataEnd;
  }
  return out;
}

function parseCentralDirectory(cd: Buffer, expectedEntries: number): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let pos = 0;
  while (pos + 46 <= cd.length && cd.readUInt32LE(pos) === CENTRAL_SIGNATURE) {
    const flags = cd.readUInt16LE(pos + 8);
    const method = cd.readUInt16LE(pos + 10);
    const crc32 = cd.readUInt32LE(pos + 16);
    let compressedSize = cd.readUInt32LE(pos + 20);
    let uncompressedSize = cd.readUInt32LE(pos + 24);
    const nameLength = cd.readUInt16LE(pos + 28);
    const extraLength = cd.readUInt16LE(pos + 30);
    const commentLength = cd.readUInt16LE(pos + 32);
    const diskStart = cd.readUInt16LE(pos + 34);
    let localHeaderOffset = cd.readUInt32LE(pos + 42);

    const nameStart = pos + 46;
    const extraStart = nameStart + nameLength;
    const commentStart = extraStart + extraLength;
    if (commentStart + commentLength > cd.length) throw new Error("central directory entry overruns buffer");
    const name = cd.toString("utf8", nameStart, extraStart);

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff || diskStart === 0xffff) {
      const extra = cd.subarray(extraStart, commentStart);
      const z64 = parseZip64Extra(
        extra,
        uncompressedSize === 0xffffffff,
        compressedSize === 0xffffffff,
        localHeaderOffset === 0xffffffff,
      );
      if (z64.zip64_uncompressed !== null) uncompressedSize = z64.zip64_uncompressed;
      if (z64.zip64_compressed !== null) compressedSize = z64.zip64_compressed;
      if (z64.zip64_local_offset !== null) localHeaderOffset = z64.zip64_local_offset;
    }

    entries.push({ name, method, flags, crc32, compressed_size: compressedSize, uncompressed_size: uncompressedSize, local_header_offset: localHeaderOffset });
    pos = commentStart + commentLength;
    if (entries.length > expectedEntries && expectedEntries > 0) break;
  }
  return entries;
}

function readEntry(source: Source, entry: ZipEntry): Buffer {
  if ((entry.flags & 0x1) !== 0) throw new Error(`encrypted zip entry not supported: ${entry.name}`);
  const header = readAt(source, entry.local_header_offset, 30);
  if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    throw new Error(`bad local file header for ${entry.name}`);
  }
  const nameLength = header.readUInt16LE(26);
  const extraLength = header.readUInt16LE(28);
  const dataOffset = entry.local_header_offset + 30 + nameLength + extraLength;
  const raw = readAt(source, dataOffset, entry.compressed_size);
  if (entry.method === 0) {
    if (entry.uncompressed_size !== 0 && raw.length !== entry.uncompressed_size) {
      throw new Error(`stored entry size mismatch for ${entry.name}`);
    }
    return raw;
  }
  if (entry.method === 8) {
    const out = inflateRawSync(raw);
    if (entry.uncompressed_size !== 0 && out.length !== entry.uncompressed_size) {
      throw new Error(`inflated size mismatch for ${entry.name}: ${out.length} != ${entry.uncompressed_size}`);
    }
    return out;
  }
  throw new Error(`unsupported zip compression method ${entry.method} for ${entry.name}`);
}

function buildArchive(source: Source, label: string, closeFn: () => void): ZipArchive {
  const location = locateCentralDirectory(source);
  if (location.cd_offset + location.cd_size > source.size) {
    throw new Error("central directory extends past end of file");
  }
  const cd = readAt(source, location.cd_offset, location.cd_size);
  const entries = parseCentralDirectory(cd, location.total_entries);
  return {
    path: label,
    entries,
    read(entry: ZipEntry): Buffer {
      return readEntry(source, entry);
    },
    readText(entry: ZipEntry): string {
      return readEntry(source, entry).toString("utf8");
    },
    close: closeFn,
  };
}

export function openZip(filePath: string): ZipArchive {
  const fd = openSync(filePath, "r");
  try {
    const size = fstatSync(fd).size;
    let whole: Buffer | null = null;
    if (size <= SMALL_FILE_LIMIT) {
      whole = Buffer.allocUnsafe(size);
      let filled = 0;
      while (filled < size) {
        const n = readSync(fd, whole, filled, size - filled, filled);
        if (n <= 0) throw new Error("short read while loading zip archive");
        filled += n;
      }
    }
    const source: Source = { fd, size, whole };
    return buildArchive(source, filePath, () => closeSync(fd));
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** Open a ZIP archive whose bytes are already in memory (e.g. a jar-in-jar nested jar). */
export function openZipBuffer(buffer: Buffer, label: string): ZipArchive {
  const source: Source = { fd: -1, size: buffer.length, whole: buffer };
  return buildArchive(source, label, () => {});
}
