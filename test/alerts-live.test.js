import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import { runDaily } from "../src/run-daily.js";
import { form4Source } from "../src/sources/form4.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

// Alert generation is driven through the job seam: a fake SEC transport, a fixed clock and an
// in-memory live database. No test writes through the API to create an alert.

const OPEN = new Date("2026-12-10T22:00:00Z"); // Thursday, 17:00 in New York
const ACME = "0000000010";
const ACCESSION = "0000000010-26-000001";

const day = (offset) => new Date(OPEN.getTime() + offset * 86_400_000);

/**
 * A hand-written Form 4 of the shape the parser accepts. Each call is one accession; `rows` are
 * non-derivative transactions and the owner carries a real role so strength stays derived.
 */
function form4({
  ticker = "ACME",
  cik = ACME,
  ownerCik = "0000000099",
  ownerName = "Ada Boss",
  role = "ceo",
  rows = [{ code: "P", shares: 10_000, price: 100, date: "2026-12-09" }],
  accepted = "2026-12-10T21:00:00.000Z",
  documentType = "4",
  originalDate = null,
  period = "2026-12-09"
}) {
  const relationship = role === "ceo"
    ? "<isDirector>0</isDirector><isOfficer>1</isOfficer><isTenPercentOwner>0</isTenPercentOwner><isOther>0</isOther><officerTitle>Chief Executive Officer</officerTitle>"
    : "<isDirector>1</isDirector><isOfficer>0</isOfficer><isTenPercentOwner>0</isTenPercentOwner><isOther>0</isOther><officerTitle></officerTitle>";
  const rowXml = rows.map((row) => `
        <nonDerivativeTransaction>
            <securityTitle><value>Common Stock</value></securityTitle>
            <transactionDate><value>${row.date}</value></transactionDate>
            <transactionCoding>
                <transactionFormType>4</transactionFormType>
                <transactionCode>${row.code}</transactionCode>
                <equitySwapInvolved>0</equitySwapInvolved>
            </transactionCoding>
            <transactionAmounts>
                <transactionShares><value>${row.shares}</value></transactionShares>
                ${row.price == null ? "" : `<transactionPricePerShare><value>${row.price}</value></transactionPricePerShare>`}
                <transactionAcquiredDisposedCode><value>${row.code === "P" ? "A" : "D"}</value></transactionAcquiredDisposedCode>
            </transactionAmounts>
            <postTransactionAmounts>
                <sharesOwnedFollowingTransaction><value>${row.shares * 2}</value></sharesOwnedFollowingTransaction>
            </postTransactionAmounts>
            <ownershipNature>
                <directOrIndirectOwnership><value>D</value></directOrIndirectOwnership>
            </ownershipNature>
        </nonDerivativeTransaction>`).join("");

  return `<?xml version="1.0"?>
<ownershipDocument>
    <schemaVersion>X0609</schemaVersion>
    <documentType>${documentType}</documentType>
    <periodOfReport>${period}</periodOfReport>
    ${documentType === "4/A" ? `<dateOfOriginalSubmission>${originalDate ?? "2026-12-09"}</dateOfOriginalSubmission>` : ""}
    <issuer>
        <issuerCik>${cik}</issuerCik>
        <issuerName>${ticker} Industries, Inc.</issuerName>
        <issuerTradingSymbol>${ticker}</issuerTradingSymbol>
    </issuer>
    <reportingOwner>
        <reportingOwnerId>
            <rptOwnerCik>${ownerCik}</rptOwnerCik>
            <rptOwnerName>${ownerName}</rptOwnerName>
        </reportingOwnerId>
        <reportingOwnerRelationship>${relationship}</reportingOwnerRelationship>
    </reportingOwner>
    <aff10b5One>0</aff10b5One>
    <nonDerivativeTable>${rowXml}
    </nonDerivativeTable>
    <derivativeTable></derivativeTable>
</ownershipDocument>`;
}

function feed(entries) {
  const filings = entries.map((entry) => ({ form: "4", acceptance: "2026-12-10T21:00:00.000Z", ...entry }));
  return {
    name: "ACME INDUSTRIES, INC.",
    filings: {
      recent: {
        accessionNumber: filings.map((f) => f.accession),
        form: filings.map((f) => f.form),
        acceptanceDateTime: filings.map((f) => f.acceptance),
        filingDate: filings.map((f) => f.acceptance.slice(0, 10)),
        primaryDocument: filings.map(() => "form4.xml")
      }
    }
  };
}

