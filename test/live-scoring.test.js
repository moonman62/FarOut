// The live scoring path: the parser derives strength instead of authoring it, the store adds the
// cluster and repeat evidence it alone can see, and payloads follow the database's version.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { parseForm4 } from "../src/form4.js";
import { storeFiling } from "../src/filings.js";
import { openDb } from "../src/db.js";
import { currentLiveSignals, ingestSignal } from "../src/repo.js";
import { seed } from "../scripts/seed.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const AT = "2026-12-10T22:00:00.000Z";
const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

function ownerXml({ cik = "0000000001", name = "Ada Buyer", role = "director" } = {}) {
  const flags = role === "ceo" ? "<isOfficer>1</isOfficer><officerTitle>Chief Executive Officer</officerTitle>"
    : role === "cfo" ? "<isOfficer>1</isOfficer><officerTitle>Chief Financial Officer</officerTitle>"
    : role === "ten_percent_owner" ? "<isTenPercentOwner>1</isTenPercentOwner>"
    : "<isDirector>1</isDirector>";
  return `<reportingOwner><reportingOwnerId><rptOwnerCik>${cik}</rptOwnerCik><rptOwnerName>${name}</rptOwnerName></reportingOwnerId>
    <reportingOwnerRelationship>${flags}</reportingOwnerRelationship></reportingOwner>`;
}

function rowXml({ code = "P", shares = 1000, price = 100, date = "2026-12-01" } = {}) {
  const priceXml = price == null ? "" : `<transactionPricePerShare><value>${price}</value></transactionPricePerShare>`;
  return `<nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>
    <transactionDate><value>${date}</value></transactionDate>
    <transactionCoding><transactionCode>${code}</transactionCode></transactionCoding>
    <transactionAmounts><transactionShares><value>${shares}</value></transactionShares>${priceXml}
      <transactionAcquiredDisposedCode><value>${code === "S" ? "D" : "A"}</value></transactionAcquiredDisposedCode></transactionAmounts>
    <postTransactionAmounts><sharesOwnedFollowingTransaction><value>10000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>
    <ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature>
  </nonDerivativeTransaction>`;
}

function form4({ owners = [ownerXml()], rows = [rowXml()], plan = false } = {}) {
  return `<ownershipDocument><documentType>4</documentType><periodOfReport>2026-12-01</periodOfReport>
    <issuer><issuerCik>0000999999</issuerCik><issuerName>Test Co</issuerName><issuerTradingSymbol>TSTX</issuerTradingSymbol></issuer>
    ${owners.join("")}
    <aff10b5One>${plan ? 1 : 0}</aff10b5One>
    <nonDerivativeTable>${rows.join("")}</nonDerivativeTable></ownershipDocument>`;
}

let counter = 0;
function store(db, { xml = form4(), ticker = "TSTX", filedAt = AT, accession } = {}) {
  counter += 1;
  return storeFiling(db, {
    accession: accession ?? `0000999999-26-${String(counter).padStart(6, "0")}`,
    cik: "0000999999", ticker, formType: "4", filedAt, fetchedAt: AT, rawXml: xml
  });
}

function liveDb() {
  return openDb(":memory:", { mode: "live" });
}

const signalRow = (db, accession) =>
  db.prepare("SELECT * FROM signals WHERE accession = ?").get(accession);

/* ------------------------------------------------------------- parser */

test("the parser derives strength and a crowding seed instead of authoring them", () => {
  const result = parseForm4(form4({
    owners: [ownerXml({ role: "ceo" })],
    rows: [rowXml({ shares: 8000, price: 150 })]   // $1.2M CEO purchase
  }), { accession: "A-1", issuerCik: "0000999999", ticker: "TSTX", acceptanceAt: AT });
  assert.equal(result.ok, true);
  assert.equal(result.signals[0].value_usd, 1_200_000);
  assert.equal(result.signals[0].strength, 5);
  assert.equal(result.signals[0].crowding, 0.1);
});

test("the parser reads the value tier for an ordinary director purchase", () => {
  const result = parseForm4(form4({ rows: [rowXml({ shares: 2000, price: 100 })] }),
    { accession: "A-2", issuerCik: "0000999999", ticker: "TSTX", acceptanceAt: AT });
  assert.equal(result.signals[0].strength, 3);   // $200k, tier 3, no role bonus
});

/* -------------------------------------------------------------- store */

