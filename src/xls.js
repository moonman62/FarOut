// A minimal, dependency-free reader for legacy binary Excel workbooks (.xls, BIFF8).
//
// The outer container is a Compound File Binary (OLE2) file. Only what a BIFF8
// workbook needs is implemented: the FAT and directory, one regular or mini
// stream named Workbook (or Book), and the BIFF8 record stream inside it.
// Unknown non-cell records are skipped so newer Excel decorations do not stop a
// read, but a cell record that would silently lose data is refused.
//
// The public surface is readXlsSheets(bytes) -> [{ name, rows }]. Every failure
// in the container or the record stream is an XlsError.

const MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const MAXREGSECT = 0xfffffffa;
const ENDOFCHAIN = 0xfffffffe;

const BOF = 0x0809;
const EOF = 0x000a;
const CONTINUE = 0x003c;
const FILEPASS = 0x002f;
const BOUNDSHEET = 0x0085;
const SST = 0x00fc;
const LABELSST = 0x00fd;
const LABEL = 0x0204;
const RSTRING = 0x00d6;
const NUMBER = 0x0203;
const RK = 0x027e;
const MULRK = 0x00bd;
const BLANK = 0x0201;
const MULBLANK = 0x00be;
const BOOLERR = 0x0205;
const FORMULA = 0x0006;
const STRING = 0x0207;

// Every BIFF8 record that carries a cell. One of these that has no parser
// below is a data loss risk, not decoration, so it throws.
const CELL_RECORDS = new Set([
  FORMULA, RSTRING, MULRK, MULBLANK, LABELSST, NUMBER, RK, LABEL, BLANK, BOOLERR, STRING
]);

const ERROR_TEXT = new Map([
  [0x00, "#NULL!"],
  [0x07, "#DIV/0!"],
  [0x0f, "#VALUE!"],
  [0x17, "#REF!"],
  [0x1d, "#NAME?"],
  [0x24, "#NUM!"],
  [0x2a, "#N/A"]
]);

export class XlsError extends Error {
  constructor(message, code = "XLS_MALFORMED") {
    super(message);
    this.name = "XlsError";
    this.code = code;
  }
}

function toBuffer(bytes) {
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes);
  if (ArrayBuffer.isView(bytes)) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  throw new TypeError("readXlsSheets expects an ArrayBuffer or a typed array");
}

class CompoundFile {
  constructor(bytes) {
    this.bytes = bytes;
    if (bytes.length < 512) throw new XlsError("compound file header is truncated");
    if (!bytes.subarray(0, 8).equals(MAGIC)) throw new XlsError("not a compound file: bad signature");
    if (bytes.readUInt16LE(28) !== 0xfffe) throw new XlsError("compound file has the wrong byte order");
    const major = bytes.readUInt16LE(26);
    if (major !== 3 && major !== 4) throw new XlsError(`unsupported compound file version ${major}`);
    this.sectorSize = 1 << bytes.readUInt16LE(30);
    if ((major === 3 && this.sectorSize !== 512) || (major === 4 && this.sectorSize !== 4096)) {
      throw new XlsError("compound file sector size does not match its version");
    }
    if (bytes.readUInt16LE(32) !== 6) throw new XlsError("compound file has an unexpected mini sector size");
    this.miniCutoff = bytes.readUInt32LE(56);
    if (this.miniCutoff === 0) this.miniCutoff = 4096;
    this.sectorCount = Math.floor((bytes.length - 512) / this.sectorSize);
    if (this.sectorCount === 0) throw new XlsError("compound file has no sectors");
    this.fat = this.readFat();
    this.entries = this.readDirectory();
    this.root = this.entries.find((entry) => entry.type === 5) ?? null;
    this.workbook = this.findWorkbook();
    this.miniFat = null;
    this.miniStream = null;
  }

  sector(sector) {
    if (sector >= this.sectorCount) throw new XlsError("compound file is truncated (sector out of range)");
    const start = (sector + 1) * this.sectorSize;
    return this.bytes.subarray(start, start + this.sectorSize);
  }

