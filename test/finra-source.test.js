// The FINRA source is one candidate per due cycle through the normal intake seam: discovery reads
// the official calendar and the publication cursor, fetch is the async POST and its signed result,
// and a cycle is only terminal after its result validates. Empty or malformed bytes leave the
// cursor exactly where it was and the raw document on disk for a retry.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.js";
import { RATIO_TIERS } from "../src/config.js";
import { sourceCursor } from "../src/repo.js";
import { runDaily } from "../src/run-daily.js";
import { getSource } from "../src/sources/index.js";
import { discover, finraSource, lookupUniverse, universeLookup } from "../src/sources/finra.js";

const PUBLICATION_DAY = new Date("2026-12-09T22:00:00Z");
const settlement = "2026-11-30";

const VALID = JSON.stringify([
  {
    symbolCode: "A", issueName: "Agilent Technologies Inc.", settlementDate: settlement,
    currentShortPositionQuantity: 4_605_029, previousShortPositionQuantity: 5_050_890,
    averageDailyVolumeQuantity: 2_318_514, daysToCoverQuantity: 1.99
  }
]);

function fakeFinra({ body = VALID, status = 202 } = {}) {
  const calls = [];
  return {
    calls,
    async shortInterest({ settlementDate }) {
      calls.push({ kind: "shortInterest", settlementDate });
      if (status !== 202) throw Object.assign(new Error(`HTTP ${status}`), { status });
      return { bytes: Buffer.from(body, "utf8"), name: `${settlementDate}.json` };
    }
  };
}

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  const at = PUBLICATION_DAY.toISOString();
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(NULL, 'TEST', 'Test Co', 'Nasdaq', 'committed', ?, ?)`).run(at, at);
  return db;
}

const nightly = (transport, over = {}) => ({
  transport: {}, transports: { "finra-short": transport }, sources: [finraSource],
  now: PUBLICATION_DAY, rawDir: null, trigger: "manual", ...over
});

test("the registered descriptor carries the positioning shape and source-specific tier edges", () => {
  const source = getSource("finra-short");
  assert.ok(source, "the source is registered");
  assert.equal(source.descriptor.lens, "positioning");
  assert.equal(source.descriptor.provenance_floor, 0.7);
  assert.equal(source.descriptor.half_life, 10);
  assert.equal(source.descriptor.eligibility_rule, "corroborated_or_high");
  assert.equal(source.descriptor.strength_model, "ratio_tiers");
  assert.deepEqual(source.descriptor.kinds, ["short_interest_surge", "short_interest_drop"]);
  assert.ok(source.descriptor.ratio_tiers.length);
  assert.notDeepEqual(source.descriptor.ratio_tiers, RATIO_TIERS, "the source owns its edges");
  assert.ok(Object.isFrozen(source.descriptor.ratio_tiers));
});

test("a FINRA symbol resolves exact, then by exchange-file alias, then flattened", () => {
  const db = liveDb();
  const at = PUBLICATION_DAY.toISOString();
  const insert = (cik, ticker) => db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES(?, ?, 'Issuer', 'NYSE', 'committed', ?, ?)`).run(cik, ticker, at, at);
  const alias = (symbol, cik, ticker) => db.prepare(
    "INSERT INTO ticker_aliases(symbol, cik, ticker, updated_at) VALUES(?,?,?,?)"
  ).run(symbol, cik, ticker, at);
  try {
    insert("0000000001", "TEST");
    insert("0000000002", "CLASS-A");
    insert("0000000003", "BRK-B");
    insert("0000000004", "ALIASSHADOW");
    alias("TEST", "0000000002", "CLASS-A");
    alias("BRKA", "0000000002", "CLASS-A");
    alias("BRKB", "0000000002", "CLASS-A");

    const lookup = universeLookup(db);
    assert.equal(lookupUniverse(lookup, "TEST")?.cik, "0000000001", "an exact universe ticker wins over the alias");
    assert.equal(lookupUniverse(lookup, "BRKA")?.cik, "0000000002", "an alias resolves a class sibling");
    assert.equal(lookupUniverse(lookup, "BRKB")?.cik, "0000000002", "an alias beats the flattened form");
    assert.equal(lookupUniverse(lookup, "ALIASSHADOW")?.cik, "0000000004", "the flattened form is the last resort");
    assert.equal(lookupUniverse(lookup, "BRK"), undefined, "a lookalike is never a prefix match");
  } finally {
    db.close();
  }
});

