import { ocrPdf, ocrTools } from "./src/ocr.js";
import { readFileSync } from "node:fs";
const bytes = readFileSync("test/fixtures/house/ptr-scan.pdf");
for (const dpi of [300, 600]) {
  const out = await ocrPdf(bytes, { tools: ocrTools(), dpi });
  const items = out.pages.flatMap((p) => p.items);
  const words = items.filter((i) => /^[A-Za-z]{2,}$/.test(i.text));
  const dates = items.filter((i) => /\d{1,2}\/\d{1,2}\/\d{4}/.test(i.text));
  console.log(dpi, "items", items.length, "words", words.length, "dates", dates.length);
}
