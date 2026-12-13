// End-to-end smoke: boot an ephemeral app and assert the core surfaces answer.
import { randomBytes } from "node:crypto";
import { openDb } from "../src/db.js";
import { seed } from "./seed.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
loadOrCreateKey(keyPath);
const db = openDb(":memory:");
seed(db);
const app = createApp({ db });
await new Promise((r) => app.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${app.address().port}`;
const headers = { "X-API-Key": currentKey() };

try {
  const checks = [
    ["GET", "/api/v1/meta"],
    ["GET", "/api/v1/opportunities?min_aix=58"],
    ["GET", "/api/v1/issuers/VST/brief"],
    ["GET", "/api/v1/signals?lens=positioning"],
    ["GET", "/api/v1/filings"],
    ["GET", "/api/v1/filings/queue"],
    ["GET", "/api/v1/members"],
    ["GET", "/api/v1/ingest/status"],
    ["GET", "/api/v1/ledger"],
    ["GET", "/api/v1/ledger/books"],
    ["GET", "/api/v1/ledger/cohorts"],
    ["GET", "/api/v1/calibration"]
  ];
  for (const [method, path] of checks) {
    const res = await fetch(base + path, { method, headers });
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}`);
    console.log(`ok ${method} ${path} ${res.status}`);
  }
  const unauth = await fetch(`${base}/api/v1/meta`);
  if (unauth.status !== 401) throw new Error(`unauthenticated request returned ${unauth.status}, expected 401`);
  console.log("ok unauthenticated -> 401");
  console.log("smoke passed");
} catch (err) {
  console.error("smoke failed:", err.message);
  process.exitCode = 1;
} finally {
  await new Promise((r) => app.close(r));
  db.close();
}