test("discovery offers the cycle on its publication day only, and honours the cursor", async () => {
  const plan = await discover({
    transport: fakeFinra(), cursorFor: () => null, now: PUBLICATION_DAY
  });
  assert.equal(plan.subjects.length, 1);
  const candidate = plan.subjects[0].groups[0].candidates[0];
  assert.equal(candidate.external_id, settlement);
  assert.equal(candidate.subject, "publication");
  assert.equal(candidate.settlement_date, settlement);
  assert.equal(candidate.publication_date, "2026-12-09");
  assert.equal(candidate.accepted_at, "2026-12-09T12:00:00.000Z");

  const early = await discover({
    transport: fakeFinra(), cursorFor: () => null, now: new Date("2026-12-08T22:00:00Z")
  });
  assert.deepEqual(
    early.subjects.map((subject) => subject.groups[0].candidates[0].external_id),
    ["2026-11-13"],
    "the 11-30 cycle is not due before its publication day"
  );

  const after = await discover({
    transport: fakeFinra(), cursorFor: () => ({ last_accession: settlement }), now: PUBLICATION_DAY
  });
  assert.deepEqual(after.subjects, [], "a stored cycle is not refetched");
});

test("discovery without a FINRA-capable transport plans nothing", async () => {
  const plan = await discover({ transport: {}, cursorFor: () => null, now: PUBLICATION_DAY });
  assert.deepEqual(plan, { polled: 0, throttled: false, subjects: [], extra: [] });
});

test("the raw result is hashed, retained and the cycle cursor advances with no rows yet", async () => {
  const db = liveDb();
  const dir = mkdtempSync(join(tmpdir(), "farout-finra-"));
  const transport = fakeFinra();
  try {
    const report = await runDaily(db, nightly(transport, { rawDir: dir }));
    assert.equal(report.status, "ok");
    assert.equal(report.filings_fetched, 1);
    assert.equal(report.signals_stored, 0, "ticket 03 owns rows");

    const inbox = db.prepare("SELECT * FROM filings_inbox").get();
    assert.equal(inbox.source_id, "finra-short");
    assert.equal(inbox.state, "parsed");
    assert.equal(inbox.accession, settlement);
    const file = join(dir, `finra-short-${settlement}.json`);
    assert.ok(existsSync(file), "the raw cycle is retained");
    const bytes = readFileSync(file);
    const sha = createHash("sha256").update(bytes).digest("hex");
    assert.equal(inbox.raw_sha256, sha);
    assert.equal(inbox.raw_path, file);

    assert.equal(sourceCursor(db, "finra-short", "publication").last_accession, settlement);

    const again = await runDaily(db, nightly(transport, { rawDir: dir }));
    assert.equal(again.status, "ok");
    assert.equal(again.filings_fetched, 0);
    assert.equal(transport.calls.length, 1, "a rerun does not refetch the cycle");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty or malformed cycle fails closed without advancing the cursor", async () => {
  for (const body of ["", "[]", "[{]", VALID.replace('"symbolCode":"A",', "")]) {
    const db = liveDb();
    const dir = mkdtempSync(join(tmpdir(), "farout-finra-bad-"));
    try {
      const report = await runDaily(db, nightly(fakeFinra({ body }), { rawDir: dir }));
      assert.equal(report.status, "failed", `body ${JSON.stringify(body.slice(0, 20))}`);
      assert.ok(report.errors.length);
      assert.equal(sourceCursor(db, "finra-short", "publication"), null);
      assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
      assert.ok(existsSync(join(dir, `finra-short-${settlement}.json`)), "the bad bytes are kept");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("a not-published 204 fails the fetch and leaves the cursor alone", async () => {
  const db = liveDb();
  try {
    const report = await runDaily(db, nightly(fakeFinra({ status: 204 })));
    assert.equal(report.status, "failed");
    assert.equal(sourceCursor(db, "finra-short", "publication"), null);
  } finally {
    db.close();
  }
});
