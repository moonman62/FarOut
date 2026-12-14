// The signal legs through the stores: anticipation is tagged, the window suppresses, and a missing
// paper interest never becomes a zero cover.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { store as storeStock, descriptor as stockDescriptor } from "../src/sources/comex-registrar.js";
import { store as storeNotices, descriptor as noticeDescriptor } from "../src/sources/comex-notices.js";
import { signalByRowKey, upsertContractStub, upsertOpenInterest, upsertRegisteredStock } from "../src/repo.js";

const source = (descriptor) => ({ ...descriptor });

function stockRecord(contract, root, day, registered, withdrawn, overrides = {}) {
  return {
    candidate: { external_id: `${root}|${day}`, subject: root, form: "COMEX-STOCKS", accepted_at: `${day}T22:00:00.000Z`, root, ...overrides },
    source: source(stockDescriptor),
    parsed: { ok: true, document: { root, metal: root, contract, activity_date: day, report_date: day, registered, withdrawn, matches_expected: true } },
    fetchedAt: `${day}T23:00:00.000Z`,
    rawPath: null,
    rawSha256: null,
    sourceUrl: "https://www.cmegroup.com/delivery_reports/Gold_Stocks.xls"
  };
}

function noticeRecord(day, rows, overrides = {}) {
  return {
    candidate: { external_id: day, subject: "publication", form: "COMEX-NOTICES", accepted_at: `${day}T22:00:00.000Z`, ...overrides },
    source: source(noticeDescriptor),
    parsed: { ok: true, document: { business_date: day, rows, untracked: [] } },
    fetchedAt: `${day}T23:00:00.000Z`,
    rawPath: null,
    rawSha256: null,
    sourceUrl: "https://www.cmegroup.com/delivery_reports/MetalsIssuesAndStopsReport.pdf"
  };
}

test("a thin cover fires only when paper interest is known, and is stamped anticipatory", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertContractStub(db, { ticker: "GCZ26", name: "Gold December 2026", root: "GC", month: "Z26" });
    storeStock(db, stockRecord("GCZ26", "GC", "2026-11-10", 100, 0));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM signals").get().n, 0, "no paper interest, no cover signal");

    upsertOpenInterest(db, "GC", "2026-11-11", 1000);
    upsertOpenInterest(db, "GC", "2026-11-10", 1000);
    storeStock(db, stockRecord("GCZ26", "GC", "2026-11-11", 40, 0));
    const signal = signalByRowKey(db, "registered_cover_low|GCZ26|2026-11-11");
    assert.ok(signal, "0.04 days of cover against a 3 day floor fires");
    assert.equal(signal.anticipatory, true);
    assert.equal(signal.direction, "bullish");
    assert.match(signal.detail, /cover 0\.04 days/);
    assert.equal(signal.strength, 5, "a cover twenty-five times under the floor takes the top tier");
  } finally {
    db.close();
  }
});

test("the drain leg compares ten sessions back and fires at the full share", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertContractStub(db, { ticker: "SIZ26", name: "Silver December 2026", root: "SI", month: "Z26" });
    const base = Date.parse("2026-11-01T00:00:00Z");
    const day = (n) => new Date(base + n * 86_400_000).toISOString().slice(0, 10);
    for (let index = 0; index < 10; index++) upsertRegisteredStock(db, "SI", day(index), { registered: 100, withdrawn: 0 });
    storeStock(db, stockRecord("SIZ26", "SI", day(10), 69, 0));
    assert.ok(signalByRowKey(db, `registered_cover_low|SIZ26|${day(10)}`), "31% down over ten sessions fires");

    storeStock(db, stockRecord("SIZ26", "SI", day(11), 71, 0));
    assert.equal(signalByRowKey(db, `registered_cover_low|SIZ26|${day(11)}`), null, "29% does not");
  } finally {
    db.close();
  }
});

