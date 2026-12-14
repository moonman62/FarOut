// Per-source ingest health. A source is a stage of its own: the status payload and the desk must
// name which source failed, and a House outage must leave the EDGAR stage and its candidates alone.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import { finishIngestRun, startIngestRun, upsertIssuerStub } from "../src/repo.js";
import { createApp } from "../src/server.js";
import { currentKey, loadOrCreateKey } from "../src/auth.js";
import { runDaily } from "../src/run-daily.js";
import { ingestSignal } from "../src/repo.js";
import { ingestStatus as ingestHealth } from "../src/ingest-status.js";

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

const OPEN = new Date("2026-12-10T22:00:00Z");
const AT = OPEN.toISOString();

async function serve(db) {
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function status(base) {
  const res = await fetch(`${base}/api/v1/ingest/status`, { headers: { "X-API-Key": currentKey() } });
  return { status: res.status, json: await res.json() };
}

async function stop(server, db) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  db.close();
}

const descriptor = (id, over = {}) => ({
  id,
  label: id === "sec-form4" ? "EDGAR Form 4" : "House Clerk PTR",
  lens: "insiders",
  provenance_floor: 0.8,
  lag_kind: "filing",
  eligibility_rule: "always",
  reliability_discount: 0,
  expected_move: 0.05,
  cadence: "daily",
  kinds: ["open_market_buy"],
  strength_model: "value_role",
  half_life: 21,
  relationship_discount: 1,
  ...over
});

function stored(db, { sourceId, externalId, ticker }) {
  upsertIssuerStub(db, { ticker, name: `${ticker} Inc`, cik: `cik-${ticker}` });
  ingestSignal(db, {
    external_id: externalId, row_key: `${sourceId}:${externalId}`, accession: externalId,
    ticker, lens: "insiders", kind: "open_market_buy", direction: "bullish",
    title: `${ticker} buy`, detail: "test row", strength: 3,
    informed_at: AT, observed_at: AT, source_kind: sourceId, source_ref: externalId,
    source_url: "https://example.test/x", excerpt: "x", provenance_quality: 1, crowding: 0.1,
    price_at_disclosure: 10, price_usd: 10, shares: 1, value_usd: 10,
    source: "live", source_id: sourceId, as_of: AT
  });
}

function source(db, id, { failDiscover = null, failStore = false } = {}) {
  return {
    descriptor: descriptor(id),
    document: { kind: "text" },
    async discover({ members }) {
      if (failDiscover) throw failDiscover;
      return {
        polled: members.length,
        throttled: false,
        subjects: members.map((member) => ({
          subject: member.ticker,
          groups: [{ candidates: [{
            source_id: id, external_id: `${id}-${member.ticker}`, subject: member.ticker,
            issuer: { cik: `cik-${member.ticker}`, ticker: member.ticker, name: member.name },
            form: "test", accepted_at: AT
          }] }]
        })),
        extra: []
      };
    },
    async fetch() { return { bytes: Buffer.from("row"), name: "row.txt", url: null }; },
    parse() { return { ok: true }; },
    store(database, record) {
      if (failStore) throw new Error("store exploded");
      stored(database, {
        sourceId: id, externalId: record.candidate.external_id, ticker: record.candidate.issuer.ticker
      });
      return { state: "parsed", rejection: null, row_keys: [record.candidate.external_id] };
    },
    documentUrl(item) { return `https://example.test/${item.external_id}`; },
    actorKey(actor) { return actor.name; }
  };
}