  readFat() {
    const fatSectors = this.bytes.readUInt32LE(44);
    if (fatSectors === 0) throw new XlsError("compound file has no FAT sectors");
    const difat = [];
    for (let i = 0; i < 109; i++) {
      const sector = this.bytes.readUInt32LE(76 + i * 4);
      if (sector < MAXREGSECT) difat.push(sector);
    }
    let nextDifat = this.bytes.readUInt32LE(68);
    let difatSectorsLeft = this.bytes.readUInt32LE(72);
    const seenDifat = new Set();
    const ids = [];
    let index = 0;
    while (ids.length < fatSectors) {
      if (index < difat.length) {
        ids.push(difat[index++]);
        continue;
      }
      if (difatSectorsLeft === 0 || nextDifat >= MAXREGSECT) {
        throw new XlsError("compound file FAT is shorter than its declared count");
      }
      if (seenDifat.has(nextDifat)) throw new XlsError("DIFAT sector chain loops");
      seenDifat.add(nextDifat);
      const data = this.sector(nextDifat);
      for (let i = 0; i < this.sectorSize / 4 - 1 && ids.length < fatSectors; i++) {
        const sector = data.readUInt32LE(i * 4);
        if (sector < MAXREGSECT) ids.push(sector);
      }
      nextDifat = data.readUInt32LE(this.sectorSize - 4);
      difatSectorsLeft--;
    }
    const entries = fatSectors * (this.sectorSize / 4);
    const fat = new Uint32Array(entries);
    for (let i = 0; i < ids.length; i++) {
      const data = this.sector(ids[i]);
      for (let j = 0; j < this.sectorSize / 4; j++) fat[i * (this.sectorSize / 4) + j] = data.readUInt32LE(j * 4);
    }
    return fat;
  }

  readDirectory() {
    const entries = [];
    let sector = this.bytes.readUInt32LE(48);
    const seen = new Set();
    while (sector < MAXREGSECT) {
      if (sector >= this.fat.length) throw new XlsError("directory chain leaves the allocation table");
      if (seen.has(sector)) throw new XlsError("directory sector chain loops");
      seen.add(sector);
      const data = this.sector(sector);
      for (let offset = 0; offset + 128 <= data.length; offset += 128) {
        const nameLength = data.readUInt16LE(offset + 64);
        if (nameLength < 2 || nameLength > 64 || nameLength % 2 !== 0) continue;
        const name = data.subarray(offset, offset + nameLength - 2).toString("utf16le");
        const type = data[offset + 66];
        if (type === 0 || type > 5) continue;
        const size = this.bytes.readUInt16LE(26) === 4
          ? Number(data.readBigUInt64LE(offset + 120))
          : data.readUInt32LE(offset + 120);
        entries.push({
          name,
          type,
          start: data.readUInt32LE(offset + 116),
          size
        });
      }
      sector = this.fat[sector];
      if (sector === undefined) throw new XlsError("directory chain leaves the allocation table");
    }
    if (entries.length === 0) throw new XlsError("compound file has no directory entries");
    return entries;
  }

  findWorkbook() {
    const streams = this.entries.filter((entry) => entry.type === 2);
    const entry = streams.find((candidate) => candidate.name === "Workbook")
      ?? streams.find((candidate) => candidate.name === "Book")
      ?? streams.find((candidate) => candidate.name.toLowerCase() === "workbook");
    if (!entry) throw new XlsError("compound file has no Workbook stream", "XLS_NO_WORKBOOK");
    if (entry.size === 0) throw new XlsError("Workbook stream is empty");
    return entry;
  }

  buildMiniFat() {
    const count = this.bytes.readUInt32LE(64);
    if (count === 0) throw new XlsError("Workbook stream needs a mini FAT but the file has none");
    if (!this.root) throw new XlsError("Workbook stream needs a mini stream but the file has no root entry");
    const parts = [];
    let sector = this.bytes.readUInt32LE(60);
    const seen = new Set();
    for (let i = 0; i < count; i++) {
      if (sector >= MAXREGSECT) throw new XlsError("mini FAT chain ends early");
      if (seen.has(sector)) throw new XlsError("mini FAT sector chain loops");
      seen.add(sector);
      parts.push(this.sector(sector));
      sector = this.fat[sector];
      if (sector === undefined) throw new XlsError("mini FAT chain leaves the allocation table");
    }
    const data = Buffer.concat(parts);
    this.miniFat = new Uint32Array(data.length / 4);
    for (let i = 0; i < this.miniFat.length; i++) this.miniFat[i] = data.readUInt32LE(i * 4);
    this.miniStream = this.readChain(this.root.start, this.root.size, this.fat, this.sectorSize, false);
  }

  miniSector(sector) {
    if (!this.miniStream) throw new XlsError("mini stream is missing");
    if (sector * 64 >= this.miniStream.length) throw new XlsError("mini sector is out of range");
    return this.miniStream.subarray(sector * 64, sector * 64 + 64);
  }

