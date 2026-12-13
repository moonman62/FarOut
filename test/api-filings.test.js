import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import { storeFiling } from "../src/filings.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

async function serve(db) {
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function call(base, path) {
  const res = await fetch(`${base}${path}`, { headers: { "X-API-Key": currentKey() } });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}

const saleXml = readFileSync(new URL("./fixtures/form4/plan-sale-908devices-0001836988-26-000033.xml", import.meta.url), "utf8");
const amendmentXml = readFileSync(new URL("./fixtures/form4/amendment-gmrs-0001104659-26-134843.xml", import.meta.url), "utf8");
const amendedOriginalXml = readFileSync(new URL("./fixtures/form4/gmrs-original.xml", import.meta.url), "utf8");

const ORIGINAL_ACCESSION = "0001104659-26-120001";
const AMENDMENT_ACCESSION = "0001104659-26-134843";

function amended() {
  const db = openDb(":memory:", { mode: "live" });
  storeFiling(db, {
    accession: ORIGINAL_ACCESSION,
    cik: "0001898718",
    ticker: "GMRS",
    formType: "4",
    filedAt: "2026-09-15T20:00:00.000Z",
    fetchedAt: "2026-12-10T18:00:00.000Z",
    rawXml: amendedOriginalXml
  });
  storeFiling(db, {
    accession: AMENDMENT_ACCESSION,
    cik: "0001898718",
    ticker: "GMRS",
    formType: "4/A",
    filedAt: "2026-12-04T21:00:00.000Z",
    fetchedAt: "2026-12-10T18:01:00.000Z",
    rawXml: amendmentXml
  });
  return db;
}

function seeded() {
  const db = openDb(":memory:", { mode: "live" });
  storeFiling(db, {
    accession: "0001836988-26-000033",
    cik: "0001555279",
    formType: "4",
    filedAt: "2026-12-04T21:30:00.000Z",
    fetchedAt: "2026-12-10T18:00:00.000Z",
    rawXml: saleXml,
    sourceUrl: "https://www.sec.gov/Archives/edgar/data/1555279/000183698826000033/form4-12042026_041208.xml"
  });
  storeFiling(db, {
    accession: "0001555279-26-000099",
    cik: "0001555279",
    formType: "4",
    filedAt: null,
    fetchedAt: "2026-12-10T18:01:00.000Z",
    rawXml: null
  });
  return db;
}

async function stop(server, db) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  db.close();
}

