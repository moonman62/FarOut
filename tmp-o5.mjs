import { ocrPdf, ocrTools } from "./src/ocr.js";
import { readFileSync } from "node:fs";
const bytes = readFileSync("test/fixtures/house/ptr-scan.pdf");
for (const psm of ["4", "11", "6"]) {
  const out = await ocrPdf(bytes, { tools: ocrTools(), psm, dpi: 400 });
  const items = out.pages.flatMap((p) => p.items);
  const dates = items.filter((i) => /\d{1,2}\/\d{1,2}\/\d{4}/.test(i.text));
  console.log(psm, "dates", dates.length, items.length, dates.slice(0, 6).map((i) => i.text).join(","));
}