function fakeSec({ submissions = {}, documents = {} } = {}) {
  const calls = [];
  return {
    calls,
    async submissions(cik) {
      calls.push({ kind: "submissions", cik });
      if (!(cik in submissions)) throw Object.assign(new Error("HTTP 404"), { status: 404 });
      return submissions[cik];
    },
    async fetchAccession(cik, accession) {
      calls.push({ kind: "accession", cik, accession });
      if (!(accession in documents)) throw Object.assign(new Error("HTTP 404"), { status: 404 });
      return { xml: documents[accession], name: `${accession}.xml`, url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession}/form4.xml` };
    }
  };
}

function liveDb({ watch = ["ACME"], universe = [["0000000010", "ACME"]] } = {}) {
  const db = openDb(":memory:", { mode: "live" });
  const at = OPEN.toISOString();
  for (const [cik, ticker] of universe) {
    db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
      VALUES(?,?,?,'Nasdaq','committed',?,?)`).run(cik, ticker, `${ticker} Inc`, at, at);
  }
  for (const ticker of watch) {
    db.prepare("INSERT INTO watchlist(ticker, note, created_at) VALUES(?,?,?)").run(ticker, null, at);
  }
  return db;
}

const baseOptions = (transport, over = {}) => ({ transport, sources: [form4Source], now: OPEN, rawDir: null, ...over });

const alerts = (db) => db.prepare("SELECT * FROM alerts ORDER BY id").all();

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

/** A live server for the read-state contract. */
async function serve(db) {
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, init = {}) => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: { "X-API-Key": currentKey(), "content-type": "application/json", ...(init.headers ?? {}) },
      body: init.body ? JSON.stringify(init.body) : undefined
    });
    return { status: response.status, json: await response.json() };
  };
  return {
    call,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

test("a high-strength live signal on a watched issuer creates one alert during ingest", async () => {
  const db = liveDb();
  const xml = form4({});
  const transport = fakeSec({ submissions: { [ACME]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: xml } });
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.equal(report.status, "ok");
    assert.equal(report.signals_stored, 1);

    const [alert] = alerts(db);
    assert.ok(alert, "the watched issuer is alerted");
    assert.equal(alert.ticker, "ACME");
    assert.equal(alert.level, "critical");
    assert.equal(alert.count, 1);
    assert.equal(alert.day, "2026-12-10");
    assert.equal(alert.read_at, null);
    assert.match(alert.source_url, /sec\.gov/);
    assert.match(alert.body, /1 qualifying live signal/);

    const signal = db.prepare("SELECT * FROM signals").get();
    assert.equal(alert.signal_id, signal.id, "the alert points at the signal");
  } finally {
    db.close();
  }
});

test("second qualifying signal the same day does not create another alert but the body counts it", async () => {
  const db = liveDb();
  const first = "0000000010-26-000001";
  const second = "0000000010-26-000002";
  const transport = fakeSec({
    submissions: {
      [ACME]: feed([
        { accession: first, acceptance: "2026-12-10T19:00:00.000Z" },
        { accession: second, acceptance: "2026-12-10T21:00:00.000Z" }
      ])
    },
    documents: {
      [first]: form4({ rows: [{ code: "P", shares: 8_000, price: 100, date: "2026-12-09" }] }),
      [second]: form4({ rows: [{ code: "P", shares: 7_000, price: 100, date: "2026-12-10" }], accepted: "2026-12-10T21:00:00.000Z" })
    }
  });
  try {
    await runDaily(db, baseOptions(transport));
    const rows = alerts(db);
    assert.equal(rows.length, 1, "one alert for the issuer and day");
    assert.equal(rows[0].count, 2);
    assert.match(rows[0].body, /2 qualifying live signals/);
  } finally {
    db.close();
  }
});

test("the alert day is the New York day, so a late-evening acceptance does not roll over", async () => {
  const db = liveDb();
  const first = "0000000010-26-000041";
  const second = "0000000010-26-000042";
  const transport = fakeSec({
    submissions: {
      [ACME]: feed([
        { accession: first, acceptance: "2026-12-11T04:35:00.000Z" }, // Thursday 23:35 in New York
        { accession: second, acceptance: "2026-12-11T04:50:00.000Z" }
      ])
    },
    documents: {
      [first]: form4({ rows: [{ code: "P", shares: 8_000, price: 100, date: "2026-12-10" }] }),
      [second]: form4({ rows: [{ code: "P", shares: 6_000, price: 100, date: "2026-12-10" }] })
    }
  });
  try {
    await runDaily(db, baseOptions(transport));
    const rows = alerts(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].day, "2026-12-10");
    assert.equal(rows[0].count, 2);
  } finally {
    db.close();
  }
});

