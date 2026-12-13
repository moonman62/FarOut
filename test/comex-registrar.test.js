// The registrar source: one candidate per metal per run, the day taken from the workbook, and the
// wrong-metal file rejected rather than stored under the right key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/db.js";
import { discover, parse, store, descriptor, comexRegistrarSource } from "../src/sources/comex-registrar.js";
import { validateSource } from "../src/sources/contract.js";
import { contractStub, registeredSeries, sourceCursor } from "../src/repo.js";

const GOLD = readFileSync(fileURLToPath(new URL("./fixtures/comex/Gold_Stocks.xls", import.meta.url)));
const SILVER = readFileSync(fileURLToPath(new URL("./fixtures/comex/Silver_Stocks.xls", import.meta.url)));

const record = (db, parsed, overrides = {}) => ({
  candidate: { external_id: "GC|2026-12-12", subject: "GC", form: "COMEX-STOCKS", accepted_at: "2026-12-12T22:00:00.000Z", root: "GC", ...overrides },
  source: { id: descriptor.id, provenance_floor: descriptor.provenance_floor },
  parsed,
  fetchedAt: "2026-12-12T23:00:00.000Z",
  rawPath: null,
  rawSha256: null,
  sourceUrl: "https://www.cmegroup.com/delivery_reports/Gold_Stocks.xls",
  ...overrides
});

test("the source registers with the futures descriptor and a binary xls document", () => {
  const validated = validateSource(comexRegistrarSource);
  assert.equal(validated.descriptor.lens, "futures");
  assert.equal(validated.document.kind, "binary");
  assert.equal(validated.document.extension, "xls");
});

test("discovery asks once per metal for the prior trading day, and never backfills", async () => {
  const plan = await discover({ mode: "nightly", cursorFor: () => null, now: new Date("2026-12-13T12:00:00Z") });
  assert.deepEqual(plan.subjects.map((s) => s.subject).sort(), ["GC", "HG", "SI"]);
  for (const subject of plan.subjects) {
    const item = subject.groups[0].candidates[0];
    assert.equal(item.external_id, `${subject.subject}|2026-12-11`);
  }
  assert.deepEqual(await discover({ mode: "backfill", cursorFor: () => null, now: new Date() }), { polled: 0, throttled: false, subjects: [], extra: [] });
});

test("the real gold workbook parses through the seam", () => {
  const result = parse(GOLD, { root: "GC" });
  assert.equal(result.ok, true);
  assert.equal(result.document.registered > 0, true);
  assert.equal(result.document.activity_date, "2026-12-10");
});

test("a malformed workbook and a wrong-metal file are typed rejections", () => {
  assert.equal(parse(Buffer.from("not a workbook"), { root: "GC" }).rejection.code, "malformed_xls");
  assert.equal(parse(Buffer.alloc(0), { root: "GC" }).rejection.code, "empty_document");
  assert.equal(parse(SILVER, { root: "GC" }).rejection.code, "wrong_metal");
});

test("the store keys on the workbook's own activity date and advances the cursor", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    store(db, record(db, parse(GOLD, { root: "GC" })));
    const series = registeredSeries(db, "GCZ26");
    assert.equal(series.length, 1);
    assert.equal(series[0].d, "2026-12-10");
    assert.ok(series[0].registered > 0);
    assert.equal(contractStub(db, "GCZ26").subject_class, "contract");
    assert.equal(sourceCursor(db, descriptor.id, "GC").last_accession, "2026-12-10");

    // A second run the same day rewrites the one key instead of adding a second row.
    store(db, record(db, parse(GOLD, { root: "GC" })));
    assert.equal(registeredSeries(db, "GCZ26").length, 1);
  } finally {
    db.close();
  }
});
