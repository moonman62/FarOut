import { ocrPdf, ocrTools } from "./src/ocr.js";
import { readFileSync } from "node:fs";
import { parsePtrPages } from "./src/house-ptr.js";
const out = await ocrPdf(readFileSync("test/fixtures/house/ptr-scan.pdf"), { tools: ocrTools() });
const result = parsePtrPages(out.pages, { docId: "20012345" });
console.log(JSON.stringify(result).slice(0, 400));
const rows = out.pages[0].items.filter((i) => /\d{1,2}\/\d{1,2}\/\d{4}/.test(i.text));
console.log("dates", rows.map((i) => `${i.x.toFixed(0)},${i.y.toFixed(0)}`).join(" "));
