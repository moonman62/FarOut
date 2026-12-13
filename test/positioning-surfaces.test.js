// Positioning at the HTTP and view seams: both dates, the ratio, the cover state and the
// source_ref attribution travel on the signal and the brief; `since` judges the publication day;
// the wire and dossier name the two dates apart; and FINRA and OCC keep their own health.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import { seed } from "../scripts/seed.js";
import { ingestSignal, signalsForIssuer, upsertIssuerStub } from "../src/repo.js";
import { getSource } from "../src/sources/index.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const AT = "2026-12-10T22:00:00.000Z";
let db, server, base;

async function call(path) {
  return fetch(`${base}${path}`, { headers: { "X-API-Key": currentKey() } });
}

function issuer(ticker, price = 100) {
  upsertIssuerStub(db, { ticker, name: `${ticker} Inc`, cik: `cik-${ticker}` });
  db.prepare("UPDATE issuers SET price = ?, price_5d_ago = ?, avg_volume = 1000000, float_shares = 10000000 WHERE ticker = ?")
    .run(price, price, ticker);
}

function positioning(over) {
  const fields = {
    lens: "positioning",
    kind: "short_interest_surge",
    direction: "bearish",
    source_kind: "finra_short_interest",
    source_id: "finra-short",
    provenance_quality: 0.7,
    provenance_floor: 0.7,
    reliability_discount: 0.3,
    eligibility_rule: "corroborated_or_high",
    expected_move: 0.07,
    lag_kind: "periodic",
    strength_model: "ratio_tiers",
    half_life_days: 10,
    ratio_tiers: JSON.stringify([1.5, 2, 3, 5]),
    crowding: 0.2,
    price_at_disclosure: 100,
    price_usd: 100,
    source: "live",
    ...over
  };
  fields.source_ref = fields.source_ref ?? `${fields.source_kind} ${fields.row_key}`;
  ingestSignal(db, {
    external_id: fields.external_id ?? fields.row_key,
    row_key: fields.row_key,
    ticker: fields.ticker,
    title: fields.title ?? "Short interest surged",
    detail: fields.detail ?? "Short interest rose 30% against the prior cycle.",
    strength: fields.strength ?? 4,
    informed_at: fields.settlement_date,
    observed_at: fields.observed_at ?? `${fields.publication_date}T12:00:00.000Z`,
    source_ref: fields.source_ref,
    source_url: fields.source_url ?? "https://example.test/positioning",
    excerpt: "fixture row",
    ...fields
  });
}

before(async () => {
  loadOrCreateKey(keyPath);
  db = openDb(":memory:", { mode: "live" });
  issuer("FINT");
  issuer("OCCX");
  // Publication dates decide `since`, not the acceptance-style observation.
  positioning({
    ticker: "FINT", row_key: "FINT|old-publication", external_id: "FINT|old-publication",
    publication_date: "2026-11-20", settlement_date: "2026-11-13",
    // The acceptance instant is inside the window; the publication day is not.
    observed_at: "2026-12-05T12:00:00.000Z"
  });
  positioning({
    ticker: "FINT", row_key: "FINT|new-publication", external_id: "FINT|new-publication",
    publication_date: "2026-12-08", settlement_date: "2026-12-01",
    title: "Short interest rose 84% for FINT",
    detail: "Short interest rose from 1,200,000 to 2,200,000 shares; days to cover 12.5.",
    source_ref: "SHORT-INTEREST CYCLE-2026-12-01 FINT",
    ratio: 4.2, days_to_cover: 12.5,
    observed_at: "2026-12-08T12:00:00.000Z"
  });
  positioning({
    ticker: "OCCX", row_key: "OCCX|P", external_id: "OCCX|P",
    kind: "unusual_put_volume", direction: "bearish", source_kind: "occ_options", source_id: "occ-options",
    publication_date: "2026-12-10", settlement_date: "2026-12-09",
    title: "Unusual put volume 6× the 20-session median for OCCX",
    detail: "Put volume 1,200 contracts was 6× the 20-session median of 200; report session 2026-12-09.",
    source_ref: "OCC OCC-2026-12-09 P",
    ratio: 6, days_to_cover: null,
    observed_at: "2026-12-10T12:00:00.000Z"
  });
  server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  if (existsSync(keyPath)) unlinkSync(keyPath);
});