test("an unwatched issuer's high-strength signal never alerts", async () => {
  const db = liveDb({ watch: [], universe: [[ACME, "ACME"]] });
  const transport = fakeSec({ submissions: { [ACME]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: form4({}) } });
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.equal(report.signals_stored, 1);
    const signal = db.prepare("SELECT strength FROM signals").get();
    assert.ok(signal.strength >= 4, "the signal is strong, the watchlist is what gates it");
    assert.deepEqual(alerts(db), []);
  } finally {
    db.close();
  }
});

test("a low-strength signal on a watched issuer does not alert", async () => {
  const db = liveDb();
  const small = form4({ role: "director", rows: [{ code: "P", shares: 1_000, price: 10, date: "2026-12-09" }] });
  const transport = fakeSec({ submissions: { [ACME]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: small } });
  try {
    await runDaily(db, baseOptions(transport));
    assert.equal(db.prepare("SELECT strength FROM signals").get().strength, 1);
    assert.deepEqual(alerts(db), []);
  } finally {
    db.close();
  }
});

test("an unpriced high-strength purchase still alerts", async () => {
  const db = liveDb();
  const unpriced = form4({ rows: [{ code: "P", shares: 10_000, price: null, date: "2026-12-09" }] });
  const transport = fakeSec({ submissions: { [ACME]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: unpriced } });
  try {
    await runDaily(db, baseOptions(transport));
    const signal = db.prepare("SELECT * FROM signals").get();
    assert.equal(signal.price_usd, null, "no price resolved");
    assert.equal(signal.strength, 4, "the CEO bonus carries an unknown value to 4");
    const [alert] = alerts(db);
    assert.ok(alert);
    assert.equal(alert.count, 1);
  } finally {
    db.close();
  }
});

test("a cluster rewrite makes every member alert on its own day", async () => {
  const db = liveDb();
  const [a, b, c] = ["0000000010-26-000011", "0000000010-26-000012", "0000000010-26-000013"];
  const purchase = (date) => form4({
    role: "director",
    rows: [{ code: "P", shares: 1_000, price: 10, date }]
  });
  const transport = fakeSec({
    submissions: {
      [ACME]: feed([
        { accession: a, acceptance: "2026-12-04T21:00:00.000Z" },
        { accession: b, acceptance: "2026-12-07T21:00:00.000Z" },
        { accession: c, acceptance: "2026-12-08T21:00:00.000Z" }
      ])
    },
    documents: { [a]: purchase("2026-12-03"), [b]: purchase("2026-12-04"), [c]: purchase("2026-12-07") }
  });
  try {
    await runDaily(db, baseOptions(transport));
    const strengths = db.prepare("SELECT strength, kind FROM signals ORDER BY id").all();
    assert.deepEqual(strengths.map((row) => row.strength), [4, 4, 4], "the cluster floors every member at 4");
    assert.equal(strengths[0].kind, "cluster_buy");
    const rows = alerts(db);
    assert.deepEqual(rows.map((row) => row.day).sort(), ["2026-12-04", "2026-12-07", "2026-12-08"]);
    assert.deepEqual(rows.map((row) => row.count), [1, 1, 1]);
  } finally {
    db.close();
  }
});

test("a same-day amendment keeps one alert, marks the amends and never double counts", async () => {
  const db = liveDb();
  const original = "0000000010-26-000021";
  const amendment = "0000000010-26-000022";
  const row = { code: "P", shares: 10_000, price: 100, date: "2026-12-09" };
  const transport = fakeSec({
    submissions: {
      [ACME]: feed([
        { accession: original, acceptance: "2026-12-10T19:00:00.000Z" },
        { accession: amendment, form: "4/A", acceptance: "2026-12-10T21:00:00.000Z" }
      ])
    },
    documents: {
      [original]: form4({ rows: [row] }),
      [amendment]: form4({
        documentType: "4/A",
        originalDate: "2026-12-10",
        rows: [row, { code: "P", shares: 5_000, price: 100, date: "2026-12-09" }]
      })
    }
  });
  try {
    const report = await runDaily(db, baseOptions(transport));
    assert.equal(report.status, "ok");
    assert.equal(report.signals_stored, 3, "the first filing stores one row, the amendment two");

    const rows = alerts(db);
    assert.equal(rows.length, 1, "still one alert for the issuer and day");
    assert.equal(rows[0].count, 2, "the superseded original never counts beside the amendment");
    assert.equal(rows[0].amends_accession, original);
    assert.match(rows[0].body, /Amends /);
    assert.match(rows[0].body, /2 qualifying live signals/);

    const index = db.prepare("SELECT accession FROM signals WHERE superseded_by IS NULL").all();
    assert.deepEqual(index.map((row) => row.accession), [amendment, amendment]);
  } finally {
    db.close();
  }
});

