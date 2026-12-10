import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import { createApp } from "../src/server.js";
import { currentKey, loadOrCreateKey } from "../src/auth.js";

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

async function serve(db) {
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function call(base, path) {
  const res = await fetch(`${base}${path}`, { headers: { "X-API-Key": currentKey() } });
  return { status: res.status, json: JSON.parse(await res.text()) };
}

test("the calibration read exposes live role evidence, the run and the biases", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const at = "2026-12-10T22:00:00.000Z";
  db.prepare("INSERT INTO calibration_evidence(role, horizon_days, n, hits, updated_at) VALUES('ceo', 20, 10, 7, ?)").run(at);
  db.prepare(`INSERT INTO backfill_runs(started_at, finished_at, status, window_from, window_to, issuers_done, issuers_total, evaluated, pending)
    VALUES(?, ?, 'ok', '2025-12-10T00:00:00.000Z', ?, 4, 4, 12, 1)`).run(at, at, at);
  const { server, base } = await serve(db);
  try {
    const { status, json } = await call(base, "/api/v1/calibration");
    assert.equal(status, 200);
    assert.equal(json.demo, false);
    assert.equal(json.source, "live");
    assert.equal(json.as_of, null);
    assert.equal(json.methodology_version, "aix-2");
    assert.equal(json.backfill.run_id, 1);
    const ceo = json.items.find((item) => item.role === "ceo");
    assert.equal(ceo.n, 10);
    assert.equal(ceo.hits, 7);
    assert.equal(ceo.prior, 0.65);
    assert.equal(ceo.usable, true);
    assert.ok(json.operator_notes.some((note) => /survivorship/i.test(note)));
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("the calibration read works on the demo desk and reports every role empty", async () => {
  const db = openDb(":memory:");
  const { server, base } = await serve(db);
  try {
    const { status, json } = await call(base, "/api/v1/calibration");
    assert.equal(status, 200);
    assert.equal(json.demo, true);
    assert.equal(json.methodology_version, "aix-1");
    assert.deepEqual(json.items.map((item) => item.n), [0, 0, 0, 0, 0]);
    assert.equal(json.backfill, null);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
