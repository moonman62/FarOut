import { ocrPdf, ocrTools } from "./src/ocr.js";
import { readFileSync } from "node:fs";
const out = await ocrPdf(readFileSync("test/fixtures/house/ptr-scan.pdf"), { tools: ocrTools() });
const items = out.pages.flatMap((p) => p.items);
const dates = items.filter((i) => /\d{1,2}\/\d{1,2}\/\d{2,4}/.test(i.text));
console.log("loose dates", dates.length, dates.slice(0, 8).map((i) => `${i.x.toFixed(0)}:${i.text}`).join(" | "));
const around = items.filter((i) => i.y < -2100 && i.y > -2400);
console.log(around.map((i) => `${i.x.toFixed(0)},${i.y.toFixed(0)} ${i.text}`).join(" | "));
