import { ocrPdf, ocrTools } from "./src/ocr.js";
import { readFileSync } from "node:fs";
const out = await ocrPdf(readFileSync("test/fixtures/house/ptr-scan.pdf"), { tools: ocrTools() });
const items = out.pages.flatMap((p) => p.items);
const head = items.filter((i) => /ASSET|TRANS|DATE|AMOUNT|NOTIF|OWN/i.test(i.text));
console.log(head.map((i) => `${i.x.toFixed(0)},${i.y.toFixed(0)} ${i.text}`).join(" | "));
const dates = items.filter((i) => /\d{1,2}\/\d{1,2}\/\d{4}/.test(i.text));
console.log("dates", dates.map((i) => `${i.x.toFixed(0)} ${i.text}`).join(" | "));
