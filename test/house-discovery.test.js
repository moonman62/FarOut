// House index discovery: one daily request for the year's disclosure index, candidates only for `P`
// originals by current members past the source cursor. The member list is the official
// MemberData.xml, kept as minimal rows; identity resolution is a later ticket. A bad index fails
// closed, so a failed night never advances the cursor past a filing nobody fetched.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { openDb } from "../src/db.js";
import { runDaily } from "../src/run-daily.js";
import { advanceSourceCursor, sourceCursor } from "../src/repo.js";
import { retryFiling } from "../src/retry.js";
import { getSource, listSources } from "../src/sources/index.js";
import { isEligible, eligibilityRuleNames } from "../src/sources/contract.js";

const OPEN = new Date("2026-12-10T22:00:00Z"); // Thursday, 17:00 in New York
const AT = OPEN.toISOString();
const YEAR = "2026";
const SOURCE = "house-ptr";
const MEMBER_DATA = readFileSync(new URL("./fixtures/house/MemberData.xml", import.meta.url), "utf8");

/* --------------------------------------------------------------- fixtures */

/** A minimal ZIP writer, so the discovery test drives the real archive reader. */
function zipOf(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const data = Buffer.from(text, "utf8");
    const deflated = deflateRawSync(data);
    const checksum = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt16LE(8, 10);
    record.writeUInt32LE(checksum, 16);
    record.writeUInt32LE(deflated.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(nameBytes.length, 28);
    record.writeUInt32LE(offset, 42);

    parts.push(local, nameBytes, deflated);
    central.push(record, nameBytes);
    offset += local.length + nameBytes.length + deflated.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

const row = ({ last, first, type = "P", stateDst, date = "12/10/2026", docId, year = YEAR }) => `
  <Member>
    <Prefix>Hon.</Prefix>
    <Last>${last}</Last>
    <First>${first}</First>
    <Suffix />
    <FilingType>${type}</FilingType>
    <StateDst>${stateDst}</StateDst>
    <Year>${year}</Year>
    <FilingDate>${date}</FilingDate>
    <DocID>${docId}</DocID>
  </Member>`;

const indexXml = (rows) => `<?xml version="1.0" encoding="utf-8"?>
<FinancialDisclosure>${rows.join("")}
</FinancialDisclosure>`;

const indexZip = (rows) => zipOf([[`${YEAR}FD.xml`, indexXml(rows)], [`${YEAR}FD.txt`, "tab separated"]]);

function fakeHouse({ zip = null, memberData = MEMBER_DATA, failIndex = null } = {}) {
  const calls = { index: 0, memberData: 0, documents: [] };
  return {
    calls,
    async indexZip(year) {
      calls.index += 1;
      calls.indexYear = year;
      if (failIndex) throw failIndex;
      return zip;
    },
    async memberData() {
      calls.memberData += 1;
      return memberData;
    },
    async fetchDocument(year, docId) {
      calls.documents.push({ year, docId });
      return { bytes: Buffer.from(`%PDF-1.4 ${docId}`), name: `${docId}.pdf`, url: null };
    }
  };
}

function liveDb() {
  const db = openDb(":memory:", { mode: "live" });
  db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
    VALUES('0000278166','CVCO','CVCO Inc','Nasdaq','committed',?,?)`).run(AT, AT);
  return db;
}

const cursorAt = (db, docId, subject = `${YEAR}-${docId[0]}`) => advanceSourceCursor(db, SOURCE, subject, {
  externalId: docId, accepted_at: "2026-12-09T00:00:00.000Z", at: AT
});

const context = (db, transport, over = {}) => ({
  db,
  transport,
  members: [],
  cursorFor: (subject) => sourceCursor(db, SOURCE, subject),
  now: OPEN,
  mode: "nightly",
  ...over
});

const docIds = (plan) => plan.subjects.flatMap((subject) => subject.groups.flatMap((group) => group.candidates))
  .map((candidate) => candidate.external_id);

test("discovery reads and parses the index through one shared helper", () => {
  const source = readFileSync(new URL("../src/sources/house-ptr.js", import.meta.url), "utf8");
  assert.equal(source.match(/readZipEntry\(/g).length, 1, "one archive read");
  assert.equal(source.match(/parseHouseIndex\(/g).length, 1, "one index parse");
});

/* ------------------------------------------------------------ registration */

test("house-ptr is registered with an honest descriptor and the committee-fit rule", () => {
  const source = getSource(SOURCE);
  assert.ok(source, "the source is registered at import");
  assert.ok(listSources().some((candidate) => candidate.descriptor.id === SOURCE));

  const descriptor = source.descriptor;
  assert.equal(descriptor.lens, "insiders");
  assert.equal(descriptor.lag_kind, "disclosure");
  assert.equal(descriptor.cadence, "daily");
  assert.equal(descriptor.eligibility_rule, "committee_fit");
  assert.ok(descriptor.provenance_floor > 0 && descriptor.provenance_floor < 1, "a filing is not filing-exact");
  assert.ok(descriptor.reliability_discount > 0, "a self-reported range is discounted");
  assert.ok(descriptor.kinds.length > 0);
  assert.equal(source.document.kind, "pdf");

  assert.ok(eligibilityRuleNames().includes("committee_fit"));
  assert.equal(isEligible("committee_fit", { committee_fit: 1 }), true);
  assert.equal(isEligible("committee_fit", { committee_fit: 0 }), false);
  assert.equal(isEligible("committee_fit", {}), false);
});

/* -------------------------------------------------------------- discovery */

test("one index request yields only P rows for current members past the cursor", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    zip: indexZip([
      row({ last: "Pelosi", first: "Nancy", stateDst: "CA11", docId: "20033725" }), // at the cursor
      row({ last: "Allen", first: "Richard W.", stateDst: "GA12", docId: "20034473" }),
      row({ last: "Cole", first: "Tom", stateDst: "OK04", docId: "9116249" }), // a scan is still a P
      row({ last: "Pelosi", first: "Nancy", type: "A", stateDst: "CA11", docId: "10079846" }),
      row({ last: "Allen", first: "Mary Theresa", stateDst: "IN08", docId: "9115800", type: "C" }),
      row({ last: "Pappas", first: "Chris", stateDst: "NH01", docId: "20034740" }), // not a member
      row({ last: "Pelosi", first: "Nancy", stateDst: "CA11", docId: "20036867" })
    ])
  });
  try {
    cursorAt(db, "20033725");
    const plan = await getSource(SOURCE).discover(context(db, transport));
    assert.deepEqual(docIds(plan), ["20034473", "20036867", "9116249"], "P, past the cursor, DocID order; a non-member is filtered");
    assert.equal(transport.calls.index, 1, "one index request per run");
    assert.equal(transport.calls.indexYear, YEAR);
    assert.deepEqual(transport.calls.documents, [], "discovery fetches no PDF");
    assert.deepEqual(plan.subjects.map((subject) => subject.subject), ["2026-2", "2026-9"], "one cursor per DocID class");
    assert.equal(plan.polled, 2);
  } finally {
    db.close();
  }
});

test("a candidate carries the DocID-encoded external identity and the filer", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    zip: indexZip([row({ last: "Pelosi", first: "Nancy", stateDst: "CA11", date: "12/10/2026", docId: "20036867" })])
  });
  try {
    const plan = await getSource(SOURCE).discover(context(db, transport));
    const [candidate] = plan.subjects[0].groups[0].candidates;
    assert.equal(candidate.source_id, SOURCE);
    assert.equal(candidate.external_id, "20036867");
    assert.equal(candidate.subject, "2026-2");
    assert.equal(candidate.doc_id, "20036867");
    assert.deepEqual(candidate.filer, { last: "Pelosi", first: "Nancy", state: "CA", district: "11" });
    assert.equal(candidate.filing_date, "2026-12-10");
    assert.equal(candidate.accepted_at, "2026-12-10T00:00:00.000Z");
    assert.ok(!("acceptedAt" in candidate), "candidate keys are snake_case");
    assert.equal(candidate.form, "P");
    assert.equal(getSource(SOURCE).candidateKey(candidate, 3), "20036867|3", "row keys start at the DocID");
  } finally {
    db.close();
  }
});

test("a filer with no member surname is queued but not fetched", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    zip: indexZip([row({ last: "Pappas", first: "Chris", stateDst: "NH01", docId: "20034740" })])
  });
  try {
    const plan = await getSource(SOURCE).discover(context(db, transport));
    assert.deepEqual(docIds(plan), [], "the non-member is not a candidate");
    assert.equal(plan.subjects.length, 0);

    const actor = db.prepare("SELECT * FROM actors WHERE status = 'unresolved'").get();
    assert.ok(actor, "an unresolved actor exists");
    assert.match(actor.id, /^unresolved:/);
    const queued = db.prepare("SELECT * FROM identity_queue").get();
    assert.equal(queued.accession, "20034740");
    assert.equal(queued.actor_id, actor.id);
    assert.equal(queued.reason, "unmatched");
  } finally {
    db.close();
  }
});

test("a member surname with a mismatched district stays a candidate and is queued", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    zip: indexZip([row({ last: "Pelosi", first: "Nancy", stateDst: "CA12", docId: "20034741" })])
  });
  try {
    const plan = await getSource(SOURCE).discover(context(db, transport));
    assert.deepEqual(docIds(plan), ["20034741"], "the surname plausibly matches a member");
    const [candidate] = plan.subjects[0].groups[0].candidates;
    assert.equal(candidate.member, null, "the district mismatch still needs review");
    const queued = db.prepare("SELECT * FROM identity_queue").get();
    assert.equal(queued.accession, "20034741");
    assert.equal(queued.reason, "unmatched");
  } finally {
    db.close();
  }
});

test("the same index rerun does not duplicate an unresolved queue row", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    zip: indexZip([row({ last: "Pappas", first: "Chris", stateDst: "NH01", docId: "20034740" })])
  });
  try {
    await getSource(SOURCE).discover(context(db, transport));
    await getSource(SOURCE).discover(context(db, transport));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM identity_queue").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM actors WHERE status = 'unresolved'").get().n, 1);
  } finally {
    db.close();
  }
});

test("the official member list is kept as minimal House rows and refreshed at most daily", async () => {
  const db = liveDb();
  const transport = fakeHouse({ zip: indexZip([row({ last: "Pelosi", first: "Nancy", type: "C", stateDst: "CA11", docId: "10079846" })]) });
  try {
    await getSource(SOURCE).discover(context(db, transport));
    const members = db.prepare("SELECT * FROM members ORDER BY last_name").all();
    assert.ok(members.length >= 5);
    const pelosi = members.find((member) => member.bioguide_id === "P000197");
    assert.equal(pelosi.first_name, "Nancy");
    assert.equal(pelosi.state, "CA");
    assert.equal(pelosi.district, "11");
    assert.equal(pelosi.chamber, "House");

    await getSource(SOURCE).discover(context(db, transport));
    assert.equal(transport.calls.memberData, 1, "the same day reuses the stored list");
  } finally {
    db.close();
  }
});

test("a filer with a nickname or a suffix still matches on the member list", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    zip: indexZip([
      row({ last: "Fleischmann", first: "Charles J.", stateDst: "TN03", docId: "20040001" }),
      row({ last: "Radewagen", first: "Aumua Amata", stateDst: "AQ00", docId: "20040002" })
    ])
  });
  try {
    const plan = await getSource(SOURCE).discover(context(db, transport));
    assert.deepEqual(docIds(plan), ["20040001", "20040002"]);
  } finally {
    db.close();
  }
});

/* ------------------------------------------------------------ fail closed */

async function assertFailsClosed({ zip, failIndex = null, memberData = MEMBER_DATA }) {
  const db = liveDb();
  const transport = fakeHouse({ zip, failIndex, memberData });
  try {
    cursorAt(db, "20033725");
    const report = await runDaily(db, {
      transport: {}, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, rawDir: null, trigger: "manual"
    });
    assert.equal(report.status, "failed", "the only source out means the night could not discover");
    assert.equal(report.errors[0].stage, "source:house-ptr");
    assert.equal(report.stages["source:house-ptr"].status, "failed");
    assert.equal(report.fetch_planned, 0);
    assert.equal(sourceCursor(db, SOURCE, "2026-2").last_accession, "20033725", "the cursor stays put");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
    assert.deepEqual(transport.calls.documents, [], "no PDF is fetched from a bad index");
  } finally {
    db.close();
  }
}

test("an empty index fails closed", async () => {
  await assertFailsClosed({ zip: indexZip([]) });
});

test("a truncated index fails closed", async () => {
  const good = indexXml([row({ last: "Pelosi", first: "Nancy", stateDst: "CA11", docId: "20036867" })]);
  const truncated = good.slice(0, good.length - 40);
  await assertFailsClosed({ zip: zipOf([[`${YEAR}FD.xml`, truncated]]) });
});

test("a malformed index (a row without a DocID) fails closed", async () => {
  const malformed = indexXml([row({ last: "Pelosi", first: "Nancy", stateDst: "CA11", docId: "" })]);
  await assertFailsClosed({ zip: zipOf([[`${YEAR}FD.xml`, malformed]]) });
});

test("an index archive with no XML entry fails closed", async () => {
  await assertFailsClosed({ zip: zipOf([[`${YEAR}FD.txt`, "not xml"]]) });
});

test("a truncated archive and a failed index request both fail closed", async () => {
  const archive = indexZip([row({ last: "Pelosi", first: "Nancy", stateDst: "CA11", docId: "20036867" })]);
  await assertFailsClosed({ zip: archive.subarray(0, archive.length - 30) });
  await assertFailsClosed({ zip: null, failIndex: Object.assign(new Error("HTTP 503"), { status: 503 }) });
});

/* ------------------------------------------------------------------- jobs */

test("a nightly run fetches and stores a House document with no CIK, then advances the cursor", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    zip: indexZip([row({ last: "Pelosi", first: "Nancy", stateDst: "CA11", docId: "20036867" })])
  });
  try {
    const report = await runDaily(db, {
      transport: {}, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, rawDir: null, trigger: "manual"
    });
    assert.equal(report.status, "ok", JSON.stringify(report.errors));
    assert.deepEqual(transport.calls.documents, [{ year: YEAR, docId: "20036867" }]);

    const inbox = db.prepare("SELECT * FROM filings_inbox").get();
    assert.equal(inbox.accession, "20036867");
    assert.equal(inbox.cik, null);
    assert.equal(inbox.subject, "2026-2");
    assert.equal(inbox.source_id, SOURCE);
    assert.equal(inbox.state, "rejected");
    assert.match(inbox.reject_reason, /malformed_pdf/);
    assert.equal(inbox.document_url, `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/${YEAR}/20036867.pdf`);
    assert.equal(sourceCursor(db, SOURCE, "2026-2").last_accession, "20036867");
  } finally {
    db.close();
  }
});

test("a dry run reports candidate counts and fetches no PDF", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    zip: indexZip([
      row({ last: "Pelosi", first: "Nancy", stateDst: "CA11", docId: "20036867" }),
      row({ last: "Cole", first: "Tom", stateDst: "OK04", docId: "9116249" })
    ])
  });
  try {
    const report = await runDaily(db, {
      transport: {}, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, rawDir: null, dryRun: true, trigger: "manual"
    });
    assert.equal(report.status, "ok");
    assert.equal(report.fetch_planned, 2);
    assert.deepEqual(report.would_fetch.map((item) => item.accession), ["20036867", "9116249"]);
    assert.deepEqual(transport.calls.documents, [], "a dry run makes no document request");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
    assert.equal(sourceCursor(db, SOURCE, "2026-2"), null, "a dry run advances no cursor");
  } finally {
    db.close();
  }
});

test("a stored rejected PTR retries to its own year and document URL", async () => {
  const db = liveDb();
  const transport = fakeHouse({
    zip: indexZip([row({ last: "Pelosi", first: "Nancy", stateDst: "CA11", docId: "20036867" })])
  });
  try {
    const report = await runDaily(db, {
      transport: {}, transports: { [SOURCE]: transport }, sources: [getSource(SOURCE)],
      now: OPEN, rawDir: null, trigger: "manual"
    });
    assert.equal(report.status, "ok", JSON.stringify(report.errors));

    const calls = [];
    const retryTransport = {
      async fetchDocument(year, docId) {
        calls.push([year, docId]);
        return { bytes: Buffer.from("%PDF-1.4"), name: `${docId}.pdf`, url: null };
      }
    };
    const result = await retryFiling(db, "20036867", { transports: { [SOURCE]: retryTransport }, at: AT, rawDir: null });
    assert.equal(result.outcome, "rejected");
    assert.deepEqual(calls, [[YEAR, "20036867"]], "the retry recovers the year from the cursor subject");
    const inbox = db.prepare("SELECT * FROM filings_inbox").get();
    assert.equal(inbox.state, "rejected");
    assert.match(inbox.reject_reason, /malformed_pdf/);
    assert.equal(inbox.document_url, `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/${YEAR}/20036867.pdf`);
  } finally {
    db.close();
  }
});


