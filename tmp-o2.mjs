import { ocrPdf, ocrTools } from "./src/ocr.js";
import { parse } from "./src/sources/house-ptr.js";
import { readFileSync } from "node:fs";
const bytes = readFileSync("test/fixtures/house/ptr-scan.pdf");
const out = await ocrPdf(bytes, { tools: ocrTools() });
const result = await parse(bytes, { external_id: "20012345" }, { extractText: async () => out });
console.log(JSON.stringify(result).slice(0, 700));