  readChain(start, size, table, unit, mini) {
    const output = Buffer.alloc(size);
    let sector = start;
    let written = 0;
    const seen = new Set();
    while (written < size) {
      if (sector >= MAXREGSECT) throw new XlsError("sector chain ends before the stream does");
      if (sector >= table.length) throw new XlsError("sector chain leaves the allocation table");
      if (seen.has(sector)) throw new XlsError("sector chain loops");
      seen.add(sector);
      const data = mini ? this.miniSector(sector) : this.sector(sector);
      const take = Math.min(unit, size - written);
      data.copy(output, written, 0, take);
      written += take;
      sector = table[sector];
    }
    return output;
  }

  readWorkbook() {
    if (this.workbook.size < this.miniCutoff) {
      this.buildMiniFat();
      if (this.workbook.size > (this.root?.size ?? 0)) {
        throw new XlsError("Workbook stream is larger than the mini stream");
      }
      return this.readChain(this.workbook.start, this.workbook.size, this.miniFat, 64, true);
    }
    return this.readChain(this.workbook.start, this.workbook.size, this.fat, this.sectorSize, false);
  }
}

class Records {
  constructor(bytes, offset = 0) {
    this.bytes = bytes;
    this.offset = offset;
    this.pending = null;
  }

  read() {
    if (this.offset + 4 > this.bytes.length) {
      if (this.offset === this.bytes.length) return null;
      throw new XlsError("BIFF record header is truncated");
    }
    const id = this.bytes.readUInt16LE(this.offset);
    const length = this.bytes.readUInt16LE(this.offset + 2);
    const start = this.offset + 4;
    if (start + length > this.bytes.length) throw new XlsError(`BIFF record 0x${id.toString(16)} is truncated`);
    this.offset = start + length;
    return { id, data: this.bytes.subarray(start, start + length) };
  }

  next() {
    if (this.pending) {
      const record = this.pending;
      this.pending = null;
      return record;
    }
    return this.read();
  }

  peek() {
    if (!this.pending) this.pending = this.read();
    return this.pending;
  }
}

function parseBof(record) {
  if (record.data.length < 4) throw new XlsError("BIFF BOF record is truncated");
  const version = record.data.readUInt16LE(0);
  if (version !== 0x0600) throw new XlsError(`unsupported BIFF version 0x${version.toString(16)}`, "XLS_UNSUPPORTED");
  return { type: record.data.readUInt16LE(2) };
}

function decodeXlString(data, offset) {
  if (offset + 3 > data.length) throw new XlsError("BIFF string header is truncated");
  const count = data.readUInt16LE(offset);
  const flags = data[offset + 2];
  offset += 3;
  const wide = (flags & 0x01) !== 0;
  const rich = (flags & 0x08) !== 0;
  const extended = (flags & 0x04) !== 0;
  let richRuns = 0;
  let extendedBytes = 0;
  if (rich) {
    if (offset + 2 > data.length) throw new XlsError("BIFF rich text header is truncated");
    richRuns = data.readUInt16LE(offset);
    offset += 2;
  }
  if (extended) {
    if (offset + 4 > data.length) throw new XlsError("BIFF extended string header is truncated");
    extendedBytes = data.readUInt32LE(offset);
    offset += 4;
  }
  const width = wide ? 2 : 1;
  if (offset + count * width + richRuns * 4 + extendedBytes > data.length) {
    throw new XlsError("BIFF string runs past its record");
  }
  let text = "";
  for (let i = 0; i < count; i++) {
    text += String.fromCharCode(wide ? data.readUInt16LE(offset) : data[offset]);
    offset += width;
  }
  offset += richRuns * 4 + extendedBytes;
  return { text, end: offset };
}

function decodeRk(value) {
  let number;
  if (value & 0x02) {
    number = value >> 2;
  } else {
    const bytes = Buffer.alloc(8);
    bytes.writeUInt32LE((value & 0xfffffffc) >>> 0, 4);
    number = bytes.readDoubleLE(0);
  }
  return value & 0x01 ? number / 100 : number;
}

function parseBoundsheet(data) {
  if (data.length < 8) throw new XlsError("BOUNDSHEET record is truncated");
  const offset = data.readUInt32LE(0);
  const type = data[5];
  const count = data[6];
  const flags = data[7];
  const wide = (flags & 0x01) !== 0;
  const width = wide ? 2 : 1;
  if (8 + count * width > data.length) throw new XlsError("BOUNDSHEET name runs past its record");
  let name = "";
  for (let i = 0; i < count; i++) {
    name += String.fromCharCode(wide ? data.readUInt16LE(8 + i * 2) : data[8 + i]);
  }
  return { offset, type, name };
}

