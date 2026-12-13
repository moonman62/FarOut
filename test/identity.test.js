// Member identity: a filer resolves only on an exact official-list match. An unmatched or ambiguous
// filer becomes an unresolved actor with an inbox queue row, stays out of AIX, and a manual
// resolution promotes the actor and moves every queued row onto it. Discovery strings are evidence,
// never identity: the store always re-resolves against the stored member list.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { parseMemberData } from "../src/house.js";
import {
  ensureFilerActor, identityQueue, matchMember, resolveActorToMember
} from "../src/identity.js";
import { getActor, replaceMembers } from "../src/repo.js";
import { scoreSignal } from "../src/scoring.js";
import "../src/sources/index.js";

const AT = "2026-12-10T22:00:00.000Z";
const NOW = new Date(AT);
const SOURCE = "house-ptr";
const MEMBER_DATA = readFileSync(new URL("./fixtures/house/MemberData.xml", import.meta.url), "utf8");

const HILL = { last: "Hill", first: "James French", state_district: "AR02", name: "James French Hill" };
const PELOSI = { last: "Pelosi", first: "Nancy", state_district: "CA11", name: "Nancy Pelosi" };

function liveDb(drop = []) {
  const db = openDb(":memory:", { mode: "live" });
  replaceMembers(db, parseMemberData(MEMBER_DATA).filter((member) => !drop.includes(member.bioguideId)), { at: AT });
  return db;
}

const queue = (db) => db.prepare("SELECT * FROM identity_queue ORDER BY id").all();

test("an exact last, first token, state and district resolves the bioguide identity", () => {
  const db = liveDb();
  try {
    const match = matchMember(db, HILL);
    assert.equal(match.status, "resolved");
    assert.equal(match.member.bioguide_id, "H001072");
    assert.equal(match.member.chamber, "House");
  } finally {
    db.close();
  }
});

test("a matching first-name token survives a nickname in the official list", () => {
  const db = liveDb();
  try {
    const match = matchMember(db, { last: "Fleischmann", first: "Charles J.", state_district: "TN03" });
    assert.equal(match.status, "resolved");
    assert.equal(match.member.bioguide_id, "F000459");
  } finally {
    db.close();
  }
});

test("a wrong district or an unknown surname is unmatched, never a fuzzy guess", () => {
  const db = liveDb();
  try {
    assert.equal(matchMember(db, { ...HILL, state_district: "AR01" }).status, "unmatched");
    assert.equal(matchMember(db, { ...HILL, last: "Hillman" }).status, "unmatched");
    assert.equal(matchMember(db, { ...HILL, first: "Jim" }).status, "unmatched");
    assert.equal(matchMember(db, { ...HILL, state_district: null }).status, "unmatched");
  } finally {
    db.close();
  }
});

test("two official members on the same key are ambiguous and expose both candidates", () => {
  const db = liveDb();
  try {
    const members = parseMemberData(MEMBER_DATA);
    members.push({ ...members.find((member) => member.bioguideId === "H001072"), bioguideId: "H999999", name: "James French Hill" });
    replaceMembers(db, members, { at: AT });
    const match = matchMember(db, HILL);
    assert.equal(match.status, "ambiguous");
    assert.deepEqual(match.matches.map((member) => member.bioguide_id).sort(), ["H001072", "H999999"]);
  } finally {
    db.close();
  }
});

test("an unmatched filer gets an unresolved actor and an inbox queue row", () => {
  const db = liveDb();
  try {
    const result = ensureFilerActor(db, {
      sourceId: SOURCE, accession: "20040001", at: AT,
      filer: { last: "Pappas", first: "Chris", state_district: "NH01", name: "Chris Pappas" }
    });
    assert.equal(result.status, "unmatched");
    assert.match(result.actorId, /^unresolved:/);

    const actor = getActor(db, result.actorId);
    assert.equal(actor.status, "unresolved");
    assert.equal(actor.role, "Unresolved");
    assert.equal(actor.kind, "politician");
    assert.equal(actor.chamber, null);

    const [row] = queue(db);
    assert.equal(row.actor_id, result.actorId);
    assert.equal(row.accession, "20040001");
    assert.equal(row.source_id, SOURCE);
    assert.equal(row.state, "open");
    assert.match(row.reason, /unmatched/);
    assert.match(row.note, /Pappas/);
  } finally {
    db.close();
  }
});

test("an ambiguous filer queues both candidates and still resolves to one actor", () => {
  const db = liveDb();
  try {
    const members = parseMemberData(MEMBER_DATA);
    members.push({ ...members.find((member) => member.bioguideId === "H001072"), bioguideId: "H999999" });
    replaceMembers(db, members, { at: AT });

    const result = ensureFilerActor(db, { sourceId: SOURCE, accession: "20040002", at: AT, filer: HILL });
    assert.equal(result.status, "ambiguous");
    const [row] = queue(db);
    assert.equal(row.reason, "ambiguous");
    assert.match(row.note, /2 members/);
    assert.deepEqual(JSON.parse(row.candidates_json).map((member) => member.bioguide_id).sort(), ["H001072", "H999999"]);
  } finally {
    db.close();
  }
});

test("the same unmatched filer reuses one unresolved actor across documents", () => {
  const db = liveDb();
  try {
    const filer = { last: "Pappas", first: "Chris", state_district: "NH01", name: "Chris Pappas" };
    const first = ensureFilerActor(db, { sourceId: SOURCE, accession: "20040001", at: AT, filer });
    const second = ensureFilerActor(db, { sourceId: SOURCE, accession: "20040003", at: AT, filer });
    assert.equal(first.actorId, second.actorId);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM actors WHERE status = 'unresolved'").get().n, 1);
    assert.equal(queue(db).length, 2);
  } finally {
    db.close();
  }
});

