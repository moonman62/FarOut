// Structural signals are dated by publication: never empty, never observed before it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { seed } from "../scripts/seed.js";

const NOW = new Date("2026-12-10T00:00:00Z");

test("every positioning signal carries a publication date and observes at or after it", () => {
  const db = openDb(":memory:");
  try {
    seed(db, { now: NOW });
    const rows = db.prepare("SELECT observed_at, publication_date FROM signals WHERE lens = 'positioning'").all();
    assert.ok(rows.length > 0);
    for (const row of rows) {
      assert.match(row.publication_date, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(Date.parse(row.observed_at) >= Date.parse(`${row.publication_date}T00:00:00Z`));
    }
  } finally {
    db.close();
  }
});