function readSst(records, first, sst) {
  const chunks = [first.data];
  for (;;) {
    const record = records.peek();
    if (!record || record.id !== CONTINUE) break;
    records.next();
    chunks.push(record.data);
  }
  let chunk = 0;
  let at = 0;
  let wide = false;

  function needBytes() {
    while (chunk < chunks.length && at >= chunks[chunk].length) {
      chunk++;
      at = 0;
    }
    if (chunk >= chunks.length) throw new XlsError("SST record is truncated");
  }

  function byte() {
    needBytes();
    return chunks[chunk][at++];
  }

  function word() {
    return byte() | (byte() << 8);
  }

  function characterByte() {
    for (;;) {
      if (chunk < chunks.length && at < chunks[chunk].length) return chunks[chunk][at++];
      chunk++;
      if (chunk >= chunks.length) throw new XlsError("SST record is truncated");
      at = 0;
      wide = (chunks[chunk][at++] & 0x01) !== 0;
    }
  }

  if (chunks[0].length < 8) throw new XlsError("SST record is truncated");
  const total = chunks[0].readUInt32LE(0);
  const unique = chunks[0].readUInt32LE(4);
  if (unique > 1_000_000 || unique > total) throw new XlsError("SST record declares an impossible string count");
  at = 8;

  for (let i = 0; i < unique; i++) {
    const count = word();
    if (count > 32767) throw new XlsError("SST string is longer than BIFF8 allows");
    const flags = byte();
    wide = (flags & 0x01) !== 0;
    const rich = (flags & 0x08) !== 0;
    const extended = (flags & 0x04) !== 0;
    let richRuns = 0;
    let extendedBytes = 0;
    if (rich) richRuns = word();
    if (extended) {
      extendedBytes = word() | (word() << 8) | (word() << 16) | (word() << 24);
    }
    let text = "";
    for (let j = 0; j < count; j++) {
      if (wide) {
        const low = characterByte();
        const high = characterByte();
        text += String.fromCharCode(low | (high << 8));
      } else {
        text += String.fromCharCode(characterByte());
      }
    }
    for (let j = 0; j < richRuns * 4 + extendedBytes; j++) characterByte();
    sst.push(text);
  }
}

function putCell(context, row, column, value) {
  if (row > 0xffff) throw new XlsError("cell row is outside BIFF8 bounds");
  if (column > 0xff) throw new XlsError("cell column is outside BIFF8 bounds");
  const cells = context.cells[row] ?? (context.cells[row] = []);
  cells[column] = value;
  if (row > context.lastRow) context.lastRow = row;
  if (column > context.lastColumn) context.lastColumn = column;
}

function parseCell(record, context) {
  const data = record.data;
  if (record.id === LABELSST) {
    if (data.length < 10) throw new XlsError("LABELSST record is truncated");
    const index = data.readUInt32LE(6);
    if (index >= context.sst.length) throw new XlsError("LABELSST points outside the shared string table");
    putCell(context, data.readUInt16LE(0), data.readUInt16LE(2), context.sst[index]);
    return;
  }
  if (record.id === NUMBER) {
    if (data.length < 14) throw new XlsError("NUMBER record is truncated");
    putCell(context, data.readUInt16LE(0), data.readUInt16LE(2), data.readDoubleLE(6));
    return;
  }
  if (record.id === RK) {
    if (data.length < 10) throw new XlsError("RK record is truncated");
    putCell(context, data.readUInt16LE(0), data.readUInt16LE(2), decodeRk(data.readUInt32LE(6)));
    return;
  }
  if (record.id === MULRK) {
    if (data.length < 12 || (data.length - 6) % 6 !== 0) throw new XlsError("MULRK record is malformed");
    const row = data.readUInt16LE(0);
    const firstColumn = data.readUInt16LE(2);
    const count = (data.length - 6) / 6;
    for (let i = 0; i < count; i++) {
      putCell(context, row, firstColumn + i, decodeRk(data.readUInt32LE(4 + i * 6 + 2)));
    }
    return;
  }
  if (record.id === LABEL || record.id === RSTRING) {
    if (data.length < 8) throw new XlsError("LABEL record is truncated");
    const { text } = decodeXlString(data, 6);
    putCell(context, data.readUInt16LE(0), data.readUInt16LE(2), text);
    return;
  }
  if (record.id === FORMULA) {
    if (data.length < 14) throw new XlsError("FORMULA record is truncated");
    const row = data.readUInt16LE(0);
    const column = data.readUInt16LE(2);
    if (data[6] === 0xff && data[7] === 0xff) {
      const kind = data[0];
      if (kind === 0x00) {
        context.formula = { row, column };
        return;
      }
      if (kind === 0x01) {
        putCell(context, row, column, data[2] ? 1 : 0);
        return;
      }
      if (kind === 0x02) {
        putCell(context, row, column, ERROR_TEXT.get(data[2]) ?? `#ERR${data[2]}`);
        return;
      }
      putCell(context, row, column, null);
      return;
    }
    putCell(context, row, column, data.readDoubleLE(6));
    return;
  }
  if (record.id === STRING) {
    if (!context.formula) throw new XlsError("STRING record has no FORMULA result to fill");
    const { text } = decodeXlString(data, 0);
    putCell(context, context.formula.row, context.formula.column, text);
    context.formula = null;
  }
  // BLANK and MULBLANK carry no value; the null default already represents them.
}