test("the filings inbox lists parsed and rejected filings with reasons and provenance", async () => {
  const db = seeded();
  const { server, base } = await serve(db);
  try {
    const all = await call(base, "/api/v1/filings");
    assert.equal(all.status, 200);
    assert.equal(all.json.source, "live");
    assert.equal(all.json.counts.parsed, 1);
    assert.equal(all.json.counts.rejected, 1);
    assert.equal(all.json.items.length, 2);

    const rejected = await call(base, "/api/v1/filings?state=rejected");
    assert.equal(rejected.json.items.length, 1);
    assert.match(rejected.json.items[0].reject_reason, /no raw XML/);
    assert.match(rejected.json.items[0].provenance_url, /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1555279\/000155527926000099\//);

    const parsed = await call(base, "/api/v1/filings?state=parsed");
    assert.equal(parsed.json.items[0].ticker, "MASS");
    assert.equal(parsed.json.items[0].provenance_url, "https://www.sec.gov/Archives/edgar/data/1555279/000183698826000033/form4-12042026_041208.xml");
  } finally {
    await stop(server, db);
  }
});

test("needs_ocr is a real inbox filter, count and UI option", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    storeFiling(db, {
      accession: "0001104659-26-120009",
      cik: "0001898718",
      ticker: "GMRS",
      formType: "4",
      filedAt: "2026-09-15T20:00:00.000Z",
      fetchedAt: "2026-12-10T18:00:00.000Z",
      rawXml: saleXml
    });
    db.prepare("UPDATE filings_inbox SET state = 'needs_ocr', reject_reason = 'needs_ocr: scan'").run();

    const all = await call(base, "/api/v1/filings");
    assert.equal(all.json.counts.needs_ocr, 1);

    const filtered = await call(base, "/api/v1/filings?state=needs_ocr");
    assert.deepEqual(filtered.json.items.map((item) => item.accession), ["0001104659-26-120009"]);

    const view = await (await fetch(`${base}/views/filings.js`)).text();
    assert.match(view, /needs_ocr/, "the inbox filter offers the state");
    assert.match(view, /counts\.needs_ocr/, "the counts line names the state");
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("the inbox shows an amendment and both accessions, with the original marked superseded", async () => {
  const db = amended();
  const { server, base } = await serve(db);
  try {
    const all = await call(base, "/api/v1/filings");
    assert.equal(all.status, 200);
    assert.equal(all.json.counts.parsed, 1);
    assert.equal(all.json.counts.superseded, 1);

    const amendment = all.json.items.find((item) => item.accession === AMENDMENT_ACCESSION);
    assert.equal(amendment.state, "parsed");
    assert.equal(amendment.amendment_of, ORIGINAL_ACCESSION);
    assert.equal(amendment.original_submission_date, "2026-09-15");
    assert.match(amendment.note, /Amends 0001104659-26-120001: 1 row\(s\) restated, 0 withdrawn/);

    const original = all.json.items.find((item) => item.accession === ORIGINAL_ACCESSION);
    assert.equal(original.state, "superseded");
    assert.equal(original.superseded_by, AMENDMENT_ACCESSION);
    assert.match(original.provenance_url, new RegExp(ORIGINAL_ACCESSION.replaceAll("-", "")));

    const superseded = await call(base, "/api/v1/filings?state=superseded");
    assert.deepEqual(superseded.json.items.map((item) => item.accession), [ORIGINAL_ACCESSION]);
  } finally {
    await stop(server, db);
  }
});

test("a deleted accession is listed with its deletion note and date", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const { recordDeletedFiling } = await import("../src/filings.js");
    recordDeletedFiling(db, {
      accession: "0001555279-26-000404",
      cik: "0001555279",
      ticker: "MASS",
      formType: "4",
      filedAt: "2026-12-04T21:30:00.000Z",
      fetchedAt: "2026-12-10T18:00:00.000Z",
      status: 404
    });
    const res = await call(base, "/api/v1/filings?state=deleted");
    assert.equal(res.status, 200);
    assert.equal(res.json.counts.deleted, 1);
    assert.equal(res.json.items.length, 1);
    assert.match(res.json.items[0].note, /404/);
    assert.equal(res.json.items[0].reject_reason, null);
    assert.ok(res.json.items[0].deleted_at);
  } finally {
    await stop(server, db);
  }
});

test("an empty filing inbox answers empty, in both modes", async () => {
  for (const mode of ["live", "demo"]) {
    const db = openDb(":memory:", { mode });
    const { server, base } = await serve(db);
    try {
      const res = await call(base, "/api/v1/filings");
      assert.equal(res.status, 200);
      assert.deepEqual(res.json.items, []);
      assert.equal(res.json.counts.rejected, 0);
    } finally {
      await stop(server, db);
    }
  }
});

test("the SPA serves the filings inbox page and route", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const shell = await fetch(`${base}/filings`, { headers: { Accept: "text/html" } });
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /<div id="app">/);

    const view = await fetch(`${base}/views/filings.js`);
    assert.equal(view.status, 200);
    assert.match(await view.text(), /Filings inbox/);

    const app = await fetch(`${base}/app.js`);
    const source = await app.text();
    assert.match(source, /renderFilings/);
    assert.match(source, /"filings"/);
    assert.match(source, /Filings/);

    const text = await (await fetch(`${base}/views/filings.js`)).text();
    assert.match(text, /amends /);
    assert.match(text, /superseded by /);
    assert.match(text, /superseded_by/);
  } finally {
    await stop(server, db);
  }
});
