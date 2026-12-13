// The structural columns are per-row facts: the print's publication and settlement dates, the
// threshold multiple and the days-to-cover state. An older database gains them on open, and the
// signal mapping carries them to every payload.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.js";
import { getSignal, ingestSignal, upsertIssuerStub } from "../src/repo.js";
import { sourceFields } from "../src/sources/contract.js";

const COLUMNS = ["publication_date", "settlement_date", "ratio", "days_to_cover", "ratio_tiers_json"];
const AT = "2026-12-10T22:00:00.000Z";

test("an older database gains the structural signal columns on open", () => {
  const dir = mkdtempSync(join(tmpdir(), "farout-positioning-"));
  const path = join(dir, "old.db");
  try {
    const first = openDb(path, { mode: "live" });
    for (const column of COLUMNS) first.exec(`ALTER TABLE signals DROP COLUMN ${column}`);
    first.close();

    const db = openDb(path, { mode: "live" });
    try {
      const have = new Set(db.prepare("PRAGMA table_info(signals)").all().map((row) => row.name));
      for (const column of COLUMNS) assert.ok(have.has(column), `${column} is added back`);
    } finally {
      db.close();
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows may hold the WAL briefly */ }
  }
});

test("a stored structural row keeps its dates, ratio and days-to-cover on the payload", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertIssuerStub(db, { ticker: "TEST", name: "Test Co", cik: "" });
    const fields = sourceFields({
      id: "fake-positioning", lens: "positioning", provenance_floor: 0.7,
      reliability_discount: 0.3, eligibility_rule: "corroborated_or_high",
      expected_move: 0.07, lag_kind: "periodic", strength_model: "ratio_tiers",
      half_life: 7, relationship_discount: 1, ratio_tiers: [4, 6, 8, 12]
    });
    ingestSignal(db, {
      external_id: "PUT-TEST", row_key: "PUT-TEST", ticker: "TEST", lens: "positioning",
      kind: "unusual_put_volume", direction: "bearish", title: "Unusual put volume", detail: "d",
      strength: 4, informed_at: "2026-11-14", observed_at: AT,
      publication_date: "2026-11-20", settlement_date: "2026-11-14",
      ratio: 8.5, days_to_cover: 999.99,
      source_kind: "options", source_ref: "PUT-TEST", source_url: "https://example.test/put",
      excerpt: "put row", provenance_quality: 0.7, crowding: 0.1,
      price_at_disclosure: 100, price_usd: 100, source: "live",
      ...fields
    });

    const signal = getSignal(db, db.prepare("SELECT id FROM signals").get().id);
    assert.equal(signal.actor_id, null);
    assert.equal(signal.publication_date, "2026-11-20");
    assert.equal(signal.settlement_date, "2026-11-14");
    assert.equal(signal.ratio, 8.5);
    assert.equal(signal.days_to_cover, 999.99, "the sentinel is stored, not clamped");
    assert.equal(signal.ratio_tiers, JSON.stringify([4, 6, 8, 12]));
    assert.equal(signal.strength_model, "ratio_tiers");
    assert.equal(signal.eligibility_rule, "corroborated_or_high");
  } finally {
    db.close();
  }
});