function readSheet(stream, sheet) {
  const records = new Records(stream, sheet.offset);
  const bof = records.next();
  if (!bof || bof.id !== BOF) throw new XlsError(`sheet "${sheet.name}" does not start with a BOF record`);
  const kind = parseBof(bof);
  if (kind.type !== 0x10) throw new XlsError(`sheet "${sheet.name}" is not a worksheet`, "XLS_UNSUPPORTED");
  const context = { cells: [], lastRow: -1, lastColumn: -1, sst: sheet.sst, formula: null };
  let depth = 1;
  for (;;) {
    const record = records.next();
    if (!record) throw new XlsError(`sheet "${sheet.name}" has no EOF record`);
    if (record.id === BOF) {
      depth++;
      continue;
    }
    if (record.id === EOF) {
      depth--;
      if (depth === 0) break;
      continue;
    }
    if (depth !== 1) continue;
    if (CELL_RECORDS.has(record.id)) {
      if (record.id === BOOLERR) {
        throw new XlsError("BOOLERR cell records are not supported", "XLS_UNSUPPORTED_CELL");
      }
      parseCell(record, context);
    }
  }
  const rows = [];
  for (let row = 0; row <= context.lastRow; row++) {
    const values = new Array(context.lastColumn + 1).fill(null);
    const cells = context.cells[row];
    if (cells) {
      for (let column = 0; column < values.length; column++) {
        if (cells[column] !== undefined) values[column] = cells[column];
      }
    }
    rows.push(values);
  }
  return { name: sheet.name, rows };
}

export function readXlsSheets(bytes) {
  const buffer = toBuffer(bytes);
  const compound = new CompoundFile(buffer);
  const stream = compound.readWorkbook();
  const records = new Records(stream, 0);
  const bof = records.next();
  if (!bof || bof.id !== BOF) throw new XlsError("Workbook stream does not start with a BOF record");
  const kind = parseBof(bof);
  if (kind.type !== 0x05) throw new XlsError("Workbook stream does not start with a globals BOF record");

  const sst = [];
  const sheets = [];
  let sawEof = false;
  for (;;) {
    const record = records.next();
    if (!record) break;
    if (record.id === EOF) {
      sawEof = true;
      break;
    }
    if (record.id === BOUNDSHEET) {
      sheets.push(parseBoundsheet(record.data));
      continue;
    }
    if (record.id === SST) {
      if (sst.length !== 0) throw new XlsError("Workbook stream has more than one SST record");
      readSst(records, record, sst);
      continue;
    }
    if (record.id === FILEPASS) throw new XlsError("encrypted workbooks are not supported", "XLS_UNSUPPORTED");
    if (CELL_RECORDS.has(record.id)) throw new XlsError("cell record outside a worksheet");
  }
  if (!sawEof) throw new XlsError("Workbook globals have no EOF record");

  const afterGlobals = records.offset;
  for (const sheet of sheets) {
    if (sheet.offset >= stream.length || sheet.offset + 4 > stream.length) {
      throw new XlsError(`BOUNDSHEET offset for "${sheet.name}" is past the Workbook stream`);
    }
    if (sheet.offset < afterGlobals) {
      throw new XlsError(`BOUNDSHEET offset for "${sheet.name}" points into the globals`);
    }
  }

  const result = [];
  for (const sheet of sheets) {
    if (sheet.type !== 0x00) continue;
    result.push(readSheet(stream, { ...sheet, sst }));
  }
  return result;
}
