// One-off: give every structure node its [conv] source line and mark n4 flat.
import { readFileSync, writeFileSync } from "node:fs";

const file = "intent/STRUCTURE.md";
const SOURCE = {
  n1: "GOV.UK clear language (explain a term at first use); docs/DESIGN.md rule 1",
  "n1.1": "intent/SLICES/01/MOCK/b.html, chosen at the mock card",
  "n1.2": "GOV.UK clear language; the three mocks",
  "n1.3": "the three mocks; public/app.js NAV",
  "n1.4": "scripts/seed.js (demo fixtures); the live empty state in public/ui.js",
  n2: "NN/g, Progressive disclosure: hidden navigation costs discoverability",
  "n2.1": "NN/g, Progressive disclosure; public/ui.js footer",
  "n2.2": "public/app.js ROUTES; scripts/ui-probe.js route list",
  "n2.3": "intent/SLICES/01/MOCK/b.html",
  n3: "GOV.UK clear language; ONS plain language; Pencil & Paper dashboard patterns",
  "n3.1": "GLOSSARY.md; the visible strings in public/views",
  "n3.2": "GOV.UK clear language, 'explain it the first time you use it'",
  "n3.3": "public/ui.js tier helper; src/config.js TIERS",
  n4: "Pencil & Paper dashboard patterns; public/views/opportunities.js table head",
  "n5": "public/views/issuer.js poster",
  "n5.1": "src/dossier.js signal list",
  n6: "docs/DESIGN.md rules 3-6",
  "n6.1": "public/ui.js empty() and liveEmpty()",
  "n6.2": "scripts/ui-probe.js",
  n7: "public/views/methodology.js; ONS plain language",
  "n7.1": "GLOSSARY.md term set",
  "n7.2": "the desk's register in public/views/about.js"
};
const FLAT = { n4: "one row-level treatment; the forks are all inside the cells, nothing left to descend" };

const lines = readFileSync(file, "utf8").split("\n");
const out = [];
let current = null;

for (const line of lines) {
  const head = /^## (\S+?) ·/u.exec(line);
  if (head) current = head[1];
  out.push(line);
  if (current && /^read: /u.test(line)) {
    if (SOURCE[current]) out.push(`source: ${SOURCE[current]}`);
    if (FLAT[current]) out.push(`flat: ${FLAT[current]}`);
    current = null;
  }
}

writeFileSync(file, out.join("\n"), "utf8");
console.log(`sources added: ${Object.keys(SOURCE).length}`);
