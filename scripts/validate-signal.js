// Validate an adapter payload against the signal contract.
// Usage: node scripts/validate-signal.js signals.json   (array or JSONL)
import { readFileSync } from "node:fs";
import { validate } from "./seed.js";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/validate-signal.js <file.json|jsonl>");
  process.exit(2);
}

const text = readFileSync(file, "utf8").trim();
let records;
try {
  records = text.startsWith("[") ? JSON.parse(text) : text.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
} catch (err) {
  console.error(`Cannot parse ${file}: ${err.message}`);
  process.exit(2);
}

let failures = 0;
for (const [i, record] of records.entries()) {
  try {
    validate({
      external_id: `import-${i}`,
      lens: record.lens,
      kind: record.kind,
      direction: record.direction,
      strength: record.strength,
      informed_at: record.informed_at,
      observed_at: record.observed_at,
      source_url: record.source_url,
      provenance_quality: record.provenance_quality,
      crowding: record.crowding,
      detail: record.detail,
      excerpt: record.excerpt
    });
  } catch (err) {
    failures++;
    console.error(`record ${i}: ${err.message}`);
  }
}
console.log(`${records.length - failures}/${records.length} valid`);
process.exit(failures ? 1 : 0);
