import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readXlsSheets } from "../src/xls.js";

const SECTOR = 512;
const FIXTURE = new URL("./fixtures/comex/Gold_Stocks.xls", import.meta.url);
const bytes = readFileSync(FIXTURE);
const WORKBOOK_START = 2 * SECTOR + SECTOR;
const WORKBOOK_SIZE = 15001;

function findRecord(stream, wanted) {
  let offset = 0;
  while (offset + 4 <= stream.length) {
    const id = stream.readUInt16LE(offset);
    const length = stream.readUInt16LE(offset + 2);
    if (id === wanted) return offset;
    offset += 4 + length;
  }
  throw new Error(`record 0x${wanted.toString(16)} is missing from the fixture`);
}

test("reads the CME gold stock workbook", () => {
  const sheets = readXlsSheets(bytes);
  assert.equal(sheets.length, 1);
  const [sheet] = sheets;
  assert.equal(sheet.name, "Daily Metal Stocks Report");
  assert.equal(sheet.rows[4][0], "COMMODITY EXCHANGE, INC.");
  assert.equal(sheet.rows[6][0], "METAL DEPOSITORY STATISTICS");
  assert.equal(sheet.rows[7][0], "GOLD");
  assert.equal(sheet.rows[7][6], "Report Date: 12/11/2026");
  assert.equal(sheet.rows[8][6], "Activity Date: 12/10/2026");
  assert.equal(sheet.rows[12][0], "ASAHI DEPOSITORY LLC");
  assert.equal(sheet.rows[13][0], "  Registered");
  assert.equal(sheet.rows[13][2], 1672129.872);
  assert.equal(typeof sheet.rows[13][2], "number");
  assert.equal(sheet.rows[19][2], 5001639.748);
});

test("a sparse row keeps its nulls", () => {
  const [sheet] = readXlsSheets(bytes);
  assert.equal(sheet.rows[4].length, 9);
  assert.deepEqual(sheet.rows[4], ["COMMODITY EXCHANGE, INC.", null, null, null, null, null, null, null, null]);
  assert.equal(sheet.rows[14][0], "  Pledged");
  assert.equal(sheet.rows[14][1], null);
  assert.equal(sheet.rows[14][2], 202905.854);
  assert.equal(sheet.rows[14][3], null);
  assert.equal(sheet.rows[14][4], null);
  assert.equal(sheet.rows[14][7], 202905.854);
  assert.equal(sheet.rows[14].length, 9);
});

test("a truncated file throws", () => {
  assert.throws(() => readXlsSheets(bytes.subarray(0, 800)), { name: "XlsError" });
  assert.throws(() => readXlsSheets(bytes.subarray(0, 512)), { name: "XlsError" });
});

