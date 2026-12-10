import { test } from "node:test";
import assert from "node:assert/strict";
import { selectNewFilings } from "../src/discovery.js";

const NOW = new Date("2026-12-10T22:00:00.000Z");
const daysAgo = (days) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const submission = (rows) => ({
  filings: {
    recent: {
      accessionNumber: rows.map((r) => r.accession),
      form: rows.map((r) => r.form),
      acceptanceDateTime: rows.map((r) => r.acceptance),
      filingDate: rows.map((r) => r.acceptance.slice(0, 10)),
      primaryDocument: rows.map(() => "form4.xml")
    }
  }
});

test("only forms 4 and 4/A past the cursor are selected, oldest first", () => {
  const body = submission([
    { accession: "A-2", form: "4", acceptance: daysAgo(2) },
    { accession: "A-1", form: "4/A", acceptance: daysAgo(3) },
    { accession: "A-3", form: "8-K", acceptance: daysAgo(1) },
    { accession: "A-4", form: "4", acceptance: daysAgo(9) }
  ]);

  const result = selectNewFilings(body, { cursor: { last_acceptance_at: daysAgo(4) }, now: NOW });
  assert.deepEqual(result.selected.map((f) => f.accession), ["A-1", "A-2"]);
  assert.equal(result.skipped.old, 1);
  assert.equal(result.skipped.form, 1);
});

test("no cursor falls back to the seven-day catch-up floor", () => {
  const body = submission([
    { accession: "A-6", form: "4", acceptance: daysAgo(6) },
    { accession: "A-8", form: "4", acceptance: daysAgo(8) },
    { accession: "A-20", form: "4", acceptance: daysAgo(20) }
  ]);
  const result = selectNewFilings(body, { now: NOW });
  assert.deepEqual(result.selected.map((f) => f.accession), ["A-6"]);
  assert.equal(result.skipped.old, 2);
});

test("a ten-day-old cursor still catches up only the last seven days", () => {
  const body = submission([
    { accession: "A-8", form: "4", acceptance: daysAgo(8) },
    { accession: "A-2", form: "4", acceptance: daysAgo(2) }
  ]);
  const result = selectNewFilings(body, { cursor: { last_acceptance_at: daysAgo(10) }, now: NOW });
  assert.deepEqual(result.selected.map((f) => f.accession), ["A-2"]);
});

test("a duplicate accession is selected once and undated rows are skipped", () => {
  const body = submission([
    { accession: "A-1", form: "4", acceptance: daysAgo(1) },
    { accession: "A-1", form: "4/A", acceptance: daysAgo(1) },
    { accession: "A-9", form: "4", acceptance: "not-a-date" }
  ]);
  const result = selectNewFilings(body, { now: NOW });
  assert.deepEqual(result.selected.map((f) => f.accession), ["A-1"]);
  assert.equal(result.skipped.duplicate, 1);
  assert.equal(result.skipped.undated, 1);
});

test("malformed submissions bodies select nothing instead of throwing", () => {
  for (const body of [null, {}, { filings: {} }, { filings: { recent: {} } }]) {
    const result = selectNewFilings(body, { now: NOW });
    assert.deepEqual(result.selected, []);
  }
});
