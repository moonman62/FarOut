import { readFileSync, writeFileSync } from "node:fs";
import { readZipEntry } from "./src/zip.js";

const text = readZipEntry(readFileSync("tmp-fut_disagg_txt_2026.zip"), ".txt").bytes.toString("utf8");
const lines = text.split(/\r?\n/).filter((l) => l.trim());
const header = lines[0];
const wants = [/^"GOLD - COMMODITY EXCHANGE/, /^"SILVER - COMMODITY EXCHANGE/, /^"COPPER- #1 - COMMODITY/, /^"PLATINUM - NEW YORK/];
const rows = lines.slice(1).filter((l) => wants.some((re) => re.test(l)));
const dates = [...new Set(rows.map((r) => r.split(",")[2]))].sort().slice(-3);
const kept = rows.filter((r) => dates.includes(r.split(",")[2]));
const body = [header, ...kept].join("\r\n") + "\r\n";

// Minimal stored zip: one entry, no compression.
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return (buf) => { let c = 0xffffffff; for (const b of buf) c = t[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }; })();
const name = Buffer.from("f_year.txt");
const data = Buffer.from(body, "utf8");
const crc = CRC(data);
const local = Buffer.alloc(30);
local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6);
local.writeUInt16LE(0, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0, 12);
local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
const central = Buffer.alloc(46);
central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
central.writeUInt16LE(name.length, 28);
const localAll = Buffer.concat([local, name, data]);
const centralAll = Buffer.concat([central, name]);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
end.writeUInt32LE(centralAll.length, 12); end.writeUInt32LE(localAll.length, 16);
writeFileSync("test/fixtures/cot/f_year.zip", Buffer.concat([localAll, centralAll, end]));
console.log("rows", kept.length, "dates", dates.join(","), "bytes", localAll.length + centralAll.length + 22);
