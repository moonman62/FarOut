import { ocrTools, ocrPdf } from "./src/ocr.js";
import { readFileSync } from "node:fs";
const tools = ocrTools();
console.log({ ok: tools.ok, t: !!tools.tesseract, p: !!tools.pdftoppm });
if (tools.ok) {
  const out = await ocrPdf(readFileSync("test/fixtures/house/ptr-scan.pdf"), { tools });
  console.log("pages", out.pages.length, "conf", out.confidence.toFixed(0), "first", JSON.stringify(out.pages[0]?.items.slice(0, 5)));
}