test("an unresolved actor's signal is out of AIX even when it is committee-fit", () => {
  const db = liveDb();
  try {
    const { actorId } = ensureFilerActor(db, {
      sourceId: SOURCE, accession: "20040001", at: AT,
      filer: { last: "Pappas", first: "Chris", state_district: "NH01", name: "Chris Pappas" }
    });
    const actor = getActor(db, actorId);
    const signal = {
      id: 1, direction: "bullish", kind: "committee_adjacent_buy", observed_at: AT,
      informed_at: "2026-12-01", source: "live", price_usd: 10, value_usd: 20_000,
      eligibility_rule: "committee_fit", committee_fit: 1, provenance_quality: 0.75, source_id: SOURCE
    };
    const score = scoreSignal(signal, actor, NOW, 10, { version: "aix-3", peers: [signal] });
    assert.equal(score.inIndex, false);
    assert.equal(score.weight, 0);
    assert.ok(score.reasons.some((reason) => /unresolved/i.test(reason)));
  } finally {
    db.close();
  }
});

test("a manual resolve promotes the actor and re-evaluates every queued row", () => {
  const db = liveDb();
  try {
    const { actorId } = ensureFilerActor(db, {
      sourceId: SOURCE, accession: "20040001", at: AT,
      filer: { ...HILL, state_district: "AR99" }
    });
    // A stored row already points at the unresolved actor.
    db.prepare(`INSERT INTO issuers(ticker, name, sector, industry, cik, market_cap, float_shares,
      avg_volume, price, price_5d_ago, description) VALUES('JBGS','JBG SMITH','Unknown','Unknown','x',0,0,0,0,0,'')`).run();
    db.prepare(`INSERT INTO signals(external_id, ticker, actor_id, lens, kind, direction, title, detail,
      strength, informed_at, observed_at, source_kind, source_ref, source_url, source_id, excerpt,
      provenance_quality, crowding, price_at_disclosure, eligibility_rule)
      VALUES('20040001|0','JBGS',?,'insiders','committee_adjacent_buy','bullish','t','d',2,
      '2026-12-01','2026-12-10T00:00:00Z','house_stock_act','PTR 20040001','https://example.test/x',?,'x',
      0.75,0.1,0,'committee_fit')`).run(actorId, SOURCE);

    const result = resolveActorToMember(db, { actorId, bioguideId: "H001072", at: AT });
    assert.equal(result.actorId, "bioguide:H001072");
    assert.equal(result.signals_reassigned, 1);
    assert.equal(result.queue_rows, 1);

    const actor = getActor(db, "bioguide:H001072");
    assert.equal(actor.status, "resolved");
    assert.equal(actor.role, "Representative");
    assert.equal(actor.chamber, "House");
    assert.equal(actor.state, "AR");
    assert.equal(actor.district, "02");
    assert.equal(actor.bioguide_id, "H001072");
    assert.match(actor.committee, /FS00/);

    assert.equal(db.prepare("SELECT actor_id FROM signals").get().actor_id, "bioguide:H001072");
    assert.equal(db.prepare("SELECT status FROM actors WHERE id = ?").get(actorId), undefined);
    const [row] = queue(db);
    assert.equal(row.state, "resolved");
    assert.equal(row.resolved_bioguide_id, "H001072");
    assert.equal(row.resolved_at, AT);
    assert.equal(identityQueue(db).length, 0, "the open queue is empty");

    // Later index evidence for the same printed filer resolves through the alias, not a new placeholder.
    const again = ensureFilerActor(db, { sourceId: SOURCE, accession: "20040002", at: AT, filer: { ...HILL, state_district: "AR99" } });
    assert.equal(again.status, "resolved");
    assert.equal(again.actorId, "bioguide:H001072");
    assert.equal(identityQueue(db).length, 0);
  } finally {
    db.close();
  }
});

test("resolving to an existing member actor merges rather than duplicating", () => {
  const db = liveDb();
  try {
    const { actorId } = ensureFilerActor(db, {
      sourceId: SOURCE, accession: "20040001", at: AT,
      filer: { ...HILL, state_district: "AR99" }
    });
    db.prepare(`INSERT INTO actors(id, name, kind, role, alpha, hit_rate, sample_size, bio)
      VALUES('bioguide:H001072','James French Hill','politician','Representative',0.5,0.5,0,'')`).run();
    const result = resolveActorToMember(db, { actorId, bioguideId: "H001072", at: AT });
    assert.equal(result.actorId, "bioguide:H001072");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM actors WHERE bioguide_id = 'H001072'").get().n, 1);
  } finally {
    db.close();
  }
});

test("resolving an unknown actor or an unknown bioguide id fails typed", () => {
  const db = liveDb();
  try {
    assert.throws(() => resolveActorToMember(db, { actorId: "unresolved:nope", bioguideId: "H001072", at: AT }), /actor/i);
    const { actorId } = ensureFilerActor(db, {
      sourceId: SOURCE, accession: "20040001", at: AT,
      filer: { last: "Pappas", first: "Chris", state_district: "NH01", name: "Chris Pappas" }
    });
    assert.throws(() => resolveActorToMember(db, { actorId, bioguideId: "Z999999", at: AT }), /member/i);
  } finally {
    db.close();
  }
});