test("a stored purchase carries its derived strength and base crowding", () => {
  const db = liveDb();
  const out = store(db);
  const row = signalRow(db, out.row_keys[0].split("|")[0]);
  assert.equal(row.strength, 2);        // $100k is tier 2; a director adds nothing
  assert.equal(row.crowding, 0.1);
  assert.equal(row.value_usd, 100_000);
  db.close();
});

test("a missing transaction price is filled from the cached close before scoring", () => {
  const db = liveDb();
  db.prepare(`INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES('TSTX', '2026-12-01', 50, ?)`).run(AT);
  const out = store(db, { xml: form4({ rows: [rowXml({ shares: 4000, price: null })] }) });
  const accession = out.row_keys[0].split("|")[0];
  const row = signalRow(db, accession);
  assert.equal(row.price_fallback, 1);
  assert.equal(row.value_usd, 200_000);
  assert.equal(row.strength, 3);        // $200k tier 3, no role bonus
  db.close();
});

test("three purchases in five trading days become a cluster and lift the earlier rows too", () => {
  const db = liveDb();
  const first = store(db, { xml: form4({ rows: [rowXml({ shares: 200, price: 100 })] }), filedAt: "2026-12-01T22:00:00.000Z" });
  store(db, { xml: form4({ rows: [rowXml({ shares: 200, price: 100, date: "2026-12-02" })] }), filedAt: "2026-12-02T22:00:00.000Z" });
  const third = store(db, { xml: form4({ rows: [rowXml({ shares: 200, price: 100, date: "2026-12-03" })] }), filedAt: "2026-12-03T22:00:00.000Z" });

  for (const out of [first, third]) {
    const row = signalRow(db, out.row_keys[0].split("|")[0]);
    assert.equal(row.kind, "cluster_buy");
    assert.ok(row.strength >= 4, `strength ${row.strength}`);
    assert.match(row.title, /cluster purchase/);
    assert.ok(row.crowding >= 0.3, `crowding ${row.crowding}`);
  }
  db.close();
});

test("two purchases do not cluster and keep their own strength", () => {
  const db = liveDb();
  store(db, { filedAt: "2026-12-01T22:00:00.000Z", xml: form4({ rows: [rowXml({ shares: 200, price: 100 })] }) });
  const second = store(db, { filedAt: "2026-12-02T22:00:00.000Z", xml: form4({ rows: [rowXml({ shares: 200, price: 100 })] }) });
  const row = signalRow(db, second.row_keys[0].split("|")[0]);
  assert.equal(row.kind, "open_market_buy");
  assert.equal(row.strength, 1);
  db.close();
});

test("a sale cluster takes cluster_sell and is floored at 4", () => {
  const db = liveDb();
  store(db, { filedAt: "2026-12-01T22:00:00.000Z", xml: form4({ rows: [rowXml({ code: "S", price: 600, shares: 100 })] }) });
  store(db, { filedAt: "2026-12-02T22:00:00.000Z", xml: form4({ rows: [rowXml({ code: "S", price: 600, shares: 100, date: "2026-12-02" })] }) });
  const third = store(db, { filedAt: "2026-12-03T22:00:00.000Z", xml: form4({ rows: [rowXml({ code: "S", price: 600, shares: 100, date: "2026-12-03" })] }) });
  const row = signalRow(db, third.row_keys[0].split("|")[0]);
  assert.equal(row.kind, "cluster_sell");
  assert.equal(row.strength, 4);        // $60k tier 2, sale −1, cluster +1, floored at 4
  assert.match(row.title, /cluster sale/);
  db.close();
});

test("stored crowding uses realized drift from a cached close, and stays base when unpriced", () => {
  const db = liveDb();
  db.prepare("INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES('TSTX', '2026-12-10', 110, ?)").run(AT);
  const drifted = store(db, { xml: form4({ rows: [rowXml({ shares: 1000, price: 100 })] }) });
  const priced = signalRow(db, drifted.row_keys[0].split("|")[0]);
  // A 10% move against a 5% expected move saturates the drift term: 0.10 + 0.45 × 1.
  assert.ok(priced.crowding > 0.5, `crowding ${priced.crowding}`);

  const unpriced = store(db, {
    ticker: "UPRC",
    xml: form4({ rows: [rowXml({ shares: 1000, price: null })] }).replaceAll("TSTX", "UPRC")
  });
  const bare = signalRow(db, unpriced.row_keys[0].split("|")[0]);
  assert.equal(bare.crowding, 0.1, "no usable price means the base crowding, never a guess");
  db.close();
});

/* ---------------------------------------------------------------- API */