test("a withdrawal surge fires on its own share", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertContractStub(db, { ticker: "HGZ26", name: "Copper December 2026", root: "HG", month: "Z26" });
    storeStock(db, stockRecord("HGZ26", "HG", "2026-11-12", 100, 20));
    assert.equal(signalByRowKey(db, "registered_withdrawal_surge|HGZ26|2026-11-12"), null);
    storeStock(db, stockRecord("HGZ26", "HG", "2026-11-13", 100, 21));
    const signal = signalByRowKey(db, "registered_withdrawal_surge|HGZ26|2026-11-13");
    assert.ok(signal);
    assert.equal(signal.anticipatory, true);
  } finally {
    db.close();
  }
});

test("notice kinds fire inside thirty days of the first notice day and not outside it", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertContractStub(db, { ticker: "GCZ26", name: "Gold December 2026", root: "GC", month: "Z26", firstNoticeDay: "2026-12-01" });
    upsertContractStub(db, { ticker: "SIZ26", name: "Silver December 2026", root: "SI", month: "Z26", firstNoticeDay: "2026-12-01" });

    // 42 days before first notice: stored, no signal.
    const early = storeNotices(db, noticeRecord("2026-10-20", [{ contract: "GCZ26", root: "GC", month: "Z26", notices: 10, stopped: 2 }]));
    assert.equal(early.row_keys.length, 0);
    const inbox = db.prepare("SELECT note FROM filings_inbox WHERE accession = '2026-10-20' AND source_id = ?").get(noticeDescriptor.id);
    assert.match(inbox.note, /1 row\(s\) outside the delivery window/);

    // 20 days before: the unmatched share fires.
    const inside = storeNotices(db, noticeRecord("2026-11-11", [{ contract: "SIZ26", root: "SI", month: "Z26", notices: 10, stopped: 2 }]));
    assert.equal(inside.row_keys.length, 1);
    const signal = signalByRowKey(db, "notice_unstopped|SIZ26|2026-11-11");
    assert.ok(signal);
    assert.equal(signal.anticipatory, false);
    assert.match(signal.detail, /8 of 10 notices unmatched/);
  } finally {
    db.close();
  }
});

test("queue building stays silent without paper interest", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertContractStub(db, { ticker: "GCZ26", name: "Gold December 2026", root: "GC", month: "Z26", firstNoticeDay: "2026-12-01" });
    storeNotices(db, noticeRecord("2026-11-20", [{ contract: "GCZ26", root: "GC", month: "Z26", notices: 5, stopped: 1 }]));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM signals WHERE kind = 'notice_queue_build'").get().n, 0);
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM delivery_notice").get().n > 0, "the tape is still stored");
  } finally {
    db.close();
  }
});

test("a root cover fires once per day, on the front month, never on the back month", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertContractStub(db, { ticker: "GCZ26", name: "Gold December 2026", root: "GC", month: "Z26", firstNoticeDay: "2026-11-30" });
    upsertContractStub(db, { ticker: "GCG27", name: "Gold February 2027", root: "GC", month: "G27", firstNoticeDay: "2027-01-29" });
    upsertOpenInterest(db, "GC", "2026-12-01", 1000);
    storeStock(db, stockRecord("GCZ26", "GC", "2026-12-01", 10, 0));
    const rows = db.prepare("SELECT ticker FROM signals WHERE kind = 'registered_cover_low'").all();
    assert.deepEqual(rows.map((row) => row.ticker), ["GCZ26"], "the front month carries the root read");
  } finally {
    db.close();
  }
});

test("a report with no stub yet creates its own month and reads land on it", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertOpenInterest(db, "GC", "2026-12-01", 1000);
    storeStock(db, stockRecord("GCZ26", "GC", "2026-12-01", 10, 50));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 2, "cover and withdrawal both read the root");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM metal_registered_stock").get().n, 1, "the series stores by root");
    assert.equal(db.prepare("SELECT ticker FROM signals LIMIT 1").get().ticker, "GCZ26");
  } finally {
    db.close();
  }
});