test("a tolerated deletion creates no alert and recounts the standing one", async () => {
  const db = liveDb();
  const documents = { [ACCESSION]: form4({ rows: [{ code: "P", shares: 10_000, price: 100, date: "2026-12-09" }, { code: "P", shares: 5_000, price: 100, date: "2026-12-09" }] }) };
  const transport = fakeSec({ submissions: { [ACME]: feed([{ accession: ACCESSION }]) }, documents });
  try {
    await runDaily(db, baseOptions(transport));
    assert.equal(alerts(db)[0].count, 2);

    db.prepare("DELETE FROM ingest_cursors").run();
    delete documents[ACCESSION];
    const second = await runDaily(db, baseOptions(transport));
    assert.equal(second.status, "ok");
    assert.equal(second.deletions, 1);

    const rows = alerts(db);
    assert.equal(rows.length, 1, "no alert is added for the deletion");
    assert.equal(rows[0].count, 0, "the withdrawn rows leave the body");
    assert.match(rows[0].body, /No qualifying live signals remain/);
    assert.equal(rows[0].level, "ambient", "an empty alert is no longer critical");
    assert.equal(rows[0].signal_id, null);
    assert.equal(rows[0].source_url, null);
    assert.match(rows[0].title, /no qualifying signal remains/);
  } finally {
    db.close();
  }
});

test("a strength-4 signal is high, not critical; the boundary is configured", async () => {
  const db = liveDb();
  // $600k director purchase: value tier 4, no role bonus, no cluster — derived strength 4.
  const transport = fakeSec({
    submissions: { [ACME]: feed([{ accession: ACCESSION }]) },
    documents: { [ACCESSION]: form4({ role: "director", rows: [{ code: "P", shares: 6_000, price: 100, date: "2026-12-09" }] }) }
  });
  try {
    await runDaily(db, baseOptions(transport));
    const [alert] = alerts(db);
    assert.equal(alert.level, "high");
  } finally {
    db.close();
  }
});

test("a recount with no new signal leaves a read alert read; a new signal reopens it", async () => {
  const db = liveDb();
  const SECOND = "0000000010-26-000002";
  const submissions = { [ACME]: feed([{ accession: ACCESSION }]) };
  const transport = fakeSec({ submissions, documents: { [ACCESSION]: form4({}), [SECOND]: form4({ rows: [{ code: "P", shares: 9_000, price: 100, date: "2026-12-09" }] }) } });
  try {
    await runDaily(db, baseOptions(transport));
    const [alert] = alerts(db);
    db.prepare("UPDATE alerts SET read_at = ? WHERE id = ?").run(OPEN.toISOString(), alert.id);

    // Same evidence again: one row, same count, so the read state stands.
    db.prepare("DELETE FROM ingest_cursors").run();
    await runDaily(db, baseOptions(transport));
    assert.ok(alerts(db)[0].read_at, "an unchanged recount never reopens a read alert");

    // A genuinely new qualifying signal that day is new information and reopens it.
    submissions[ACME] = feed([
      { accession: ACCESSION, acceptance: "2026-12-10T19:00:00.000Z" },
      { accession: "0000000010-26-000002", acceptance: "2026-12-10T21:00:00.000Z" }
    ]);
    transport.calls.length = 0;
    db.prepare("DELETE FROM ingest_cursors").run();
    await runDaily(db, baseOptions(transport));
    const rows = alerts(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].count, 2);
    assert.equal(rows[0].read_at, null, "a new signal reopens the alert");
  } finally {
    db.close();
  }
});

test("a rerun of the same day updates the one alert instead of duplicating it", async () => {
  const db = liveDb();
  const transport = fakeSec({ submissions: { [ACME]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: form4({}) } });
  try {
    await runDaily(db, baseOptions(transport));
    db.prepare("DELETE FROM ingest_cursors").run();
    await runDaily(db, baseOptions(transport));
    const rows = alerts(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 1);
  } finally {
    db.close();
  }
});