async function serve(db) {
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function call(base, path) {
  const res = await fetch(`${base}${path}`, { headers: { "X-API-Key": currentKey() } });
  return { status: res.status, json: JSON.parse(await res.text()) };
}

async function stop(server, db) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  db.close();
}

function addIssuer(db, ticker, price = 0) {
  db.prepare(`INSERT INTO issuers(ticker,name,sector,industry,cik,market_cap,float_shares,avg_volume,price,price_5d_ago,description)
    VALUES(?,?,?,?,?,0,0,0,?,0,'fixture')`).run(ticker, `${ticker} Inc`, "Software", "Testing", `0000${ticker}`, price);
  db.prepare(`INSERT INTO actors(id,name,kind,role,org,alpha,hit_rate,sample_size,bio)
    VALUES(?,?,'insider','director','x',0.5,0.5,0,'fixture')`).run(`owner-${ticker}`, `${ticker} Director`);
}

function addSignal(db, ticker, over = {}) {
  return ingestSignal(db, {
    external_id: `${ticker}-1`, ticker, actor_id: `owner-${ticker}`, lens: "insiders",
    kind: "open_market_buy", direction: "bullish", title: "Purchase", detail: "d",
    strength: 3, informed_at: "2026-12-01", observed_at: "2026-12-03", source_kind: "sec_form4",
    source_ref: "Form 4 A-1", source_url: "https://www.sec.gov/x", excerpt: "x", provenance_quality: 1,
    crowding: 0.1, price_at_disclosure: 100, cluster_key: null, source: "live", as_of: AT,
    row_key: `${ticker}-1|non_derivative|0`, co_owner_json: "[]", accession: `${ticker}-1`,
    table: "non_derivative", row_index: 0, document_type: "4", plan_flag: 0, timeliness: null,
    raw_path: null, shares: 1000, price_usd: 100, value_usd: 100_000, price_fallback: 0, ...over
  });
}

test("a split after disclosure keeps drift honest without touching the transaction value", async () => {
  const db = liveDb();
  addIssuer(db, "SPL", 50);
  const created = addSignal(db, "SPL", {
    price_usd: 100, value_usd: 100_000, accession: "SPL-1", row_key: "SPL-1|non_derivative|0",
    external_id: "SPL-1", informed_at: "2026-12-01", observed_at: "2026-12-02"
  });
  const id = db.prepare("SELECT id FROM signals WHERE external_id = 'SPL-1'").get().id;
  assert.ok(created === undefined || Number.isFinite(created));
  db.prepare(`INSERT INTO price_bars(ticker, d, close, events_json, retrieved_at) VALUES('SPL', '2026-12-03', 50, ?, ?)`)
    .run(JSON.stringify([{ type: "split", numerator: 2, denominator: 1 }]), AT);
  db.prepare(`INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES('SPL', '2026-12-09', 50, ?)`).run(AT);

  const { server, base } = await serve(db);
  try {
    const signals = await call(base, "/api/v1/signals?ticker=SPL");
    const item = signals.json.items.find((s) => s.id === Number(id));
    assert.equal(item.split_factor, 2);
    assert.equal(item.price_at_disclosure, 50);       // 2:1 split halves the old price in today's units
    assert.equal(item.value_usd, 100_000);            // value is split-invariant
    assert.equal(item.components.drift_ratio, 0);     // 50 now vs 50 split-equivalent before
  } finally {
    await stop(server, db);
  }
});

test("split adjustment stops at the injected day, not the wall clock", async () => {
  const db = liveDb();
  addIssuer(db, "SPL", 50);
  addSignal(db, "SPL", {
    price_usd: 100, value_usd: 100_000, accession: "SPL-1", row_key: "SPL-1|non_derivative|0",
    external_id: "SPL-1", informed_at: "2026-12-01", observed_at: "2026-12-02"
  });
  db.prepare(`INSERT INTO price_bars(ticker, d, close, events_json, retrieved_at) VALUES('SPL', '2026-12-03', 50, ?, ?)`)
    .run(JSON.stringify([{ type: "split", numerator: 2, denominator: 1 }]), AT);

  const before = currentLiveSignals(db, { today: "2026-12-02" });
  assert.equal(before[0].price_at_disclosure, 100);
  assert.equal(before[0].split_factor, undefined, "a split after the given day is not applied");

  const after = currentLiveSignals(db, { today: "2026-12-09" });
  assert.equal(after[0].price_at_disclosure, 50);
  assert.equal(after[0].split_factor, 2);
  db.close();
});

