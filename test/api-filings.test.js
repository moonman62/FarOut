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
  } finally {
    await stop(server, db);
  }
});
