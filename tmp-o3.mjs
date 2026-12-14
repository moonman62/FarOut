import { ocrPdf, ocrTools } from "./src/ocr.js";
import { readFileSync } from "node:fs";
const out = await ocrPdf(readFileSync("test/fixtures/house/ptr-scan.pdf"), { tools: ocrTools() });
const words = out.pages.flatMap((p) => p.items).map((i) => i.text);
console.log(words.join(" ").slice(0, 1200));
