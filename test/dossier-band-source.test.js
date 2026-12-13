// The dossier's congressional sentence is a descriptor fact, not a source id: any band-model source
// gets the band, owner relationship and fit framing. A second band source proves the branch.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { buildDossier } from "../src/dossier.js";
import { ingestSignal, replaceMembers } from "../src/repo.js";
import "../src/sources/index.js";

const AT = "2026-12-10T22:00:00.000Z";
const NOW = new Date(AT);

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  replaceMembers(db, [{
    bioguideId: "S000001", firstName: "Ada", lastName: "Stone", name: "Ada Stone",
    state: "NY", district: "00", stateDistrict: "NY00", chamber: "Senate", party: "D",
    committees: [{ comcode: "FS00", rank: 1, name: "Finance" }]
  }], { at: AT });
  db.prepare(`INSERT INTO issuers(ticker, name, sector, industry, cik, market_cap, float_shares,
    avg_volume, price, price_5d_ago, description)
    VALUES('BANK','BANK Inc','Financials','Banks','cik-BANK',1e9,1e8,1e6,42,42,'')`).run();
  db.prepare(`INSERT INTO actors(id, name, kind, role, org, alpha, hit_rate, sample_size, bio,
    status, chamber, state, district, bioguide_id, committee)
    VALUES('bioguide:S000001','Ada Stone','politician','Senator','Senate',0.6,0.55,20,'',
    'resolved','Senate','NY',null,'S000001','FS00')`).run();
  return db;
}

test("a second band-model source gets the same dossier framing as the House source", () => {
  const db = liveDb();
  try {
    ingestSignal(db, {
      external_id: "S-1|0", row_key: "S-1|0", ticker: "BANK", actor_id: "bioguide:S000001",
      lens: "insiders", kind: "committee_adjacent_buy", direction: "bullish", strength: 4,
      informed_at: "2026-11-20", observed_at: "2026-12-01T00:00:00.000Z",
      source_kind: "senate_stock_act", source_ref: "PTR S-1", source_url: "https://example.test/S-1.pdf",
      source_id: "senate-ptr", provenance_quality: 0.75, provenance_floor: 0.75,
      reliability_discount: 0.35, eligibility_rule: "committee_fit", expected_move: 0.04,
      lag_kind: "disclosure", strength_model: "band_midpoint", band_cap: 4, band_unknown: 3,
      band_tiers: JSON.stringify([50_000, 150_000, 500_000, 2_000_000]), relationship_discount: 0.8,
      half_life_days: 14, crowding: 0.1, excerpt: "Test row.", title: "Senator reports a trade",
      detail: "amount printed", price_at_disclosure: 40, price_usd: 40, committee_fit: 1,
      amount_low: 50_001, amount_high: 100_000, relationship: "spouse", accession: "S-1",
      source: "live"
    });

    const dossier = buildDossier(db, "BANK", NOW);
    const fact = dossier.brief.facts[0];
    assert.match(fact, /\$50k–\$100k/, "the printed band is stated");
    assert.match(fact, /spouse owner/, "the owner relationship is stated");
    assert.match(fact, /committee fit/, "the fit is stated");
  } finally {
    db.close();
  }
});

