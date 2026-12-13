import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { seed } from "../scripts/seed.js";
import { KINDS } from "../src/config.js";

const NOW = new Date("2026-12-10T00:00:00Z");

function fresh() {
  const db = openDb(":memory:");
  seed(db, { now: NOW });
  return db;
}

test("seed is deterministic", () => {
  const a = fresh();
  const b = fresh();
  const q = "SELECT external_id,title,strength,observed_at FROM signals ORDER BY external_id";
  assert.deepEqual(a.prepare(q).all(), b.prepare(q).all());
  a.close(); b.close();
});

test("seed produces the promised universe shape", () => {
  const db = fresh();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM issuers WHERE subject_class = 'issuer'").get().n, 26);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM issuers WHERE subject_class = 'contract'").get().n, 3);
  assert.ok(db.prepare("SELECT COUNT(*) n FROM signals").get().n >= 60);
  assert.ok(db.prepare("SELECT COUNT(*) n FROM actors").get().n >= 40);
  db.close();
});

test("every signal has a known issuer, kind-lens pairing and valid bounds", () => {
  const db = fresh();
  const rows = db.prepare("SELECT s.*, i.ticker FROM signals s LEFT JOIN issuers i ON i.ticker = s.ticker").all();
  for (const s of rows) {
    assert.ok(s.ticker, `missing issuer for ${s.external_id}`);
    assert.equal(KINDS[s.kind].lens, s.lens, s.external_id);
    assert.ok(s.strength >= 1 && s.strength <= 5);
    assert.ok(s.provenance_quality >= 0 && s.provenance_quality <= 1);
    assert.ok(s.crowding >= 0 && s.crowding <= 1);
    assert.ok(Date.parse(s.observed_at) >= Date.parse(s.informed_at), s.external_id);
    assert.match(s.source_url, /^https:\/\//);
  }
  db.close();
});

test("every lens and at least three corroborated clusters exist", () => {
  const db = fresh();
  for (const lens of ["insiders", "disclosures", "positioning"]) {
    assert.ok(db.prepare("SELECT COUNT(*) n FROM signals WHERE lens = ?").get(lens).n > 0, lens);
  }
  const clusters = db.prepare(`
    SELECT ticker, COUNT(DISTINCT actor_id) actors FROM signals
    WHERE actor_id IS NOT NULL AND direction = 'bullish'
    GROUP BY ticker HAVING actors >= 3`).all();
  assert.ok(clusters.length >= 3);
  db.close();
});

test("issuer prices are positive, history is present and 5-day price matches history", () => {
  const db = fresh();
  for (const i of db.prepare("SELECT * FROM issuers WHERE subject_class = 'issuer'").all()) {
    assert.ok(i.price > 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM price_points WHERE ticker = ?").get(i.ticker).n, 70);
    const five = db.prepare("SELECT close FROM price_points WHERE ticker = ? ORDER BY d DESC LIMIT 1 OFFSET 5").get(i.ticker).close;
    assert.equal(Math.round(five * 100) / 100, Math.round(i.price_5d_ago * 100) / 100, i.ticker);
  }
  db.close();
});

test("signals reference known actors and valid direction", () => {
  const db = fresh();
  for (const s of db.prepare("SELECT * FROM signals WHERE actor_id IS NOT NULL").all()) {
    assert.ok(db.prepare("SELECT 1 FROM actors WHERE id = ?").get(s.actor_id), s.external_id);
    assert.ok(["bullish", "bearish", "neutral"].includes(s.direction));
  }
  db.close();
});

test("reseed replaces rather than duplicates", () => {
  const db = fresh();
  const before = db.prepare("SELECT COUNT(*) n FROM signals").get().n;
  seed(db, { now: NOW });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, before);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notes").get().n, 2);
  db.close();
});
