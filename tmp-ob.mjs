import { ocrPdf, ocrTools } from "./src/ocr.js";
import { readFileSync } from "node:fs";
const out = await ocrPdf(readFileSync("test/fixtures/house/ptr-scan.pdf"), { tools: ocrTools() });
const items = out.pages[0].items.filter((i) => i.y >= -2920 && i.y <= -2860);
console.log(items.map((i) => `${i.x.toFixed(0)},${i.y.toFixed(0)} ${i.text}`).join(" | "));
