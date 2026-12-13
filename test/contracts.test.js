// A contract is a subject, not an issuer. The key is stable, the stub is idempotent, and every
// equity-only path must leave contract rows alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.js";
import { seed } from "../scripts/seed.js";
import { contractKey, contractName, deliveryMonthStart, isContractKey, parseContractKey } from "../src/contracts.js";
import { contractStub, listIssuers, upsertContractStub, upsertIssuerStub } from "../src/repo.js";

test("a contract key round-trips through root and delivery month", () => {
  assert.equal(contractKey("GC", "Z26"), "GCZ26");
  assert.deepEqual(parseContractKey("GCZ26"), { root: "GC", month: "Z26", year: 2026, month_number: 12 });
  assert.equal(isContractKey("GCZ26"), true);
  assert.equal(contractName("GCZ26"), "Gold December 2026");
  assert.equal(deliveryMonthStart("GCZ26"), "2026-12-01");
});

test("an untracked root and a malformed month both fail loudly", () => {
  assert.throws(() => contractKey("CL", "Z26"), /Untracked contract root/);
  assert.throws(() => contractKey("GC", "ZZ6"), /Malformed delivery month/);
  assert.equal(parseContractKey("CLZ26"), null);
  assert.equal(parseContractKey("GCZ6"), null);
  assert.equal(isContractKey("GC"), false);
});

test("a contract stub is created once and stays a contract on a second upsert", () => {
  const db = openDb(":memory:");
  try {
    upsertContractStub(db, { ticker: "GCZ26", name: "Gold December 2026", root: "GC", month: "Z26", firstNoticeDay: "2026-11-30" });
    upsertContractStub(db, { ticker: "GCZ26", name: "Gold December 2026", root: "GC", month: "Z26" });
    const stub = contractStub(db, "GCZ26");
    assert.equal(stub.subject_class, "contract");
    assert.equal(stub.cik, "");
    assert.equal(stub.sector, "Futures");
    assert.equal(stub.industry, "Gold");
    assert.equal(stub.contract_first_notice_day, "2026-11-30", "a later upsert without an FND keeps the known one");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM issuers WHERE ticker = 'GCZ26'").get().n, 1);
  } finally {
    db.close();
  }
});

test("a contract stub and an issuer stub can share the table without colliding", () => {
  const db = openDb(":memory:");
  try {
    seed(db, { now: new Date("2026-12-10T00:00:00Z") });
    const before = listIssuers(db, { subjectClass: "issuer", limit: 100 }).length;
    upsertIssuerStub(db, { ticker: "ZZTEST", name: "Stub Co", cik: "" });
    upsertContractStub(db, { ticker: "SIZ26", name: "Silver December 2026", root: "SI", month: "Z26" });
    assert.equal(listIssuers(db, { subjectClass: "contract", limit: 100 }).length, 4, "the three seeded contracts plus this one");
    assert.equal(listIssuers(db, { subjectClass: "issuer", limit: 100 }).length, before + 1);
  } finally {
    db.close();
  }
});

const CONTRACT_COLUMNS = ["subject_class", "contract_root", "contract_month", "contract_first_notice_day"];

test("an older database gains the contract columns on open and the series tables", () => {
  const dir = mkdtempSync(join(tmpdir(), "farout-contracts-"));
  const path = join(dir, "old.db");
  try {
    // An issuers table from before contracts: the four columns are absent by construction.
    const legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE issuers (
      ticker TEXT PRIMARY KEY, name TEXT NOT NULL, sector TEXT NOT NULL, industry TEXT NOT NULL,
      cik TEXT NOT NULL, market_cap REAL NOT NULL, float_shares REAL NOT NULL, avg_volume REAL NOT NULL,
      price REAL NOT NULL, price_5d_ago REAL NOT NULL, description TEXT NOT NULL
    )`);
    legacy.close();

    const db = openDb(path, { mode: "live" });
    try {
      const have = new Set(db.prepare("PRAGMA table_info(issuers)").all().map((row) => row.name));
      for (const column of CONTRACT_COLUMNS) assert.ok(have.has(column), `${column} is added`);
      const series = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
      assert.ok(series.has("registered_stock"));
      assert.ok(series.has("delivery_notice"));
    } finally {
      db.close();
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows may hold the WAL briefly */ }
  }
});

test("the derived first notice day is the business day before the delivery month", async () => {
  const { firstNoticeDay } = await import("../src/contracts.js");
  const { previousTradingDay } = await import("../src/market-calendar.js");
  assert.equal(firstNoticeDay("GCZ26", { previousTradingDay }), "2026-11-30", "Thanksgiving is skipped, not the Monday");
  assert.equal(firstNoticeDay("SIF27", { previousTradingDay }), "2026-12-31", "New Year's Day rolls back into the old year");
  assert.equal(firstNoticeDay("HGH27", { previousTradingDay }), "2027-02-26");
});
