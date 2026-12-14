// The committed House fixture set: every parser state and every eligibility branch, all offline.
// Each case owns its price bar, so fit, non-fit, late, identity and band behaviour are observable
// through the intake seam without a network call or a hand-edited PDF.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { parseMemberData } from "../src/house.js";
import { intakeCandidate } from "../src/intake.js";
import { runLedgerDay } from "../src/ledger-run.js";
import { replaceMembers } from "../src/repo.js";
import { getSource } from "../src/sources/index.js";
import { CASES, STATES } from "./fixtures/house/cases.js";

const SOURCE = "house-ptr";
const AT = "2026-12-10T22:00:00.000Z";
const DAY = "2026-12-10";
const MEMBER_DATA = readFileSync(new URL("./fixtures/house/MemberData.xml", import.meta.url), "utf8");

function dbFor(item) {
  const db = openDb(":memory:", { mode: "live" });
  replaceMembers(db, parseMemberData(item.memberData ?? MEMBER_DATA), { at: AT });
  if (item.ticker) {
    db.prepare(`INSERT INTO issuers(ticker, name, sector, industry, cik, market_cap, float_shares,
      avg_volume, price, price_5d_ago, description) VALUES(?,?,'sector','Test',?,0,0,0,50,50,'')`)
      .run(item.ticker, item.ticker, `cik-${item.ticker}`);
    db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, sector, source, added_at, refreshed_at)
      VALUES(?,?,?,'NYSE',?,'committed',?,?)`)
      .run(`cik-${item.ticker}`, item.ticker, item.ticker, item.sector, AT, AT);
    db.prepare("UPDATE issuers SET sector = ? WHERE ticker = ?").run(item.sector, item.ticker);
    if (item.watch) {
      db.prepare("INSERT INTO watchlist(ticker, note, created_at) VALUES(?,?,?)").run(item.ticker, null, AT);
    }
  }
  if (item.price_bar) {
    db.prepare("INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES(?,?,?,?)")
      .run(item.price_bar.ticker, item.price_bar.day, item.price_bar.close, AT);
  }
  return db;
}

// `readFileSync` is read once per process; the case bytes stay in the fixture module.

function candidate(item) {
  return {
    source_id: SOURCE, external_id: item.docId, subject: `2026-${item.docId[0]}`,
    doc_id: item.docId, year: "2026", form: "P",
    accepted_at: `${item.filing_date}T22:00:00.000Z`, filing_date: item.filing_date,
    state_dst: item.filer.state_district, filer: item.filer
  };
}

function transport(item) {
  return {
    async fetchDocument(year, docId) {
      assert.equal(year, "2026");
      assert.equal(docId, item.docId);
      if (item.bytes) return { bytes: item.bytes, name: `${docId}.pdf`, url: null };
      return { bytes: Buffer.from("%PDF-fixture"), name: `${docId}.pdf`, url: null };
    }
  };
}

const OCR_OFF = async () => {
  const err = new Error("OCR needs tesseract and pdftoppm; missing tesseract.");
  err.code = "ocr_unavailable";
  throw err;
};

const ingest = (db, item) => intakeCandidate({
  db, source: getSource(SOURCE), transport: transport(item), at: AT, rawDir: null, ocr: OCR_OFF,
  extractText: item.pages ? () => ({ pages: item.pages() }) : undefined
}, candidate(item));

const signals = (db) => db.prepare("SELECT * FROM signals ORDER BY id").all();
const alerts = (db) => db.prepare("SELECT * FROM alerts ORDER BY id").all();

test("the fixture set covers every state and every parser state offline", () => {
  assert.deepEqual(STATES, ["AQ", "AR", "CA", "GA", "IN", "MA", "NC", "NY", "OK", "TN"]);
  assert.deepEqual(CASES.map((item) => item.id).sort(),
    ["ambiguous", "aq-staples", "ca-beverage", "encrypted", "high-band", "in-materials",
      "late", "nc-materials", "non-fit", "normal", "ny-financials", "ok-energy", "scan"]);
  assert.ok(CASES.filter((item) => item.state).length >= STATES.length, "one fixture per state");
  assert.ok(CASES.every((item) => item.bytes || item.pages), "every case is self-contained");
  const priced = CASES.filter((item) => item.expected.outcome === "parsed");
  assert.ok(priced.every((item) => item.price_bar), "every ratable case prints its own bar");
});

for (const item of CASES) {
  test(`${item.id}: ${item.expected.outcome} with the declared eligibility branch`, async () => {
    const db = dbFor(item);
    try {
      if (item.price_bar) {
        assert.equal(db.prepare("SELECT close FROM price_bars WHERE ticker = ? AND d = ?")
          .get(item.price_bar.ticker, item.price_bar.day).close, item.price_bar.close);
      }
      const result = await ingest(db, item);
      assert.equal(result.outcome, item.expected.outcome, JSON.stringify(result.rejection));
      if (item.expected.rejection) {
        assert.equal(result.rejection.code, item.expected.rejection);
      }

      const rows = signals(db);
      assert.equal(rows.length, item.expected.rows);
      if (!item.expected.rows) {
        const inbox = db.prepare("SELECT state FROM filings_inbox").get();
        assert.equal(inbox.state, item.expected.outcome);
        return;
      }

      for (const row of rows) {
        assert.equal(row.committee_fit, item.expected.fit);
        if (item.expected.identity === "ambiguous") {
          assert.match(row.actor_id, /^unresolved:/);
          assert.equal(db.prepare("SELECT reason FROM identity_queue").get().reason, "ambiguous");
        } else {
          assert.match(row.actor_id, /^bioguide:/);
        }
        if (item.expected.relationship) assert.equal(row.relationship, item.expected.relationship);
        if (item.expected.late === 1) assert.equal(row.timeliness, "late");
      }
      const ordinary = rows.filter((row) => row.kind !== "late_disclosure");
      assert.equal(ordinary.length, item.expected.late ? 1 : rows.length);
      assert.ok(ordinary.every((row) => row.strength === item.expected.strength));
      assert.equal(rows.filter((row) => row.kind === "late_disclosure").length, item.expected.late);

      // A watched, priced, fit strength-4+ row alerts once per accession; ambiguity and non-fit do not.
      const shouldAlert = item.expected.fit === 1 && item.expected.strength >= 4 && item.expected.identity !== "ambiguous";
      assert.equal(alerts(db).length, shouldAlert ? 1 : 0);

      // The ledger opens cohorts for every current priced, fit, resolved row, late sibling included.
      const shouldCohort = item.expected.fit === 1 && item.expected.identity !== "ambiguous";
      await runLedgerDay(db, { day: DAY, now: new Date(AT) });
      const cohorts = db.prepare("SELECT COUNT(*) n FROM cohorts").get().n;
      assert.equal(cohorts, shouldCohort ? rows.length * 2 : 0);
    } finally {
      db.close();
    }
  });
}

