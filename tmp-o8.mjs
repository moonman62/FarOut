import { ocrPdf, ocrTools } from "./src/ocr.js";
import { readFileSync } from "node:fs";
const out = await ocrPdf(readFileSync("test/fixtures/house/ptr-scan.pdf"), { tools: ocrTools() });
const items = out.pages.flatMap((p) => p.items);
console.log("total", items.length);
console.log(items.filter((i) => /\d{1,2}\/\d{1,2}\/\d{2,4}/.test(i.text)).map((i) => `${i.x.toFixed(0)},${i.y.toFixed(0)} ${i.text}`).join(" | "));
console.log("heads", items.filter((i) => /ASSET|TRANS|DATE|AMOUNT|NOTIF/i.test(i.text)).map((i) => `${i.x.toFixed(0)},${i.y.toFixed(0)} ${i.text}`).join(" | "));