test("a positioning payload carries both dates, ratio, the cover state and the source_ref attribution", async () => {
  const r = await call("/api/v1/signals?lens=positioning&limit=100");
  assert.equal(r.status, 200);
  const json = await r.json();
  const finra = json.items.find((item) => item.ticker === "FINT" && item.days_to_cover === 12.5);
  assert.ok(finra);
  assert.equal(finra.publication_date, "2026-12-08");
  assert.equal(finra.settlement_date, "2026-12-01");
  assert.equal(finra.ratio, 4.2);
  assert.equal(finra.days_to_cover_state, "reported");
  assert.equal(finra.attribution, "SHORT-INTEREST CYCLE-2026-12-01 FINT");

  const occ = json.items.find((item) => item.ticker === "OCCX");
  assert.ok(occ);
  assert.equal(occ.days_to_cover, null);
  assert.equal(occ.days_to_cover_state, "unavailable", "OCC has no days-to-cover column");
  assert.equal(occ.attribution, "OCC OCC-2026-12-09 P");
});

test("the 999.99 sentinel stays a sentinel, not a number", async () => {
  positioning({
    ticker: "FINT", row_key: "FINT|sentinel", external_id: "FINT|sentinel",
    publication_date: "2026-12-09", settlement_date: "2026-12-02",
    title: "Short interest rose 30% for FINT", source_ref: "SHORT-INTEREST CYCLE-2026-12-02 FINT",
    ratio: 1.5, days_to_cover: 999.99
  });
  const r = await call("/api/v1/signals?lens=positioning&limit=100");
  const json = await r.json();
  const sentinel = json.items.find((item) => item.ticker === "FINT" && item.days_to_cover === 999.99);
  assert.equal(sentinel.days_to_cover_state, "sentinel");
  assert.equal(sentinel.attribution, "SHORT-INTEREST CYCLE-2026-12-02 FINT");
});

test("zero ADV is its own cover state on the wire and in the brief", async () => {
  positioning({
    ticker: "FINT", row_key: "FINT|no-adv", external_id: "FINT|no-adv",
    publication_date: "2026-12-10", settlement_date: "2026-12-03",
    title: "Short interest rose 24% for FINT", source_ref: "SHORT-INTEREST CYCLE-2026-12-03 FINT",
    ratio: 1.2, days_to_cover: 0, days_to_cover_state: "no_adv"
  });
  const r = await call("/api/v1/signals?lens=positioning&limit=100");
  const json = await r.json();
  const row = json.items.find((item) => item.source_ref === "SHORT-INTEREST CYCLE-2026-12-03 FINT");
  assert.equal(row.days_to_cover_state, "no_adv");

  const brief = await (await call("/api/v1/issuers/FINT")).json();
  const provenance = brief.brief.provenance.find((entry) => entry.source_ref === "SHORT-INTEREST CYCLE-2026-12-03 FINT");
  assert.equal(provenance.days_to_cover_state, "no_adv");
  assert.ok(brief.brief.facts.some((fact) => /days to cover N\/A \(no average volume\)/.test(fact)));
});

test("since filters the publication date, never the observed instant", async () => {
  const r = await call("/api/v1/signals?lens=positioning&since=2026-12-01&limit=100");
  assert.equal(r.status, 200);
  const json = await r.json();
  assert.ok(json.items.length > 0);
  assert.ok(json.items.every((item) => item.publication_date >= "2026-12-01"));
  assert.ok(!json.items.some((item) => item.publication_date === "2026-11-20"));
});

