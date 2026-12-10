import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import { finishIngestRun, startIngestRun } from "../src/repo.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
before(() => loadOrCreateKey(keyPath));
after(() => { if (existsSync(keyPath)) unlinkSync(keyPath); });

async function serve(db) {
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function status(base) {
  const res = await fetch(`${base}/api/v1/ingest/status`, { headers: { "X-API-Key": currentKey() } });
  return { status: res.status, json: await res.json() };
}

async function stop(server, db) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  db.close();
}

test("an empty ingest history answers nulls and zero counts", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const res = await status(base);
    assert.equal(res.status, 200);
    assert.equal(res.json.source, "live");
    assert.equal(res.json.last_run, null);
    assert.equal(res.json.last_success, null);
    assert.equal(res.json.last_bad_night, null);
    assert.equal(res.json.health, "never");
    assert.equal(res.json.running, false);
    assert.deepEqual(res.json.errors, []);
    assert.equal(res.json.counts.live_signals, 0);
    assert.equal(res.json.counts.filings.parsed, 0);
  } finally {
    await stop(server, db);
  }
});

test("the status payload reports the last run, the last success, counts and current errors", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const okId = startIngestRun(db, { at: "2026-12-09T22:00:00.000Z", trigger: "schedule" });
    finishIngestRun(db, okId, { at: "2026-12-09T22:05:00.000Z", status: "ok", issuersPolled: 3, fetched: 2, stored: 2 });

    const failedId = startIngestRun(db, { at: "2026-12-10T22:00:00.000Z", trigger: "schedule" });
    finishIngestRun(db, failedId, { at: "2026-12-10T22:01:00.000Z", status: "failed", issuersPolled: 3, error: "HTTP 500 for submissions" });

    const res = await status(base);
    assert.equal(res.json.last_run.id, failedId);
    assert.equal(res.json.last_run.status, "failed");
    assert.equal(res.json.last_success.id, okId);
    assert.equal(res.json.last_success.status, "ok");
    assert.equal(res.json.counts.runs.failed, 1);
    assert.equal(res.json.counts.runs.ok, 1);
    assert.equal(res.json.errors.length, 1);
    assert.equal(res.json.errors[0].error, "HTTP 500 for submissions");
  } finally {
    await stop(server, db);
  }
});

test("a long-running run is marked stale rather than running", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    startIngestRun(db, { at: new Date(Date.now() - 3 * 3_600_000).toISOString(), trigger: "schedule" });
    const res = await status(base);
    assert.equal(res.json.last_run.status, "running");
    assert.equal(res.json.running, false);
    assert.equal(res.json.stale_running, true);
    assert.equal(res.json.health, "stale");
  } finally {
    await stop(server, db);
  }
});

test("a partial run is a bad night, never the last success", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const okId = startIngestRun(db, { at: "2026-12-09T22:00:00.000Z", trigger: "schedule" });
    finishIngestRun(db, okId, { at: "2026-12-09T22:05:00.000Z", status: "ok", issuersPolled: 3 });

    // The ledger stage failing makes the whole night partial even though ingest itself completed.
    const partialId = startIngestRun(db, { at: "2026-12-10T22:00:00.000Z", trigger: "schedule" });
    finishIngestRun(db, partialId, {
      at: "2026-12-10T22:05:00.000Z", status: "partial", issuersPolled: 3,
      error: "issuer (ledger): Ledger day failed: unpriced exit"
    });

    const degraded = await status(base);
    assert.equal(degraded.json.last_run.id, partialId);
    assert.equal(degraded.json.last_success.id, okId);
    assert.equal(degraded.json.last_success.status, "ok");
    assert.equal(degraded.json.health, "partial");
    assert.equal(degraded.json.last_bad_night.id, partialId);
    assert.equal(degraded.json.last_bad_night.status, "partial");
    assert.match(degraded.json.last_bad_night.error, /Ledger day failed/);

    const recoveredId = startIngestRun(db, { at: "2026-12-11T22:00:00.000Z", trigger: "schedule" });
    finishIngestRun(db, recoveredId, { at: "2026-12-11T22:04:00.000Z", status: "ok", issuersPolled: 3 });

    const recovered = await status(base);
    assert.equal(recovered.json.health, "ok");
    assert.equal(recovered.json.last_success.id, recoveredId);
    assert.equal(recovered.json.last_bad_night.id, partialId, "the bad night stays visible after recovery");
    assert.equal(recovered.json.counts.runs.partial, 1);
  } finally {
    await stop(server, db);
  }
});

test("a failed run reports failed health and is kept as the bad night", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const failedId = startIngestRun(db, { at: "2026-12-10T22:00:00.000Z", trigger: "schedule" });
    finishIngestRun(db, failedId, { at: "2026-12-10T22:01:00.000Z", status: "failed", error: "HTTP 500" });
    const res = await status(base);
    assert.equal(res.json.health, "failed");
    assert.equal(res.json.last_success, null);
    assert.equal(res.json.last_bad_night.id, failedId);
  } finally {
    await stop(server, db);
  }
});

test("the last run carries its stage timings, so a slow or failed stage is visible", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const id = startIngestRun(db, { at: "2026-12-09T22:00:00.000Z", trigger: "schedule" });
    finishIngestRun(db, id, {
      at: "2026-12-09T22:05:00.000Z", status: "ok", issuersPolled: 1,
      stages: { discovery: { stage: "discovery", status: "ok" }, index: { stage: "index", status: "failed", elapsed_ms: 12 } }
    });

    const res = await status(base);
    assert.equal(res.json.last_run.stages.discovery.status, "ok");
    assert.equal(res.json.last_run.stages.index.status, "failed");
    assert.equal(res.json.last_run.stages.index.elapsed_ms, 12);
  } finally {
    await stop(server, db);
  }
});

test("the status endpoint is documented in the OpenAPI schema", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const res = await fetch(`${base}/openapi.json`);
    const spec = await res.json();
    assert.ok(spec.paths["/api/v1/ingest/status"]);
  } finally {
    await stop(server, db);
  }
});
