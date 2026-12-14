import { ocrPdf, ocrTools } from "./src/ocr.js";
import { readFileSync } from "node:fs";
const out = await ocrPdf(readFileSync("data/raw/house-ptr-9116430.pdf"), { tools: ocrTools() });
const items = out.pages.flatMap((p) => p.items);
console.log("conf", out.confidence, "pages", out.pages.length, "items", items.length);
const dates = items.filter((i) => /\d{1,2}\/\d{1,2}\/\d{2,4}/.test(i.text));
console.log("dates", dates.length, dates.slice(0, 6).map((i) => `${i.x.toFixed(0)}:${i.text}`).join(" | "));
console.log("heads", items.filter((i) => /ASSET|TRANS|DATE|AMOUNT|NOTIF|OWN/i.test(i.text)).slice(0, 8).map((i) => `${i.x.toFixed(0)},${i.y.toFixed(0)}:${i.text}`).join(" | "));
console.log(items.slice(0, 20).map((i) => i.text).join(" "));