test("the dossier brief carries positioning provenance, both dates and a normalized cover state", async () => {
  const r = await call("/api/v1/issuers/FINT");
  assert.equal(r.status, 200);
  const json = await r.json();
  assert.ok(json.lens_counts.positioning >= 2);

  const provenance = json.brief.provenance.find((row) => row.source_ref === "SHORT-INTEREST CYCLE-2026-12-01 FINT");
  assert.ok(provenance);
  assert.equal(provenance.publication_date, "2026-12-08");
  assert.equal(provenance.settlement_date, "2026-12-01");
  assert.equal(provenance.ratio, 4.2);
  assert.equal(provenance.days_to_cover, 12.5);
  assert.equal(provenance.days_to_cover_state, "reported");
  assert.equal(provenance.attribution, "SHORT-INTEREST CYCLE-2026-12-01 FINT");

  assert.ok(json.brief.facts.some((fact) => /published 2026-12-08/.test(fact)));
  assert.ok(json.brief.facts.some((fact) => /settlement 2026-12-01/.test(fact)));
  assert.ok(json.brief.facts.some((fact) => /4\.2×/.test(fact)));
  assert.ok(json.brief.facts.some((fact) => /days to cover 12\.5/.test(fact)));
  assert.ok(json.brief.facts.some((fact) => /attribution SHORT-INTEREST CYCLE-2026-12-01 FINT/.test(fact)));

  const occResponse = await call("/api/v1/issuers/OCCX");
  assert.equal(occResponse.status, 200);
  const occJson = await occResponse.json();
  const occ = occJson.brief.provenance.find((row) => row.source_ref === "OCC OCC-2026-12-09 P");
  assert.ok(occ);
  assert.equal(occ.days_to_cover, null);
  assert.equal(occ.days_to_cover_state, "unavailable");
  assert.ok(occJson.brief.facts.some((fact) => /report session 2026-12-09/.test(fact)));
  assert.ok(occJson.brief.facts.some((fact) => /days to cover unavailable/.test(fact)));
  assert.ok(occJson.brief.facts.some((fact) => /published 2026-12-10/.test(fact)));
});

test("the wire and dossier views render a distinct publication and session, ratio, cover and attribution", async () => {
  const wire = await (await call("/views/signals.js")).text();
  assert.match(wire, /source health/);
  assert.match(wire, /finra-short/);
  assert.match(wire, /occ-options/);
  assert.match(wire, /source_ref/);

  const helpers = await (await call("/ui.js")).text();
  assert.match(helpers, /published/);
  assert.match(helpers, /report session/);
  assert.match(helpers, /days to cover/);
  assert.match(helpers, /publication_date/);
  assert.match(helpers, /settlement_date/);
  assert.match(helpers, /days_to_cover/);
  assert.match(helpers, /positioningMeta/);
  assert.match(helpers, /source_ref/);

  const dossier = await (await call("/views/issuer.js")).text();
  assert.match(dossier, /positioningMeta/);
  assert.match(dossier, /source_ref/);
});

test("source health names FINRA and OCC apart", async () => {
  const r = await call("/api/v1/ingest/status");
  assert.equal(r.status, 200);
  const json = await r.json();
  const finra = json.sources.find((source) => source.source_id === "finra-short");
  const occ = json.sources.find((source) => source.source_id === "occ-options");
  assert.equal(finra.label, "FINRA consolidated short interest");
  assert.equal(occ.label, "OCC options positioning");
  assert.ok(finra.health);
  assert.ok(occ.health);
});

test("the seeded positioning rows carry the structural fields", () => {
  const demo = openDb(":memory:");
  try {
    seed(demo, { now: new Date("2026-12-10T00:00:00Z") });
    const rows = demo.prepare("SELECT * FROM signals WHERE lens = 'positioning'").all();
    assert.ok(rows.length > 0);
    for (const row of rows) {
      assert.match(row.publication_date, /^\d{4}-\d{2}-\d{2}$/);
      assert.match(row.settlement_date, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(Number.isFinite(row.ratio));
      assert.ok(["reported", "sentinel", "no_adv", "unavailable"].includes(row.days_to_cover_state),
        `${row.ticker} carries a documented cover state`);
    }
    assert.ok(rows.some((row) => row.days_to_cover === 999.99 && row.days_to_cover_state === "sentinel"));
    assert.ok(rows.some((row) => row.source_id === "occ-options" && row.days_to_cover == null));
    assert.ok(rows.some((row) => row.source_id === "finra-short" && row.days_to_cover > 0));

    // A demo row copies the same descriptor shape a live row would, including that source's edges.
    for (const row of rows) {
      const descriptor = getSource(row.source_id).descriptor;
      assert.deepEqual(JSON.parse(row.ratio_tiers_json), descriptor.ratio_tiers, `${row.kind} tiers`);
      assert.equal(row.half_life_days, descriptor.half_life, `${row.kind} half-life`);
      assert.equal(row.expected_move, descriptor.expected_move, `${row.kind} expected move`);
    }
  } finally {
    demo.close();
  }
});
