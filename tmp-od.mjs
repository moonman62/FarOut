import { extractPdfText } from "./src/document-text.js";
import { readFileSync } from "node:fs";
const t = await extractPdfText(readFileSync("test/fixtures/house/ptr-scan.pdf"));
console.log("pages", t.pages.length, "items", t.pages[0].items.length);