function liveDb(...tickers) {
  const db = openDb(":memory:", { mode: "live" });
  for (const ticker of tickers) {
    db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
      VALUES(?,?,?,'Nasdaq','committed',?,?)`).run(`cik-${ticker}`, ticker, `${ticker} Inc`, AT, AT);
  }
  return db;
}

test("status names each source's own health and keeps the House failure off EDGAR", async () => {
  const db = liveDb();
  const { server, base } = await serve(db);
  try {
    const id = startIngestRun(db, { at: AT, trigger: "manual" });
    finishIngestRun(db, id, {
      at: AT, status: "partial", issuersPolled: 2,
      stages: {
        discovery: { stage: "discovery", status: "ok" },
        "source:sec-form4": { stage: "source:sec-form4", status: "ok", stored: 1 },
        "source:house-ptr": {
          stage: "source:house-ptr", status: "failed", error: "HTTP 503 from the House index"
        }
      }
    });

    const res = await status(base);
    assert.equal(res.status, 200);
    assert.equal(res.json.health, "partial", "the night is degraded, not clean");
    const source = (id) => res.json.sources.find((entry) => entry.source_id === id);
    assert.equal(source("sec-form4").health, "ok");
    assert.equal(source("house-ptr").health, "failed");
    assert.match(source("house-ptr").error, /503/);
    assert.equal(source("sec-form4").label, "EDGAR Form 4");
    assert.equal(source("house-ptr").label, "House Clerk PTR");
  } finally {
    await stop(server, db);
  }
});

test("an empty history lists every registered source as never run", async () => {
  const db = liveDb();
  const { server, base } = await serve(db);
  try {
    const res = await status(base);
    assert.deepEqual(
      res.json.sources.map((entry) => entry.source_id).sort(),
      ["cftc-cot", "comex-notices", "comex-registrar", "finra-short", "house-ptr", "occ-options", "sec-form4"]
    );
    assert.ok(res.json.sources.every((entry) => entry.health === "never"));
  } finally {
    await stop(server, db);
  }
});

test("a House discovery outage degrades only the House stage while EDGAR still stores", async () => {
  const db = liveDb("AAAA");
  const edgar = source(db, "sec-form4");
  const house = source(db, "house-ptr", { failDiscover: new Error("HTTP 503 from the House index") });
  try {
    const report = await runDaily(db, {
      sources: [edgar, house], transport: {}, now: OPEN, rawDir: null, trigger: "manual"
    });
    assert.equal(report.status, "partial", JSON.stringify(report.errors));
    assert.equal(report.stages["source:sec-form4"].status, "ok");
    assert.equal(report.stages["source:house-ptr"].status, "failed");
    assert.equal(report.signals_stored, 1, "the EDGAR candidate still stored");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals WHERE source_id = 'sec-form4'").get().n, 1);

    const health = ingestHealth(db);
    const forSource = (id) => health.sources.find((entry) => entry.source_id === id);
    assert.equal(forSource("sec-form4").health, "ok");
    assert.equal(forSource("house-ptr").health, "failed");
    assert.match(forSource("house-ptr").error, /503/);
  } finally {
    db.close();
  }
});

test("every House candidate failing is a House failure, not an EDGAR one", async () => {
  const db = liveDb("AAAA");
  const edgar = source(db, "sec-form4");
  const house = source(db, "house-ptr", { failStore: true });
  try {
    const report = await runDaily(db, {
      sources: [edgar, house], transport: {}, now: OPEN, rawDir: null, trigger: "manual"
    });
    assert.equal(report.status, "partial", JSON.stringify(report.errors));
    assert.equal(report.stages["source:sec-form4"].status, "ok");
    assert.equal(report.stages["source:house-ptr"].status, "failed");
    assert.equal(report.signals_stored, 1);
  } finally {
    db.close();
  }
});

test("the source health is carried on the run stage so a restart still explains the night", async () => {
  const db = liveDb();
  const { server, base } = await serve(db);
  try {
    const id = startIngestRun(db, { at: AT, trigger: "manual" });
    finishIngestRun(db, id, {
      at: AT, status: "partial",
      stages: { "source:house-ptr": { stage: "source:house-ptr", status: "failed", error: "HTTP 503" } }
    });
    const res = await status(base);
    assert.equal(res.json.last_run.stages["source:house-ptr"].status, "failed");
  } finally {
    await stop(server, db);
  }
});