test("a non-CFB file throws", () => {
  assert.throws(() => readXlsSheets(Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\n", "latin1")), { name: "XlsError" });
  assert.throws(() => readXlsSheets(Buffer.from("Report Date: 12/11/2026\nGOLD\n")), { name: "XlsError" });
});

test("a sector chain loop is detected", () => {
  const copy = Buffer.from(bytes);
  copy.writeUInt32LE(2, (1 + 1) * SECTOR + 2 * 4);
  assert.throws(() => readXlsSheets(copy), { name: "XlsError", message: /chain loops/ });
});

test("a BOUNDSHEET offset past the stream is detected", () => {
  const copy = Buffer.from(bytes);
  const stream = copy.subarray(WORKBOOK_START, WORKBOOK_START + WORKBOOK_SIZE);
  const offset = findRecord(stream, 0x0085);
  stream.writeUInt32LE(0x7fffffff, offset + 4);
  assert.throws(() => readXlsSheets(copy), { name: "XlsError", message: /past the Workbook stream/ });
});

const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;

function record(id, data = Buffer.alloc(0)) {
  const header = Buffer.alloc(4);
  header.writeUInt16LE(id, 0);
  header.writeUInt16LE(data.length, 2);
  return Buffer.concat([header, data]);
}

function sheetNameRecord(offset) {
  const name = Buffer.from("RK", "latin1");
  const data = Buffer.alloc(8 + name.length);
  data.writeUInt32LE(offset, 0);
  data[6] = name.length;
  name.copy(data, 8);
  return record(0x0085, data);
}

function rk(value) {
  const data = Buffer.alloc(4);
  data.writeUInt32LE(value >>> 0, 0);
  return data;
}

function buildWorkbook(extra = []) {
  const globalsBof = record(0x0809, Buffer.from([0x00, 0x06, 0x05, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  const sst = Buffer.alloc(15);
  sst.writeUInt32LE(1, 0);
  sst.writeUInt32LE(1, 4);
  sst.writeUInt16LE(2, 8);
  sst[10] = 0;
  sst.write("hi", 11, "latin1");
  const prefix = Buffer.concat([
    globalsBof,
    record(0x00fc, sst),
    record(0x000a)
  ]);
  const sheetOffset = globalsBof.length + 4 + 8 + 2 + record(0x00fc, sst).length + 4;
  const sheet = Buffer.concat([
    record(0x0809, Buffer.from([0x00, 0x06, 0x10, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
    record(0x027e, Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 0]), rk(1234 << 2 | 2)])),
    record(0x027e, Buffer.concat([Buffer.from([0, 0, 1, 0, 0, 0]), rk(250 << 2 | 3)])),
    record(0x00bd, Buffer.concat([
      Buffer.from([1, 0, 0, 0]),
      Buffer.from([0, 0]), rk((-7) << 2 | 2),
      Buffer.from([0, 0]), rk(150 << 2 | 3),
      Buffer.from([1, 0])
    ])),
    ...extra,
    record(0x000a)
  ]);
  const workbook = Buffer.concat([globalsBof, sheetNameRecord(sheetOffset), prefix.subarray(globalsBof.length), sheet]);
  const pad = Math.max(0, 4096 - workbook.length - 4);
  return Buffer.concat([workbook, record(0x1234, Buffer.alloc(pad))]);
}

function buildCompound(workbook) {
  const sectorCount = 2 + Math.ceil(workbook.length / SECTOR);
  const file = Buffer.alloc((sectorCount + 1) * SECTOR);
  file.set(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 0);
  file.writeUInt16LE(0x003e, 24);
  file.writeUInt16LE(3, 26);
  file.writeUInt16LE(0xfffe, 28);
  file.writeUInt16LE(9, 30);
  file.writeUInt16LE(6, 32);
  file.writeUInt32LE(1, 44);
  file.writeUInt32LE(0, 48);
  file.writeUInt32LE(4096, 56);
  file.writeUInt32LE(ENDOFCHAIN, 60);
  file.writeUInt32LE(ENDOFCHAIN, 68);
  for (let i = 0; i < 109; i++) file.writeUInt32LE(i === 0 ? 1 : FREESECT, 76 + i * 4);

  const directory = file.subarray(SECTOR, SECTOR * 2);
  const root = "Root Entry";
  directory.write(root, 0, "utf16le");
  directory.writeUInt16LE((root.length + 1) * 2, 64);
  directory[66] = 5;
  directory[67] = 1;
  directory.writeUInt32LE(ENDOFCHAIN, 68);
  directory.writeUInt32LE(ENDOFCHAIN, 72);
  directory.writeUInt32LE(ENDOFCHAIN, 76);
  directory.writeUInt32LE(ENDOFCHAIN, 116);
  const name = "Workbook";
  const child = directory.subarray(128, 256);
  child.write(name, 0, "utf16le");
  child.writeUInt16LE((name.length + 1) * 2, 64);
  child[66] = 2;
  child[67] = 1;
  child.writeUInt32LE(ENDOFCHAIN, 68);
  child.writeUInt32LE(ENDOFCHAIN, 72);
  child.writeUInt32LE(ENDOFCHAIN, 76);
  child.writeUInt32LE(2, 116);
  child.writeUInt32LE(workbook.length, 120);

  const fat = file.subarray(SECTOR * 2, SECTOR * 3);
  fat.fill(FREESECT);
  fat.writeUInt32LE(ENDOFCHAIN, 0);
  fat.writeUInt32LE(0xfffffffd, 4);
  for (let sector = 2; sector < sectorCount; sector++) {
    fat.writeUInt32LE(sector + 1 < sectorCount ? sector + 1 : ENDOFCHAIN, sector * 4);
  }
  workbook.copy(file, SECTOR * 3);
  return file;
}

test("reads RK and MULRK cells", () => {
  const [sheet] = readXlsSheets(buildCompound(buildWorkbook()));
  assert.equal(sheet.name, "RK");
  assert.deepEqual(sheet.rows[0], [1234, 2.5]);
  assert.deepEqual(sheet.rows[1], [-7, 1.5]);
});

test("an unsupported cell record throws", () => {
  const workbook = buildWorkbook([record(0x0205, Buffer.from([2, 0, 0, 0, 0, 0, 1, 0]))]);
  assert.throws(() => readXlsSheets(buildCompound(workbook)), {
    name: "XlsError",
    code: "XLS_UNSUPPORTED_CELL"
  });
});