test("live payloads are stamped aix-2 on every score surface", async () => {
  const db = liveDb();
  addIssuer(db, "LIVE");
  addSignal(db, "LIVE");
  db.prepare("INSERT INTO watchlist(ticker, note, created_at) VALUES('LIVE', null, ?)").run(AT);
  db.prepare("UPDATE issuers SET price = 0 WHERE ticker = 'LIVE'").run();
  db.prepare(`INSERT INTO price_bars(ticker, d, close, retrieved_at) VALUES('LIVE', '2026-12-09', 101, ?)`).run(AT);
  const { server, base } = await serve(db);
  try {
    const meta = await call(base, "/api/v1/meta");
    assert.equal(meta.json.methodology_version, "aix-2");
    assert.equal(meta.json.kinds.find((k) => k.id === "open_market_buy").expected_move, 0.05);

    const opps = await call(base, "/api/v1/opportunities?limit=5");
    assert.equal(opps.json.methodology_version, "aix-2");
    assert.equal(opps.json.items[0].methodology_version, "aix-2");
    assert.ok(opps.json.items[0].aix > 0);

    const dossier = await call(base, "/api/v1/issuers/LIVE");
    assert.equal(dossier.json.methodology_version, "aix-2");
    assert.equal(dossier.json.score.methodology_version, "aix-2");
    assert.equal(dossier.json.signals[0].methodology_version, "aix-2");

    const signals = await call(base, "/api/v1/signals?ticker=LIVE");
    assert.equal(signals.json.items[0].methodology_version, "aix-2");

    const watch = await call(base, "/api/v1/watchlist");
    assert.equal(watch.json.methodology_version, "aix-2");
    assert.equal(watch.json.items[0].methodology_version, "aix-2");
  } finally {
    await stop(server, db);
  }
});

test("an unpriced live signal stays in history and out of AIX", async () => {
  const db = liveDb();
  addIssuer(db, "UNP");
  addSignal(db, "UNP", {
    external_id: "UNP-1", row_key: "UNP-1|non_derivative|0", accession: "UNP-1",
    price_usd: null, price_at_disclosure: 0, value_usd: null
  });
  const { server, base } = await serve(db);
  try {
    const opps = await call(base, "/api/v1/opportunities");
    const item = opps.json.items.find((i) => i.ticker === "UNP");
    assert.equal(item.aix, 0);
    assert.equal(item.tier, "ambient");
    assert.equal(item.components.unpriced_count, 1);
    assert.ok(item.reasons.some((r) => /unpriced/i.test(r)));

    const signals = await call(base, "/api/v1/signals?ticker=UNP");
    assert.equal(signals.json.items[0].priced, false);
    assert.equal(signals.json.items[0].evidence.in_index, false);
    assert.equal(signals.json.items[0].components.priced, false);

    const card = await (await fetch(`${base}/views/signal-card.js`)).text();
    assert.match(card, /unpriced/);
    assert.match(card, /signal\.reasons/);
  } finally {
    await stop(server, db);
  }
});

test("a fallback close keeps the signal in the index", async () => {
  const db = liveDb();
  addIssuer(db, "FBK", 40);
  addSignal(db, "FBK", {
    price_usd: 40, price_fallback: 1, value_usd: 40_000,
    accession: "FBK-1", row_key: "FBK-1|non_derivative|0"
  });
  const { server, base } = await serve(db);
  try {
    const opps = await call(base, "/api/v1/opportunities");
    const item = opps.json.items.find((i) => i.ticker === "FBK");
    assert.ok(item.aix > 0);
    assert.equal(item.components.unpriced_count, 0);
    assert.equal(item.components.priced_count, 1);
  } finally {
    await stop(server, db);
  }
});

test("the demo desk keeps aix-1 all the way through", async () => {
  const db = openDb(":memory:");
  seed(db, { now: new Date("2026-12-10T00:00:00Z") });
  const { server, base } = await serve(db);
  try {
    const meta = await call(base, "/api/v1/meta");
    assert.equal(meta.json.methodology_version, "aix-1");
    assert.equal(meta.json.kinds.find((k) => k.id === "open_market_buy").expected_move, 0.06);

    const opps = await call(base, "/api/v1/opportunities?limit=1");
    assert.equal(opps.json.methodology_version, "aix-1");
    assert.equal(opps.json.items[0].methodology_version, "aix-1");

    const ticker = opps.json.items[0].ticker;
    const dossier = await call(base, `/api/v1/issuers/${ticker}`);
    assert.equal(dossier.json.score.methodology_version, "aix-1");
    assert.equal(dossier.json.signals[0].methodology_version, "aix-1");
  } finally {
    await stop(server, db);
  }
});
