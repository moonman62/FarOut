import { ocrPdf, ocrTools } from "./src/ocr.js";
import { readFileSync } from "node:fs";
const out = await ocrPdf(readFileSync("test/fixtures/house/ptr-scan.pdf"), { tools: ocrTools() });
console.log("page flags", out.pages.map((p) => p.ocr));
const items = out.pages.flatMap((p) => p.items);
const W = Math.max(...items.map((i) => i.x));
const inBand = (n, [lo, hi]) => n > lo * W && n <= hi * W;
console.log("W", W, "anchors", items.filter((i) => inBand(i.x, [0.62, 0.7]) && /\d{1,2}\/\d{1,2}\/\d{4}/.test(i.text)).map((i) => i.text));
