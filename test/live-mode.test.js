import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { modeFromEnv, dbPathFor } from "../src/config.js";
import { openDb } from "../src/db.js";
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

async function call(base, path, { method = "GET", body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "X-API-Key": currentKey(), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json };
}

async function stop(server, db) {
  await new Promise((resolve) => server.close(resolve));
  db.close();
}

test("source mode defaults to demo, accepts live explicitly, and rejects typos", () => {
  assert.equal(modeFromEnv(undefined), "demo");
  assert.equal(modeFromEnv(""), "demo");
  assert.equal(modeFromEnv("demo"), "demo");
  assert.equal(modeFromEnv("live"), "live");
  assert.equal(modeFromEnv(" LIVE "), "live");
  assert.throws(() => modeFromEnv("production"), /FAROUT_MODE/);
});

test("each mode has its own database and an explicit path wins", () => {
  assert.match(dbPathFor("demo", ""), /farout\.db$/);
  assert.match(dbPathFor("live", ""), /live\.db$/);
  assert.notEqual(dbPathFor("demo", ""), dbPathFor("live", ""));
  assert.equal(dbPathFor("live", "/tmp/custom.db"), "/tmp/custom.db");
});

test("a fresh live database reports live metadata through the API", async () => {
  const db = openDb(":memory:", { mode: "live" });
  const { server, base } = await serve(db);
  try {
    const boot = await call(base, "/api/bootstrap");
    assert.equal(boot.status, 200);
    assert.equal(boot.json.demo, false);
    assert.equal(boot.json.source, "live");
    assert.equal(boot.json.as_of, null);

    const meta = await call(base, "/api/v1/meta");
    assert.equal(meta.status, 200);
    assert.equal(meta.json.demo, false);
    assert.equal(meta.json.source, "live");
    assert.equal(meta.json.as_of, null);
    assert.equal(meta.json.methodology_version, "aix-2");
  } finally {
    await stop(server, db);
  }
});
