import { readFileSync } from "node:fs";
import { readZipEntry } from "./src/zip.js";
const entry = readZipEntry(readFileSync("tmp-fut_disagg_txt_2026.zip"), ".txt");
const lines = entry.bytes.toString("utf8").split(/\r?\n/);
const names = new Set();
for (const line of lines.slice(1)) { const m = /^"([^"]+)"/.exec(line); if (m) names.add(m[1]); }
console.log([...names].filter((n) => /GOLD|SILVER|COPPER|PLATINUM|PALLADIUM/i.test(n)).join("\n"));
const dates = new Set(lines.slice(1).map((l) => l.split(",")[2]).filter(Boolean));
console.log("reports:", dates.size, "first", [...dates].sort()[0], "last", [...dates].sort().at(-1));
