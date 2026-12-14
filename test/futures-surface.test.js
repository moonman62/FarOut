// The contract dossier payload: the facts a contract page needs, and no equity fields it cannot fill.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { seed } from "../scripts/seed.js";
import { buildDossier } from "../src/dossier.js";

const NOW = new Date("2026-12-10T12:00:00Z");

function dossier(ticker) {
  const db = openDb(":memory:");
  try {
    seed(db, { now: NOW });
    return buildDossier(db, ticker, NOW);
  } finally {
    db.close();
  }
}

const silver = "SIF27";

test("a contract dossier carries its delivery facts and both series", () => {
  const payload = dossier(silver);
  assert.equal(payload.subject_class, "contract");
  assert.ok(payload.contract, "the contract block exists");
  assert.equal(payload.contract.root, "SI");
  assert.match(payload.contract.first_notice_day, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(payload.contract.cover_state, "reported", "the fixture carries paper interest");
  assert.equal(payload.contract.cover_days, 19.5);
  assert.equal(payload.contract.series.length, 11, "the seeded eleven-session drain");
  assert.equal(payload.contract.notices.length, 5);
  assert.ok(payload.contract.notices.length >= 1);
  assert.ok(payload.contract.series[0].d < payload.contract.series.at(-1).d, "series run oldest first");
  assert.equal(payload.lens_counts.futures, payload.signals.length);
});

test("the seeded squeeze shows on the contract page across the physical and cohort kinds", () => {
  const payload = dossier(silver);
  const kinds = payload.signals.map((signal) => signal.kind).sort();
  assert.deepEqual(kinds, ["dealer_net_short_extreme", "notice_queue_build", "notice_unstopped", "registered_cover_low"]);
  assert.ok(payload.signals.every((signal) => signal.lens === "futures"));
});

test("a flat contract keeps a dossier with a series and no signals", () => {
  const payload = dossier("GCF27");
  assert.equal(payload.contract.series.length, 21);
  assert.equal(payload.contract.notices.length, 0);
  assert.equal(payload.signals.length, 0);
});

test("an issuer dossier has no contract block and keeps its equity fields", () => {
  const payload = dossier("NVDA");
  assert.equal(payload.subject_class, "issuer");
  assert.equal(payload.contract, null);
  assert.ok(payload.cik.length > 0);
});
