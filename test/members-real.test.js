// The real Clerk list is messier than the hand fixture: repeated committee nodes, delegates,
// suffixes and nicknames. Refresh must survive all of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { parseMemberData } from "../src/house.js";
import { refreshMembers } from "../src/members.js";

const LIVE = readFileSync(new URL("./fixtures/house/MemberData-live.xml", import.meta.url), "utf8");
const AT = "2026-12-13T12:00:00.000Z";
const transport = (xml) => ({ async memberData() { return xml; } });

test("the real member list parses and refreshes without duplicate committee keys", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const count = await refreshMembers(db, transport(LIVE), AT);
    assert.ok(count > 400);
    const duplicates = db.prepare(`
      SELECT bioguide_id, comcode, COUNT(*) n FROM member_committees
      GROUP BY bioguide_id, comcode HAVING n > 1`).all();
    assert.deepEqual(duplicates, []);
  } finally {
    db.close();
  }
});

test("real suffixes and nicknames keep the printed surname", () => {
  const members = parseMemberData(LIVE);
  assert.ok(members.some((member) => member.lastName === "Fleischmann"));
  assert.ok(members.every((member) => member.lastName !== "Jr."));
});
