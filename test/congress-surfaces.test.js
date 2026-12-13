// Congressional surfaces at the HTTP seam: a signal payload carries the source, the derived fit
// (never the stale stored column), the relationship and the amount bounds; the actor page carries
// chamber, state, committees and a relationship mix; an unresolved actor has a readable queue
// state; and the dossier brief cites the PDF provenance and the band.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import "../src/sources/index.js";
import { ingestSignal, replaceMembers } from "../src/repo.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const AT = "2026-12-10T22:00:00.000Z";
const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
let db, server, base, unresolvedId;

const MEMBERS = [
  { bioguideId: "H000001", firstName: "Ada", lastName: "Hill", name: "Ada Hill", state: "GA", district: "05", stateDistrict: "GA05", chamber: "House", party: "D", committees: [{ comcode: "FS00", rank: 1, name: "Financial Services" }] },
  { bioguideId: "H000003", firstName: "Cy", lastName: "Diaz", name: "Cy Diaz", state: "WA", district: "02", stateDistrict: "WA02", chamber: "House", party: "R", committees: [{ comcode: "AS00", rank: 1, name: "Armed Services" }] }
];

async function call(path) {
  const res = await fetch(`${base}${path}`, { headers: { "X-API-Key": currentKey() } });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}

function issuer(ticker, sector, price) {
  db.prepare(`INSERT INTO issuers(ticker,name,sector,industry,cik,market_cap,float_shares,avg_volume,price,price_5d_ago,description)
    VALUES(?,?,?,'Test',?,1e9,1e8,1e6,?,?,'Test issuer.')`).run(ticker, `${ticker} Inc`, sector, `cik-${ticker}`, price, price);
}

function actor(id, bioguideId, over = {}) {
  db.prepare(`INSERT INTO actors(id,name,kind,role,org,party,alpha,hit_rate,sample_size,bio,status,chamber,state,district,bioguide_id,queue_reason)
    VALUES(?,?,'politician','Representative','House',?,0.6,0.55,20,'Test member.',?,?,?,?,?,?)`)
    .run(id, `Member ${id}`, over.party ?? "D", over.status ?? "resolved", over.chamber ?? "House",
      over.state ?? "GA", over.district ?? "05", bioguideId, over.queue_reason ?? null);
}

function signal(over) {
  ingestSignal(db, {
    lens: "insiders",
    kind: "committee_adjacent_buy",
    direction: "bullish",
    strength: 1,
    informed_at: "2026-11-01",
    observed_at: "2026-12-01T00:00:00.000Z",
    source_kind: "house_stock_act",
    source_ref: `PTR ${over.accession}`,
    source_url: `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/${over.accession}.pdf`,
    source_id: "house-ptr",
    provenance_quality: 0.75,
    provenance_floor: 0.75,
    reliability_discount: 0.35,
    eligibility_rule: "committee_fit",
    expected_move: 0.04,
    lag_kind: "disclosure",
    strength_model: "band_midpoint",
    band_cap: 4,
    band_unknown: 3,
    band_tiers: JSON.stringify([50_000, 150_000, 500_000, 2_000_000]),
    relationship_discount: 0.8,
    half_life_days: 14,
    crowding: 0.1,
    excerpt: "Test row.",
    title: over.title ?? "Member reports a trade",
    detail: "amount printed",
    price_at_disclosure: over.price ?? 100,
    price_usd: over.price ?? 100,
    committee_fit: over.storedFit ?? 1,
    amount_low: over.amount_low ?? 50_001,
    amount_high: over.amount_high ?? 100_000,
    relationship: over.relationship ?? "self",
    accession: over.accession,
    row_key: over.row_key ?? `${over.accession}|0`,
    external_id: over.external_id ?? `${over.accession}|0`,
    source: "live",
    ...over
  });
}

before(async () => {
  loadOrCreateKey(keyPath);
  db = openDb(":memory:", { mode: "live" });
  replaceMembers(db, MEMBERS, { at: AT });
  actor("bioguide:H000001", "H000001");
  actor("bioguide:H000003", "H000003");
  actor("filer:unmatched", null, { status: "unresolved", state: "NH", district: "01", queue_reason: "unmatched" });
  unresolvedId = "filer:unmatched";
  issuer("FIT", "Financials", 100);
  issuer("NFIT", "Financials", 50);
  issuer("UNP", "Financials", 10);

  signal({ accession: "20040001", ticker: "FIT", actor_id: "bioguide:H000001", storedFit: 0, relationship: "spouse" });
  signal({ accession: "20040002", ticker: "NFIT", actor_id: "bioguide:H000003", storedFit: 1, relationship: "dependent", amount_low: 15_001, amount_high: 50_000, price: 50 });
  signal({ accession: "20040003", ticker: "UNP", actor_id: "bioguide:H000001", price: 0, price_usd: null, amount_low: 1_001, amount_high: 15_000 });
  signal({ accession: "20040004", ticker: "FIT", actor_id: "bioguide:H000001", relationship: "self" });
  signal({
    accession: "20040004", ticker: "FIT", actor_id: "bioguide:H000001", relationship: "self",
    kind: "late_disclosure", row_key: "20040004|late", external_id: "20040004|late",
    title: "Member files a late disclosure"
  });

  server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  if (existsSync(keyPath)) unlinkSync(keyPath);
});

