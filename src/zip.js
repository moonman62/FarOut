// A minimal single-entry ZIP reader for the one archive discovery needs. The House index is served
// only as a two-entry ZIP, and Node has no unzip in its standard library; this reads the central
// directory, picks an entry by suffix and inflates it. It is deliberately narrow: one entry, stored
// or deflated, no multi-disk, no encryption. Every read is bounds-checked so a truncated archive
// throws instead of returning a short buffer the parser would take for an empty index.

import { inflateRawSync } from "node:zlib";

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;

function bad(message) {
  throw new Error(`Index archive ${message}.`);
}

function u16(buffer, offset) {
  if (offset + 2 > buffer.length) bad("is truncated");
  return buffer.readUInt16LE(offset);
}

function u32(buffer, offset) {
  if (offset + 4 > buffer.length) bad("is truncated");
  return buffer.readUInt32LE(offset);
}

function endOfCentralDirectory(buffer) {
  const floor = Math.max(0, buffer.length - EOCD_MIN - MAX_COMMENT);
  for (let offset = buffer.length - EOCD_MIN; offset >= floor; offset--) {
    if (u32(buffer, offset) === EOCD) return offset;
  }
  return bad("has no central directory");
}

/**
 * Read the first entry whose name ends with `suffix` (case-insensitive).
 *
 * @param {Buffer} buffer the whole archive
 * @param {string} suffix e.g. ".xml"
 * @returns {{name:string, bytes:Buffer}}
 */
export function readZipEntry(buffer, suffix) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) bad("is empty");
  const end = endOfCentralDirectory(buffer);
  const count = u16(buffer, end + 10);
  if (!count) bad("holds no entries");
  let offset = u32(buffer, end + 16); // central directory offset
  const wanted = String(suffix).toLowerCase();

  for (let index = 0; index < count; index++) {
    if (u32(buffer, offset) !== CENTRAL) bad("has a malformed central directory");
    const method = u16(buffer, offset + 10);
    const compressedSize = u32(buffer, offset + 20);
    const nameLength = u16(buffer, offset + 28);
    const extraLength = u16(buffer, offset + 30);
    const commentLength = u16(buffer, offset + 32);
    const localOffset = u32(buffer, offset + 42);
    const nameStart = offset + 46;
    if (nameStart + nameLength > buffer.length) bad("is truncated");
    const name = buffer.toString("utf8", nameStart, nameStart + nameLength);
    offset = nameStart + nameLength + extraLength + commentLength;

    if (!name.toLowerCase().endsWith(wanted)) continue;
    if (u32(buffer, localOffset) !== LOCAL) bad("has a malformed local header");
    const localNameLength = u16(buffer, localOffset + 26);
    const localExtraLength = u16(buffer, localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const endOfData = start + compressedSize;
    if (endOfData > buffer.length) bad("is truncated");
    const data = buffer.subarray(start, endOfData);
    if (method === 0) return { name, bytes: Buffer.from(data) };
    if (method === 8) return { name, bytes: inflateRawSync(data) };
    return bad(`uses unsupported compression method ${method}`);
  }
  return bad(`holds no "${suffix}" entry`);
}
