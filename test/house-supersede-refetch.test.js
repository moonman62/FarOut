import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { intakeCandidate } from "../src/intake.js";
import { getSource } from "../src/sources/index.js";

const SOURCE = "house-ptr";
const AT = "2026-12-10T22:00:00.000Z";
const YEAR = "2026";
const PDF = {
  amendment: readFileSync(new URL("./fixtures/house/ptr-amendment.pdf", import.meta.url)),
  amendmentOriginal: readFileSync(new URL("./fixtures/house/ptr-amendment-original.pdf", import.meta.url))
};

function candidate(docId) {
  return {
    source_id: SOURCE, external_id: docId, subject: `${YEAR}-${docId[0]}`, doc_id: docId, year: YEAR,
    form: "P", accepted_at: "2026-01-07T00:00:00.000Z", filing_date: "2026-01-07", state_dst: "NC07"
  };
}

const transportFor = (files) => ({
  async fetchDocument(year, docId) {
    return { bytes: files[docId], name: `${docId}.pdf`, url: `https://example.test/${year}/${docId}.pdf` };
  }
});

const ingest = (db, transport, docId, over = {}) => intakeCandidate({
  db, source: getSource(SOURCE), transport, at: AT, rawDir: null, ...over
}, candidate(docId));

test("refetching a superseded original does not un-supersede it", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const transport = transportFor({ "20033758": PDF.amendmentOriginal, "20033759": PDF.amendment });
    await ingest(db, transport, "20033758");
    await ingest(db, transport, "20033759");
    const before = db.prepare("SELECT superseded_by FROM signals WHERE accession = '20033758'").get();
    assert.equal(before.superseded_by, "20033759");

    const again = await ingest(db, transport, "20033758", { refetchKnown: true });
    assert.equal(again.outcome, "parsed");
    const after = db.prepare("SELECT superseded_by FROM signals WHERE accession = '20033758'").get();
    assert.equal(after.superseded_by, "20033759", "the refetched original stays superseded");
    const inbox = db.prepare("SELECT state, superseded_by FROM filings_inbox WHERE accession = '20033758'").get();
    assert.equal(inbox.state, "superseded");
    assert.equal(inbox.superseded_by, "20033759");

    // Follow every pointer to its terminus; a cycle would never terminate.
    const pointers = new Map(
      db.prepare("SELECT accession, superseded_by FROM signals WHERE superseded_by IS NOT NULL")
        .all().map((row) => [row.accession, row.superseded_by])
    );
    for (const start of pointers.keys()) {
      const seen = new Set();
      let cursor = start;
      while (pointers.has(cursor)) {
        assert.ok(!seen.has(cursor), `supersession cycle at ${cursor}`);
        seen.add(cursor);
        cursor = pointers.get(cursor);
      }
    }
  } finally {
    db.close();
  }
});