test("a congressional signal payload carries source, derived fit, relationship and band", async () => {
  const r = await call("/api/v1/signals?ticker=FIT&kind=committee_adjacent_buy");
  assert.equal(r.status, 200);
  const item = r.json.items.find((row) => row.accession === "20040001");
  assert.equal(item.source_id, "house-ptr");
  assert.equal(item.accession, "20040001");
  assert.equal(item.relationship, "spouse");
  assert.equal(item.amount_low, 50_001);
  assert.equal(item.amount_high, 100_000);
  assert.equal(item.committee_fit, true, "fit comes from the live assignments, not the stale column");
  assert.equal(item.components.committee_fit, true);
  assert.equal(item.components.priced, true);
  assert.equal(item.components.in_index, true);
  assert.equal(item.evidence.in_index, true);
});

test("a non-fit row is priced but not unpriced, and the copy says committee", async () => {
  const r = await call("/api/v1/signals?ticker=NFIT");
  const [item] = r.json.items;
  assert.equal(item.committee_fit, false);
  assert.equal(item.components.priced, true);
  assert.equal(item.components.in_index, false);
  assert.equal(item.evidence.in_index, false);
  assert.ok(item.reasons.some((reason) => /committee fit/i.test(reason)));
  assert.ok(!item.reasons.some((reason) => /unpriced/i.test(reason)));
  assert.equal(item.components.non_fit, true);
});

test("an unpriced fit row is unpriced, not non-fit", async () => {
  const r = await call("/api/v1/signals?ticker=UNP");
  const [item] = r.json.items;
  assert.equal(item.components.priced, false);
  assert.equal(item.components.committee_fit, true);
  assert.ok(item.reasons.some((reason) => /unpriced/i.test(reason)));
});

test("the member page payload carries chamber, state, committees and a relationship mix", async () => {
  const r = await call("/api/v1/actors/bioguide%3AH000001");
  assert.equal(r.status, 200);
  assert.equal(r.json.chamber, "House");
  assert.equal(r.json.state, "GA");
  assert.equal(r.json.committees[0].comcode, "FS00");
  assert.equal(r.json.committees[0].name, "Financial Services");
  assert.equal(r.json.relationship_mix.spouse, 1);
  assert.equal(r.json.relationship_mix.self, 3);
  assert.equal(r.json.relationship_mix.total, 4);
  assert.ok(r.json.signals.every((signal) => signal.components));
  assert.equal(r.json.queue_url, null);
});

test("an unresolved actor page has a queue state and a link", async () => {
  const r = await call(`/api/v1/actors/${encodeURIComponent(unresolvedId)}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.status, "unresolved");
  assert.equal(r.json.queue_reason, "unmatched");
  assert.equal(r.json.queue_url, "#/filings");
  assert.deepEqual(r.json.committees, []);
});

test("the dossier exposes the band and PDF provenance in the brief", async () => {
  const r = await call("/api/v1/issuers/FIT");
  assert.equal(r.status, 200);
  const congressional = r.json.signals.find((signal) => signal.accession === "20040001");
  assert.equal(congressional.amount_low, 50_001);
  assert.equal(congressional.committee_fit, true);
  assert.match(congressional.source_url, /ptr-pdfs/);
  assert.ok(r.json.brief.facts.some((fact) => /\$50k–\$100k/.test(fact)));
  const provenance = r.json.brief.provenance.find((row) => row.signal_id === congressional.id);
  assert.ok(provenance);
  assert.equal(provenance.relationship, "spouse");
  assert.equal(provenance.amount_low, 50_001);
  assert.equal(provenance.committee_fit, true);
});

test("the views read the derived fit and name each gate", async () => {
  const signals = await (await fetch(`${base}/views/signals.js`)).text();
  assert.match(signals, /acceptanceGroups/);
  assert.match(signals, /committee fit/);
  assert.match(signals, /relationship/);

  const card = await (await fetch(`${base}/views/signal-card.js`)).text();
  assert.match(card, /non-fit/);
  assert.match(card, /components\.priced/);

  const actorView = await (await fetch(`${base}/views/actor.js`)).text();
  assert.match(actorView, /identity queue/);
  assert.match(actorView, /relationship mix/);
  assert.match(actorView, /#\/filings/);

  const issuerView = await (await fetch(`${base}/views/issuer.js`)).text();
  assert.match(issuerView, /house_stock_act/);
  assert.match(issuerView, /amountBand/);
});
