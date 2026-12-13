// The inbox queue surface: open unresolved filers are listed, a member can be searched, and a
// manual resolution promotes the actor and empties the queue. A member refresh is on demand.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { openDb } from "../src/db.js";
import { parseMemberData } from "../src/house.js";
import { ensureFilerActor } from "../src/identity.js";
import { replaceMembers } from "../src/repo.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const AT = "2026-12-10T22:00:00.000Z";
const MEMBER_DATA = readFileSync(new URL("./fixtures/house/MemberData.xml", import.meta.url), "utf8");
const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
let db, server, base, actorId;

async function call(path, { method = "GET", body } = {}) {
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

before(async () => {
  loadOrCreateKey(keyPath);
  db = openDb(":memory:", { mode: "live" });
  replaceMembers(db, parseMemberData(MEMBER_DATA), { at: AT });
  ({ actorId } = ensureFilerActor(db, {
    sourceId: "house-ptr", accession: "20040001", at: AT,
    filer: { last: "Pappas", first: "Chris", state_district: "NH01", name: "Chris Pappas" }
  }));
  server = createApp({ db, houseTransport: { async memberData() { return MEMBER_DATA; } } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  if (existsSync(keyPath)) unlinkSync(keyPath);
});

test("the filer queue lists the reason, the filer fields and the official candidates", async () => {
  const r = await call("/api/v1/filings/queue");
  assert.equal(r.status, 200);
  assert.equal(r.json.count, 1);
  const [item] = r.json.items;
  assert.equal(item.actor_id, actorId);
  assert.equal(item.accession, "20040001");
  assert.equal(item.reason, "unmatched");
  assert.equal(item.filer.last, "Pappas");
  assert.deepEqual(item.candidates, []);
});

test("the member search finds an exact official member for the picker", async () => {
  const r = await call("/api/v1/members?q=Hill");
  assert.equal(r.status, 200);
  assert.ok(r.json.items.some((member) => member.bioguide_id === "H001072"));
  assert.equal(r.json.items[0].chamber, "House");
});

test("a manual resolve promotes the actor and empties the open queue", async () => {
  const r = await call(`/api/v1/actors/${encodeURIComponent(actorId)}/resolve`, {
    method: "POST", body: { bioguide_id: "H001072" }
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.actor.id, "bioguide:H001072");
  assert.equal(r.json.actor.role, "Representative");
  assert.equal(r.json.queue_rows, 1);

  const queue = await call("/api/v1/filings/queue");
  assert.equal(queue.json.count, 0);
});

test("resolving an already-resolved actor is a typed conflict", async () => {
  const r = await call(`/api/v1/actors/${encodeURIComponent("bioguide:H001072")}/resolve`, {
    method: "POST", body: { bioguide_id: "H001072" }
  });
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, "actor_resolved");
});

test("a member refresh is on demand and replaces the list", async () => {
  const r = await call("/api/v1/members/refresh", { method: "POST" });
  assert.equal(r.status, 200);
  assert.ok(r.json.members >= 10);
  assert.equal(r.json.refreshed, true);
});
