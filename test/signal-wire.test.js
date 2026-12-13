// The congressional wire groups by acceptance day and keeps a trade with its late-disclosure
// sibling: both are the same accession, so they are one event on the tape, not two rows apart.
// A day is the New York acceptance day, so an evening ET filing does not roll into tomorrow.

import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptanceGroups, fmt } from "../public/ui.js";

const row = (over = {}) => ({
  id: over.id ?? 1,
  observed_at: "2026-12-10T17:00:00.000Z",
  accession: "20040001",
  source_kind: "house_stock_act",
  kind: "committee_adjacent_buy",
  ...over
});

test("a trade and its late sibling group under one accession, trade first", () => {
  const trade = row({ id: 1, kind: "committee_adjacent_buy" });
  const late = row({ id: 2, kind: "late_disclosure", source_kind: "house_stock_act" });
  const [day] = acceptanceGroups([late, trade]);

  assert.equal(day.day, "2026-12-10");
  assert.equal(day.groups.length, 1);
  assert.equal(day.groups[0].accession, "20040001");
  assert.deepEqual(day.groups[0].signals.map((s) => s.kind), ["committee_adjacent_buy", "late_disclosure"]);
});

test("rows without an accession stay separate and days keep their order", () => {
  const first = row({ id: 1, accession: null, observed_at: "2026-12-10T17:00:00.000Z" });
  const second = row({ id: 2, accession: null, observed_at: "2026-12-09T17:00:00.000Z", kind: "committee_adjacent_sell" });
  const groups = acceptanceGroups([second, first]);

  assert.deepEqual(groups.map((day) => day.day), ["2026-12-09", "2026-12-10"]);
  assert.ok(groups.every((day) => day.groups.every((group) => group.signals.length === 1)));
});

test("an evening New York acceptance groups under its own ET day, not the next UTC day", () => {
  const evening = row({ id: 1, observed_at: "2026-12-11T02:30:00.000Z" });
  const earlier = row({ id: 2, accession: "20040002", observed_at: "2026-12-10T15:00:00.000Z" });
  const [day] = acceptanceGroups([earlier, evening]);
  assert.equal(day.day, "2026-12-10");
  assert.equal(day.groups.length, 2, "different accessions stay separate within the ET day");
});

test("a date-only demo observation groups under that day, not the previous ET evening", () => {
  const demo = row({ id: 1, accession: null, observed_at: "2026-12-02" });
  const [day] = acceptanceGroups([demo]);
  assert.equal(day.day, "2026-12-02");
});

test("amount bands read as printed assertions, open ends included", () => {
  assert.equal(fmt.amountBand(50_001, 100_000), "$50k–$100k");
  assert.equal(fmt.amountBand(1_000, 15_000), "$1k–$15k");
  assert.equal(fmt.amountBand(2_000_000, null), "$2M+");
  assert.equal(fmt.amountBand(null, null), "amount not printed");
});