test("a later-day amendment alerts its own day and marks the original it amends", async () => {
  const db = liveDb();
  const original = "0000000010-26-000031";
  const amendment = "0000000010-26-000032";
  const row = { code: "P", shares: 10_000, price: 100, date: "2026-12-08" };
  const transport = fakeSec({
    submissions: {
      [ACME]: feed([
        { accession: original, acceptance: "2026-12-09T21:00:00.000Z" },
        { accession: amendment, form: "4/A", acceptance: "2026-12-10T21:00:00.000Z" }
      ])
    },
    documents: {
      [original]: form4({ rows: [row], period: "2026-12-08" }),
      [amendment]: form4({
        documentType: "4/A",
        originalDate: "2026-12-09",
        period: "2026-12-08",
        rows: [row, { code: "P", shares: 5_000, price: 100, date: "2026-12-08" }]
      })
    }
  });
  try {
    await runDaily(db, baseOptions(transport));
    const rows = alerts(db).sort((a, b) => a.day.localeCompare(b.day));
    assert.deepEqual(rows.map((alert) => alert.day), ["2026-12-09", "2026-12-10"]);
    assert.equal(rows[0].count, 1);
    assert.equal(rows[1].count, 2);
    assert.equal(rows[1].amends_accession, original);
    assert.match(rows[1].body, new RegExp(`Amends ${original}`));
  } finally {
    db.close();
  }
});

test("an alert names the ingest run that produced it and a rerun replaces the id", async () => {
  const db = liveDb();
  const transport = fakeSec({ submissions: { [ACME]: feed([{ accession: ACCESSION }]) }, documents: { [ACCESSION]: form4({}) } });
  try {
    const first = await runDaily(db, baseOptions(transport));
    const [alert] = alerts(db);
    assert.ok(alert, "the alert exists");
    assert.equal(alert.run_id, first.run_id, "the alert points at the run that stored it");
    assert.ok(db.prepare("SELECT 1 FROM ingest_runs WHERE id = ?").get(alert.run_id), "the run is a real row");

    db.prepare("DELETE FROM ingest_cursors").run();
    const second = await runDaily(db, baseOptions(transport));
    const rows = alerts(db);
    assert.equal(rows.length, 1, "the same (ticker, day) keeps one row");
    assert.equal(rows[0].run_id, second.run_id, "a later run owns the recount");
  } finally {
    db.close();
  }
});

test("reading the alerts page never creates an alert", async () => {
  const db = liveDb();
  const app = await serve(db);
  try {
    const listed = await app.call("/api/v1/alerts");
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.json.items, []);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM alerts").get().n, 0);
  } finally {
    await app.close();
    db.close();
  }
});

test("alerts expose provenance and dossier links and support mark-one and mark-all", async () => {
  const BETA = "0000000020";
  const db = liveDb({
    watch: ["ACME", "BETA"],
    universe: [[ACME, "ACME"], [BETA, "BETA"]]
  });
  const transport = fakeSec({
    submissions: {
      [ACME]: feed([{ accession: ACCESSION }]),
      [BETA]: feed([{ accession: "0000000020-26-000001" }])
    },
    documents: {
      [ACCESSION]: form4({}),
      "0000000020-26-000001": form4({ ticker: "BETA", cik: BETA, ownerCik: "0000000098" })
    }
  });
  const app = await serve(db);
  try {
    await runDaily(db, baseOptions(transport));

    const listed = await app.call("/api/v1/alerts?limit=1");
    assert.equal(listed.status, 200);
    assert.equal(listed.json.source, "live");
    assert.equal(listed.json.items.length, 1, "the page is limited");
    assert.equal(listed.json.unread, 2, "the bell count is the total, not the page");
    const item = listed.json.items[0];
    assert.match(item.source_url, /sec\.gov/);
    assert.ok(item.run_id, "the alert names the run that produced it");
    assert.equal(typeof item.run_id, "number");
    assert.equal(item.dossier_url, `#/company/${item.ticker}`);

    const unreadBefore = await app.call("/api/v1/alerts?unread_only=true");
    assert.equal(unreadBefore.json.unread, 2);
    const one = await app.call("/api/v1/alerts/read", { method: "POST", body: { ids: [item.id] } });
    assert.equal(one.json.marked, 1);
    assert.equal((await app.call("/api/v1/alerts?unread_only=true")).json.unread, 1);

    const all = await app.call("/api/v1/alerts/read", { method: "POST", body: { all: true } });
    assert.equal(all.json.marked, 1);
    const after = await app.call("/api/v1/alerts?unread_only=true");
    assert.equal(after.json.unread, 0);
    assert.equal(after.json.items.length, 0);

    const allRows = db.prepare("SELECT read_at FROM alerts ORDER BY id").all();
    assert.ok(allRows.every((row) => row.read_at), "every alert is marked read");
  } finally {
    await app.close();
    db.close();
  }
});
