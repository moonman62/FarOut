// The congressional store writes the evidence scoring needs: the fit derived from live committee
// assignments, the relationship, the band, the notification date and the statutory timeliness.
// Beyond 45 days it emits a separate late_disclosure signal of its own.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { parseMemberData } from "../src/house.js";
import { intakeCandidate } from "../src/intake.js";
import { replaceMembers } from "../src/repo.js";
import { getSource } from "../src/sources/index.js";

const SOURCE = "house-ptr";
const AT = "2026-12-10T22:00:00.000Z";
const YEAR = "2026";
const MEMBER_DATA = readFileSync(new URL("./fixtures/house/MemberData.xml", import.meta.url), "utf8");
const PDF = readFileSync(new URL("./fixtures/house/ptr-normal.pdf", import.meta.url));
const DERIVATIVES = readFileSync(new URL("./fixtures/house/ptr-derivatives.pdf", import.meta.url));

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  replaceMembers(db, parseMemberData(MEMBER_DATA), { at: AT });
  return db;
}

function universe(db, ticker, sector) {
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, sector, source, added_at, refreshed_at)
    VALUES(?,?,?,'Nasdaq',?,'committed',?,?)`).run(`cik-${ticker}`, ticker, `${ticker} Inc`, sector, AT, AT);
}

function candidate(docId, over = {}) {
  return {
    source_id: SOURCE, external_id: docId, subject: `${YEAR}-${docId[0]}`, doc_id: docId, year: YEAR,
    form: "P", accepted_at: `${over.filingDate ?? "2026-12-10"}T00:00:00.000Z`,
    filing_date: over.filingDate ?? "2026-12-10", state_dst: over.state_dst ?? "AR02", ...over
  };
}

const transportFor = (bytes) => ({
  async fetchDocument(year, docId) {
    return { bytes, name: `${docId}.pdf`, url: `https://example.test/${year}/${docId}.pdf` };
  }
});

const ingest = (db, bytes, item) => intakeCandidate({
  db, source: getSource(SOURCE), transport: transportFor(bytes), at: AT, rawDir: null
}, item);

const signals = (db) => db.prepare("SELECT * FROM signals ORDER BY id").all();

test("the store derives committee fit from the live assignments and the issuer sector", async () => {
  const db = liveDb();
  try {
    universe(db, "JBGS", "Real estate");
    const result = await ingest(db, PDF, candidate("20035807"));
    assert.equal(result.outcome, "parsed", JSON.stringify(result.rejection));

    const [signal] = signals(db);
    assert.equal(signal.committee_fit, 1, "Hill sits on Financial Services and JBGS is real estate");
    assert.equal(signal.relationship, "self");
    assert.equal(signal.notification_date, "2026-11-09");
    assert.equal(signal.strength_model, "band_midpoint");
    assert.equal(signal.band_cap, 4);
    assert.equal(signal.strength, 2, "band midpoint tier 1 plus the fit tier");
    assert.equal(signal.timeliness, "late", "filed one day past the 30-day notification deadline");
  } finally {
    db.close();
  }
});

test("a non-fit row stores committee_fit 0 but stays in history", async () => {
  const db = liveDb();
  try {
    // Pelosi's only fixture assignment is Appropriations, which has no sector jurisdiction here.
    const result = await ingest(db, DERIVATIVES, candidate("20033725", {
      state_dst: "CA11", filingDate: "2026-01-23"
    }));
    assert.equal(result.outcome, "parsed", JSON.stringify(result.rejection));
    const rows = signals(db);
    assert.ok(rows.length >= 15);
    assert.ok(rows.every((row) => row.committee_fit === 0));
  } finally {
    db.close();
  }
});

test("a filing beyond 45 days is late and emits its own late_disclosure signal", async () => {
  const db = liveDb();
  try {
    universe(db, "JBGS", "Real estate");
    const result = await ingest(db, PDF, candidate("20035807", { filingDate: "2026-12-31" }));
    assert.equal(result.outcome, "parsed", JSON.stringify(result.rejection));

    const rows = signals(db);
    const trade = rows.find((row) => row.kind === "committee_adjacent_sell");
    const late = rows.find((row) => row.kind === "late_disclosure");
    assert.ok(trade, "the trade row is stored");
    assert.ok(late, "the late disclosure is a separate signal");
    assert.equal(trade.timeliness, "late");
    assert.equal(late.timeliness, "late");
    assert.equal(late.external_id, `${trade.external_id}|late`);
    assert.equal(late.direction, trade.direction);
    assert.equal(late.actor_id, trade.actor_id);
    assert.equal(late.committee_fit, trade.committee_fit);
    assert.equal(late.amount_low, trade.amount_low);
    assert.equal(late.informed_at, trade.informed_at);
    assert.equal(late.observed_at, "2026-12-31T00:00:00.000Z");
    assert.deepEqual(result.row_keys.sort(), rows.map((row) => row.external_id).sort());
  } finally {
    db.close();
  }
});

test("a filing inside the statutory window emits no late signal", async () => {
  const db = liveDb();
  try {
    universe(db, "JBGS", "Real estate");
    await ingest(db, PDF, candidate("20035807"));
    assert.equal(signals(db).filter((row) => row.kind === "late_disclosure").length, 0);
  } finally {
    db.close();
  }
});

