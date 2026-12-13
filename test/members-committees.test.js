// The official member list is the only committee source. A refresh replaces both the member rows
// and every committee assignment, including when a member's committee set changes between snapshots.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { parseMemberData } from "../src/house.js";
import { refreshMembers } from "../src/members.js";
import { allActorsWithEvidence, getActor, replaceMembers, upsertActor } from "../src/repo.js";
import { resolveActorToMember, ensureFilerActor } from "../src/identity.js";

const AT = "2026-12-10T22:00:00.000Z";
const MEMBER_DATA = readFileSync(new URL("./fixtures/house/MemberData.xml", import.meta.url), "utf8");

const transport = (xml) => ({ async memberData() { return xml; } });

const pelosi = (xml) => {
  const match = xml.match(/<member>(?:(?!<\/member>)[\s\S])*<bioguideID>P000197<\/bioguideID>(?:(?!<\/member>)[\s\S])*<\/member>/);
  return match[0];
};

test("the parser keeps committee codes, names and rank from the official list", () => {
  const members = parseMemberData(MEMBER_DATA);
  const pelosiRow = members.find((member) => member.bioguideId === "P000197");
  assert.deepEqual(pelosiRow.committees, [{ comcode: "AP00", rank: 3, name: "Appropriations" }]);
});

test("a refresh stores committees on the member and as normalized assignments", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    assert.equal(await refreshMembers(db, transport(MEMBER_DATA), AT), parseMemberData(MEMBER_DATA).length);
    const row = db.prepare("SELECT * FROM members WHERE bioguide_id = 'P000197'").get();
    assert.equal(row.committees, JSON.stringify([{ comcode: "AP00", rank: 3, name: "Appropriations" }]));
    const assignments = db.prepare("SELECT * FROM member_committees WHERE bioguide_id = 'P000197'").all();
    assert.deepEqual(assignments.map((a) => [a.comcode, a.rank]), [["AP00", 3]]);
    assert.equal(db.prepare("SELECT name FROM committees WHERE comcode = 'AP00'").get().name, "Appropriations");
  } finally {
    db.close();
  }
});

test("the scoring roster is unpaged and carries the live committee join", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    await refreshMembers(db, transport(MEMBER_DATA), AT);
    upsertActor(db, {
      id: "bioguide:H001072", name: "James French Hill", role: "Representative",
      org: "House", kind: "politician", bioguideId: "H001072"
    });
    const insert = db.prepare(`INSERT INTO actors(id, name, kind, role, alpha, hit_rate, sample_size, bio)
      VALUES(?,?,'insider','director',?,0.5,0,'')`);
    for (let index = 0; index < 150; index++) insert.run(`extra-${index}`, `Extra ${index}`, 0.99);

    const roster = allActorsWithEvidence(db);
    assert.equal(roster.length, 151, "every actor is present, not only the first hundred");
    const hill = roster.find((actor) => actor.id === "bioguide:H001072");
    assert.deepEqual(hill.committees, ["FS00"]);
  } finally {
    db.close();
  }
});

test("a refresh replaces a removed assignment instead of accumulating it", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    await refreshMembers(db, transport(MEMBER_DATA), AT);
    const changed = MEMBER_DATA.replace(
      /(<bioguideID>P000197<\/bioguideID>[\s\S]*?)<committee comcode="AP00" rank="3"\/>/,
      "$1<committee comcode=\"IF00\" rank=\"7\"/>"
    );
    assert.notEqual(changed, MEMBER_DATA);
    await refreshMembers(db, transport(changed), "2026-12-11T00:00:00.000Z");
    const codes = db.prepare("SELECT comcode FROM member_committees WHERE bioguide_id = 'P000197'").all().map((a) => a.comcode);
    assert.deepEqual(codes, ["IF00"]);
  } finally {
    db.close();
  }
});

test("a promoted actor carries the committee assignment and the correct chamber role", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    replaceMembers(db, parseMemberData(MEMBER_DATA), { at: AT });
    const { actorId } = ensureFilerActor(db, {
      sourceId: "house-ptr", accession: "20040001", at: AT,
      filer: { last: "Pelosi", first: "Nancy", state_district: "CA99", name: "Nancy Pelosi" }
    });
    resolveActorToMember(db, { actorId, bioguideId: "P000197", at: AT });
    const actor = getActor(db, "bioguide:P000197");
    assert.equal(actor.role, "Representative");
    assert.equal(actor.chamber, "House");
    assert.match(actor.committee, /AP00/);
  } finally {
    db.close();
  }
});

test("the refresh command is wired for on-demand use", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(pkg.scripts["members:refresh"], /scripts\/members-refresh\.js/);
});

test("a repeated committee node collapses to one assignment and merges its subcommittees", () => {
  const pelosiBlock = pelosi(MEMBER_DATA);
  const repeated = pelosiBlock.replace(
    '<committee-assignments><committee comcode="AP00" rank="3"/></committee-assignments>',
    `<committee-assignments>
      <committee comcode="AP00" rank="3"/><subcommittee subcomcode="AP01" />
      <committee comcode="AP00" rank="3"/><subcommittee subcomcode="AP02" />
    </committee-assignments>`
  );
  const [member] = parseMemberData(MEMBER_DATA.replace(pelosiBlock, repeated))
    .filter((row) => row.bioguideId === "P000197");
  assert.equal(member.committees.length, 1);
  assert.deepEqual(member.committees[0].subcommittees.map((s) => s.subcomcode), ["AP01", "AP02"]);
});

