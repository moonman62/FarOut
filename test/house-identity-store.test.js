// Identity at the store seam: the PDF's printed filer is re-resolved against the official member
// list, so a stale or wrong discovery string never decides an actor. An unresolved actor keeps its
// rows visible with an inbox queue row, and a manual resolution moves them onto the member actor.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { parseMemberData } from "../src/house.js";
import { intakeCandidate } from "../src/intake.js";
import { resolveActorToMember } from "../src/identity.js";
import { getActor, replaceMembers } from "../src/repo.js";
import { getSource } from "../src/sources/index.js";

const SOURCE = "house-ptr";
const AT = "2026-12-10T22:00:00.000Z";
const MEMBER_DATA = readFileSync(new URL("./fixtures/house/MemberData.xml", import.meta.url), "utf8");
const NORMAL = readFileSync(new URL("./fixtures/house/ptr-normal.pdf", import.meta.url));

function liveDb() {
  return openDb(":memory:", { mode: "live" });
}

function withMembers(db, drop = []) {
  const members = parseMemberData(MEMBER_DATA).filter((member) => !drop.includes(member.bioguideId));
  replaceMembers(db, members, { at: AT });
  return db;
}

const transport = () => ({
  async fetchDocument(year, docId) {
    return { bytes: NORMAL, name: `${docId}.pdf`, url: `https://example.test/${year}/${docId}.pdf` };
  }
});

function candidate(over = {}) {
  return {
    source_id: SOURCE,
    external_id: "20035807",
    subject: "2026-2",
    doc_id: "20035807",
    year: "2026",
    form: "P",
    accepted_at: "2026-12-10T00:00:00.000Z",
    filing_date: "2026-12-10",
    state_dst: "AR02",
    filer: { last: "Hill", first: "James French", state: "AR", district: "02" },
    member: { bioguide_id: "H001072", name: "James French Hill", state: "AR", district: "02" },
    ...over
  };
}

const ingest = (db, item, over = {}) => intakeCandidate({
  db, source: getSource(SOURCE), transport: transport(), at: AT, rawDir: null, ...over
}, item);

test("a stored PTR re-resolves the printed filer, ignoring a wrong discovery member", async () => {
  const db = withMembers(liveDb());
  try {
    const result = await ingest(db, candidate({ member: { bioguide_id: "BOGUS", name: "Wrong Person" }, state_dst: "ZZ99" }));
    assert.equal(result.outcome, "parsed");
    const signal = db.prepare("SELECT * FROM signals").get();
    assert.equal(signal.actor_id, "bioguide:H001072");

    const actor = getActor(db, "bioguide:H001072");
    assert.equal(actor.status, "resolved");
    assert.equal(actor.role, "Representative");
    assert.equal(actor.chamber, "House");
    assert.equal(actor.state, "AR");
    assert.equal(actor.district, "02");
    assert.equal(actor.bioguide_id, "H001072");
    assert.match(actor.committee, /FS00/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM identity_queue").get().n, 0);
  } finally {
    db.close();
  }
});

test("a discovery row with no member still resolves once the PDF is parsed", async () => {
  const db = withMembers(liveDb());
  try {
    const result = await ingest(db, candidate({ member: null }));
    assert.equal(result.outcome, "parsed");
    assert.equal(db.prepare("SELECT actor_id FROM signals").get().actor_id, "bioguide:H001072");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM identity_queue").get().n, 0);
  } finally {
    db.close();
  }
});

test("an unmatched filer stores visible rows on an unresolved actor and a queue row", async () => {
  const db = withMembers(liveDb(), ["H001072"]);
  try {
    const result = await ingest(db, candidate());
    assert.equal(result.outcome, "parsed");
    const signal = db.prepare("SELECT * FROM signals").get();
    assert.match(signal.actor_id, /^unresolved:/);
    assert.equal(signal.committee_fit, 0, "an unresolved filer is never a fit");

    const actor = getActor(db, signal.actor_id);
    assert.equal(actor.status, "unresolved");
    assert.equal(actor.role, "Unresolved");
    assert.equal(actor.chamber, null);

    const queued = db.prepare("SELECT * FROM identity_queue").get();
    assert.equal(queued.accession, "20035807");
    assert.equal(queued.actor_id, signal.actor_id);
    assert.equal(queued.reason, "unmatched");
    assert.match(queued.note, /Hill/);
    assert.equal(db.prepare("SELECT state FROM filings_inbox").get().state, "parsed");
  } finally {
    db.close();
  }
});

test("an ambiguous filer queues both official candidates and stays unresolved", async () => {
  const db = liveDb();
  try {
    const members = parseMemberData(MEMBER_DATA);
    members.push({ ...members.find((member) => member.bioguideId === "H001072"), bioguideId: "H999999" });
    replaceMembers(db, members, { at: AT });

    const result = await ingest(db, candidate());
    assert.equal(result.outcome, "parsed");
    const signal = db.prepare("SELECT * FROM signals").get();
    assert.match(signal.actor_id, /^unresolved:/);
    const queued = db.prepare("SELECT * FROM identity_queue").get();
    assert.equal(queued.reason, "ambiguous");
    assert.deepEqual(JSON.parse(queued.candidates_json).map((member) => member.bioguide_id).sort(), ["H001072", "H999999"]);
  } finally {
    db.close();
  }
});

test("a manual resolution re-points stored rows and promotes the queued actor", async () => {
  const db = withMembers(liveDb());
  try {
    // The official row has moved district; the PDF still prints the old one, so it is unmatched.
    db.prepare("UPDATE members SET state_district = 'AR99' WHERE bioguide_id = 'H001072'").run();
    const result = await ingest(db, candidate());
    assert.equal(result.outcome, "parsed");
    const unresolved = db.prepare("SELECT actor_id FROM signals").get().actor_id;

    resolveActorToMember(db, { actorId: unresolved, bioguideId: "H001072", at: AT });
    assert.equal(db.prepare("SELECT actor_id FROM signals").get().actor_id, "bioguide:H001072");
    assert.equal(db.prepare("SELECT state FROM identity_queue").get().state, "resolved");
    assert.equal(getActor(db, "bioguide:H001072").role, "Representative");

    // A rerun of the same still-mismatched document keeps the member actor through the alias.
    const rerun = await ingest(db, candidate(), { refetchKnown: true });
    assert.equal(rerun.outcome, "parsed");
    assert.equal(db.prepare("SELECT actor_id FROM signals").get().actor_id, "bioguide:H001072");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM actors WHERE status = 'unresolved'").get().n, 0);
  } finally {
    db.close();
  }
});

